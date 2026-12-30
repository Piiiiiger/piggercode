import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import axios from 'axios';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildConnectedServiceCredentialRecord,
  ConnectedServiceAuthGroupV1Schema,
  deriveAccountMachineKeyFromRecoverySecret,
  deriveSettingsSecretsKeyV1,
  encryptSecretStringV1,
} from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import type { Credentials } from '@/persistence';

const envKeys = [
  'PIGGERCODE_CODEX_APP_SERVER_BIN',
  'PIGGERCODE_FAKE_CODEX_APP_SERVER_DELAY_MS',
  'PIGGERCODE_FAKE_CODEX_APP_SERVER_ENV_CAPTURE_FILE',
  'PIGGERCODE_HOME_DIR',
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  'CODEX_ACCESS_TOKEN',
  'CODEX_HOME',
  'CODEX_SQLITE_HOME',
  'PIGGERCODE_FAKE_PROFILE_MARKER',
  'CLAUDE_CONFIG_DIR',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_OAUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'GATEWAY_AUTH_TOKEN',
] as const;

let envScope = createEnvKeyScope(envKeys);
let tempDir: string | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.doUnmock('@/api/api');
  vi.doUnmock('@/persistence');
  vi.doUnmock('@/settings/accountSettings/bootstrapAccountSettingsContext');
  vi.resetModules();
  envScope.restore();
  envScope = createEnvKeyScope(envKeys);
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

