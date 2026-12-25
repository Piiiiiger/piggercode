import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';

import { DEFAULT_CATALOG_AGENT_ID } from '@/backends/types';
import { SOCKET_RPC_EVENTS } from '@piggercode/protocol/socketRpc';
import {
  bindApiSessionSocketMock,
  createApiSessionSocketStub,
  type ApiSessionSocketStub,
} from '@/testkit/backends/apiSessionSocketHarness';
import { deriveBoxPublicKeyFromSeed, sealEncryptedDataKeyEnvelopeV1 } from '@piggercode/protocol';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { clearDaemonStateForTests, writeDaemonState } from '@/persistence';
import { createPendingFirstInput } from '@/daemon/spawn/pendingFirstInput';
import { SESSION_CREATE_USAGE } from './create/parseSessionCreateSpawnOptions';

const { mockIo } = vi.hoisted(() => ({
  mockIo: vi.fn(),
}));

vi.mock('socket.io-client', () => ({
  io: mockIo,
}));

describe('piggercode session create (integration)', () => {
  function expectSpawnFirstInput(
    body: Record<string, unknown> | null,
    backendTarget: Readonly<{ kind: 'builtInAgent'; agentId: string }>,
  ): void {
    const spawnNonce = typeof body?.spawnNonce === 'string' ? body.spawnNonce : '';
    expect(spawnNonce).not.toBe('');
    expect(body).toEqual(expect.objectContaining({
      directory: process.cwd(),
      backendTarget,
      spawnNonce,
      pendingFirstInput: createPendingFirstInput({ text: 'Plan the refactor', spawnNonce }),
    }));
    expect(body).not.toHaveProperty('initialPrompt');
  }

  const envKeys = [
    'PIGGERCODE_SERVER_URL',
    'PIGGERCODE_PUBLIC_SERVER_URL',
    'PIGGERCODE_LOCAL_SERVER_URL',
    'PIGGERCODE_WEBAPP_URL',
    'PIGGERCODE_ACTIVE_SERVER_ID',
    'PIGGERCODE_HOME_DIR',
    'PIGGERCODE_STACK_INVOKED_CWD',
    'PIGGERCODE_SESSION_REQUESTED_DIRECTORY',
    'PIGGERCODE_SESSION_SOCKET_CONNECT_TIMEOUT_MS',
    'PIGGERCODE_ACTIONS_SETTINGS_V1',
  ] as const;
  let envScope = createEnvKeyScope(envKeys);
  let server: Server | null = null;
  let happyHomeDir = '';
  let machineKeySeed: Uint8Array;
  let observedInitialMessageRpc = false;
  let observedSpawnBody: Record<string, unknown> | null = null;
  let sessionGetAttempts = 0;
  let sessionGetNotFoundUntil = 0;
  let sessionListRequests = 0;
  let sessionSocket: ApiSessionSocketStub;
  let accountSettings: Record<string, unknown> = {};

  beforeEach(async () => {
    accountSettings = {};
    happyHomeDir = await createTempDir('happier-cli-session-create-');

    const sessionId = 'sess_integration_create_123';
    machineKeySeed = new Uint8Array(32).fill(8);
    const recipientPublicKey = deriveBoxPublicKeyFromSeed(machineKeySeed);
    const dek = new Uint8Array(32).fill(3);
    const envelope = sealEncryptedDataKeyEnvelopeV1({
      dataKey: dek,
      recipientPublicKey,
      randomBytes: (length) => new Uint8Array(length).fill(5),
    });
    const { decodeBase64, decryptWithDataKey, encodeBase64, encryptWithDataKey } = await import('@/api/encryption');

    let metadataCiphertext = encodeBase64(
      encryptWithDataKey({ path: process.cwd(), host: 'spawn-host' }, dek),
      'base64',
    );
    let metadataVersion = 0;
    observedInitialMessageRpc = false;
    observedSpawnBody = null;
    sessionGetAttempts = 0;
    sessionGetNotFoundUntil = 0;
    sessionListRequests = 0;

    server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

      if (req.method === 'GET' && url.pathname === '/v2/account/settings') {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ version: 1, content: { t: 'plain', v: accountSettings } }));
        return;
      }

      if (req.method === 'POST' && url.pathname === `/spawn-session`) {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.from(c));
        observedSpawnBody = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;

        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ success: true, sessionId }));
        return;
      }

      if (req.method === 'GET' && (url.pathname === '/v2/sessions' || url.pathname === '/v2/sessions/archived')) {
        sessionListRequests += 1;
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ sessions: [], nextCursor: null, hasNext: false }));
        return;
      }

      if (req.method === 'GET' && url.pathname === `/v2/sessions/${sessionId}`) {
        sessionGetAttempts += 1;
        if (sessionGetAttempts <= sessionGetNotFoundUntil) {
          res.statusCode = 404;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ error: 'Not found', path: url.pathname, message: 'Not found' }));
          return;
        }
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            session: {
              id: sessionId,
              seq: 1,
              createdAt: 1,
              updatedAt: 2,
              active: true,
              activeAt: 2,
              archivedAt: null,
              metadata: metadataCiphertext,
              metadataVersion,
              agentState: null,
              agentStateVersion: 0,
              pendingCount: 0,
              pendingVersion: 0,
              dataEncryptionKey: encodeBase64(envelope, 'base64'),
              share: null,
            }
          }),
        );
        return;
      }

      if (req.method === 'PATCH' && url.pathname === `/v2/sessions/${sessionId}`) {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.from(c));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          metadata?: { ciphertext?: unknown; expectedVersion?: unknown };
        };
        const metadata = body.metadata;
        if (!metadata || typeof metadata.ciphertext !== 'string' || metadata.expectedVersion !== metadataVersion) {
          res.statusCode = 200;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({
            success: false,
            error: 'version-mismatch',
            metadata: { version: metadataVersion, value: metadataCiphertext },
          }));
          return;
        }

        const decrypted = decryptWithDataKey(decodeBase64(metadata.ciphertext, 'base64'), dek);
        expect(decrypted?.summary?.text).toBe('My Title');
        expect(decrypted?.tag).toBe('MyTag');
        metadataCiphertext = metadata.ciphertext;
        metadataVersion += 1;
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ success: true, metadata: { version: metadataVersion } }));
        return;
      }

      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to resolve session control integration test server address');
    }

    process.env.PIGGERCODE_SERVER_URL = `http://127.0.0.1:${address.port}`;
    process.env.PIGGERCODE_WEBAPP_URL = 'http://127.0.0.1:3000';
    process.env.PIGGERCODE_HOME_DIR = happyHomeDir;
    envScope.patch({
      PIGGERCODE_PUBLIC_SERVER_URL: undefined,
      PIGGERCODE_LOCAL_SERVER_URL: undefined,
      PIGGERCODE_ACTIVE_SERVER_ID: undefined,
      PIGGERCODE_STACK_INVOKED_CWD: undefined,
      PIGGERCODE_SESSION_REQUESTED_DIRECTORY: undefined,
      PIGGERCODE_ACTIONS_SETTINGS_V1: undefined,
    });

    const { configuration, reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();

    writeDaemonState({
      pid: process.pid,
      httpPort: address.port,
      startedAt: Date.now(),
      startedWithCliVersion: configuration.currentCliVersion,
      controlToken: 'test-token',
    });

    sessionSocket = createApiSessionSocketStub({
      emit: async (event: string, args: unknown[]) => {
        if (event === 'update-metadata') {
          const [data, callback] = args as [any, ((value: unknown) => void) | undefined];
          const decrypted = decryptWithDataKey(decodeBase64(String(data?.metadata ?? ''), 'base64'), dek);
          expect(decrypted?.summary?.text).toBe('My Title');
          expect(decrypted?.tag).toBe('MyTag');
          metadataCiphertext = String(data.metadata);
          metadataVersion = 1;
          callback?.({ result: 'success', version: metadataVersion, metadata: metadataCiphertext });
          return;
        }

        if (event === SOCKET_RPC_EVENTS.CALL) {
          const [, callback] = args as [any, ((value: unknown) => void) | undefined];
          observedInitialMessageRpc = true;
          callback?.({ ok: true });
          return;
        }

        if (event === 'message') {
          const [, callback] = args as [any, ((value: unknown) => void) | undefined];
          callback?.({ ok: true, id: 'm1', seq: 1, localId: 'local-1' });
          return;
        }
      },
    });
    bindApiSessionSocketMock(mockIo, sessionSocket);
  });

  afterEach(async () => {
    await clearDaemonStateForTests();
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => (error ? reject(error) : resolve()));
      });
    }
    server = null;
    if (happyHomeDir) {
      await removeTempDir(happyHomeDir);
      happyHomeDir = '';
    }

    envScope.restore();
    envScope = createEnvKeyScope(envKeys);

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
  });

  it('returns a session_create JSON envelope and marks created=true when tag does not exist', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand([
        'create',
        '--tag', 'MyTag',
        '--title', 'My Title',
        '--prompt', 'Plan the refactor',
        '--permission-mode', 'yolo',
        '--json',
      ], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.v).toBe(1);
      expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
      expect(parsed.kind).toBe('session_create');
      expect(parsed.data?.created).toBe(true);
      expect(parsed.data?.session?.id).toBe('sess_integration_create_123');
      expect(parsed.data?.session?.tag).toBe('MyTag');
      expect(parsed.data?.session?.title).toBe('My Title');
      expect(parsed.data?.session?.active).toBe(true);
      expect(parsed.data?.session?.encryption?.type).toBe('dataKey');
      expectSpawnFirstInput(observedSpawnBody, {
        kind: 'builtInAgent',
        agentId: DEFAULT_CATALOG_AGENT_ID,
      });
      expect(observedSpawnBody).toEqual(expect.objectContaining({ permissionMode: 'yolo' }));
      expect(observedInitialMessageRpc).toBe(false);
    } finally {
      output.restore();
    }
  });

  it('starts it without going through the sessions of the account', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      expect(output.json().ok).toBe(true);
      expect(observedSpawnBody).toEqual(expect.objectContaining({ directory: process.cwd() }));
      expect(sessionListRequests).toBe(0);
    } finally {
      output.restore();
    }
  });

  it('retries fetching the spawned session until it becomes visible on the server', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();
    sessionGetNotFoundUntil = 1;

    try {
      await handleSessionCommand(['create', '--tag', 'MyTag', '--title', 'My Title', '--prompt', 'Plan the refactor', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_create');
      expect(parsed.data?.session?.id).toBe('sess_integration_create_123');
      expect(sessionGetAttempts).toBeGreaterThan(1);
    } finally {
      output.restore();
    }
  });

  it('returns success when create-time title metadata falls back after a session socket connect timeout', async () => {
    const { handleSessionCommand } = await import('./index');
    envScope.patch({ PIGGERCODE_SESSION_SOCKET_CONNECT_TIMEOUT_MS: '1' });
    sessionSocket.connect.mockImplementation(() => sessionSocket);

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--tag', 'MyTag', '--title', 'My Title', '--prompt', 'Plan the refactor', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_create');
      expect(parsed.data?.session?.id).toBe('sess_integration_create_123');
      expect(parsed.data?.session?.tag).toBe('MyTag');
      expect(parsed.data?.session?.title).toBe('My Title');
      expect(sessionSocket.connect).toHaveBeenCalled();
    } finally {
      output.restore();
    }
  });

  it('accepts --message as an alias for the initial prompt', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--tag', 'MyTag', '--title', 'My Title', '--message', 'Plan the refactor', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_create');
      expectSpawnFirstInput(observedSpawnBody, {
        kind: 'builtInAgent',
        agentId: DEFAULT_CATALOG_AGENT_ID,
      });
      expect(observedInitialMessageRpc).toBe(false);
    } finally {
      output.restore();
    }
  });

  it('accepts --agent as a single-target alias for the spawned backend target', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--agent', 'codex', '--prompt', 'Plan the refactor', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_create');
      expectSpawnFirstInput(observedSpawnBody, { kind: 'builtInAgent', agentId: 'codex' });
    } finally {
      output.restore();
    }
  });

  describe('with a launch profile', () => {
    const profileSettings = {
      profiles: [{
        id: 'router',
        name: 'Router',
        envVarRequirements: [{ name: 'ROUTER_TOKEN', kind: 'secret', required: true }],
        environmentVariables: [
          { name: 'ANTHROPIC_BASE_URL', value: '${ROUTER_URL:-https://router.example.test}' },
          { name: 'ANTHROPIC_AUTH_TOKEN', value: '${ROUTER_TOKEN}' },
        ],
        defaultPermissionModeByTargetKey: { 'agent:claude': 'safe-yolo' },
        compatibilityByTargetKey: { 'agent:claude': true, 'agent:codex': false },
        createdAt: 0,
        updatedAt: 0,
        version: '1.0.0',
      }],
      secrets: [{
        id: 'saved-1',
        name: 'Router',
        kind: 'apiKey',
        encryptedValue: { _isSecretValue: true, value: 'saved-token' },
        createdAt: 0,
        updatedAt: 0,
      }],
      secretBindingsByProfileId: { router: { ROUTER_TOKEN: 'saved-1' } },
      sessionDefaultPermissionModeByTargetKey: { 'agent:claude': 'read-only' },
    };
    const create = async (options: readonly string[]) => {
      const { handleSessionCommand } = await import('./index');
      const output = captureConsoleJsonOutput();
      try {
        await handleSessionCommand(['create', ...options, '--json'], {
          readCredentialsFn: async () => ({
            token: 'token_test',
            encryption: {
              type: 'dataKey',
              publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
              machineKey: machineKeySeed,
            },
          }),
        });
        return output.json();
      } finally {
        output.restore();
      }
    };

    it('starts the session with what the profile sets, and with its permission mode ahead of the account\'s', async () => {
      accountSettings = profileSettings;

      expect(await create(['--launch-profile', 'Router', '--env', 'EXTRA=1'])).toMatchObject({ ok: true });
      expect(observedSpawnBody).toMatchObject({
        profileId: 'router',
        permissionMode: 'safe-yolo',
        environmentVariables: {
          ANTHROPIC_BASE_URL: '${ROUTER_URL:-https://router.example.test}',
          ANTHROPIC_AUTH_TOKEN: '${ROUTER_TOKEN}',
          ROUTER_TOKEN: 'saved-token',
          EXTRA: '1',
        },
      });
    });

    it('keeps a permission mode that was typed ahead of the profile\'s, and takes the account\'s without either', async () => {
      accountSettings = profileSettings;

      await create(['--launch-profile', 'router', '--permission-mode', 'yolo']);
      expect(observedSpawnBody).toMatchObject({ permissionMode: 'yolo' });
      await create([]);
      expect(observedSpawnBody).toMatchObject({ permissionMode: 'read-only' });
      expect(observedSpawnBody).not.toHaveProperty('environmentVariables');
    });

    it.each([
      ['an unknown one', ['--launch-profile', 'nowhere'], {}, 'Unknown profile "nowhere"'],
      ['one whose secret is nowhere to be found', ['--launch-profile', 'router'], { secretBindingsByProfileId: {} }, 'ROUTER_TOKEN'],
      ['one that is not for the agent', ['--launch-profile', 'router', '--backend', 'codex'], {}, 'not compatible with codex'],
    ])('starts nothing with %s', async (_what, options, settings, reason) => {
      accountSettings = { ...profileSettings, ...settings };

      expect(await create(options)).toMatchObject({
        ok: false,
        error: { code: 'invalid_arguments', message: expect.stringContaining(reason) },
      });
      expect(observedSpawnBody).toBeNull();
    });

    it('does not put the profile\'s secrets into a request that waits for approval', async () => {
      accountSettings = {
        ...profileSettings,
        actionsSettingsV1: {
          v: 1,
          actions: { 'session.spawn_new': { approvalRequiredSurfaces: ['cli'] } },
        },
      };

      expect(await create(['--launch-profile', 'router'])).toMatchObject({
        ok: false,
        error: { code: 'unsupported', message: expect.stringContaining('approval') },
      });
      expect(observedSpawnBody).toBeNull();
    });
  });

  it('starts nothing for an agent that the account has switched off', async () => {
    accountSettings = { backendEnabledByTargetKey: { 'agent:codex': false } };
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['create', '--backend', 'codex', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      expect(output.json()).toMatchObject({ ok: false, error: { message: expect.stringContaining('codex is disabled') } });
      expect(observedSpawnBody).toBeNull();
    } finally {
      output.restore();
    }
  });

  it('accepts legacy --no-load-existing flag (ignored)', async () => {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--tag', 'MyTag', '--title', 'My Title', '--no-load-existing', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_create');
      expect(observedSpawnBody).toEqual(expect.objectContaining({
        directory: process.cwd(),
        backendTarget: { kind: 'builtInAgent', agentId: DEFAULT_CATALOG_AGENT_ID },
        spawnNonce: expect.any(String),
      }));
    } finally {
      output.restore();
    }
  });

  it('rejects multi-backend csv input for the single-target create wrapper', async () => {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--backend', 'claude,codex', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok).toBe(false);
      expect(parsed.kind).toBe('session_create');
      expect(parsed.error?.code).toBe('invalid_arguments');
      expect(parsed.error?.message).toBe(`Usage: ${SESSION_CREATE_USAGE}`);
    } finally {
      output.restore();
    }
  });
});
