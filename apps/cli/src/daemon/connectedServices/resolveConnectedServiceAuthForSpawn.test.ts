import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { PassThrough, Writable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildProviderAccountUsageRecordId,
  ConnectedServiceAuthGroupPolicyV1Schema,
  sealAccountScopedBlobCiphertext,
  type ConnectedServiceAuthGroupV1,
  type ProviderAccountUsageRecordKeyV1,
  type ProviderAccountUsageSnapshotV1,
} from '@piggercode/protocol';

import { buildConnectedServiceCredentialRecord } from '@piggercode/protocol';
import type { Credentials } from '@/persistence';
import type { ApiClient } from '@/api/api';
import { ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore } from './accountGroups/quotas/ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore';
import { createDaemonConnectedServiceAuthGroupSwitchCoordinator } from './runtimeAuth/createDaemonConnectedServiceAuthGroupSwitchCoordinator';
import { ConnectedServiceAuthGroupQuotaProbeIncompleteError } from './accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { CLAUDE_SUBSCRIPTION_OAUTH_SCOPE } from './descriptors/connectedAccountDescriptors';
import {
  ConnectedServiceSpawnCredentialRefreshError,
  ConnectedServiceSpawnMaterializationError,
  persistMaterializationFailureCredentialHealthForSpawn,
  resolveConnectedServiceAuthForSpawn,
} from './resolveConnectedServiceAuthForSpawn';
import type { ConnectedServicesMaterializationDiagnostic } from './materialize/providerMaterializerTypes';
import { resolveClaudeCodeCredentialsFilePath } from '@/backends/claude/connectedServices/nativeAuth/claudeCodeCredentialFile';
import { resolveConnectedServiceSelectionHomeDir } from './homes/resolveConnectedServiceHomeDir';
import { createManagingMachineConnectedServiceManagement } from './management/connectedServiceManagement.testkit';
import { ConnectedServiceRefreshCoordinator } from './refresh/ConnectedServiceRefreshCoordinator';
import { ConnectedServiceManagementAuthority } from './management/connectedServiceManagement';

const { spawnSpy } = vi.hoisted(() => ({
  spawnSpy: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: spawnSpy,
  };
});

async function readClaudeCodeNativeCredential(claudeConfigDir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(resolveClaudeCodeCredentialsFilePath(claudeConfigDir), 'utf8')) as Record<string, unknown>;
}

async function createIsolatedClaudeSourceEnv(): Promise<NodeJS.ProcessEnv> {
  const homeDir = await mkdtemp(join(tmpdir(), 'happier-claude-source-home-'));
  const claudeConfigDir = join(homeDir, '.claude');
  await mkdir(join(claudeConfigDir, 'projects'), { recursive: true });
  return {
    HOME: homeDir,
    USER: 'happier-test-user',
    CLAUDE_CONFIG_DIR: claudeConfigDir,
  };
}

function createProviderAccountUsageSnapshot(profileId: string, remainingPct: number): ProviderAccountUsageSnapshotV1 {
  const recordKey: ProviderAccountUsageRecordKeyV1 = {
    providerId: 'claude',
    accountSubjectId: `acct_${profileId}`,
    subjectKind: 'subscription',
    quotaScope: 'account',
  };
  return {
    v: 1,
    recordId: buildProviderAccountUsageRecordId(recordKey),
    recordKey,
    providerId: 'claude',
    accountSubject: { kind: 'providerSubject', id: recordKey.accountSubjectId },
    observedAtMs: 1_000,
    fetchedAtMs: 1_000,
    staleAfterMs: 300_000,
    source: 'runtimeSignal',
    confidence: 'confirmed',
    state: 'loaded_data',
    meters: [{
      meterId: 'monthly',
      label: 'Monthly',
      used: 100 - remainingPct,
      limit: 100,
      remaining: remainingPct,
      remainingPct,
      usedPct: 100 - remainingPct,
      utilizationPct: 100 - remainingPct,
      resetsAt: 10_000,
      resetAtMs: 10_000,
      unit: 'credits',
      status: 'ok',
      limitScope: 'account',
      confidence: 'exact',
      details: { limitCategory: 'usage_limit' },
    }],
  };
}

/**
 * A pool of logins whose client rotates its own token (Codex) would share one home, so it is refused
 * before that home is written, until pool sessions use per-account homes.
 */
async function expectSharedPoolHomeRefused(resolution: Promise<unknown>): Promise<void> {
  await expect(resolution).rejects.toMatchObject({
    name: 'ConnectedServiceManagementDeniedError',
    serviceId: 'openai-codex',
    reason: 'shared_pool_home',
  });
}