describe('capabilities.invoke connected-service preflight', () => {
  it('probes native Codex auth without requiring a connected-service credential', async () => {
    vi.resetModules();
    tempDir = mkdtempSync(join(tmpdir(), 'happier-capability-native-preflight-'));
    process.env.PIGGERCODE_HOME_DIR = tempDir;
    process.env.PIGGERCODE_CODEX_APP_SERVER_BIN = fileURLToPath(
      new URL('../../backends/codex/preflight/__fixtures__/fakeCodexAppServer.mjs', import.meta.url),
    );
    vi.doMock('@/persistence', async (importOriginal) => ({
      ...(await importOriginal<typeof import('@/persistence')>()),
      readCredentials: vi.fn(async () => null),
    }));

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    // This daemon manages the account's subscription logins (relay-confirmed settings boundary).
    const { setProcessConnectedServiceManagement } = await import('@/daemon/connectedServices/management/connectedServiceManagement');
    const { createManagingMachineConnectedServiceManagement } = await import('@/daemon/connectedServices/management/connectedServiceManagement.testkit');
    setProcessConnectedServiceManagement(createManagingMachineConnectedServiceManagement());
    const { registerCapabilitiesHandlers } = await import('./capabilities');
    const { createEncryptedRpcTestClient } = await import('./encryptedRpc.testkit');
    const { call } = createEncryptedRpcTestClient({
      scopePrefix: 'machine-test',
      encryptionKey: new Uint8Array(32).fill(7),
      logger: () => undefined,
      registerHandlers: (manager) => registerCapabilitiesHandlers(manager),
    });
    const response = await call(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.codex', method: 'probeModels',
      params: {
        cwd: tempDir, timeoutMs: 5_000,
        connectedServices: { v: 1, bindingsByServiceId: { 'openai-codex': { source: 'native' } } },
      },
    });
    expect(response).toMatchObject({ ok: true, result: { source: 'dynamic' } });
  }, 90_000);

  it('resolves the selected backend profile environment and encrypted Saved Secret before probing controls', async () => {
    vi.resetModules();
    tempDir = mkdtempSync(join(tmpdir(), 'happier-capability-profile-preflight-'));
    process.env.PIGGERCODE_HOME_DIR = tempDir;
    process.env.PIGGERCODE_CODEX_APP_SERVER_BIN = fileURLToPath(
      new URL('../../backends/codex/preflight/__fixtures__/fakeCodexAppServer.mjs', import.meta.url),
    );
    process.env.PIGGERCODE_FAKE_CODEX_APP_SERVER_DELAY_MS = '1';
    const captureFile = join(tempDir, 'captured-profile-env.json');
    process.env.PIGGERCODE_FAKE_CODEX_APP_SERVER_ENV_CAPTURE_FILE = captureFile;
    const baseCodexHome = join(tempDir, 'base-codex-home');
    const profileCodexHome = join(tempDir, 'profile-codex-home');
    process.env.CODEX_HOME = baseCodexHome;
    delete process.env.OPENAI_API_KEY;
    delete process.env.CODEX_API_KEY;
    delete process.env.CODEX_SQLITE_HOME;
    delete process.env.PIGGERCODE_FAKE_PROFILE_MARKER;

    const recoverySecret = new Uint8Array(32).fill(7);
    const credentials: Credentials = {
      token: 'test-happier-token',
      encryption: { type: 'legacy', secret: recoverySecret },
    };
    const machineKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
    const savedSecretKey = deriveSettingsSecretsKeyV1(machineKey);
    const encryptedValue = encryptSecretStringV1(
      'profile-api-key',
      savedSecretKey,
      (length) => new Uint8Array(length).fill(3),
    );

    vi.doMock('@/persistence', async (importOriginal) => ({
      ...(await importOriginal<typeof import('@/persistence')>()),
      readCredentials: vi.fn(async () => credentials),
    }));
    vi.doMock('@/settings/accountSettings/bootstrapAccountSettingsContext', () => ({
      bootstrapAccountSettingsContext: vi.fn(async () => ({
        settings: {
          codexBackendMode: 'appServer',
          profiles: [{
            id: 'work',
            name: 'Work',
            environmentVariables: [
              { name: 'CODEX_HOME', value: profileCodexHome },
              { name: 'PIGGERCODE_FAKE_PROFILE_MARKER', value: 'selected-profile' },
              { name: 'OPENAI_API_KEY', value: '${PROFILE_OPENAI_API_KEY}' },
            ],
            envVarRequirements: [{ name: 'PROFILE_OPENAI_API_KEY', kind: 'secret', required: true }],
            compatibilityByTargetKey: { 'agent:codex': true },
            defaultEnabled: true,
            isBuiltIn: false,
          }],
          secrets: [{
            id: 'profile-openai-key',
            name: 'Profile OpenAI key',
            kind: 'apiKey',
            encryptedValue: { _isSecretValue: true, encryptedValue },
          }],
          secretBindingsByProfileId: {
            work: { PROFILE_OPENAI_API_KEY: 'profile-openai-key' },
          },
        },
      })),
    }));

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    // This daemon manages the account's subscription logins (relay-confirmed settings boundary).
    const { setProcessConnectedServiceManagement } = await import('@/daemon/connectedServices/management/connectedServiceManagement');
    const { createManagingMachineConnectedServiceManagement } = await import('@/daemon/connectedServices/management/connectedServiceManagement.testkit');
    setProcessConnectedServiceManagement(createManagingMachineConnectedServiceManagement());
    const { registerCapabilitiesHandlers } = await import('./capabilities');
    const { createEncryptedRpcTestClient } = await import('./encryptedRpc.testkit');
    const { call } = createEncryptedRpcTestClient({
      scopePrefix: 'machine-test',
      encryptionKey: new Uint8Array(32).fill(7),
      logger: () => undefined,
      registerHandlers: (manager) => registerCapabilitiesHandlers(manager),
    });

    const response = await call(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.codex',
      method: 'probeModels',
      params: { cwd: tempDir, timeoutMs: 2_000, profileId: 'work' },
    });

    expect(response).toMatchObject({ ok: true, result: { source: 'dynamic' } });
    expect(JSON.parse(readFileSync(captureFile, 'utf8'))).toMatchObject({
      CODEX_HOME: profileCodexHome,
      PIGGERCODE_FAKE_PROFILE_MARKER: 'selected-profile',
      OPENAI_API_KEY: 'profile-api-key',
    });
  }, 90_000);

  it('materializes a selected Codex auth group through the canonical spawn resolver without a legacy stable home', async () => {
    vi.resetModules();
    tempDir = mkdtempSync(join(tmpdir(), 'happier-capability-connected-preflight-'));
    process.env.PIGGERCODE_HOME_DIR = tempDir;
    process.env.PIGGERCODE_CODEX_APP_SERVER_BIN = fileURLToPath(
      new URL('../../backends/codex/preflight/__fixtures__/fakeCodexAppServer.mjs', import.meta.url),
    );
    process.env.PIGGERCODE_FAKE_CODEX_APP_SERVER_DELAY_MS = '1';
    const captureFile = join(tempDir, 'captured-env.json');
    process.env.PIGGERCODE_FAKE_CODEX_APP_SERVER_ENV_CAPTURE_FILE = captureFile;
    delete process.env.OPENAI_API_KEY;
    delete process.env.CODEX_API_KEY;
    // Keep real native-state sharing inside this fixture rather than the user's ambient home.
    process.env.CODEX_HOME = join(tempDir, 'native-codex-home');
    process.env.CODEX_SQLITE_HOME = process.env.CODEX_HOME;

    const credentials = {
      token: 'test-happier-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    const credentialRecord = buildConnectedServiceCredentialRecord({
      now: 1_800_000_000_000,
      serviceId: 'openai-codex',
      profileId: 'leeroy',
      kind: 'oauth',
      expiresAt: 1_900_000_000_000,
      oauth: {
        accessToken: 'selected-access-token',
        refreshToken: 'selected-refresh-token',
        idToken: null,
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'acct_selected',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const group = ConnectedServiceAuthGroupV1Schema.parse({
      v: 1,
      serviceId: 'openai-codex',
      groupId: 'happier',
      displayName: 'Selected accounts',
      activeProfileId: 'leeroy',
      generation: 1340,
      runtimeStateRevision: 1,
      policy: { autoSwitch: true, strategy: 'priority' },
      state: {}, createdAt: 1, updatedAt: 1,
      members: [{ v: 1, serviceId: 'openai-codex', groupId: 'happier',
        profileId: 'leeroy', enabled: true, priority: 0, state: {}, createdAt: 1, updatedAt: 1 }],
    });
    const requests: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
      const path = new URL(String(url)).pathname;
      requests.push(path);
      expect(options?.headers).toMatchObject({ Authorization: 'Bearer test-happier-token' });
      const data = path === '/v2/account/settings'
        ? { content: { t: 'plain', v: { schemaVersion: 6, codexBackendMode: 'appServer' } }, version: 1 }
        : path === '/v1/account/encryption' ? { mode: 'plain', updatedAt: 0 }
        : path === '/v3/connect/openai-codex/groups/happier' ? { group }
        : path === '/v3/connect/openai-codex/profiles/leeroy/credential'
          ? { content: { t: 'plain', v: credentialRecord }, credentialRevision: 'csr_1123456789ABCDEFGHJKMNPQRS' }
        : path === '/v2/connect/openai-codex/profiles'
          ? { serviceId: 'openai-codex', profiles: [{ profileId: 'leeroy', status: 'connected' }] } : null;
      if (!data) throw new Error(`Unexpected selected-account HTTP request: ${path}`);
      return { status: 200, data };
    });
    const mutation = vi.spyOn(axios, 'post').mockRejectedValue(new Error('Preflight must not mutate the selected group'));
    // Load the real API module before measuring the selected-account probe budget.
    await import('@/api/api');
    const { configuration, reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    await writeFile(configuration.privateKeyFile, JSON.stringify({ token: credentials.token,
      secret: Buffer.from(credentials.encryption.secret).toString('base64') }));
    const legacyGroupHome = join(
      configuration.activeServerDir,
      'daemon',
      'connected-services',
      'homes',
      'openai-codex',
      '__groups',
      'happier',
      'codex',
      'codex-home',
    );
    expect(existsSync(legacyGroupHome)).toBe(false);

    // This daemon manages the account's subscription logins (relay-confirmed settings boundary).
    const { setProcessConnectedServiceManagement } = await import('@/daemon/connectedServices/management/connectedServiceManagement');
    const { createManagingMachineConnectedServiceManagement } = await import('@/daemon/connectedServices/management/connectedServiceManagement.testkit');
    setProcessConnectedServiceManagement(createManagingMachineConnectedServiceManagement());
    const { registerCapabilitiesHandlers } = await import('./capabilities');
    const { createEncryptedRpcTestClient } = await import('./encryptedRpc.testkit');
    const { call } = createEncryptedRpcTestClient({
      scopePrefix: 'machine-test',
      encryptionKey: new Uint8Array(32).fill(7),
      logger: () => undefined,
      registerHandlers: (manager) => registerCapabilitiesHandlers(manager),
    });

    // Resolve cold lazy catalog imports before measuring the selected-auth probe budget.
    await call(RPC_METHODS.CAPABILITIES_DESCRIBE, {});
    const response = await call(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.codex',
      method: 'probeModels',
      params: {
        cwd: tempDir,
        timeoutMs: 2_000,
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'happier',
              profileId: 'leeroy',
            },
          },
        },
      },
    });

    expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { source: 'dynamic' } });
    expect(requests).toEqual(expect.arrayContaining([
      '/v3/connect/openai-codex/groups/happier',
      '/v3/connect/openai-codex/profiles/leeroy/credential',
    ]));
    expect(mutation).not.toHaveBeenCalled();
    const captured = JSON.parse(readFileSync(captureFile, 'utf8')) as Record<string, unknown>;
    expect(captured.CODEX_AUTH_FILE_PRESENT).toBe(true);
    const materializedBase = join(tempDir, 'daemon', 'connected-services', 'materialized');
    expect(relative(materializedBase, String(captured.CODEX_HOME))).not.toMatch(/^\.\.(?:[\\/]|$)/u);
    // Connected auth stays isolated while the default state-sharing policy keeps
    // Codex's SQLite/session state rooted in the configured native home.
    expect(relative(materializedBase, String(captured.CODEX_SQLITE_HOME))).toMatch(/^\.\.(?:[\\/]|$)/u);
    expect(String(captured.CODEX_HOME)).not.toBe(legacyGroupHome);
    expect(existsSync(String(captured.CODEX_HOME))).toBe(false);
  }, 90_000);

  it('fails closed instead of probing ambient auth when selected connected-service credentials are unavailable', async () => {
    vi.resetModules();
    tempDir = mkdtempSync(join(tmpdir(), 'happier-capability-connected-preflight-no-credentials-'));
    process.env.PIGGERCODE_HOME_DIR = tempDir;
    process.env.OPENAI_API_KEY = 'ambient-key-must-not-be-used';

    vi.doMock('@/persistence', async (importOriginal) => ({
      ...(await importOriginal<typeof import('@/persistence')>()),
      readCredentials: vi.fn(async () => null),
    }));

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    // This daemon manages the account's subscription logins (relay-confirmed settings boundary).
    const { setProcessConnectedServiceManagement } = await import('@/daemon/connectedServices/management/connectedServiceManagement');
    const { createManagingMachineConnectedServiceManagement } = await import('@/daemon/connectedServices/management/connectedServiceManagement.testkit');
    setProcessConnectedServiceManagement(createManagingMachineConnectedServiceManagement());
    const { registerCapabilitiesHandlers } = await import('./capabilities');
    const { createEncryptedRpcTestClient } = await import('./encryptedRpc.testkit');
    const { call } = createEncryptedRpcTestClient({
      scopePrefix: 'machine-test',
      encryptionKey: new Uint8Array(32).fill(7),
      logger: () => undefined,
      registerHandlers: (manager) => registerCapabilitiesHandlers(manager),
    });

    const response = await call(RPC_METHODS.CAPABILITIES_INVOKE, {
      id: 'cli.codex',
      method: 'probeModels',
      params: {
        cwd: tempDir,
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'happier',
              profileId: 'leeroy',
            },
          },
        },
      },
    });

    expect(response).toEqual({
      ok: false,
      error: {
        code: 'connected-service-preflight-failed',
        message: 'Could not prepare the selected connected-service account for this probe.',
      },
    });
  }, 90_000);
});