describe('resolveConnectedServiceAuthForSpawn', () => {
  beforeEach(() => {
    spawnSpy.mockImplementation((_command: string, args: readonly string[]) => {
      const child = new EventEmitter() as EventEmitter & {
        stdin: Writable;
        stdout: PassThrough;
        stderr: PassThrough;
        kill: ReturnType<typeof vi.fn>;
      };
      child.stdin = new Writable({
        write(_chunk, _encoding, callback) {
          callback();
        },
      });
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = vi.fn();
      queueMicrotask(() => {
        if (args[0] === 'find-generic-password') {
          child.stderr.write('missing keychain entry');
          child.stdout.end();
          child.stderr.end();
          child.emit('close', 44);
          return;
        }
        child.stdout.end();
        child.stderr.end();
        child.emit('close', 0);
      });
      return child;
    });
  });

  afterEach(() => {
    spawnSpy.mockReset();
  });

  it('uses a preflight-refreshed expired Claude OAuth credential for materialization', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const processEnv = await createIsolatedClaudeSourceEnv();
    const now = 1_000_000;

    const expiredExpiresAt = now - 1_000;
    const refreshedExpiresAt = now + 3_600_000;
    const expiredRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: expiredExpiresAt,
      oauth: {
        accessToken: 'expired-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const refreshedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: refreshedExpiresAt,
      oauth: {
        accessToken: 'fresh-access',
        refreshToken: 'rotated-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: expiredRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => ({
      status: 'refreshed' as const,
      credential: refreshedRecord,
      diagnostic: {
        serviceId: 'claude-subscription' as const,
        profileId: 'work',
        reason: 'spawn_preflight' as const,
        status: 'refreshed' as const,
        expiresAt: refreshedExpiresAt,
        expiryAgeMs: now - refreshedExpiresAt,
        refreshWindowMs: 60_000,
      },
    }));

    const api = {
      getConnectedServiceCredentialSealed: async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: expiredExpiresAt },
      }),
    } as unknown as ApiClient;

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': { source: 'connected', profileId: 'work' },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      processEnv,
      credentialRefreshService: {
        refreshConnectedServiceCredentialForSpawnPreflight,
      },
    });

    expect(refreshConnectedServiceCredentialForSpawnPreflight).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'work',
    });
    expect(connectedServiceAuth?.env.CLAUDE_CODE_SETUP_TOKEN).toBeUndefined();
    expect(connectedServiceAuth?.env.CLAUDE_CONFIG_DIR).toBeTypeOf('string');
    const credential = await readClaudeCodeNativeCredential(connectedServiceAuth!.env.CLAUDE_CONFIG_DIR!);
    expect(credential).toMatchObject({
      claudeAiOauth: {
        accessToken: 'fresh-access',
        scopes: expect.arrayContaining(['user:inference', 'user:profile', 'user:sessions:claude_code']),
      },
    });
    expect(credential?.claudeAiOauth).not.toHaveProperty('refreshToken');
  });

  it('fails before spawning when materialized Claude native OAuth is expired and cannot be refreshed', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const now = 1_000_000;

    const expiredRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now - 1_000,
      oauth: {
        accessToken: 'expired-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: expiredRecord,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now - 1_000 },
      }),
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': { source: 'connected', profileId: 'work' },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
    })).rejects.toMatchObject({
      name: 'ConnectedServiceSpawnCredentialRefreshError',
      kind: 'reconnect_required',
      serviceId: 'claude-subscription',
      profileId: 'work',
      diagnostic: expect.objectContaining({
        status: 'refresh_failed',
        category: 'provider_401',
        serviceId: 'claude-subscription',
        profileId: 'work',
      }),
    } satisfies Partial<ConnectedServiceSpawnCredentialRefreshError>);
  });

  it('uses a preflight-refreshed near-expiry OAuth credential for materialization', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const processEnv = await createIsolatedClaudeSourceEnv();
    const now = 1_000_000;

    const nearExpiryExpiresAt = now + 30_000;
    const refreshedExpiresAt = now + 3_600_000;
    const nearExpiryRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: nearExpiryExpiresAt,
      oauth: {
        accessToken: 'near-expiry-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const refreshedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: refreshedExpiresAt,
      oauth: {
        accessToken: 'near-expiry-fresh-access',
        refreshToken: 'rotated-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: nearExpiryRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => ({
      status: 'refreshed' as const,
      credential: refreshedRecord,
      diagnostic: {
        serviceId: 'claude-subscription' as const,
        profileId: 'work',
        reason: 'spawn_preflight' as const,
        status: 'refreshed' as const,
        expiresAt: refreshedExpiresAt,
        expiryAgeMs: now - refreshedExpiresAt,
        refreshWindowMs: 60_000,
      },
    }));

    const api = {
      getConnectedServiceCredentialSealed: async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: nearExpiryExpiresAt },
      }),
    } as unknown as ApiClient;

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': { source: 'connected', profileId: 'work' },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      processEnv,
      credentialRefreshService: {
        refreshConnectedServiceCredentialForSpawnPreflight,
      },
    });

    expect(refreshConnectedServiceCredentialForSpawnPreflight).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'work',
    });
    expect(connectedServiceAuth?.env.CLAUDE_CODE_SETUP_TOKEN).toBeUndefined();
    expect(connectedServiceAuth?.env.CLAUDE_CONFIG_DIR).toBeTypeOf('string');
    const credential = await readClaudeCodeNativeCredential(connectedServiceAuth!.env.CLAUDE_CONFIG_DIR!);
    expect(credential).toMatchObject({
      claudeAiOauth: {
        accessToken: 'near-expiry-fresh-access',
        scopes: expect.arrayContaining(['user:inference', 'user:profile', 'user:sessions:claude_code']),
      },
    });
    expect(credential?.claudeAiOauth).not.toHaveProperty('refreshToken');
  });

  it('forces spawn preflight refresh for future-dated Claude OAuth credentials', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const processEnv = await createIsolatedClaudeSourceEnv();
    const now = 1_000_000;

    const futureExpiresAt = now + 10 * 60_000;
    const futureRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: futureExpiresAt,
      oauth: {
        accessToken: 'future-access',
        refreshToken: 'future-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const refreshedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'forced-fresh-access',
        refreshToken: 'forced-fresh-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: futureRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => ({
      status: 'refreshed' as const,
      credential: refreshedRecord,
      diagnostic: {
        serviceId: 'claude-subscription' as const,
        profileId: 'work',
        reason: 'spawn_preflight' as const,
        status: 'refreshed' as const,
        expiresAt: refreshedRecord.expiresAt,
        expiryAgeMs: now - (refreshedRecord.expiresAt ?? now),
        refreshWindowMs: 60_000,
      },
    }));

    const api = {
      getConnectedServiceCredentialSealed: async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: futureExpiresAt },
      }),
    } as unknown as ApiClient;

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': { source: 'connected', profileId: 'work' },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      processEnv,
      credentialRefreshService: {
        refreshConnectedServiceCredentialForSpawnPreflight,
      },
    });

    // Claude spawn preflight is expiry_window (NOT force): a near-expiry credential still
    // refreshes (the service applies its window), but a fresh one must never be force-rotated —
    // per-spawn forced rotation burned single-use refresh tokens and made lease contention right
    // after a daemon restart fail resumes entirely (live incident 2026-07-08 19:39).
    expect(refreshConnectedServiceCredentialForSpawnPreflight).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'work',
    });
    const credential = await readClaudeCodeNativeCredential(connectedServiceAuth!.env.CLAUDE_CONFIG_DIR!);
    expect(credential).toMatchObject({
      claudeAiOauth: {
        accessToken: 'forced-fresh-access',
      },
    });
    expect(credential?.claudeAiOauth).not.toHaveProperty('refreshToken');
  });

  it('proceeds with a still-valid credential when spawn preflight refresh loses the lease', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const processEnv = await createIsolatedClaudeSourceEnv();
    const now = 1_000_000;

    // 8 hours from expiry — no refresh is required for this spawn to be safe.
    const freshRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 8 * 3_600_000,
      oauth: {
        accessToken: 'still-valid-access',
        refreshToken: 'still-valid-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: freshRecord,
      randomBytes: (length) => randomBytes(length),
    });
    // Another refresher (previous daemon / scheduled loop) holds the lease — a TRANSIENT state
    // that must not fail the spawn while the current credential is still hours from expiry
    // (live incident 2026-07-08 19:39: "Failed to resume session" on lease contention).
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => ({
      status: 'lease_not_acquired' as const,
      credential: null,
      diagnostic: {
        serviceId: 'claude-subscription' as const,
        profileId: 'work',
        reason: 'spawn_preflight' as const,
        status: 'lease_not_acquired' as const,
        expiresAt: freshRecord.expiresAt,
        expiryAgeMs: now - (freshRecord.expiresAt ?? now),
        refreshWindowMs: 600_000,
      },
    }));
    const api = {
      getConnectedServiceCredentialSealed: async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: freshRecord.expiresAt },
      }),
    } as unknown as ApiClient;

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': { source: 'connected', profileId: 'work' },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      processEnv,
      credentialRefreshService: {
        refreshConnectedServiceCredentialForSpawnPreflight,
      },
    });

    const credential = await readClaudeCodeNativeCredential(connectedServiceAuth!.env.CLAUDE_CONFIG_DIR!);
    expect(credential).toMatchObject({
      claudeAiOauth: {
        accessToken: 'still-valid-access',
      },
    });
  });

  it('still fails spawn when preflight refresh loses the lease on an expired credential', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const processEnv = await createIsolatedClaudeSourceEnv();
    const now = 1_000_000;

    const expiredRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now - 60_000,
      oauth: {
        accessToken: 'expired-access',
        refreshToken: 'expired-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: expiredRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => ({
      status: 'lease_not_acquired' as const,
      credential: null,
      diagnostic: {
        serviceId: 'claude-subscription' as const,
        profileId: 'work',
        reason: 'spawn_preflight' as const,
        status: 'lease_not_acquired' as const,
        expiresAt: expiredRecord.expiresAt,
        expiryAgeMs: now - (expiredRecord.expiresAt ?? now),
        refreshWindowMs: 600_000,
      },
    }));
    const api = {
      getConnectedServiceCredentialSealed: async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: expiredRecord.expiresAt },
      }),
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': { source: 'connected', profileId: 'work' },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      processEnv,
      credentialRefreshService: {
        refreshConnectedServiceCredentialForSpawnPreflight,
      },
    })).rejects.toMatchObject({ kind: 'transient_refresh_failed' });
  });

  it('blocks known reconnect-required credentials before spawn preflight expiry shortcuts', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const now = 1_000_000;

    const futureRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'stale-but-not-expiring-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: futureRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => ({
      status: 'refreshed' as const,
      credential: futureRecord,
      diagnostic: {
        serviceId: 'claude-subscription' as const,
        profileId: 'work',
        reason: 'spawn_preflight' as const,
        status: 'refreshed' as const,
        expiresAt: futureRecord.expiresAt,
        expiryAgeMs: now - (futureRecord.expiresAt ?? now),
        refreshWindowMs: 60_000,
      },
    }));
    const api = {
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'claude-subscription' as const,
        profiles: [{ profileId: 'work', status: 'needs_reauth' as const }],
      })),
      getConnectedServiceCredentialSealed: async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: futureRecord.expiresAt },
      }),
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': { source: 'connected', profileId: 'work' },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      credentialRefreshService: {
        refreshConnectedServiceCredentialForSpawnPreflight,
      },
    })).rejects.toMatchObject({
      name: 'ConnectedServiceSpawnCredentialRefreshError',
      kind: 'reconnect_required',
      serviceId: 'claude-subscription',
      profileId: 'work',
      diagnostic: {
        status: 'refresh_failed',
        category: 'invalid_grant',
      },
    });

    expect(refreshConnectedServiceCredentialForSpawnPreflight).not.toHaveBeenCalled();
  });

  it('refuses a subscription login on a machine that does not manage it, before reading any credential', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const management = new ConnectedServiceManagementAuthority({
      machineId: () => 'mac',
      readSettings: () => ({ connectedServicesManagementV1: { v: 1, managingMachineId: 'vm', poolsPaused: false } }),
    });
    management.confirmSettingsRead(management.beginConnection());
    const api = {
      listConnectedServiceProfiles: vi.fn(),
      getConnectedServiceCredentialSealed: vi.fn(),
      getConnectedServiceCredentialPlain: vi.fn(),
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      management,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials: { token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) } },
      api,
      nowMs: () => 1_000_000,
    })).rejects.toMatchObject({
      name: 'ConnectedServiceManagementDeniedError',
      serviceId: 'openai-codex',
      reason: 'not_managing_machine',
      managingMachineId: 'vm',
    });
    expect(api.listConnectedServiceProfiles).not.toHaveBeenCalled();
    expect(api.getConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    expect(api.getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
    await expect(readdir(baseDir)).resolves.toEqual([]);
  });

  it('refuses a subscription login when the relay cannot compare-and-set its credential', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('test fixture expected legacy encryption');
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'access', refreshToken: 'refresh', idToken: null, scope: null, tokenType: null,
        providerAccountId: 'acct', providerEmail: null, raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    // An old relay: no credential revision, so a client's rotation could never be read back safely.
    const api = {
      getConnectedServiceCredentialSealed: async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: record.expiresAt },
      }),
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
    })).rejects.toMatchObject({
      name: 'ConnectedServiceManagementDeniedError',
      serviceId: 'openai-codex',
      reason: 'relay_without_revisions',
    });
    await expect(readdir(baseDir)).resolves.toEqual([]);
  });

  it('materializes the login a rotation finished while the launch waited for its hold', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('test fixture expected legacy encryption');
    const secret = credentials.encryption.secret;
    const login = (accessToken: string, refreshToken: string) => buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000, // far from expiry: nothing about the record itself asks for a refresh
      oauth: {
        accessToken, refreshToken, idToken: null, scope: null, tokenType: null,
        providerAccountId: 'acct', providerEmail: null, raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    // The launch first reads refresh-1; the daemon's rotation to refresh-2 is in flight, and the
    // hold waits for it, so refresh-1 is already spent by the time anything is written.
    const api = {
      getConnectedServiceCredentialSealed: async () => ({
        sealed: {
          format: 'account_scoped_v1',
          ciphertext: sealAccountScopedBlobCiphertext({
            kind: 'connected_service_credential',
            material: { type: 'legacy', secret },
            payload: login('access-1', 'refresh-1'),
            randomBytes: (length) => randomBytes(length),
          }),
        },
        credentialRevision: 'csr_0000000000000000000001',
        revisionSemantics: 'revisioned' as const,
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 3_600_000 },
      }),
    } as unknown as ApiClient;
    const holdNativeCredentialLaunch = vi.fn(async () => () => {});
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => ({
      status: 'not_needed' as const,
      credential: login('access-2', 'refresh-2'),
      credentialRevision: 'csr_0000000000000000000002',
      heldByNativeClient: true as const,
      diagnostic: {
        serviceId: 'openai-codex' as const,
        profileId: 'work',
        reason: 'spawn_preflight' as const,
        status: 'not_needed' as const,
        expiresAt: now + 3_600_000,
        refreshWindowMs: 60_000,
      },
    }));

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      credentialRefreshService: { holdNativeCredentialLaunch, refreshConnectedServiceCredentialForSpawnPreflight },
    });

    expect(holdNativeCredentialLaunch).toHaveBeenCalledTimes(1);
    expect(refreshConnectedServiceCredentialForSpawnPreflight).toHaveBeenCalled();
    const auth = JSON.stringify(JSON.parse(await readFile(join(connectedServiceAuth!.env.CODEX_HOME, 'auth.json'), 'utf8')));
    expect(auth).toContain('refresh-2');
    expect(auth).not.toContain('refresh-1');
    connectedServiceAuth!.releaseNativeCredentialLaunchHolds();
  });

  it('reads the machines again for each launch: one that joined on an older CLI since the connection blocks it', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const outdatedMachinesByRead: string[][] = [[], ['old-mac']];
    const management = new ConnectedServiceManagementAuthority({
      machineId: () => 'vm',
      readSettings: () => ({ connectedServicesManagementV1: { v: 1, managingMachineId: 'vm', poolsPaused: false } }),
      readSettingsFromRelay: async () => ({ outdatedMachines: outdatedMachinesByRead.shift() ?? [], thisMachineInUse: true }),
    });
    management.beginConnection();
    await vi.waitFor(() => expect(management.decide('openai-codex', 'launch')).toEqual({ allowed: true }));
    const api = {
      listConnectedServiceProfiles: vi.fn(),
      getConnectedServiceCredentialSealed: vi.fn(),
      getConnectedServiceCredentialPlain: vi.fn(),
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      management,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials: { token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) } },
      api,
      nowMs: () => 1_000_000,
    })).rejects.toMatchObject({
      name: 'ConnectedServiceManagementDeniedError',
      reason: 'outdated_machines',
      message: expect.stringContaining('old-mac'),
    });
    expect(api.getConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    expect(api.getConnectedServiceCredentialPlain).not.toHaveBeenCalled();
  });

  it('refuses to launch with a Claude credential that is not a fresh PiggerCode authorization', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const now = 1_000_000;
    // A setup-token never reaches the expiry-based preflight refresh, so the launch itself must refuse it.
    const setupToken = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'token',
      token: { token: 'setup-token', providerAccountId: null, providerEmail: null },
    });
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('test fixture expected legacy encryption');
    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: setupToken,
      randomBytes: (length) => randomBytes(length),
    });
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn();
    const api = {
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'claude-subscription' as const,
        profiles: [{ profileId: 'work', status: 'connected' as const }],
      })),
      getConnectedServiceCredentialSealed: async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: { kind: 'token', providerEmail: null, providerAccountId: null, expiresAt: null },
      }),
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': { source: 'connected', profileId: 'work' },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      credentialRefreshService: { refreshConnectedServiceCredentialForSpawnPreflight },
    })).rejects.toMatchObject({
      name: 'ConnectedServiceSpawnCredentialRefreshError',
      kind: 'reconnect_required',
      serviceId: 'claude-subscription',
      profileId: 'work',
      diagnostic: { status: 'refresh_failed', category: 'credential_origin_unverified' },
    });
    expect(refreshConnectedServiceCredentialForSpawnPreflight).not.toHaveBeenCalled();
    await expect(readdir(baseDir)).resolves.toEqual([]);
  });

  it('fails closed before spawning Claude when OAuth materialization cannot write native credentials', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const now = 1_000_000;

    const missingScopeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: null,
        scope: 'user:inference',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: missingScopeRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: missingScopeRecord.expiresAt },
      }),
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': { source: 'connected', profileId: 'work' },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
    })).rejects.toMatchObject({
      name: 'ConnectedServiceSpawnMaterializationError',
      agentId: 'claude',
      diagnostics: [
        expect.objectContaining({
          code: 'claude_subscription_missing_claude_code_scope',
          severity: 'blocking',
          serviceId: 'claude-subscription',
        }),
      ],
    });
  });

  it('fails closed when credential health marks the active group profile reconnect-required', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const now = 1_000_000;

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'primary-stale-access',
        refreshToken: 'primary-refresh',
        idToken: 'primary-id',
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'primary-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: 'backup-id',
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'backup-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const legacyEncryption = credentials.encryption;
    const seal = (payload: typeof primaryRecord | typeof backupRecord) => sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: legacyEncryption.secret },
      payload,
      randomBytes: (length) => randomBytes(length),
    });
    const ciphertextByProfileId = new Map([
      ['primary', seal(primaryRecord)],
      ['backup', seal(backupRecord)],
    ]);

    const getConnectedServiceCredentialSealed = vi.fn(async (params: { serviceId: string; profileId: string }) => {
      const ciphertext = ciphertextByProfileId.get(params.profileId);
      if (params.serviceId !== 'openai-codex' || !ciphertext) return null;
      return {
        sealed: { format: 'account_scoped_v1', ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: {
          kind: 'oauth',
          providerEmail: null,
          providerAccountId: `${params.profileId}-acct`,
          expiresAt: now + 3_600_000,
        },
      };
    });
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => ({
      status: 'not_needed' as const,
      credential: null,
      diagnostic: {
        serviceId: 'openai-codex' as const,
        profileId: 'backup',
        reason: 'spawn_preflight' as const,
        status: 'not_needed' as const,
        expiresAt: backupRecord.expiresAt,
        expiryAgeMs: now - (backupRecord.expiresAt ?? now),
        refreshWindowMs: 60_000,
      },
    }));
    const api = {
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex' as const,
        profiles: [
          { profileId: 'primary', status: 'needs_reauth' as const },
          { profileId: 'backup', status: 'connected' as const },
        ],
      })),
      getConnectedServiceAuthGroup: vi.fn(async () => ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'main',
        displayName: null,
        activeProfileId: 'primary',
        generation: 7,
        policy: {
          v: 1,
          strategy: 'priority',
          autoSwitch: true,
          switchOn: {
            usageLimit: true,
            authExpired: true,
            accountChanged: true,
            refreshFailure: true,
          },
        },
        state: { v: 1 },
        members: [
          {
            v: 1,
            serviceId: 'openai-codex',
            groupId: 'main',
            profileId: 'primary',
            enabled: true,
            priority: 1,
            state: { v: 1 },
            createdAt: 1,
            updatedAt: 1,
          },
          {
            v: 1,
            serviceId: 'openai-codex',
            groupId: 'main',
            profileId: 'backup',
            enabled: true,
            priority: 2,
            state: { v: 1 },
            createdAt: 2,
            updatedAt: 2,
          },
        ],
        createdAt: 1,
        updatedAt: 1,
      })),
      getConnectedServiceCredentialSealed,
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      sessionId: 'session-1',
      authGroupSwitchCoordinator: {
        switchBeforeTurn: vi.fn(async () => ({ status: 'not_needed' })),
      },
      credentialRefreshService: {
        refreshConnectedServiceCredentialForSpawnPreflight,
      },
    })).rejects.toMatchObject({
      name: 'ConnectedServiceSpawnCredentialRefreshError',
      kind: 'reconnect_required',
      serviceId: 'openai-codex',
      profileId: 'primary',
    } satisfies Partial<ConnectedServiceSpawnCredentialRefreshError>);

    expect(getConnectedServiceCredentialSealed).not.toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'backup',
    });
    expect(refreshConnectedServiceCredentialForSpawnPreflight).not.toHaveBeenCalled();
  });

  it('returns a typed reconnect-required preflight error when central refresh cannot recover an expired credential', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const now = 1_000_000;

    const expiredExpiresAt = now - 1_000;
    const expiredRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: expiredExpiresAt,
      oauth: {
        accessToken: 'expired-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: expiredRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => ({
      status: 'refresh_failed' as const,
      credential: null,
      diagnostic: {
        serviceId: 'claude-subscription' as const,
        profileId: 'work',
        reason: 'spawn_preflight' as const,
        status: 'refresh_failed' as const,
        category: 'invalid_grant' as const,
        expiresAt: expiredExpiresAt,
        expiryAgeMs: now - expiredExpiresAt,
        refreshWindowMs: 60_000,
      },
    }));

    const api = {
      getConnectedServiceCredentialSealed: async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: expiredExpiresAt },
      }),
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': { source: 'connected', profileId: 'work' },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      credentialRefreshService: {
        refreshConnectedServiceCredentialForSpawnPreflight,
      },
    })).rejects.toMatchObject({
      name: 'ConnectedServiceSpawnCredentialRefreshError',
      kind: 'reconnect_required',
      serviceId: 'claude-subscription',
      profileId: 'work',
    });
  });

  it('uses the canonical coordinator result after the active profile permanently fails spawn preflight refresh', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const now = 1_000_000;

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: now - 1_000,
      oauth: {
        accessToken: 'primary-expired-access',
        refreshToken: 'primary-refresh',
        idToken: 'primary-id',
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'primary-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: 'backup-id',
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'backup-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const legacyEncryption = credentials.encryption;

    const seal = (payload: typeof primaryRecord | typeof backupRecord) => sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: legacyEncryption.secret },
      payload,
      randomBytes: (length) => randomBytes(length),
    });
    const ciphertextByProfileId = new Map([
      ['primary', seal(primaryRecord)],
      ['backup', seal(backupRecord)],
    ]);

    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => ({
      status: 'refresh_failed' as const,
      credential: null,
      diagnostic: {
        serviceId: 'openai-codex' as const,
        profileId: 'primary',
        reason: 'spawn_preflight' as const,
        status: 'refresh_failed' as const,
        category: 'provider_401' as const,
        expiresAt: now - 1_000,
        expiryAgeMs: 1_000,
        refreshWindowMs: 60_000,
      },
    }));
    const getConnectedServiceCredentialSealed = vi.fn(async (params: { serviceId: string; profileId: string }) => {
      const ciphertext = ciphertextByProfileId.get(params.profileId);
      if (params.serviceId !== 'openai-codex' || !ciphertext) return null;
      return {
        sealed: { format: 'account_scoped_v1', ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: {
          kind: 'oauth',
          providerEmail: null,
          providerAccountId: `${params.profileId}-acct`,
          expiresAt: params.profileId === 'primary' ? now - 1_000 : null,
        },
      };
    });

    let activeProfileId = 'primary';
    let generation = 7;
    const getConnectedServiceAuthGroup = async (): Promise<ConnectedServiceAuthGroupV1> => ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'main',
        displayName: null,
        activeProfileId,
        generation,
        runtimeStateRevision: 0,
        policy: ConnectedServiceAuthGroupPolicyV1Schema.parse({
          v: 1,
          strategy: 'priority',
          autoSwitch: true,
          switchOn: {
            usageLimit: true,
            authExpired: true,
            accountChanged: true,
            refreshFailure: true,
          },
        }),
        state: { v: 1 },
        members: [
          {
            v: 1,
            serviceId: 'openai-codex',
            groupId: 'main',
            profileId: 'primary',
            enabled: true,
            priority: 1,
            state: { v: 1 },
            createdAt: 1,
            updatedAt: 1,
          },
          {
            v: 1,
            serviceId: 'openai-codex',
            groupId: 'main',
            profileId: 'backup',
            enabled: true,
            priority: 2,
            state: { v: 1 },
            createdAt: 2,
            updatedAt: 2,
          },
        ],
        createdAt: 1,
        updatedAt: 1,
      });
    const updateConnectedServiceAuthGroupActiveProfile = vi.fn(async (input: { activeProfileId: string; expectedGeneration: number }) => {
      expect(input.expectedGeneration).toBe(generation);
      activeProfileId = input.activeProfileId;
      generation += 1;
      return await getConnectedServiceAuthGroup();
    });
    const api = {
      getConnectedServiceAuthGroup,
      updateConnectedServiceAuthGroupActiveProfile,
      getConnectedServiceCredentialSealed,
    } as unknown as ApiClient;
    const coordinator = createDaemonConnectedServiceAuthGroupSwitchCoordinator({
      api: api as Parameters<typeof createDaemonConnectedServiceAuthGroupSwitchCoordinator>[0]['api'],
      runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
      quotaFreshnessMs: 60_000,
      nowMs: () => now,
      resolveCurrentCredentialRevision: async () => 'csr_testcredentialrevision',
      restartSession: async () => {},
    });

    const resolution = resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      sessionId: 'session-1',
      authGroupSwitchCoordinator: coordinator,
      credentialRefreshService: {
        refreshConnectedServiceCredentialForSpawnPreflight,
      },
    });
    await expectSharedPoolHomeRefused(resolution);

    expect(refreshConnectedServiceCredentialForSpawnPreflight).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'primary',
    });
    expect(getConnectedServiceCredentialSealed).toHaveBeenCalledWith(expect.objectContaining({
      profileId: 'backup',
    }));
    expect(await getConnectedServiceAuthGroup()).toMatchObject({ activeProfileId: 'backup', generation: 8 });
    expect(updateConnectedServiceAuthGroupActiveProfile).toHaveBeenCalledWith(expect.objectContaining({
      activeProfileId: 'backup', expectedGeneration: 7, switchReason: 'refresh_failed',
    }));
  });

  it('surfaces reconnect-required when active credential refresh fails instead of consulting group fallback', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const now = 1_000_000;

    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'leeroy',
      kind: 'oauth',
      expiresAt: now - 1_000,
      oauth: {
        accessToken: 'expired-access',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'leeroy-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: activeRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => ({
      status: 'refresh_failed' as const,
      credential: null,
      diagnostic: {
        serviceId: 'claude-subscription' as const,
        profileId: 'leeroy',
        reason: 'spawn_preflight' as const,
        status: 'refresh_failed' as const,
        category: 'invalid_grant' as const,
        expiresAt: now - 1_000,
        expiryAgeMs: 1_000,
        refreshWindowMs: 60_000,
      },
    }));
    const api = {
      getConnectedServiceAuthGroup: async () => ({
        v: 1,
        serviceId: 'claude-subscription',
        groupId: 'claude',
        displayName: null,
        activeProfileId: 'leeroy',
        generation: 3,
        policy: {
          v: 1,
          strategy: 'priority',
          autoSwitch: true,
          switchOn: {
            usageLimit: true,
            authExpired: false,
            accountChanged: true,
            refreshFailure: false,
          },
        },
        state: { v: 1 },
        members: [{
          v: 1,
          serviceId: 'claude-subscription',
          groupId: 'claude',
          profileId: 'leeroy',
          enabled: true,
          priority: 100,
          state: { v: 1 },
          createdAt: 1,
          updatedAt: 1,
        }],
        createdAt: 1,
        updatedAt: 1,
      }),
      getConnectedServiceCredentialSealed: async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'leeroy-acct', expiresAt: now - 1_000 },
      }),
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': {
            source: 'connected',
            selection: 'group',
            groupId: 'claude',
            profileId: 'leeroy',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      sessionId: 'session-1',
      authGroupSwitchCoordinator: {
        switchBeforeTurn: vi.fn(),
      },
      credentialRefreshService: {
        refreshConnectedServiceCredentialForSpawnPreflight,
      },
    })).rejects.toMatchObject({
      name: 'ConnectedServiceSpawnCredentialRefreshError',
      kind: 'reconnect_required',
      serviceId: 'claude-subscription',
      profileId: 'leeroy',
    });
  });

  it('does not observe newer group active profile after spawn refresh failure without runtime-auth recovery', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const now = 1_000_000;

    const limitedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'limited',
      kind: 'oauth',
      expiresAt: now - 1_000,
      oauth: {
        accessToken: 'limited-expired-access',
        refreshToken: 'limited-refresh',
        idToken: 'limited-id',
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'limited-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const exhaustedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'already-exhausted',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'exhausted-access',
        refreshToken: 'exhausted-refresh',
        idToken: 'exhausted-id',
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'exhausted-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const eligibleRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'eligible',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'eligible-access',
        refreshToken: 'eligible-refresh',
        idToken: 'eligible-id',
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'eligible-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const legacyEncryption = credentials.encryption;
    const seal = (payload: typeof limitedRecord) => sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: legacyEncryption.secret },
      payload,
      randomBytes: (length) => randomBytes(length),
    });
    const recordsByProfileId = new Map([
      ['limited', limitedRecord],
      ['already-exhausted', exhaustedRecord],
      ['eligible', eligibleRecord],
    ]);
    const ciphertextByProfileId = new Map([
      ['limited', seal(limitedRecord)],
      ['already-exhausted', seal(exhaustedRecord)],
      ['eligible', seal(eligibleRecord)],
    ]);

    let activeProfileId = 'limited';
    let generation = 7;
    const groupPolicy = {
      v: 1 as const,
      strategy: 'priority' as const,
      autoSwitch: true,
      switchOn: {
        usageLimit: true,
        authExpired: true,
        accountChanged: true,
        refreshFailure: true,
      },
    };
    const groupMembers = () => [
      {
        v: 1 as const,
        serviceId: 'openai-codex' as const,
        groupId: 'codex-divergence',
        profileId: 'limited',
        enabled: true,
        priority: 1,
        state: { v: 1 as const },
        createdAt: 1,
        updatedAt: 1,
      },
      {
        v: 1 as const,
        serviceId: 'openai-codex' as const,
        groupId: 'codex-divergence',
        profileId: 'already-exhausted',
        enabled: true,
        priority: 2,
        state: { v: 1 as const, quotaExhaustedUntilMs: now + 60_000 },
        createdAt: 2,
        updatedAt: 2,
      },
      {
        v: 1 as const,
        serviceId: 'openai-codex' as const,
        groupId: 'codex-divergence',
        profileId: 'eligible',
        enabled: true,
        priority: 3,
        state: { v: 1 as const },
        createdAt: 3,
        updatedAt: 3,
      },
    ];
    const getConnectedServiceAuthGroup = vi.fn(async () => ({
      v: 1 as const,
      serviceId: 'openai-codex' as const,
      groupId: 'codex-divergence',
      displayName: null,
      activeProfileId,
      generation,
      policy: groupPolicy,
      state: { v: 1 as const },
      members: groupMembers(),
      createdAt: 1,
      updatedAt: 1,
    }));
    const getConnectedServiceCredentialSealed = vi.fn(async (params: { serviceId: string; profileId: string }) => {
      const ciphertext = ciphertextByProfileId.get(params.profileId);
      const record = recordsByProfileId.get(params.profileId);
      if (params.serviceId !== 'openai-codex' || !ciphertext || !record) return null;
      return {
        sealed: { format: 'account_scoped_v1' as const, ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: {
          kind: 'oauth' as const,
          providerEmail: null,
          providerAccountId: `${params.profileId}-acct`,
          expiresAt: record.expiresAt,
        },
      };
    });
    const switchBeforeTurn = vi.fn(async () => ({ status: 'session_not_found' as const }));
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async (
      params: { serviceId: 'openai-codex'; profileId: string },
    ) => {
      const record = recordsByProfileId.get(params.profileId) ?? null;
      if (params.profileId === 'limited') {
        return {
          status: 'refresh_failed' as const,
          credential: null,
          diagnostic: {
            serviceId: 'openai-codex' as const,
            profileId: 'limited',
            reason: 'spawn_preflight' as const,
            status: 'refresh_failed' as const,
            category: 'provider_401' as const,
            expiresAt: limitedRecord.expiresAt,
            expiryAgeMs: now - (limitedRecord.expiresAt ?? now),
            refreshWindowMs: 60_000,
          },
        };
      }
      return {
        status: 'not_needed' as const,
        credential: null,
        diagnostic: {
          serviceId: 'openai-codex' as const,
          profileId: params.profileId,
          reason: 'spawn_preflight' as const,
          status: 'not_needed' as const,
          expiresAt: record?.expiresAt ?? null,
          expiryAgeMs: typeof record?.expiresAt === 'number' ? now - record.expiresAt : null,
          refreshWindowMs: 60_000,
        },
      };
    });
    const api = {
      getConnectedServiceAuthGroup,
      getConnectedServiceCredentialSealed,
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'codex-divergence',
            profileId: 'limited',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
      quotaFreshnessMs: 60_000,
      nowMs: () => now,
      sessionId: 'session-1',
      authGroupSwitchCoordinator: {
        switchBeforeTurn,
      },
      credentialRefreshService: {
        refreshConnectedServiceCredentialForSpawnPreflight,
      },
    })).rejects.toMatchObject({
      name: 'ConnectedServiceSpawnCredentialRefreshError',
      kind: 'reconnect_required',
      serviceId: 'openai-codex',
      profileId: 'limited',
    } satisfies Partial<ConnectedServiceSpawnCredentialRefreshError>);

    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(getConnectedServiceAuthGroup).toHaveBeenCalledTimes(1);
    expect(getConnectedServiceCredentialSealed).not.toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'eligible',
    });
    expect(refreshConnectedServiceCredentialForSpawnPreflight).not.toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'eligible',
    });
  });

  it('routes spawn preflight refresh failure through the real group switch coordinator', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const processEnv = await createIsolatedClaudeSourceEnv();
    const now = 1_000_000;

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: now - 1_000,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'primary-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'backup-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const legacyEncryption = credentials.encryption;
    const seal = (payload: typeof primaryRecord | typeof backupRecord) => sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: legacyEncryption.secret },
      payload,
      randomBytes: (length) => randomBytes(length),
    });
    const ciphertextByProfileId = new Map([
      ['primary', seal(primaryRecord)],
      ['backup', seal(backupRecord)],
    ]);

    let activeProfileId = 'primary';
    let generation = 7;
    const groupMembers = () => [
      {
        v: 1 as const,
        serviceId: 'claude-subscription' as const,
        groupId: 'main',
        profileId: 'primary',
        enabled: true,
        priority: 1,
        state: { v: 1 as const },
        createdAt: 1,
        updatedAt: 1,
      },
      {
        v: 1 as const,
        serviceId: 'claude-subscription' as const,
        groupId: 'main',
        profileId: 'backup',
        enabled: true,
        priority: 2,
        state: { v: 1 as const },
        createdAt: 2,
        updatedAt: 2,
      },
    ];
    const groupPolicy = {
      v: 1 as const,
      strategy: 'priority' as const,
      autoSwitch: true,
    };
    const getConnectedServiceAuthGroup = vi.fn(async () => ({
      v: 1 as const,
      serviceId: 'claude-subscription' as const,
      groupId: 'main',
      displayName: null,
      activeProfileId,
      generation,
      policy: groupPolicy,
      state: { v: 1 as const },
      members: groupMembers(),
      createdAt: 1,
      updatedAt: 1,
    }));
    const updateConnectedServiceAuthGroupRuntimeState = vi.fn(async () => await getConnectedServiceAuthGroup());
    const updateConnectedServiceAuthGroupActiveProfile = vi.fn(async (params: { activeProfileId: string }) => {
      activeProfileId = params.activeProfileId;
      generation += 1;
      return await getConnectedServiceAuthGroup();
    });
    const getConnectedServiceCredentialSealed = vi.fn(async (params: { serviceId: string; profileId: string }) => {
      const ciphertext = ciphertextByProfileId.get(params.profileId);
      if (params.serviceId !== 'claude-subscription' || !ciphertext) return null;
      return {
        sealed: { format: 'account_scoped_v1' as const, ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: {
          kind: 'oauth' as const,
          providerEmail: null,
          providerAccountId: `${params.profileId}-acct`,
          expiresAt: params.profileId === 'primary' ? now - 1_000 : null,
        },
      };
    });
    const api = {
      getConnectedServiceAuthGroup,
      updateConnectedServiceAuthGroupActiveProfile,
      updateConnectedServiceAuthGroupRuntimeState,
      getConnectedServiceCredentialSealed,
    } as unknown as ApiClient;
    const coordinator = createDaemonConnectedServiceAuthGroupSwitchCoordinator({
      api: api as Parameters<typeof createDaemonConnectedServiceAuthGroupSwitchCoordinator>[0]['api'],
      runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
      quotaFreshnessMs: 60_000,
      nowMs: () => now,
      resolveCurrentCredentialRevision: async () => 'csr_testcredentialrevision',
      restartSession: async () => {},
    });
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => ({
      status: 'refresh_failed' as const,
      credential: null,
      diagnostic: {
        serviceId: 'claude-subscription' as const,
        profileId: 'primary',
        reason: 'spawn_preflight' as const,
        status: 'refresh_failed' as const,
        category: 'invalid_grant' as const,
        expiresAt: now - 1_000,
        expiryAgeMs: 1_000,
        refreshWindowMs: 60_000,
      },
    }));

    await expect(resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': {
            source: 'connected',
            selection: 'group',
            groupId: 'main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      processEnv,
      sessionId: 'session-1',
      authGroupSwitchCoordinator: coordinator,
      credentialRefreshService: {
        refreshConnectedServiceCredentialForSpawnPreflight,
      },
    })).resolves.not.toBeNull();

    expect(updateConnectedServiceAuthGroupActiveProfile).toHaveBeenCalledWith(expect.objectContaining({
      activeProfileId: 'backup',
    }));
  });

  it('continues the committed group fallback from spawn preflight refresh failure into materialization', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const processEnv = await createIsolatedClaudeSourceEnv();
    const now = 1_000_000;

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: now - 1_000,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'primary-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const narrowRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'narrow',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'narrow-access',
        refreshToken: 'narrow-refresh',
        idToken: null,
        scope: 'user:inference',
        tokenType: 'Bearer',
        providerAccountId: 'narrow-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const healthyRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'healthy',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'healthy-access',
        refreshToken: 'healthy-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'healthy-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const legacyEncryption = credentials.encryption;
    const seal = (payload: typeof primaryRecord | typeof narrowRecord | typeof healthyRecord) => sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: legacyEncryption.secret },
      payload,
      randomBytes: (length) => randomBytes(length),
    });
    const ciphertextByProfileId = new Map([
      ['primary', seal(primaryRecord)],
      ['narrow', seal(narrowRecord)],
      ['healthy', seal(healthyRecord)],
    ]);

    let activeProfileId = 'primary';
    let generation = 7;
    const credentialHealthByProfileId = new Map<string, 'connected' | 'needs_reauth'>([
      ['primary', 'connected'],
      ['narrow', 'connected'],
      ['healthy', 'connected'],
    ]);
    const memberStatesByProfileId = new Map<string, unknown>([
      ['primary', { v: 1 as const }],
      ['narrow', { v: 1 as const }],
      ['healthy', { v: 1 as const }],
    ]);
    const groupMembers = () => [
      {
        v: 1 as const,
        serviceId: 'claude-subscription' as const,
        groupId: 'main',
        profileId: 'primary',
        enabled: true,
        priority: 1,
        state: memberStatesByProfileId.get('primary') as { v: 1 },
        createdAt: 1,
        updatedAt: 1,
      },
      {
        v: 1 as const,
        serviceId: 'claude-subscription' as const,
        groupId: 'main',
        profileId: 'narrow',
        enabled: true,
        priority: 2,
        state: memberStatesByProfileId.get('narrow') as { v: 1 },
        createdAt: 2,
        updatedAt: 2,
      },
      {
        v: 1 as const,
        serviceId: 'claude-subscription' as const,
        groupId: 'main',
        profileId: 'healthy',
        enabled: true,
        priority: 3,
        state: memberStatesByProfileId.get('healthy') as { v: 1 },
        createdAt: 3,
        updatedAt: 3,
      },
    ];
    const groupPolicy = {
      v: 1 as const,
      strategy: 'priority' as const,
      autoSwitch: true,
      switchOn: {
        usageLimit: true,
        authExpired: true,
        accountChanged: true,
        refreshFailure: true,
      },
    };
    const getConnectedServiceAuthGroup = vi.fn(async () => ({
      v: 1 as const,
      serviceId: 'claude-subscription' as const,
      groupId: 'main',
      displayName: null,
      activeProfileId,
      generation,
      policy: groupPolicy,
      state: { v: 1 as const },
      members: groupMembers(),
      createdAt: 1,
      updatedAt: 1,
    }));
    const updateConnectedServiceAuthGroupRuntimeState = vi.fn(async (params: {
      memberStates: ReadonlyArray<Readonly<{ profileId: string; state: unknown }>>;
    }) => {
      for (const memberState of params.memberStates) {
        memberStatesByProfileId.set(memberState.profileId, memberState.state);
      }
      return await getConnectedServiceAuthGroup();
    });
    const updateConnectedServiceAuthGroupActiveProfile = vi.fn(async (params: { activeProfileId: string }) => {
      activeProfileId = params.activeProfileId;
      generation += 1;
      return await getConnectedServiceAuthGroup();
    });
    const getConnectedServiceCredentialSealed = vi.fn(async (params: { serviceId: string; profileId: string }) => {
      const ciphertext = ciphertextByProfileId.get(params.profileId);
      if (params.serviceId !== 'claude-subscription' || !ciphertext) return null;
      return {
        sealed: { format: 'account_scoped_v1' as const, ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: {
          kind: 'oauth' as const,
          providerEmail: null,
          providerAccountId: `${params.profileId}-acct`,
          expiresAt: params.profileId === 'primary' ? now - 1_000 : null,
        },
      };
    });
    const updateConnectedServiceCredentialHealth = vi.fn(async (params: {
      profileId: string;
      health: { status: 'connected' | 'needs_reauth' };
    }) => {
      credentialHealthByProfileId.set(params.profileId, params.health.status);
    });
    const listConnectedServiceProfiles = vi.fn(async () => ({
      serviceId: 'claude-subscription' as const,
      profiles: [
        { profileId: 'primary', status: credentialHealthByProfileId.get('primary') ?? 'connected' },
        { profileId: 'narrow', status: credentialHealthByProfileId.get('narrow') ?? 'connected' },
        { profileId: 'healthy', status: credentialHealthByProfileId.get('healthy') ?? 'connected' },
      ],
    }));
    const api = {
      getConnectedServiceAuthGroup,
      updateConnectedServiceAuthGroupActiveProfile,
      updateConnectedServiceAuthGroupRuntimeState,
      updateConnectedServiceCredentialHealth,
      listConnectedServiceProfiles,
      getConnectedServiceCredentialSealed,
    } as unknown as ApiClient;
    const coordinator = createDaemonConnectedServiceAuthGroupSwitchCoordinator({
      api: api as Parameters<typeof createDaemonConnectedServiceAuthGroupSwitchCoordinator>[0]['api'],
      runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
      quotaFreshnessMs: 60_000,
      nowMs: () => now,
      resolveCurrentCredentialRevision: async () => 'csr_testcredentialrevision',
      restartSession: async () => {},
    });
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async (params: { profileId: string }) => {
      if (params.profileId === 'primary') {
        credentialHealthByProfileId.set('primary', 'needs_reauth');
      }
      return {
        status: params.profileId === 'primary' ? 'refresh_failed' as const : 'not_needed' as const,
        credential: null,
        diagnostic: {
          serviceId: 'claude-subscription' as const,
          profileId: params.profileId,
          reason: 'spawn_preflight' as const,
          status: params.profileId === 'primary' ? 'refresh_failed' as const : 'not_needed' as const,
          ...(params.profileId === 'primary' ? { category: 'invalid_grant' as const } : {}),
          expiresAt: params.profileId === 'primary' ? now - 1_000 : null,
          expiryAgeMs: params.profileId === 'primary' ? 1_000 : null,
          refreshWindowMs: 60_000,
        },
      };
    });

    await expect(resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': {
            source: 'connected',
            selection: 'group',
            groupId: 'main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      processEnv,
      sessionId: 'session-1',
      authGroupSwitchCoordinator: coordinator,
      credentialRefreshService: {
        refreshConnectedServiceCredentialForSpawnPreflight,
      },
    })).resolves.not.toBeNull();

    expect(updateConnectedServiceAuthGroupActiveProfile).toHaveBeenCalledWith(expect.objectContaining({
      activeProfileId: 'healthy',
    }));
    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledWith(expect.objectContaining({
      serviceId: 'claude-subscription',
      profileId: 'narrow',
    }));
  });

  it('does not continue materialization-failure group fallback through unusable Claude profiles', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const processEnv = await createIsolatedClaudeSourceEnv();
    const now = 1_000_000;

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: null,
        scope: 'user:inference',
        tokenType: 'Bearer',
        providerAccountId: 'primary-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const narrowRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'narrow',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'narrow-access',
        refreshToken: 'narrow-refresh',
        idToken: null,
        scope: 'user:profile',
        tokenType: 'Bearer',
        providerAccountId: 'narrow-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const healthyRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'healthy',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'healthy-access',
        refreshToken: 'healthy-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'healthy-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const legacySecret = credentials.encryption.secret;
    const seal = (payload: typeof primaryRecord | typeof narrowRecord | typeof healthyRecord) => sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: legacySecret },
      payload,
      randomBytes: (length) => randomBytes(length),
    });
    const ciphertextByProfileId = new Map([
      ['primary', seal(primaryRecord)],
      ['narrow', seal(narrowRecord)],
      ['healthy', seal(healthyRecord)],
    ]);

    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = {
      getConnectedServiceAuthGroup: vi.fn(async () => ({
        v: 1 as const,
        serviceId: 'claude-subscription' as const,
        groupId: 'main',
        displayName: null,
        activeProfileId: 'primary',
        generation: 7,
        policy: {
          v: 1 as const,
          strategy: 'priority' as const,
          autoSwitch: true,
          switchOn: {
            usageLimit: true,
            authExpired: true,
            accountChanged: true,
            refreshFailure: true,
          },
        },
        state: { v: 1 as const },
        members: [
          {
            v: 1 as const,
            serviceId: 'claude-subscription' as const,
            groupId: 'main',
            profileId: 'primary',
            enabled: true,
            priority: 1,
            state: { v: 1 as const },
            createdAt: 1,
            updatedAt: 1,
          },
          {
            v: 1 as const,
            serviceId: 'claude-subscription' as const,
            groupId: 'main',
            profileId: 'narrow',
            enabled: true,
            priority: 2,
            state: { v: 1 as const },
            createdAt: 2,
            updatedAt: 2,
          },
          {
            v: 1 as const,
            serviceId: 'claude-subscription' as const,
            groupId: 'main',
            profileId: 'healthy',
            enabled: true,
            priority: 3,
            state: { v: 1 as const },
            createdAt: 3,
            updatedAt: 3,
          },
        ],
        createdAt: 1,
        updatedAt: 1,
      })),
      updateConnectedServiceCredentialHealth,
      getConnectedServiceCredentialSealed: vi.fn(async (params: { serviceId: string; profileId: string }) => {
        const ciphertext = ciphertextByProfileId.get(params.profileId);
        if (params.serviceId !== 'claude-subscription' || !ciphertext) return null;
        return {
          sealed: { format: 'account_scoped_v1' as const, ciphertext },
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          revisionSemantics: 'revisioned' as const,
          metadata: {
            kind: 'oauth' as const,
            providerEmail: null,
            providerAccountId: `${params.profileId}-acct`,
            expiresAt: null,
          },
        };
      }),
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': {
            source: 'connected',
            selection: 'group',
            groupId: 'main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      processEnv,
      sessionId: 'session-1',
      authGroupSwitchCoordinator: {
        switchBeforeTurn: vi.fn(async () => ({ status: 'no_candidate', activeProfileId: null })),
      },
    })).rejects.toMatchObject({
      name: 'ConnectedServiceSpawnMaterializationError',
      agentId: 'claude',
    } satisfies Partial<ConnectedServiceSpawnMaterializationError>);

    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledWith(expect.objectContaining({
      serviceId: 'claude-subscription',
      profileId: 'primary',
      health: expect.objectContaining({
        status: 'needs_reauth',
        providerErrorCode: 'claude_subscription_missing_claude_code_scope',
      }),
    }));
    expect(updateConnectedServiceCredentialHealth).not.toHaveBeenCalledWith(expect.objectContaining({
      serviceId: 'claude-subscription',
      profileId: 'narrow',
    }));
  });

  it('uses the next committed Claude member when the active member has a permanent preflight refresh failure', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const processEnv = await createIsolatedClaudeSourceEnv();
    const now = 1_000_000;

    const activeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'leeroy',
      kind: 'oauth',
      expiresAt: now - 1_000,
      oauth: {
        accessToken: 'leeroy-expired-access',
        refreshToken: 'leeroy-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'leeroy-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const fallbackRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'batiplus',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'batiplus-access',
        refreshToken: 'batiplus-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'batiplus-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const legacyEncryption = credentials.encryption;
    const seal = (payload: typeof activeRecord | typeof fallbackRecord) => sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: legacyEncryption.secret },
      payload,
      randomBytes: (length) => randomBytes(length),
    });
    const ciphertextByProfileId = new Map([
      ['leeroy', seal(activeRecord)],
      ['batiplus', seal(fallbackRecord)],
    ]);

    let activeProfileId = 'leeroy';
    let generation = 3;
    const getConnectedServiceAuthGroup = vi.fn(async () => ({
      v: 1 as const,
      serviceId: 'claude-subscription' as const,
      groupId: 'claude',
      displayName: null,
      activeProfileId,
      generation,
      policy: {
        v: 1 as const,
        strategy: 'priority' as const,
        autoSwitch: true,
        switchOn: {
          usageLimit: true,
          authExpired: true,
          accountChanged: true,
          refreshFailure: false,
        },
      },
      state: { v: 1 as const },
      members: [
        {
          v: 1 as const,
          serviceId: 'claude-subscription' as const,
          groupId: 'claude',
          profileId: 'batiplus',
          enabled: true,
          priority: 100,
          state: { v: 1 as const },
          createdAt: 1,
          updatedAt: 1,
        },
        {
          v: 1 as const,
          serviceId: 'claude-subscription' as const,
          groupId: 'claude',
          profileId: 'leeroy',
          enabled: true,
          priority: 100,
          state: {
            v: 1 as const,
            lastFailureKind: 'refresh_failed',
            lastObservedAtMs: now - 500,
          },
          createdAt: 2,
          updatedAt: 2,
        },
        {
          v: 1 as const,
          serviceId: 'claude-subscription' as const,
          groupId: 'claude',
          profileId: 'leeroy_batiplus',
          enabled: true,
          priority: 100,
          state: { v: 1 as const },
          createdAt: 3,
          updatedAt: 3,
        },
      ],
      createdAt: 1,
      updatedAt: 1,
    }));
    const updateConnectedServiceAuthGroupRuntimeState = vi.fn(async () => await getConnectedServiceAuthGroup());
    const updateConnectedServiceAuthGroupActiveProfile = vi.fn(async (params: { activeProfileId: string }) => {
      activeProfileId = params.activeProfileId;
      generation += 1;
      return await getConnectedServiceAuthGroup();
    });
    const getConnectedServiceCredentialSealed = vi.fn(async (params: { serviceId: string; profileId: string }) => {
      const ciphertext = ciphertextByProfileId.get(params.profileId);
      if (params.serviceId !== 'claude-subscription' || !ciphertext) return null;
      return {
        sealed: { format: 'account_scoped_v1' as const, ciphertext },
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
        revisionSemantics: 'revisioned' as const,
        metadata: {
          kind: 'oauth' as const,
          providerEmail: null,
          providerAccountId: `${params.profileId}-acct`,
          expiresAt: params.profileId === 'leeroy' ? now - 1_000 : null,
        },
      };
    });
    const api = {
      getConnectedServiceAuthGroup,
      updateConnectedServiceAuthGroupActiveProfile,
      updateConnectedServiceAuthGroupRuntimeState,
      getConnectedServiceCredentialSealed,
    } as unknown as ApiClient;
    const coordinator = createDaemonConnectedServiceAuthGroupSwitchCoordinator({
      api: api as Parameters<typeof createDaemonConnectedServiceAuthGroupSwitchCoordinator>[0]['api'],
      runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
      quotaFreshnessMs: 60_000,
      nowMs: () => now,
      resolveCurrentCredentialRevision: async () => 'csr_testcredentialrevision',
      restartSession: async () => {},
    });
    const refreshConnectedServiceCredentialForSpawnPreflight = vi.fn(async () => ({
      status: 'refresh_failed' as const,
      credential: null,
      diagnostic: {
        serviceId: 'claude-subscription' as const,
        profileId: 'leeroy',
        reason: 'spawn_preflight' as const,
        status: 'refresh_failed' as const,
        category: 'invalid_grant' as const,
        expiresAt: now - 1_000,
        expiryAgeMs: 1_000,
        refreshWindowMs: 60_000,
      },
    }));

    await expect(resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': {
            source: 'connected',
            selection: 'group',
            groupId: 'claude',
            profileId: 'leeroy',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      nowMs: () => now,
      processEnv,
      sessionId: 'session-1',
      authGroupSwitchCoordinator: coordinator,
      credentialRefreshService: {
        refreshConnectedServiceCredentialForSpawnPreflight,
      },
    })).resolves.not.toBeNull();

    expect(updateConnectedServiceAuthGroupActiveProfile).toHaveBeenCalledWith(expect.objectContaining({
      activeProfileId: 'batiplus',
    }));
  });

  it("fetches, decrypts, and materializes auth for a spawn, from the launching agent's own services only", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));

    const record = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'access',
        refreshToken: 'refresh',
        idToken: 'id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    } satisfies Credentials;

    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const credentialReads: string[] = [];
    const api = {
      getConnectedServiceCredentialSealed: async (params: { serviceId: string; profileId: string }) => {
        const { serviceId, profileId } = params;
        credentialReads.push(`${serviceId}:${profileId}`);
        if (serviceId !== 'openai-codex' || profileId !== 'work') return null;
        return {
          sealed: { format: 'account_scoped_v1', ciphertext },
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          revisionSemantics: 'revisioned' as const,
          metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: null },
        };
      },
    } as unknown as ApiClient;

    const connectedServiceAuth = await resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': { source: 'connected', profileId: 'work' },
          // Another provider's account, e.g. from a hand-written `--auth-json` or an action request: Codex cannot
          // use it, so it is neither checked, read nor written into this launch (its credential is gone here).
          'claude-subscription': { source: 'connected', profileId: 'removed-elsewhere' },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
    });

    expect(connectedServiceAuth).not.toBeNull();
    expect(credentialReads).toEqual(['openai-codex:work']);
    expect(connectedServiceAuth!.connectedServicesBindings.bindingsByServiceId).toEqual({
      'openai-codex': expect.objectContaining({ source: 'connected', profileId: 'work' }),
    });
    expect(connectedServiceAuth!.env.CODEX_HOME).toBe(
      join(resolveConnectedServiceSelectionHomeDir({
        activeServerDir, serviceId: 'openai-codex', agentId: 'codex', fallbackProfileId: 'work',
        selection: { kind: 'profile', profileId: 'work' },
      }), 'codex-home'),
    );
    const auth = JSON.parse(await readFile(join(connectedServiceAuth!.env.CODEX_HOME, 'auth.json'), 'utf8'));
    expect(auth.access_token).toBe('access');
  });

  it('resolves group bindings through the server active profile, then refuses the shared home of a self-rotating login before writing it', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));

    const record = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: 'backup-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'backup-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) },
    } satisfies Credentials;

    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceAuthGroup: async (params: { serviceId: string; groupId: string }) => {
        expect(params).toEqual({ serviceId: 'openai-codex', groupId: 'main' });
        return {
          serviceId: 'openai-codex',
          groupId: 'main',
          activeProfileId: 'backup',
          generation: 7,
          policy: { v: 1, strategy: 'priority' },
        };
      },
      getConnectedServiceCredentialSealed: async (params: { serviceId: string; profileId: string }) => {
        const { serviceId, profileId } = params;
        if (serviceId !== 'openai-codex' || profileId !== 'backup') return null;
        return {
          sealed: { format: 'account_scoped_v1', ciphertext },
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          revisionSemantics: 'revisioned' as const,
          metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'backup-acct', expiresAt: null },
        };
      },
    } as unknown as ApiClient;

    const resolution = resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'main',
            profileId: 'fallback',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
    });
    await expectSharedPoolHomeRefused(resolution);
    // Nothing reached the pool's shared home.
    await expect(readFile(join(resolveConnectedServiceSelectionHomeDir({
      activeServerDir, serviceId: 'openai-codex', agentId: 'codex', fallbackProfileId: 'backup',
      selection: { kind: 'group', groupId: 'main' },
    }), 'codex-home', 'auth.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects group bindings when the current server group has no active profile instead of using the UI fallback', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) },
    } satisfies Credentials;

    const api = {
      getConnectedServiceAuthGroup: async () => ({
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: null,
        generation: 7,
        policy: { v: 1, strategy: 'priority' },
      }),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as ApiClient;

    await expect(resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'main',
            profileId: 'stale-ui-fallback',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
    })).rejects.toThrow(/active profile/i);

    expect((api as unknown as { getConnectedServiceCredentialSealed: ReturnType<typeof vi.fn> }).getConnectedServiceCredentialSealed).not.toHaveBeenCalled();
  });

  it.each([false, true])('switches exhausted group active profile before materializing spawn auth (superseded before write: %s)', async (supersededBeforeWrite) => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: 'primary-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'primary-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: 'backup-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'backup-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;

    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const primaryCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: primaryRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const backupCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: backupRecord,
      randomBytes: (length) => randomBytes(length),
    });

    let activeProfileId = 'primary';
    let generation = 7;
    const getConnectedServiceAuthGroup = async (): Promise<ConnectedServiceAuthGroupV1> => ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'main',
        displayName: null,
        activeProfileId,
        generation,
        runtimeStateRevision: 0,
        policy: ConnectedServiceAuthGroupPolicyV1Schema.parse({ v: 1, strategy: 'least_limited', autoSwitch: true }),
        state: { v: 1 },
        members: [
          {
            v: 1,
            serviceId: 'openai-codex',
            groupId: 'main',
            profileId: 'primary',
            enabled: true,
            priority: 1,
            state: { v: 1, quotaExhaustedUntilMs: 5_000 },
            createdAt: 1,
            updatedAt: 1,
          },
          {
            v: 1,
            serviceId: 'openai-codex',
            groupId: 'main',
            profileId: 'backup',
            enabled: true,
            priority: 2,
            state: { v: 1 },
            createdAt: 2,
            updatedAt: 2,
          },
        ],
        createdAt: 1,
        updatedAt: 1,
      });
    const updateConnectedServiceAuthGroupActiveProfile = vi.fn(async (input: { activeProfileId: string; expectedGeneration: number }) => {
      expect(input.expectedGeneration).toBe(generation);
      activeProfileId = input.activeProfileId;
      generation += 1;
      return await getConnectedServiceAuthGroup();
    });
    const api = {
      getConnectedServiceAuthGroup,
      updateConnectedServiceAuthGroupActiveProfile,
      getConnectedServiceCredentialSealed: async (params: { serviceId: string; profileId: string }) => {
        const { serviceId, profileId } = params;
        if (serviceId !== 'openai-codex') return null;
        const ciphertextByProfileId = {
          primary: primaryCiphertext,
          backup: backupCiphertext,
        } as const;
        const sealedCiphertext = ciphertextByProfileId[profileId as keyof typeof ciphertextByProfileId];
        if (!sealedCiphertext) return null;
        if (supersededBeforeWrite && profileId === 'backup') {
          // Another client commits a selection while the credential GET is in flight.
          activeProfileId = 'primary';
          generation += 1;
        }
        return {
          sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          revisionSemantics: 'revisioned' as const,
          metadata: { kind: 'oauth', providerEmail: null, providerAccountId: `${profileId}-acct`, expiresAt: null },
        };
      },
    } as unknown as ApiClient;

    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    runtimeQuotaSnapshots.recordSnapshot({
      serviceId: 'openai-codex', groupId: 'main', profileId: 'backup',
      snapshot: {
        v: 1, serviceId: 'openai-codex', profileId: 'backup', fetchedAt: 1_000, staleAfterMs: 60_000,
        planLabel: null, accountLabel: null,
        meters: [{
          meterId: 'monthly', label: 'Monthly', used: null, limit: null, unit: 'unknown',
          utilizationPct: 40, remainingPct: 60, resetsAt: 5_000, status: 'ok', details: {},
        }],
      },
    });
    const coordinator = createDaemonConnectedServiceAuthGroupSwitchCoordinator({
      api: api as Parameters<typeof createDaemonConnectedServiceAuthGroupSwitchCoordinator>[0]['api'],
      runtimeQuotaSnapshots,
      quotaFreshnessMs: 60_000,
      nowMs: () => 1_000,
      resolveCurrentCredentialRevision: async () => 'csr_testcredentialrevision',
      restartSession: async () => {},
    });
    const targetHome = join(resolveConnectedServiceSelectionHomeDir({
      activeServerDir, serviceId: 'openai-codex', agentId: 'codex', fallbackProfileId: 'primary',
      selection: { kind: 'group', groupId: 'main' },
    }), 'codex-home');
    const existingAuth = JSON.stringify({ access_token: 'existing-access' });
    await mkdir(targetHome, { recursive: true });
    await writeFile(join(targetHome, 'auth.json'), existingAuth);
    const resolution = resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      runtimeQuotaSnapshots,
      quotaFreshnessMs: 60_000,
      nowMs: () => 1_000,
      sessionId: 'session-1',
      authGroupSwitchCoordinator: coordinator,
    });

    // The switch happens; the shared home of a self-rotating login is then refused before any write.
    await expectSharedPoolHomeRefused(resolution);
    await expect(readFile(join(targetHome, 'auth.json'), 'utf8')).resolves.toBe(existingAuth);
    expect(updateConnectedServiceAuthGroupActiveProfile).toHaveBeenCalledWith(expect.objectContaining({
      activeProfileId: 'backup', expectedGeneration: 7, switchReason: 'usage_limit',
    }));
    if (supersededBeforeWrite) {
      expect((await getConnectedServiceAuthGroup()).generation).toBeGreaterThan(8);
      return;
    }
    expect(await getConnectedServiceAuthGroup()).toMatchObject({ activeProfileId: 'backup', generation: 8 });
  });

  it('uses the authoritative server active profile for hard usage-limit fallback when automatic selection reports no eligible member from stale evidence', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: 'primary-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'primary-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: 'backup-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'backup-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(12) },
    } satisfies Credentials;

    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const primaryCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: primaryRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const backupCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: backupRecord,
      randomBytes: (length) => randomBytes(length),
    });

    let groupReads = 0;
    const getConnectedServiceAuthGroup = vi.fn(async (): Promise<ConnectedServiceAuthGroupV1> => {
      groupReads += 1;
      return {
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'main',
        displayName: null,
        // The spawn read and coordinator GET both capture stale primary truth; a peer's
        // committed selection becomes visible on the authoritative reread after selection.
        activeProfileId: groupReads <= 2 ? 'primary' : 'backup',
        generation: groupReads <= 2 ? 7 : 8,
        runtimeStateRevision: 0,
        policy: ConnectedServiceAuthGroupPolicyV1Schema.parse({ v: 1, strategy: 'least_limited', autoSwitch: true }),
        state: { v: 1 },
        members: [
          {
            v: 1,
            serviceId: 'openai-codex',
            groupId: 'main',
            profileId: 'primary',
            enabled: true,
            priority: 1,
            state: { v: 1, quotaExhaustedUntilMs: 5_000 },
            createdAt: 1,
            updatedAt: 1,
          },
          {
            v: 1,
            serviceId: 'openai-codex',
            groupId: 'main',
            profileId: 'backup',
            enabled: true,
            priority: 2,
            state: groupReads <= 2 ? { v: 1, quotaExhaustedUntilMs: 5_000 } : { v: 1 },
            createdAt: 2,
            updatedAt: 2,
          },
        ],
        createdAt: 1,
        updatedAt: 1,
      };
    });
    const updateConnectedServiceAuthGroupActiveProfile = vi.fn(async () => {
      throw new Error('Stale quota evidence must not commit another selection');
    });
    const api = {
      getConnectedServiceAuthGroup,
      updateConnectedServiceAuthGroupActiveProfile,
      getConnectedServiceCredentialSealed: async (params: { serviceId: string; profileId: string }) => {
        const { serviceId, profileId } = params;
        if (serviceId !== 'openai-codex') return null;
        const ciphertextByProfileId = {
          primary: primaryCiphertext,
          backup: backupCiphertext,
        } as const;
        const sealedCiphertext = ciphertextByProfileId[profileId as keyof typeof ciphertextByProfileId];
        if (!sealedCiphertext) return null;
        return {
          sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          revisionSemantics: 'revisioned' as const,
          metadata: { kind: 'oauth', providerEmail: null, providerAccountId: `${profileId}-acct`, expiresAt: null },
        };
      },
    } as unknown as ApiClient;

    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    const coordinator = createDaemonConnectedServiceAuthGroupSwitchCoordinator({
      api: api as Parameters<typeof createDaemonConnectedServiceAuthGroupSwitchCoordinator>[0]['api'],
      runtimeQuotaSnapshots,
      quotaFreshnessMs: 60_000,
      nowMs: () => 1_000,
      resolveCurrentCredentialRevision: async () => 'csr_testcredentialrevision',
      restartSession: async () => {},
    });
    const switchBeforeTurn = vi.spyOn(coordinator, 'switchBeforeTurn');
    const resolution = resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      runtimeQuotaSnapshots,
      quotaFreshnessMs: 60_000,
      nowMs: () => 1_000,
      sessionId: 'session-1',
      authGroupSwitchCoordinator: coordinator,
    });
    await expectSharedPoolHomeRefused(resolution);

    await expect(switchBeforeTurn.mock.results[0]?.value).resolves.toMatchObject({
      status: 'no_eligible_member', generation: 7,
      excluded: expect.arrayContaining([expect.objectContaining({ profileId: 'backup', reason: 'quota_exhausted' })]),
    });
    expect(updateConnectedServiceAuthGroupActiveProfile).not.toHaveBeenCalled();
    expect(await getConnectedServiceAuthGroup()).toMatchObject({ activeProfileId: 'backup', generation: 8 });
  });

  it('does not delegate stale group quota probing without source-backed account usage during spawn auth materialization', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: 'primary-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'primary-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: 'backup-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'backup-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(18) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const primaryCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: primaryRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const backupCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: backupRecord,
      randomBytes: (length) => randomBytes(length),
    });

    const switchBeforeTurn = vi.fn(async () => ({
      status: 'switched' as const,
      activeProfileId: 'backup',
      generation: 8,
    }));
    const api = {
      getConnectedServiceAuthGroup: async () => ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'main',
        displayName: null,
        activeProfileId: 'primary',
        generation: 7,
        policy: {
          v: 1,
          strategy: 'least_limited',
          autoSwitch: true,
          probeIfSnapshotOlderThanMs: 60_000,
          preTurnProbeMode: 'when_stale',
          preTurnProbeOrder: 'current_first_then_candidates',
        },
        state: { v: 1 },
        members: [
          {
            v: 1,
            serviceId: 'openai-codex',
            groupId: 'main',
            profileId: 'primary',
            enabled: true,
            priority: 1,
            state: { v: 1 },
            createdAt: 1,
            updatedAt: 1,
          },
          {
            v: 1,
            serviceId: 'openai-codex',
            groupId: 'main',
            profileId: 'backup',
            enabled: true,
            priority: 2,
            state: { v: 1 },
            createdAt: 2,
            updatedAt: 2,
          },
        ],
        createdAt: 1,
        updatedAt: 1,
      }),
      getConnectedServiceCredentialSealed: async (params: { serviceId: string; profileId: string }) => {
        const { serviceId, profileId } = params;
        if (serviceId !== 'openai-codex') return null;
        const ciphertextByProfileId = {
          primary: primaryCiphertext,
          backup: backupCiphertext,
        } as const;
        const sealedCiphertext = ciphertextByProfileId[profileId as keyof typeof ciphertextByProfileId];
        if (!sealedCiphertext) return null;
        return {
          sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          revisionSemantics: 'revisioned' as const,
          metadata: { kind: 'oauth', providerEmail: null, providerAccountId: `${profileId}-acct`, expiresAt: null },
        };
      },
    } as unknown as ApiClient;

    const resolveWithCoordinator = resolveConnectedServiceAuthForSpawn as unknown as (
      params: Parameters<typeof resolveConnectedServiceAuthForSpawn>[0] & {
        authGroupSwitchCoordinator: Readonly<{
          switchBeforeTurn: typeof switchBeforeTurn;
        }>;
        sessionId: string;
      },
    ) => ReturnType<typeof resolveConnectedServiceAuthForSpawn>;

    const resolution = resolveWithCoordinator({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
      quotaFreshnessMs: 60_000,
      nowMs: () => 1_000_000,
      sessionId: 'session-1',
      authGroupSwitchCoordinator: { switchBeforeTurn },
    });
    await expectSharedPoolHomeRefused(resolution);

    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('does not attempt spawn-time soft-threshold switching without source-backed usage', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: 'primary-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'primary-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: 'backup-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'backup-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(18) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const primaryCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: primaryRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const backupCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: backupRecord,
      randomBytes: (length) => randomBytes(length),
    });

    const switchBeforeTurn = vi.fn(async () => ({
      status: 'switched' as const,
      activeProfileId: 'backup',
      generation: 8,
    }));
    const api = {
      getConnectedServiceAuthGroup: async () => ({
        v: 1,
        serviceId: 'openai-codex',
        groupId: 'main',
        displayName: null,
        activeProfileId: 'primary',
        generation: 7,
        policy: {
          v: 1,
          strategy: 'least_limited',
          autoSwitch: true,
          probeIfSnapshotOlderThanMs: 60_000,
          preTurnProbeMode: 'when_stale',
          preTurnProbeOrder: 'current_first_then_candidates',
        },
        state: { v: 1 },
        members: [
          {
            v: 1,
            serviceId: 'openai-codex',
            groupId: 'main',
            profileId: 'primary',
            enabled: true,
            priority: 1,
            state: { v: 1 },
            createdAt: 1,
            updatedAt: 1,
          },
          {
            v: 1,
            serviceId: 'openai-codex',
            groupId: 'main',
            profileId: 'backup',
            enabled: true,
            priority: 2,
            state: { v: 1 },
            createdAt: 2,
            updatedAt: 2,
          },
        ],
        createdAt: 1,
        updatedAt: 1,
      }),
      getConnectedServiceCredentialSealed: async (params: { serviceId: string; profileId: string }) => {
        const { serviceId, profileId } = params;
        if (serviceId !== 'openai-codex') return null;
        const ciphertextByProfileId = {
          primary: primaryCiphertext,
          backup: backupCiphertext,
        } as const;
        const sealedCiphertext = ciphertextByProfileId[profileId as keyof typeof ciphertextByProfileId];
        if (!sealedCiphertext) return null;
        return {
          sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          revisionSemantics: 'revisioned' as const,
          metadata: { kind: 'oauth', providerEmail: null, providerAccountId: `${profileId}-acct`, expiresAt: null },
        };
      },
    } as unknown as ApiClient;

    const resolveWithCoordinator = resolveConnectedServiceAuthForSpawn as unknown as (
      params: Parameters<typeof resolveConnectedServiceAuthForSpawn>[0] & {
        authGroupSwitchCoordinator: Readonly<{
          switchBeforeTurn: typeof switchBeforeTurn;
        }>;
        sessionId: string;
      },
    ) => ReturnType<typeof resolveConnectedServiceAuthForSpawn>;

    const resolution = resolveWithCoordinator({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api,
      runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
      quotaFreshnessMs: 60_000,
      nowMs: () => 1_000_000,
      sessionId: 'session-1',
      authGroupSwitchCoordinator: { switchBeforeTurn },
    });
    await expectSharedPoolHomeRefused(resolution);

    expect(switchBeforeTurn).not.toHaveBeenCalled();
  });

  it('does not use runtime quota snapshots as spawn-time soft-threshold switching authority', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const processEnv = await createIsolatedClaudeSourceEnv();
    const now = 1_000_000;
    const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'primary-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'backup-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(19) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const primaryCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: primaryRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const backupCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: backupRecord,
      randomBytes: (length) => randomBytes(length),
    });

    const switchBeforeTurn = vi.fn(async () => ({
      status: 'switched' as const,
      activeProfileId: 'backup',
      generation: 8,
    }));
    const runtimeQuotaSnapshots = new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore();
    runtimeQuotaSnapshots.recordSnapshot({
      serviceId: 'claude-subscription',
      groupId: 'main',
      profileId: 'primary',
      snapshot: {
        v: 1,
        serviceId: 'claude-subscription',
        profileId: 'primary',
        fetchedAt: now,
        staleAfterMs: 60_000,
        planLabel: 'Pro',
        accountLabel: 'primary@example.com',
        meters: [
          {
            meterId: 'monthly',
            label: 'Monthly',
            used: null,
            limit: null,
            unit: 'unknown',
            utilizationPct: 95,
            remainingPct: 5,
            resetsAt: now + 60_000,
            status: 'ok',
            details: {},
          },
        ],
      },
    });
    runtimeQuotaSnapshots.recordSnapshot({
      serviceId: 'claude-subscription',
      groupId: 'main',
      profileId: 'backup',
      snapshot: {
        v: 1,
        serviceId: 'claude-subscription',
        profileId: 'backup',
        fetchedAt: now,
        staleAfterMs: 60_000,
        planLabel: 'Pro',
        accountLabel: 'backup@example.com',
        meters: [
          {
            meterId: 'monthly',
            label: 'Monthly',
            used: null,
            limit: null,
            unit: 'unknown',
            utilizationPct: 40,
            remainingPct: 60,
            resetsAt: now + 60_000,
            status: 'ok',
            details: {},
          },
        ],
      },
    });
    const api = {
      getConnectedServiceAuthGroup: async () => ({
        v: 1,
        serviceId: 'claude-subscription',
        groupId: 'main',
        displayName: null,
        activeProfileId: 'primary',
        generation: 7,
        policy: {
          v: 1,
          strategy: 'least_limited',
          autoSwitch: true,
          probeIfSnapshotOlderThanMs: 60_000,
          preTurnProbeMode: 'when_stale',
          preTurnProbeOrder: 'current_first_then_candidates',
        },
        state: { v: 1 },
        members: [
          {
            v: 1,
            serviceId: 'claude-subscription',
            groupId: 'main',
            profileId: 'primary',
            enabled: true,
            priority: 1,
            state: { v: 1 },
            createdAt: 1,
            updatedAt: 1,
          },
          {
            v: 1,
            serviceId: 'claude-subscription',
            groupId: 'main',
            profileId: 'backup',
            enabled: true,
            priority: 2,
            state: { v: 1 },
            createdAt: 2,
            updatedAt: 2,
          },
        ],
        createdAt: 1,
        updatedAt: 1,
      }),
      getConnectedServiceCredentialSealed: async (params: { serviceId: string; profileId: string }) => {
        const { serviceId, profileId } = params;
        if (serviceId !== 'claude-subscription') return null;
        const ciphertextByProfileId = {
          primary: primaryCiphertext,
          backup: backupCiphertext,
        } as const;
        const sealedCiphertext = ciphertextByProfileId[profileId as keyof typeof ciphertextByProfileId];
        if (!sealedCiphertext) return null;
        return {
          sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          revisionSemantics: 'revisioned' as const,
          metadata: { kind: 'oauth', providerEmail: null, providerAccountId: `${profileId}-acct`, expiresAt: null },
        };
      },
    } as unknown as ApiClient;

    const resolveWithCoordinator = resolveConnectedServiceAuthForSpawn as unknown as (
      params: Parameters<typeof resolveConnectedServiceAuthForSpawn>[0] & {
        authGroupSwitchCoordinator: Readonly<{
          switchBeforeTurn: typeof switchBeforeTurn;
        }>;
        sessionId: string;
      },
    ) => ReturnType<typeof resolveConnectedServiceAuthForSpawn>;

    let connectedServiceAuth: Awaited<ReturnType<typeof resolveWithCoordinator>>;
    try {
      if (originalPlatformDescriptor) {
        Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'linux' });
      }
      connectedServiceAuth = await resolveWithCoordinator({
        management: createManagingMachineConnectedServiceManagement(),
        agentId: 'claude',
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'claude-subscription': {
              source: 'connected',
              selection: 'group',
              groupId: 'main',
              profileId: 'primary',
            },
          },
        },
        materializationKey: 'session-1',
        activeServerDir,
        baseDir,
        credentials,
        api,
        runtimeQuotaSnapshots,
        quotaFreshnessMs: 60_000,
        nowMs: () => now,
        processEnv,
        sessionId: 'session-1',
        authGroupSwitchCoordinator: { switchBeforeTurn },
      });
    } finally {
      if (originalPlatformDescriptor) {
        Object.defineProperty(process, 'platform', originalPlatformDescriptor);
      }
    }

    expect(switchBeforeTurn).not.toHaveBeenCalled();
    expect(connectedServiceAuth).not.toBeNull();
    const credential = await readClaudeCodeNativeCredential(connectedServiceAuth!.env.CLAUDE_CONFIG_DIR!);
    expect(credential).toMatchObject({
      claudeAiOauth: {
        accessToken: 'primary-access',
      },
    });
    expect(credential?.claudeAiOauth).not.toHaveProperty('refreshToken');
  });

  it.each([
    {
      name: 're-reads the authoritative group after an uncommitted predictive soft-threshold switch proposal',
      mode: 'pre_cas_failure',
      expectedProfileId: 'primary',
      expectedAccessToken: 'primary-access',
    },
    {
      name: 're-reads the authoritative group after an uncommitted proposal without a quota-probe branch',
      mode: 'pre_cas_failure_fresh_usage',
      expectedProfileId: 'primary',
      expectedAccessToken: 'primary-access',
    },
    {
      name: 'retains the authoritative current profile when a soft-threshold quota probe is incomplete',
      mode: 'probe_incomplete',
      expectedProfileId: 'primary',
      expectedAccessToken: 'primary-access',
    },
    {
      name: 'materializes the committed group after predictive apply fails post-CAS',
      mode: 'post_cas_failure',
      expectedProfileId: 'backup',
      expectedAccessToken: 'backup-access',
    },
    {
      name: 'fails closed when an authoritative superseding switch result has no active profile',
      mode: 'authoritative_null',
      expectedProfileId: null,
      expectedAccessToken: null,
    },
    {
      name: 'fails closed when authoritative group re-read after an ambiguous switch failure fails',
      mode: 'reread_failure',
      expectedProfileId: null,
      expectedAccessToken: null,
    },
  ] as const)('$name', async ({ mode, expectedProfileId, expectedAccessToken }) => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));
    const processEnv = await createIsolatedClaudeSourceEnv();
    const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    const now = 1_000_000;

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'primary-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });
    const backupRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'backup-access',
        refreshToken: 'backup-refresh',
        idToken: null,
        scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
        tokenType: 'Bearer',
        providerAccountId: 'backup-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(23) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }

    const primaryCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: primaryRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const backupCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: backupRecord,
      randomBytes: (length) => randomBytes(length),
    });

    const switchBeforeTurn = vi.fn(async (_input?: unknown) => {
      if (mode === 'probe_incomplete') {
        throw new ConnectedServiceAuthGroupQuotaProbeIncompleteError('deadline_exceeded');
      }
      return mode === 'authoritative_null' ? {
          status: 'superseded_after_apply' as const,
          activeProfileId: null,
          generation: 8,
        }
      : {
          status: 'predictive_apply_unavailable' as const,
          activeProfileId: 'backup',
          generation: 8,
          errorCode: 'hot_apply_failed',
        };
    });
    const accountUsageStore = {
      resolveBySource: vi.fn((source: { serviceId: string; profileId: string; groupId?: string | null; groupGeneration?: number | null }) => {
        if (
          source.serviceId !== 'claude-subscription'
          || source.groupId !== 'main'
          || source.groupGeneration !== 7
        ) {
          return null;
        }
        const remainingPct = source.profileId === 'primary'
          ? mode === 'post_cas_failure' ? 0 : 5
          : source.profileId === 'backup' ? 60 : null;
        if (remainingPct === null) return null;
        const snapshot = createProviderAccountUsageSnapshot(source.profileId, remainingPct);
        return mode === 'pre_cas_failure_fresh_usage'
          ? { ...snapshot, observedAtMs: now, fetchedAtMs: now }
          : snapshot;
      }),
    };
    let authoritativeProfileId: string | null = 'primary';
    let authoritativeGeneration = 7;
    const buildGroup = () => ({
        v: 1,
        serviceId: 'claude-subscription',
        groupId: 'main',
        displayName: null,
        activeProfileId: authoritativeProfileId,
        generation: authoritativeGeneration,
        policy: {
          v: 1,
          strategy: 'least_limited',
          autoSwitch: true,
          probeIfSnapshotOlderThanMs: 60_000,
          preTurnProbeMode: 'when_stale',
          preTurnProbeOrder: 'current_first_then_candidates',
        },
        state: { v: 1 },
        members: [
          {
            v: 1,
            serviceId: 'claude-subscription',
            groupId: 'main',
            profileId: 'primary',
            enabled: true,
            priority: 1,
            state: { v: 1 },
            createdAt: 1,
            updatedAt: 1,
          },
          {
            v: 1,
            serviceId: 'claude-subscription',
            groupId: 'main',
            profileId: 'backup',
            enabled: true,
            priority: 2,
            state: { v: 1 },
            createdAt: 2,
            updatedAt: 2,
          },
        ],
        createdAt: 1,
        updatedAt: 1,
      });
    const getConnectedServiceAuthGroup = vi.fn(async () => {
      if (mode === 'reread_failure' && getConnectedServiceAuthGroup.mock.calls.length > 1) {
        throw new Error('server group reread failed');
      }
      return buildGroup();
    });
    const updateConnectedServiceAuthGroupActiveProfile = vi.fn(async (params: { activeProfileId: string }) => {
      authoritativeProfileId = params.activeProfileId;
      authoritativeGeneration += 1;
      return buildGroup();
    });
    const getConnectedServiceCredentialSealed = vi.fn(async (params: { serviceId: string; profileId: string }) => {
        const { serviceId, profileId } = params;
        if (serviceId !== 'claude-subscription') return null;
        const ciphertextByProfileId = {
          primary: primaryCiphertext,
          backup: backupCiphertext,
        } as const;
        const sealedCiphertext = ciphertextByProfileId[profileId as keyof typeof ciphertextByProfileId];
        if (!sealedCiphertext) return null;
        return {
          sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          revisionSemantics: 'revisioned' as const,
          metadata: { kind: 'oauth', providerEmail: null, providerAccountId: `${profileId}-acct`, expiresAt: null },
        };
      });
    const api = {
      getConnectedServiceAuthGroup,
      updateConnectedServiceAuthGroupActiveProfile,
      getConnectedServiceCredentialSealed,
    } as unknown as ApiClient;

    const applyConnectedServiceAuthGeneration = vi.fn(async () => ({
      ok: false,
      errorCode: 'hot_apply_failed',
    }));
    const realCoordinator = mode === 'post_cas_failure'
      ? createDaemonConnectedServiceAuthGroupSwitchCoordinator({
          api: api as Parameters<typeof createDaemonConnectedServiceAuthGroupSwitchCoordinator>[0]['api'],
          runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
          accountUsageStore,
          quotaFreshnessMs: 60_000,
          nowMs: () => now,
          resolveCurrentCredentialRevision: async () => 'csr_testcredentialrevision',
          restartSession: async () => {},
          applyConnectedServiceAuthGeneration,
        })
      : null;
    let coordinatorResult: Readonly<{ status: string }> | null = null;
    const coordinatorSwitchBeforeTurn = vi.fn(async (
      input: Parameters<ReturnType<typeof createDaemonConnectedServiceAuthGroupSwitchCoordinator>['switchBeforeTurn']>[0],
    ) => {
      coordinatorResult = realCoordinator
        ? await realCoordinator.switchBeforeTurn(input)
        : await switchBeforeTurn(input);
      return coordinatorResult;
    });
    const authGroupSwitchCoordinator = { switchBeforeTurn: coordinatorSwitchBeforeTurn };

    const resolveWithCoordinator = resolveConnectedServiceAuthForSpawn as unknown as (
      params: Parameters<typeof resolveConnectedServiceAuthForSpawn>[0] & {
        authGroupSwitchCoordinator: Readonly<{
          switchBeforeTurn: typeof switchBeforeTurn;
        }>;
        accountUsageStore: typeof accountUsageStore;
        sessionId: string;
      },
    ) => ReturnType<typeof resolveConnectedServiceAuthForSpawn>;

    let connectedServiceAuth: Awaited<ReturnType<typeof resolveWithCoordinator>> = null;
    try {
      if (originalPlatformDescriptor) {
        Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'linux' });
      }
      const resolution = resolveWithCoordinator({
        management: createManagingMachineConnectedServiceManagement(),
        agentId: 'claude',
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'claude-subscription': {
              source: 'connected',
              selection: 'group',
              groupId: 'main',
              profileId: 'primary',
            },
          },
        },
        materializationKey: 'session-1',
        activeServerDir,
        baseDir,
        credentials,
        api,
        runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
        accountUsageStore,
        quotaFreshnessMs: 60_000,
        nowMs: () => now,
        processEnv,
        sessionId: 'session-1',
        authGroupSwitchCoordinator,
      });
      if (mode === 'authoritative_null') {
        await expect(resolution).rejects.toThrow('Connected service auth group has no active profile');
      } else if (mode === 'reread_failure') {
        await expect(resolution).rejects.toMatchObject({
          name: 'ConnectedServiceSpawnAuthGroupAuthorityError',
          kind: 'resolution_failed',
          serviceId: 'claude-subscription',
          groupId: 'main',
        });
      } else {
        connectedServiceAuth = await resolution;
      }
    } finally {
      if (originalPlatformDescriptor) {
        Object.defineProperty(process, 'platform', originalPlatformDescriptor);
      }
    }

    expect(accountUsageStore.resolveBySource).toHaveBeenCalled();
    if (mode === 'probe_incomplete') {
      expect(coordinatorResult).toBeNull();
    } else {
      expect(coordinatorResult).toMatchObject({
        status: mode === 'authoritative_null'
          ? 'superseded_after_apply'
          : mode === 'post_cas_failure'
            ? 'generation_apply_failed'
            : 'predictive_apply_unavailable',
      });
    }
    if (mode === 'post_cas_failure') {
      expect(updateConnectedServiceAuthGroupActiveProfile).toHaveBeenCalledWith(expect.objectContaining({
        activeProfileId: 'backup',
        expectedGeneration: 7,
      }));
      expect(applyConnectedServiceAuthGeneration).toHaveBeenCalled();
    } else {
      expect(switchBeforeTurn).toHaveBeenCalledTimes(1);
      expect(switchBeforeTurn).toHaveBeenCalledWith(expect.objectContaining({
        serviceId: 'claude-subscription',
        groupId: 'main',
        reason: 'soft_threshold',
        sessionId: 'session-1',
      }));
    }
    if (mode === 'authoritative_null' || mode === 'reread_failure') {
      expect(getConnectedServiceCredentialSealed).not.toHaveBeenCalled();
      return;
    }
    // Resolution re-reads ambiguous switch outcomes, then materialization performs one final
    // authoritative currentness check before writing the selected credential.
    expect(getConnectedServiceAuthGroup).toHaveBeenCalledTimes(
      mode === 'post_cas_failure' ? 4 : mode === 'probe_incomplete' ? 2 : 3,
    );
    expect(connectedServiceAuth).not.toBeNull();
    const credential = await readClaudeCodeNativeCredential(connectedServiceAuth!.env.CLAUDE_CONFIG_DIR!);
    expect(credential).toMatchObject({
      claudeAiOauth: {
        accessToken: expectedAccessToken,
      },
    });
    expect(credential?.claudeAiOauth).not.toHaveProperty('refreshToken');
    expect(connectedServiceAuth?.connectedServicesBindings.bindingsByServiceId['claude-subscription']).toEqual({
      source: 'connected',
      selection: 'group',
      groupId: 'main',
    });
  });

  it('performs no pre-spawn group switch when no switch coordinator is injected (RD-SW-4: switches only go through the coordinator FSM)', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-test-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-'));

    const primaryRecord = buildConnectedServiceCredentialRecord({
      now: 10,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'primary-access',
        refreshToken: 'primary-refresh',
        idToken: 'primary-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'primary-acct',
        providerEmail: null,
        raw: { credentialOrigin: 'fresh_authorization' },
      },
    });

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(10) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') {
      throw new Error('test fixture expected legacy encryption');
    }
    const legacyEncryption = credentials.encryption;
    const ciphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: legacyEncryption.secret },
      payload: primaryRecord,
      randomBytes: (length) => randomBytes(length),
    });

    class NoCoordinatorApi {
      readonly credential = { token: 'happy-token' };
      updateRequest: Readonly<{
        serviceId: string;
        groupId: string;
        activeProfileId: string;
        expectedGeneration?: number;
      }> | null = null;

      async getConnectedServiceAuthGroup() {
        return {
          v: 1,
          serviceId: 'openai-codex',
          groupId: 'main',
          displayName: null,
          activeProfileId: 'primary',
          generation: 7,
          policy: { v: 1, strategy: 'least_limited', autoSwitch: true },
          state: { v: 1 },
          members: [
            {
              v: 1,
              serviceId: 'openai-codex',
              groupId: 'main',
              profileId: 'primary',
              enabled: true,
              priority: 1,
              state: { v: 1, quotaExhaustedUntilMs: 5_000 },
              createdAt: 1,
              updatedAt: 1,
            },
            {
              v: 1,
              serviceId: 'openai-codex',
              groupId: 'main',
              profileId: 'backup',
              enabled: true,
              priority: 2,
              state: { v: 1 },
              createdAt: 2,
              updatedAt: 2,
            },
          ],
          createdAt: 1,
          updatedAt: 1,
        };
      }

      async updateConnectedServiceAuthGroupActiveProfile(params: Readonly<{
        serviceId: string;
        groupId: string;
        activeProfileId: string;
        expectedGeneration?: number;
      }>) {
        this.updateRequest = params;
        throw new Error('direct active-profile writes must not happen without the switch coordinator (RD-SW-4)');
      }

      async getConnectedServiceCredentialSealed(params: { serviceId: string; profileId: string }) {
        if (params.serviceId !== 'openai-codex' || params.profileId !== 'primary') return null;
        return {
          sealed: { format: 'account_scoped_v1' as const, ciphertext },
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          revisionSemantics: 'revisioned' as const,
          metadata: { kind: 'oauth' as const, providerEmail: null, providerAccountId: 'primary-acct', expiresAt: null },
        };
      }
    }

    const api = new NoCoordinatorApi();
    const resolution = resolveConnectedServiceAuthForSpawn({
      management: createManagingMachineConnectedServiceManagement(),
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'main',
            profileId: 'primary',
          },
        },
      },
      materializationKey: 'session-1',
      activeServerDir,
      baseDir,
      credentials,
      api: api as unknown as ApiClient,
      runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
      quotaFreshnessMs: 60_000,
      nowMs: () => 1_000,
    });
    await expectSharedPoolHomeRefused(resolution);

    // Without an injected coordinator there is no sanctioned switching mechanism: the spawn keeps
    // the server-side active member even when it looks exhausted, instead of running a lease-less,
    // event-less parallel switch through the raw API (RD-SW-4).
    expect(api.updateRequest).toBeNull();
  });

  describe('on a login whose last renewal or usage read failed, with a token that has not run out', () => {
    const NOW = 1_000_000;
    const BINDING = { serviceId: 'claude-subscription', profileId: 'work' } as const;
    const connectedServicesBindingsRaw = {
      v: 1, bindingsByServiceId: { [BINDING.serviceId]: { source: 'connected', profileId: BINDING.profileId } },
    };
    const RENEWED = { status: 200, body: { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 28_800 } };

    afterEach(() => vi.unstubAllGlobals());

    /** The relay and the provider are the boundaries: the launch and the renewal run for real. */
    async function launch(
      provider: Readonly<{ status: number; body: object }>,
      meanwhile?: 'a scheduled check is under way' | 'another start renews it',
    ) {
      const duringScheduledCheck = meanwhile === 'a scheduled check is under way';
      let health = 'refresh_failed_retryable';
      let credentialRevision = 'csr_0000000000000000000001';
      let stored = buildConnectedServiceCredentialRecord({
        now: NOW, ...BINDING, kind: 'oauth', expiresAt: NOW + 3_600_000,
        oauth: {
          accessToken: 'access-0', refreshToken: 'refresh-0', idToken: null, scope: CLAUDE_SUBSCRIPTION_OAUTH_SCOPE,
          tokenType: 'Bearer', providerAccountId: 'acct', providerEmail: 'user@example.com',
          raw: { claudeAiOauth: { organizationUuid: 'org-work' }, credentialOrigin: 'fresh_authorization' },
        },
      });
      let renewals = 0;
      let scheduledCheckWaits = false;
      let releaseScheduledCheck = (): void => undefined;
      const api = {
        getAccountEncryptionMode: async () => 'plain' as const,
        listConnectedServiceProfiles: async () => {
          if (duringScheduledCheck && !scheduledCheckWaits) {
            scheduledCheckWaits = true;
            await new Promise<void>((resolve) => { releaseScheduledCheck = resolve; });
          }
          return { serviceId: BINDING.serviceId, profiles: [{ profileId: BINDING.profileId, status: health }] };
        },
        getConnectedServiceCredentialPlain: async () => ({
          revisionSemantics: 'revisioned' as const, credentialRevision, content: { t: 'plain' as const, v: stored },
        }),
        getConnectedServiceCredentialSealed: async () => null,
        acquireConnectedServiceRefreshLease: async () => (
          { acquired: true, leaseUntil: NOW + 60_000, ownerId: 'machine-1', credentialRevision }
        ),
        registerConnectedServiceCredentialPlain: async (params: { content: { v: typeof stored } }) => {
          stored = params.content.v;
          credentialRevision = 'csr_0000000000000000000002';
          return { success: true as const, credentialRevision };
        },
        updateConnectedServiceCredentialHealth: async (params: { health: { status: string } }) => {
          health = params.health.status;
          return { success: true as const, credentialRevision };
        },
      } as unknown as ApiClient;
      vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
        if (init?.method !== 'POST') {
          return new Response(JSON.stringify({ account: { uuid: 'acct' }, organization: { uuid: 'org-work' } }), { status: 200 });
        }
        renewals += 1;
        return new Response(JSON.stringify(provider.body), { status: provider.status });
      }));
      const credentials = {
        token: 'happy-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
      } satisfies Credentials;
      const shared = {
        management: createManagingMachineConnectedServiceManagement(),
        api,
        credentials,
        activeServerDir: await mkdtemp(join(tmpdir(), 'happier-connected-services-server-test-')),
        baseDir: await mkdtemp(join(tmpdir(), 'happier-connected-services-test-')),
      };
      const refresh = new ConnectedServiceRefreshCoordinator({
        ...shared, machineIdProvider: () => 'machine-1', refreshWindowMs: 600_000, refreshLeaseMs: 60_000, now: () => NOW,
      });
      let scheduledCheck: Promise<void> | null = null;
      if (duringScheduledCheck) {
        refresh.registerSpawnTarget({
          pid: 123, agentId: 'claude', sessionId: 'session-0', materializationKey: 'session-0', connectedServicesBindingsRaw,
        });
        scheduledCheck = refresh.tickOnce();
        await vi.waitFor(() => expect(scheduledCheckWaits).toBe(true));
      }
      const outcome = await resolveConnectedServiceAuthForSpawn({
        ...shared,
        agentId: 'claude',
        connectedServicesBindingsRaw,
        materializationKey: 'session-1',
        nowMs: () => NOW,
        processEnv: await createIsolatedClaudeSourceEnv(),
        credentialRefreshService: {
          refreshConnectedServiceCredentialForSpawnPreflight: async (request) => {
            if (meanwhile === 'another start renews it') await refresh.refreshConnectedServiceCredentialForSpawnPreflight(request);
            const answer = refresh.refreshConnectedServiceCredentialForSpawnPreflight(request);
            releaseScheduledCheck();
            return await answer;
          },
        },
      }).then(
        async (started) => (await readClaudeCodeNativeCredential(started!.env.CLAUDE_CONFIG_DIR!)).claudeAiOauth,
        (error: unknown) => error,
      );
      await scheduledCheck;
      return { outcome, renewals, health };
    }

    it.each([
      { what: 'renews it and starts with the new token', provider: RENEWED,
        outcome: { accessToken: 'access-1' }, health: 'connected' },
      { what: 'renews it although a scheduled check, which sees no need, is under way', provider: RENEWED,
        meanwhile: 'a scheduled check is under way' as const, outcome: { accessToken: 'access-1' }, health: 'connected' },
      { what: 'takes the token another start has got by then', provider: RENEWED,
        meanwhile: 'another start renews it' as const, outcome: { accessToken: 'access-1' }, health: 'connected' },
      { what: 'tries that once and starts with the token it has where the renewal fails for now',
        provider: { status: 503, body: { error: 'temporarily_unavailable' } },
        outcome: { accessToken: 'access-0' }, health: 'refresh_failed_retryable' },
      { what: 'does not start where the login turns out to be dead',
        provider: { status: 400, body: { error: 'invalid_grant' } },
        outcome: { kind: 'reconnect_required' }, health: 'needs_reauth' },
    ])('$what', async ({ provider, meanwhile, outcome, health }) => {
      expect(await launch(provider, meanwhile)).toMatchObject({ outcome, renewals: 1, health });
    });
  });
});