describe('capabilities.invoke with no chosen account (automatic assignment)', () => {
  const AUTOMATIC_TOKEN = 'automatic-account-token';
  const AT_ANTHROPIC = expect.stringMatching(/^https:\/\/api\.anthropic\.com\//u);
  /** The logins and the address the computer is set up with for its own use. */
  const COMPUTERS_OWN = {
    ANTHROPIC_BASE_URL: 'https://computer.example/anthropic',
    ANTHROPIC_AUTH_TOKEN: 'computer-token',
    ANTHROPIC_API_KEY: 'computer-key',
    OPENAI_API_KEY: 'computer-key',
    CODEX_ACCESS_TOKEN: 'computer-access-token',
  };
  const namedAccount = (serviceId: 'openai-codex' | 'openai' | 'claude-subscription' | 'anthropic') => ({
    v: 1, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId: 'work' } },
  });

  /** A daemon with one PiggerCode account per agent; the relay, the network and the Codex process are the boundaries. */
  async function startAutomaticDaemon(options: Readonly<{
    accountStatus?: 'connected' | 'needs_reauth';
    profiles?: readonly unknown[];
    managedByAnotherMachine?: boolean;
  }> = {}) {
    vi.resetModules();
    tempDir = mkdtempSync(join(tmpdir(), 'piggercode-capability-automatic-'));
    process.env.PIGGERCODE_HOME_DIR = tempDir;
    process.env.PIGGERCODE_CODEX_APP_SERVER_BIN = fileURLToPath(
      new URL('../../backends/codex/preflight/__fixtures__/fakeCodexAppServer.mjs', import.meta.url),
    );
    process.env.PIGGERCODE_FAKE_CODEX_APP_SERVER_DELAY_MS = '1';
    const captureFile = join(tempDir, 'captured-env.json');
    process.env.PIGGERCODE_FAKE_CODEX_APP_SERVER_ENV_CAPTURE_FILE = captureFile;
    for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'] as const) delete process.env[key];
    // The machine's own CLI logins are signed out.
    process.env.CODEX_HOME = join(tempDir, 'native-codex-home');
    process.env.CODEX_SQLITE_HOME = process.env.CODEX_HOME;
    process.env.CLAUDE_CONFIG_DIR = join(tempDir, 'native-claude-home');

    const secret = new Uint8Array(32).fill(7);
    const recordFor = (serviceId: 'openai-codex' | 'openai' | 'claude-subscription' | 'anthropic') => (
      serviceId === 'openai' || serviceId === 'anthropic'
        ? buildConnectedServiceCredentialRecord({
          now: Date.now(),
          serviceId,
          profileId: 'work',
          kind: 'token',
          token: { token: 'account-key', providerAccountId: null, providerEmail: null },
        })
        : buildConnectedServiceCredentialRecord({
          now: Date.now(),
          serviceId,
          profileId: 'work',
          kind: 'oauth',
          expiresAt: Date.now() + 24 * 3_600_000,
          oauth: {
            accessToken: AUTOMATIC_TOKEN,
            refreshToken: 'automatic-refresh-token',
            idToken: null,
            scope: null,
            tokenType: 'Bearer',
            providerAccountId: 'acct_automatic',
            providerEmail: null,
            raw: { credentialOrigin: 'fresh_authorization' },
          },
        }));
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      const credentialService = /^\/v3\/connect\/(openai-codex|openai|claude-subscription|anthropic)\/profiles\/work\/credential$/u.exec(path)?.[1];
      const data = path === '/v2/account/settings'
        ? { content: { t: 'plain', v: { schemaVersion: 6, codexBackendMode: 'appServer', profiles: options.profiles ?? [] } }, version: 1 }
        : path === '/v1/account/encryption' ? { mode: 'plain', updatedAt: 0 }
        : path === '/v2/connect/openai-codex/profiles' || path === '/v2/connect/openai/profiles'
          ? { serviceId: path.split('/')[3], profiles: [{ profileId: 'work', status: 'connected' }] }
        : credentialService
          ? {
            content: { t: 'plain', v: recordFor(credentialService as Parameters<typeof recordFor>[0]) },
            credentialRevision: 'csr_1123456789ABCDEFGHJKMNPQRS',
          } : null;
      if (!data) throw new Error(`Unexpected automatic-account HTTP request: ${path}`);
      return { status: 200, data };
    });
    const mutation = vi.spyOn(axios, 'post').mockRejectedValue(new Error('A probe must not change an account'));
    const providerRequests: Array<Readonly<{ url: string; authorization: string | null }>> = [];
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      providerRequests.push({ url: String(url), authorization: headers.get('authorization') ?? headers.get('x-api-key') });
      return new Response(JSON.stringify({
        data: [{ type: 'model', id: 'claude-opus-9-9', display_name: 'Claude Opus 9.9', created_at: '2026-12-21T00:00:00Z' }],
        has_more: false,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });

    await import('@/api/api');
    const { configuration, reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    await writeFile(configuration.privateKeyFile, JSON.stringify({
      token: 'test-happier-token', secret: Buffer.from(secret).toString('base64'),
    }));
    const { ConnectedServiceManagementAuthority, setProcessConnectedServiceManagement } = await import(
      '@/daemon/connectedServices/management/connectedServiceManagement'
    );
    const management = new ConnectedServiceManagementAuthority({
      machineId: () => 'machine-1',
      readSettings: () => ({ connectedServicesManagementV1: {
        v: 1, managingMachineId: options.managedByAnotherMachine ? 'machine-2' : 'machine-1', poolsPaused: false,
      } }),
    });
    management.confirmSettingsRead(management.beginConnection());
    setProcessConnectedServiceManagement(management);
    const { createTerminalConnectedAccountBroker, setProcessLaunchAccountPreview } = await import(
      '@/daemon/connectedServices/terminalSwitch/terminalConnectedAccountBroker'
    );
    setProcessLaunchAccountPreview(createTerminalConnectedAccountBroker({
      listProfiles: async (serviceId) => (serviceId === 'openai-codex' || serviceId === 'claude-subscription'
        ? [{ profileId: 'work', status: options.accountStatus ?? 'connected', createdAtMs: 1 }]
        : []),
      readQuotaSnapshot: () => null,
      probeProfileQuotas: async () => { throw new Error('A probe must not refresh quotas'); },
      prepareTargetSwitch: async () => ({ ok: false, errorCode: 'unused' }),
      commitTargetSwitch: async () => ({ ok: true }),
      continuation: () => ({}),
      quotaFreshnessMs: 300_000,
      decideLaunch: (serviceId) => management.decideLaunch(serviceId),
    }).previewLaunchSelection);
    const { registerCapabilitiesHandlers } = await import('./capabilities');
    const { createEncryptedRpcTestClient } = await import('./encryptedRpc.testkit');
    const { call } = createEncryptedRpcTestClient({
      scopePrefix: 'machine-test',
      encryptionKey: new Uint8Array(32).fill(7),
      logger: () => undefined,
      registerHandlers: (manager) => registerCapabilitiesHandlers(manager),
    });
    // Resolve cold lazy catalog imports before measuring the probe budget.
    await call(RPC_METHODS.CAPABILITIES_DESCRIBE, {});
    const probe = (method: 'probeModels' | 'probeCatalogs') => (
      (agentId: 'claude' | 'codex', params: Record<string, unknown> = {}) => call(RPC_METHODS.CAPABILITIES_INVOKE, {
        id: `cli.${agentId}`,
        method,
        params: { cwd: tempDir, timeoutMs: 10_000, ...params },
      }));
    return {
      captureFile,
      mutation,
      providerRequests,
      probeModels: probe('probeModels'),
      probeCatalogs: probe('probeCatalogs'),
    };
  }

  const offersFast = (response: unknown): boolean => JSON.stringify(response).includes('"service_tier"');

  const modelIds = (response: unknown): readonly string[] => (
    (response as { result?: { availableModels?: ReadonlyArray<{ id: string }> } }).result?.availableModels ?? []
  ).map((model) => model.id);

  it("lists the Claude models of the account an automatic launch would use, also when only another provider's account is named", async () => {
    const daemon = await startAutomaticDaemon();
    for (const connectedServices of [
      undefined,
      { v: 1, bindingsByServiceId: { 'claude-subscription': { source: 'native' }, anthropic: { source: 'native' } } },
      { v: 1, bindingsByServiceId: { 'openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' } } },
    ]) {
      daemon.providerRequests.length = 0;
      const response = await daemon.probeModels('claude', { bypassCache: true, ...(connectedServices ? { connectedServices } : {}) });
      expect(response, JSON.stringify(response)).toMatchObject({ ok: true });
      expect(modelIds(response)).toContain('claude-opus-9-9');
      expect(daemon.providerRequests).toEqual([
        { url: expect.stringMatching(/^https:\/\/api\.anthropic\.com\//u), authorization: `Bearer ${AUTOMATIC_TOKEN}` },
      ]);
    }
    expect(daemon.mutation).not.toHaveBeenCalled();
  }, 90_000);

  it.each([
    ['its own gateway and key', { ANTHROPIC_BASE_URL: 'https://gateway.example/anthropic', ANTHROPIC_AUTH_TOKEN: 'gateway-key' }, ['Bearer gateway-key']],
    ['a gateway without a key', { ANTHROPIC_BASE_URL: 'https://gateway.example/anthropic' }, []],
    ['an unreadable gateway address', { ANTHROPIC_BASE_URL: 'not a url' }, []],
  ])('never sends the automatic account to an endpoint the environment names: %s', async (_name, environmentVariables, authorizations) => {
    const daemon = await startAutomaticDaemon();
    await daemon.probeModels('claude', { environmentVariables });
    expect(daemon.providerRequests.map((request) => request.authorization)).toEqual(authorizations);
  }, 90_000);

  it.each([
    ['nothing', {}, [{ url: AT_ANTHROPIC, authorization: `Bearer ${AUTOMATIC_TOKEN}` }]],
    ['a gateway without a key', { ANTHROPIC_BASE_URL: 'https://gateway.example/anthropic' }, []],
    ['a key', { ANTHROPIC_API_KEY: 'named-key' }, [{ url: AT_ANTHROPIC, authorization: 'named-key' }]],
    ['a gateway, and by name a value the computer has', {
      ANTHROPIC_BASE_URL: 'https://gateway.example/anthropic', ANTHROPIC_AUTH_TOKEN: '${ANTHROPIC_API_KEY}',
    }, [{ url: expect.stringMatching(/^https:\/\/gateway\.example\/anthropic\//u), authorization: 'Bearer computer-key' }]],
  ])("asks for the Claude models with what the request names, not with the computer's own login or address: %s", async (_name, environmentVariables, requests) => {
    const daemon = await startAutomaticDaemon();
    Object.assign(process.env, COMPUTERS_OWN);
    await daemon.probeModels('claude', { environmentVariables });
    expect(daemon.providerRequests).toEqual(requests);
  }, 90_000);

  it("sends a named account's API key to Anthropic, or to the address the request names, never to the computer's", async () => {
    const daemon = await startAutomaticDaemon();
    Object.assign(process.env, COMPUTERS_OWN);
    const connectedServices = namedAccount('anthropic');
    await daemon.probeModels('claude', { connectedServices, bypassCache: true });
    await daemon.probeModels('claude', {
      connectedServices, bypassCache: true, environmentVariables: { ANTHROPIC_BASE_URL: 'https://gateway.example/anthropic' },
    });
    expect(daemon.providerRequests).toEqual([
      { url: AT_ANTHROPIC, authorization: 'account-key' },
      { url: expect.stringMatching(/^https:\/\/gateway\.example\/anthropic\//u), authorization: 'account-key' },
    ]);
  }, 90_000);

  it('decides on the environment the request leaves of a backend profile, and asks exactly that endpoint', async () => {
    const gateway = {
      id: 'gateway', name: 'Gateway', envVarRequirements: [], compatibilityByTargetKey: { 'agent:claude': true },
      environmentVariables: [{ name: 'ANTHROPIC_BASE_URL', value: 'https://gateway.example/anthropic' }],
      defaultEnabled: true, isBuiltIn: false,
    };
    const daemon = await startAutomaticDaemon({
      profiles: [gateway, {
        ...gateway, id: 'gateway-key', name: 'Gateway with a key',
        envVarRequirements: [{ name: 'GATEWAY_AUTH_TOKEN', kind: 'secret', required: true }],
        environmentVariables: [...gateway.environmentVariables, { name: 'ANTHROPIC_AUTH_TOKEN', value: '${GATEWAY_AUTH_TOKEN}' }],
      }],
    });
    // The profile alone names a gateway without a key: no account is chosen for it.
    await daemon.probeModels('claude', { profileId: 'gateway', bypassCache: true });
    expect(daemon.providerRequests).toEqual([]);
    // The request takes the gateway away again: the account's token goes to Anthropic, not to the profile's gateway.
    await daemon.probeModels('claude', {
      profileId: 'gateway', bypassCache: true, environmentVariables: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' },
    });
    expect(daemon.providerRequests).toEqual([
      { url: expect.stringMatching(/^https:\/\/api\.anthropic\.com\//u), authorization: `Bearer ${AUTOMATIC_TOKEN}` },
    ]);

    // A gateway profile can bring its own token from the machine's environment.
    daemon.providerRequests.length = 0;
    process.env.GATEWAY_AUTH_TOKEN = 'gateway-token';
    await daemon.probeModels('claude', { profileId: 'gateway-key', bypassCache: true });
    expect(daemon.providerRequests).toEqual([
      { url: expect.stringMatching(/^https:\/\/gateway\.example\/anthropic\//u), authorization: 'Bearer gateway-token' },
    ]);
  }, 90_000);

  it.each([
    ['chosen automatically', undefined],
    ['named by the request', { v: 1, bindingsByServiceId: { 'openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' } } }],
  ])('gives the management reason when this machine may not use the account %s', async (_name, connectedServices) => {
    const daemon = await startAutomaticDaemon({ managedByAnotherMachine: true });
    const { connectedServiceManagementDeniedError } = await import('@/daemon/connectedServices/management/connectedServiceManagement');
    expect(await daemon.probeModels('codex', connectedServices ? { connectedServices } : {})).toEqual({
      ok: false,
      error: {
        code: 'connected-service-preflight-failed',
        message: connectedServiceManagementDeniedError('openai-codex', {
          allowed: false, reason: 'not_managing_machine', managingMachineId: 'machine-2',
        }).message,
        failureReason: { code: 'subscription_other_machine' },
      },
    });
    expect(existsSync(daemon.captureFile)).toBe(false);
  }, 90_000);

  it('runs a Codex probe on the account an automatic launch would use, and on the key the environment brings instead', async () => {
    const daemon = await startAutomaticDaemon();
    const automatic = await daemon.probeModels('codex', {
      connectedServices: { v: 1, bindingsByServiceId: { 'openai-codex': { source: 'native' }, openai: { source: 'native' } } },
    });
    expect(automatic, JSON.stringify(automatic)).toMatchObject({ ok: true, result: { source: 'dynamic' } });
    expect(JSON.parse(readFileSync(daemon.captureFile, 'utf8'))).toMatchObject({ CODEX_AUTH_FILE_PRESENT: true, OPENAI_API_KEY: null });

    const ownKey = await daemon.probeModels('codex', { environmentVariables: { OPENAI_API_KEY: 'own-key' } });
    expect(ownKey, JSON.stringify(ownKey)).toMatchObject({ ok: true, result: { source: 'dynamic' } });
    expect(JSON.parse(readFileSync(daemon.captureFile, 'utf8'))).toMatchObject({ CODEX_AUTH_FILE_PRESENT: false, OPENAI_API_KEY: 'own-key' });
    expect(daemon.mutation).not.toHaveBeenCalled();
  }, 90_000);

  it.each([
    ['nothing', {}, true],
    ['its subscription, beside another login', {
      connectedServices: namedAccount('openai-codex'), environmentVariables: { OPENAI_API_KEY: 'named-key', CODEX_ACCESS_TOKEN: 'named-token' },
    }, true],
    ['its API key', { connectedServices: namedAccount('openai') }, false],
  ])("runs a Codex probe on the account alone, without the computer's own login, when the request names %s", async (_name, params, fast) => {
    const daemon = await startAutomaticDaemon();
    Object.assign(process.env, COMPUTERS_OWN);
    const response = await daemon.probeModels('codex', params);
    expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { source: 'dynamic' } });
    expect(JSON.parse(readFileSync(daemon.captureFile, 'utf8'))).toMatchObject({
      CODEX_AUTH_FILE_PRESENT: true, OPENAI_API_KEY: null, CODEX_ACCESS_TOKEN: null,
    });
    // Only a subscription has the Fast tier.
    expect(offersFast(response)).toBe(fast);
  }, 90_000);

  it("lists the skills of an account's Codex without the computer's own login", async () => {
    const daemon = await startAutomaticDaemon();
    Object.assign(process.env, COMPUTERS_OWN);
    // As the app asks: with the variables the start would have, here none.
    const response = await daemon.probeCatalogs('codex', { environmentVariables: {} });
    expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { skills: { items: [{ name: 'review' }] } } });
    expect(JSON.parse(readFileSync(daemon.captureFile, 'utf8'))).toMatchObject({
      CODEX_AUTH_FILE_PRESENT: true, OPENAI_API_KEY: null, CODEX_ACCESS_TOKEN: null,
    });
  }, 90_000);

  it.each(['claude', 'codex'] as const)('says why when no account can run a %s launch, without asking the provider', async (agentId) => {
    const daemon = await startAutomaticDaemon({ accountStatus: 'needs_reauth' });
    expect(await daemon.probeModels(agentId)).toEqual({
      ok: false,
      error: {
        code: 'connected-service-preflight-failed',
        message: expect.stringContaining('No PiggerCode subscription account'),
        failureReason: { code: 'subscription_account_unavailable' },
      },
    });
    expect(daemon.providerRequests).toEqual([]);
    expect(existsSync(daemon.captureFile)).toBe(false);
  }, 90_000);
});