describe('persistMaterializationFailureCredentialHealthForSpawn', () => {
  it('does not latch needs_reauth for a non-auth blocking materialization diagnostic', async () => {
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = { updateConnectedServiceCredentialHealth } as unknown as ApiClient;
    const diagnostic: ConnectedServicesMaterializationDiagnostic = {
      // A blocking, NON-auth failure (e.g. shared-state link unavailable): no credentialRefreshFailure.
      code: 'claude_shared_state_link_unavailable',
      providerId: 'claude',
      severity: 'blocking',
      serviceId: 'claude-subscription',
      reason: 'shared_state_link_failed',
    };

    await persistMaterializationFailureCredentialHealthForSpawn({
      api,
      serviceId: 'claude-subscription',
      profileId: 'primary',
      diagnostic,
      now: 1_000,
    });

    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledTimes(1);
    const written = (updateConnectedServiceCredentialHealth.mock.calls[0] as unknown as [
      { serviceId: string; profileId: string; health: { status: string; reconnectRequired: boolean; lastRefreshFailureKind?: string; providerHttpStatus?: number } },
    ])[0];
    expect(written.serviceId).toBe('claude-subscription');
    expect(written.profileId).toBe('primary');
    expect(written.health.status).not.toBe('needs_reauth');
    expect(written.health.reconnectRequired).toBe(false);
    expect(written.health.providerHttpStatus).toBeUndefined();
  });

  it('latches needs_reauth only for a genuine auth (provider_403) materialization diagnostic', async () => {
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = { updateConnectedServiceCredentialHealth } as unknown as ApiClient;
    const diagnostic: ConnectedServicesMaterializationDiagnostic = {
      code: 'claude_subscription_missing_claude_code_scope',
      providerId: 'claude',
      severity: 'blocking',
      serviceId: 'claude-subscription',
      reason: 'missing_required_scope',
      credentialRefreshFailure: {
        category: 'provider_403',
        providerStatus: 403,
        providerErrorCode: 'claude_subscription_missing_claude_code_scope',
      },
    };

    await persistMaterializationFailureCredentialHealthForSpawn({
      api,
      serviceId: 'claude-subscription',
      profileId: 'primary',
      diagnostic,
      now: 1_000,
    });

    const written = (updateConnectedServiceCredentialHealth.mock.calls[0] as unknown as [
      { health: { status: string; reconnectRequired: boolean; lastRefreshFailureKind?: string; providerHttpStatus?: number } },
    ])[0];
    expect(written.health.status).toBe('needs_reauth');
    expect(written.health.reconnectRequired).toBe(true);
    expect(written.health.lastRefreshFailureKind).toBe('provider_403');
    expect(written.health.providerHttpStatus).toBe(403);
  });
});
