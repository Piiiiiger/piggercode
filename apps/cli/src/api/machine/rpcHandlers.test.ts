import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import tweetnacl from 'tweetnacl';
import axios from 'axios';

import { RPC_METHODS } from '@piggercode/protocol/rpc';
import { sealEncryptedDataKeyEnvelopeV1, SPAWN_SESSION_ERROR_CODES, SPAWN_SESSION_ERROR_DETAIL_KINDS } from '@piggercode/protocol';
import { buildCodexAgentRuntimeDescriptor } from '@piggercode/agents';
import { encrypt, encodeBase64 } from '@/api/encryption';
import type { HttpStatusErrorWithCode } from '@/api/client/httpStatusError';
import { collectBugReportMachineDiagnosticsSnapshot } from '@/diagnostics/bugReportMachineDiagnostics';
import { removeExecutionRunMarker, writeExecutionRunMarker } from '@/daemon/executionRunRegistry';
import { logger } from '@/ui/logger';
import { registerMachineRpcHandlers } from './rpcHandlers';
import { registerMachineMemoryRpcHandlers } from './rpcHandlers.memory';
import type { Credentials } from '@/persistence';
import type { SpawnSessionOptions } from '@/rpc/handlers/registerSessionHandlers';

const { readCredentialsMock, psListMock } = vi.hoisted(() => ({
  readCredentialsMock: vi.fn<() => Promise<Credentials | null>>(async () => null),
  psListMock: vi.fn(async () => [] as any[]),
}));

const { updateSessionMetadataWithRetryMock } = vi.hoisted(() => ({
  updateSessionMetadataWithRetryMock: vi.fn(async (args: any) => ({
    version: Number(args?.rawSession?.metadataVersion ?? 0) + 1,
    metadata: (args?.updater ? args.updater({}) : {}) as Record<string, unknown>,
  })),
}));

const { createCatalogAcpBackendMock } = vi.hoisted(() => ({
  createCatalogAcpBackendMock: vi.fn(async () => null as any),
}));

const { createCodexAppServerClientMock } = vi.hoisted(() => ({
  createCodexAppServerClientMock: vi.fn(async () => ({
    request: vi.fn(async () => ({ threadId: 'codex-thread-forked' })),
    notify: vi.fn(async () => {}),
    registerRequestHandler: vi.fn(() => () => {}),
    registerNotificationHandler: vi.fn(() => () => {}),
    dispose: vi.fn(async () => {}),
  })),
}));

const { fetchServerFeaturesSnapshotMock } = vi.hoisted(() => ({
  fetchServerFeaturesSnapshotMock: vi.fn(async () => ({
    status: 'ready',
    features: {
      capabilities: {
        encryption: {
          storagePolicy: 'plaintext_only',
        },
      },
    },
  })),
}));

const {
  getDaemonSessionRunnerStatusMock,
  requestDaemonSessionConnectedServiceAuthSwitchMock,
  requestDaemonSessionRunnerRestartMock,
  restartAllDaemonSessionRunnersMock,
} = vi.hoisted(() => ({
  getDaemonSessionRunnerStatusMock: vi.fn(async (_body: unknown) => ({
    v: 1,
    sessionId: 'session-1',
    machineId: 'machine-1',
    daemonId: 'daemon-1',
    observedAtMs: 123,
    runner: {
      pid: 123,
      runtimeId: 'version:1.0.0',
      cliVersion: '1.0.0',
      entrypointVersion: '1.0.0',
      processCommandHash: 'hash-1',
      entrypointSource: 'process_command',
      startedBy: 'daemon',
      startingMode: 'remote',
    },
    daemon: {
      cliVersion: '1.1.0',
      startedWithCliVersion: '1.1.0',
      currentEntrypointVersion: 'version:1.1.0',
      currentEntrypointSource: 'launch_spec',
    },
    versionState: 'stale',
    statusSource: 'process_command_inferred',
    plannedRestart: { supported: true, eligible: true, disabledReason: null },
  })),
  requestDaemonSessionConnectedServiceAuthSwitchMock: vi.fn(async (_body: unknown) => ({
    ok: true,
    action: 'restart_requested',
  })),
  requestDaemonSessionRunnerRestartMock: vi.fn(async (_body: unknown) => ({
    ok: true,
    status: 'restarted',
    sessionId: 'session-1',
  })),
  restartAllDaemonSessionRunnersMock: vi.fn(async (_body: unknown) => ({
    ok: true,
    mode: 'force_current_cli',
    requestedCount: 1,
    restartedCount: 1,
    skippedCount: 0,
    failedCount: 0,
    results: [{ ok: true, status: 'restarted', sessionId: 'session-1' }],
  })),
}));

vi.mock('ps-list', () => ({
  default: psListMock,
}));

vi.mock('@/persistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/persistence')>();
  return {
    ...actual,
    readCredentials: readCredentialsMock,
    // Filesystem boundary: avoid noisy retries when configuration is mocked.
    readDaemonState: async () => null,
  };
});

vi.mock('@/configuration', () => ({
  configuration: {
    serverUrl: 'http://example.invalid',
    apiServerUrl: 'http://example.invalid',
    activeServerId: 'cloud',
    activeServerDir: '/tmp/happier-test-active-server',
    happyHomeDir: '/tmp/happier-test-home',
    logsDir: '/tmp',
    daemonStateFile: '/tmp/happier-test-home/daemon.state.json',
    daemonReattachCatchUpConcurrency: 0,
    isDaemonProcess: false,
  },
}));

vi.mock('@/session/metadata/updateSessionMetadataWithRetry', () => ({
  updateSessionMetadataWithRetry: updateSessionMetadataWithRetryMock,
}));

vi.mock('@/agent/acp/createCatalogAcpBackend', () => ({
  createCatalogAcpBackend: createCatalogAcpBackendMock,
}));

vi.mock('@/backends/codex/appServer/client/createCodexAppServerClient', () => ({
  createCodexAppServerClient: createCodexAppServerClientMock,
}));

vi.mock('@/features/serverFeaturesClient', () => ({
  fetchServerFeaturesSnapshot: fetchServerFeaturesSnapshotMock,
}));

vi.mock('@/daemon/controlClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/daemon/controlClient')>();
  return {
    ...actual,
    getDaemonSessionRunnerStatus: getDaemonSessionRunnerStatusMock,
    requestDaemonSessionConnectedServiceAuthSwitch: requestDaemonSessionConnectedServiceAuthSwitchMock,
    requestDaemonSessionRunnerRestart: requestDaemonSessionRunnerRestartMock,
    restartAllDaemonSessionRunners: restartAllDaemonSessionRunnersMock,
  };
});

describe('registerMachineRpcHandlers', () => {
  beforeEach(() => {
    // Many tests spy on axios.get; restore between tests so mockResolvedValueOnce
    // chains cannot leak across cases.
    vi.restoreAllMocks();
    readCredentialsMock.mockReset();
    psListMock.mockReset();
    updateSessionMetadataWithRetryMock.mockClear();
    createCatalogAcpBackendMock.mockReset();
    createCodexAppServerClientMock.mockReset();
    createCodexAppServerClientMock.mockResolvedValue({
      request: vi.fn(async () => ({ threadId: 'codex-thread-forked' })),
      notify: vi.fn(async () => {}),
      registerRequestHandler: vi.fn(() => () => {}),
      registerNotificationHandler: vi.fn(() => () => {}),
      dispose: vi.fn(async () => {}),
    } as any);
    fetchServerFeaturesSnapshotMock.mockClear();
    fetchServerFeaturesSnapshotMock.mockResolvedValue({
      status: 'ready',
      features: {
        capabilities: {
          encryption: {
            storagePolicy: 'plaintext_only',
          },
        },
      },
    } as any);
    requestDaemonSessionConnectedServiceAuthSwitchMock.mockReset();
    requestDaemonSessionConnectedServiceAuthSwitchMock.mockResolvedValue({
      ok: true,
      action: 'restart_requested',
    });
    requestDaemonSessionRunnerRestartMock.mockReset();
    requestDaemonSessionRunnerRestartMock.mockResolvedValue({
      ok: true,
      status: 'restarted',
      sessionId: 'session-1',
    });
    restartAllDaemonSessionRunnersMock.mockReset();
    restartAllDaemonSessionRunnersMock.mockResolvedValue({
      ok: true,
      mode: 'force_current_cli',
      requestedCount: 1,
      restartedCount: 1,
      skippedCount: 0,
      failedCount: 0,
      results: [{ ok: true, status: 'restarted', sessionId: 'session-1' }],
    });
    getDaemonSessionRunnerStatusMock.mockReset();
    getDaemonSessionRunnerStatusMock.mockResolvedValue({
      v: 1,
      sessionId: 'session-1',
      machineId: 'machine-1',
      daemonId: 'daemon-1',
      observedAtMs: 123,
      runner: {
        pid: 123,
        runtimeId: 'version:1.0.0',
        cliVersion: '1.0.0',
        entrypointVersion: '1.0.0',
        processCommandHash: 'hash-1',
        entrypointSource: 'process_command',
        startedBy: 'daemon',
        startingMode: 'remote',
      },
      daemon: {
        cliVersion: '1.1.0',
        startedWithCliVersion: '1.1.0',
        currentEntrypointVersion: 'version:1.1.0',
        currentEntrypointSource: 'launch_spec',
      },
      versionState: 'stale',
      statusSource: 'process_command_inferred',
      plannedRestart: { supported: true, eligible: true, disabledReason: null },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    { status: 'stopped' as const },
    { status: 'requested' as const },
    { status: 'not_found' as const },
    { status: 'incomplete' as const, reason: 'runner_exit_timeout' as const },
  ])('preserves the canonical Stop result $status at the machine RPC boundary', async (result) => {
    const registered = new Map<string, (params: unknown) => Promise<unknown>>();
    const stopSession = vi.fn(async () => result);
    registerMachineRpcHandlers({
      rpcHandlerManager: {
        registerHandler: (method: string, handler: (params: unknown) => Promise<unknown>) => {
          registered.set(method, handler);
        },
      } as any,
      handlers: {
        spawnSession: vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const)),
        stopSession: stopSession as never,
        requestShutdown: () => {},
      },
    });

    await expect(registered.get(RPC_METHODS.STOP_SESSION)?.({ sessionId: 'session-1' })).resolves.toEqual(result);
    expect(stopSession).toHaveBeenCalledWith('session-1');
  });

  it('emits ONE attribution info line per spawn/resume request carrying caller-source fields, never secrets (WAVE-E-F01)', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const)),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });
    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION)!;
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});

    // Fresh spawn with an optional requestOrigin threaded by the caller and a secret-bearing env.
    await handler({
      directory: '/tmp',
      machineId: 'machine-9',
      requestOrigin: 'ui:session-route-open',
      environmentVariables: { OPENAI_API_KEY: 'sk-super-secret-value' },
    });
    const spawnLog = info.mock.calls.find((call) => String(call[0]).includes('spawn/resume request received'));
    expect(spawnLog?.[1]).toMatchObject({
      requestType: 'spawn',
      machineId: 'machine-9',
      requestOrigin: 'ui:session-route-open',
    });
    // Values-never-logged: the env secret must never surface in the attribution telemetry.
    expect(JSON.stringify(info.mock.calls)).not.toContain('sk-super-secret-value');

    // Resume-on-open path is the exact WAVE-E-F01 shape: it must also be attributed.
    info.mockClear();
    await handler({ type: 'resume-session', directory: '/tmp', sessionId: 'sess-inactive', machineId: 'machine-9' });
    const resumeLog = info.mock.calls.find((call) => String(call[0]).includes('spawn/resume request received'));
    expect(resumeLog?.[1]).toMatchObject({ requestType: 'resume-session', sessionId: 'sess-inactive' });
  });

  it('normalizes empty modelId to undefined when spawning a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      modelId: '',
      modelUpdatedAt: 123,
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({ modelId: undefined, modelUpdatedAt: 123 }));
  });

  it('registers the connected-service auth switch machine RPC and forwards the daemon control contract', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get('daemon.sessionConnectedServiceAuth.switch');
    expect(handler).toBeDefined();

    const response = await handler!({
      sessionId: 'session-1',
      agentId: 'claude',
      bindings: {
        v: 1,
        bindingsByServiceId: {
          anthropic: {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      expectedGroupGenerationByServiceId: { anthropic: 7 },
    });

    expect(requestDaemonSessionConnectedServiceAuthSwitchMock.mock.calls[0]?.[0]).toEqual({
      sessionId: 'session-1',
      agentId: 'claude',
      bindings: {
        v: 1,
        bindingsByServiceId: {
          anthropic: {
            source: 'connected',
            selection: 'group',
            groupId: 'team',
          },
        },
      },
      expectedGroupGenerationByServiceId: { anthropic: 7 },
    });
    expect(response).toEqual({
      ok: true,
      action: 'restart_requested',
    });
  });

  it('registers session-runner restart machine RPCs and forwards daemon control contracts', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const restartHandler = registered.get(RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART);
    const restartAllHandler = registered.get(RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART_ALL);
    const statusHandler = registered.get(RPC_METHODS.DAEMON_SESSION_RUNNER_STATUS_GET);
    expect(restartHandler).toBeDefined();
    expect(restartAllHandler).toBeDefined();
    expect(statusHandler).toBeDefined();

    await expect(restartHandler!({
      sessionId: 'session-1',
      mode: 'if_stale',
      reason: 'ui_stale_runner_banner',
      expectedRunnerPid: 123,
      expectedProcessCommandHash: 'hash-1',
      expectedRunnerEntrypointIdentity: 'version:1.0.0',
    })).resolves.toEqual({ ok: true, status: 'restarted', sessionId: 'session-1' });
    expect(requestDaemonSessionRunnerRestartMock).toHaveBeenCalledWith({
      sessionId: 'session-1',
      mode: 'if_stale',
      reason: 'ui_stale_runner_banner',
      expectedRunnerPid: 123,
      expectedProcessCommandHash: 'hash-1',
      expectedRunnerEntrypointIdentity: 'version:1.0.0',
    });

    await expect(restartAllHandler!({
      mode: 'force_current_cli',
      dryRun: true,
      reason: 'daemon_restart_session_runners_command',
    })).resolves.toEqual({
      ok: true,
      mode: 'force_current_cli',
      requestedCount: 1,
      restartedCount: 1,
      skippedCount: 0,
      failedCount: 0,
      results: [{ ok: true, status: 'restarted', sessionId: 'session-1' }],
    });
    expect(restartAllDaemonSessionRunnersMock).toHaveBeenCalledWith({
      mode: 'force_current_cli',
      dryRun: true,
      reason: 'daemon_restart_session_runners_command',
    });

    await expect(statusHandler!({ sessionId: ' session-1 ' })).resolves.toMatchObject({
      sessionId: 'session-1',
      machineId: 'machine-1',
      versionState: 'stale',
    });
    expect(getDaemonSessionRunnerStatusMock).toHaveBeenCalledWith({ sessionId: 'session-1' });
  });

  it('forwards account settings version hints when spawning a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      accountSettingsVersionHint: 295,
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      accountSettingsVersionHint: 295,
    }));
  });

  it('forwards the account the person chose for the session, dropping a malformed choice', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });
    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION)!;

    const fixed = { v: 1, mode: 'profile', serviceId: 'claude-subscription', profileId: 'p-b', assignedAtMs: 10 };
    const agyAutomatic = { v: 1, mode: 'auto', assignedAtMs: 11 };
    await handler({
      directory: '/tmp',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      terminalAccountAssignmentV1: fixed,
      agyAccountAssignmentV1: agyAutomatic,
    });
    expect(spawnSession).toHaveBeenLastCalledWith(expect.objectContaining({
      terminalAccountAssignmentV1: fixed,
      agyAccountAssignmentV1: agyAutomatic,
    }));

    // An older app's local-login choice is automatic selection now.
    await handler({
      directory: '/tmp',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      terminalAccountAssignmentV1: { v: 1, mode: 'native', assignedAtMs: 12 },
    });
    expect(spawnSession.mock.calls.at(-1)?.[0]).toMatchObject({
      terminalAccountAssignmentV1: { v: 1, mode: 'auto', assignedAtMs: 12 },
    });

    await handler({
      directory: '/tmp',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      terminalAccountAssignmentV1: { v: 1, mode: 'profile', assignedAtMs: 13 },
      agyAccountAssignmentV1: { v: 1, mode: 'account', assignedAtMs: 14 },
    });
    const malformed = spawnSession.mock.calls.at(-1)?.[0] ?? {};
    expect(malformed).not.toHaveProperty('terminalAccountAssignmentV1');
    expect(malformed).not.toHaveProperty('agyAccountAssignmentV1');
  });

  it('expands ~/ in session directories before forwarding spawn requests to the daemon', async () => {
    const previousHome = process.env.HOME;
    process.env.HOME = '/Users/tester';

    try {
      const registered = new Map<string, (params: any) => Promise<any>>();
      const rpcHandlerManager = {
        registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
          registered.set(method, handler);
        },
      } as any;

      const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
      registerMachineRpcHandlers({
        rpcHandlerManager,
        handlers: {
          spawnSession,
          stopSession: async () => true,
          requestShutdown: () => {},
        },
      });

      const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
      expect(handler).toBeDefined();

      await handler!({
        directory: '~/workspace',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      });

      expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
        directory: '/Users/tester/workspace',
      }));
    } finally {
      if (previousHome === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = previousHome;
      }
    }
  });

  it('normalizes whitespace-only modelId to undefined when resuming a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      type: 'resume-session',
      directory: '/tmp',
      sessionId: 'sess_old',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      modelId: '   ',
      modelUpdatedAt: 456,
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({ modelId: undefined, modelUpdatedAt: 456 }));
  });

  it('passes through environmentVariables when resuming a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      type: 'resume-session',
      directory: '/tmp',
      sessionId: 'sess_old',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      environmentVariables: {
        PIGGERCODE_CODEX_BACKEND_MODE: 'server',
        PIGGERCODE_CODEX_SERVER_URL: 'http://127.0.0.1:4096/',
      },
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      existingSessionId: 'sess_old',
      environmentVariables: {
        PIGGERCODE_CODEX_BACKEND_MODE: 'server',
        PIGGERCODE_CODEX_SERVER_URL: 'http://127.0.0.1:4096/',
      },
    }));
  });

  it('starts the same session whether or not a request still says that it wants a terminal', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;
    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });
    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION)!;

    for (const request of [
      { directory: '/tmp', backendTarget: { kind: 'builtInAgent', agentId: 'codex' } },
      { type: 'resume-session', directory: '/tmp', sessionId: 'sess_old', backendTarget: { kind: 'builtInAgent', agentId: 'claude' } },
    ]) {
      spawnSession.mockClear();
      await handler(request);
      await handler({ ...request, nativeTerminal: true });

      expect(spawnSession).toHaveBeenCalledTimes(2);
      const [plain, saysTerminal] = spawnSession.mock.calls;
      expect(saysTerminal).toEqual(plain);
    }
  });

  it('does not forward machine rpc auth token into daemon spawn options', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      token: 'happy-account-token',
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      directory: '/tmp',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    }));
    expect(spawnSession).toHaveBeenCalledTimes(1);
    const firstSpawnCall = spawnSession.mock.calls.at(0) as readonly unknown[] | undefined;
    const firstSpawnOptions = firstSpawnCall?.[0];
    expect(firstSpawnOptions).toBeDefined();
    expect(firstSpawnOptions).not.toHaveProperty('token');
  });

  it('normalizes legacy experimentalCodexAcp spawn requests onto canonical codexBackendMode', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      experimentalCodexAcp: true,
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      directory: '/tmp',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      codexBackendMode: 'acp',
    }));
    expect(spawnSession).toHaveBeenCalledWith(expect.not.objectContaining({
      experimentalCodexAcp: true,
    }));
  });

  it('passes through mcpSelection when spawning a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      mcpSelection: {
        v: 1,
        managedServersEnabled: false,
        forceIncludeServerIds: ['portable-playwright'],
        forceExcludeServerIds: ['workspace-db'],
      },
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      mcpSelection: {
        v: 1,
        managedServersEnabled: false,
        forceIncludeServerIds: ['portable-playwright'],
        forceExcludeServerIds: ['workspace-db'],
      },
    }));
  });

  it('passes through sessionConfigOptionOverrides when spawning a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      sessionConfigOptionOverrides: {
        v: 1,
        updatedAt: 123,
        overrides: {
          speed: { updatedAt: 123, value: 'fast' },
        },
      },
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      sessionConfigOptionOverrides: {
        v: 1,
        updatedAt: 123,
        overrides: {
          speed: { updatedAt: 123, value: 'fast' },
        },
      },
    }));
  });

  it('passes canonical spawn fields through when spawning a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    const response = await handler!({
      directory: '/tmp',
      spawnNonce: 'spawn-nonce-1',
      pendingFirstInput: {
        text: 'Summarize the repo',
        localId: ' spawn-first:opaque-1 ',
        meta: { profileId: 'work' },
      },
      agentModeId: 'plan',
      agentModeUpdatedAt: 321,
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          anthropic: { source: 'connected', profileId: 'work' },
        },
      },
      connectedServicesUpdatedAt: 555,
      transcriptStorage: 'direct',
    });

    expect(response).toEqual({
      type: 'success',
      sessionId: 's1',
      pendingFirstInputAccepted: true,
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      directory: '/tmp',
      spawnNonce: 'spawn-nonce-1',
      pendingFirstInput: {
        text: 'Summarize the repo',
        localId: ' spawn-first:opaque-1 ',
        meta: { profileId: 'work' },
      },
      agentModeId: 'plan',
      agentModeUpdatedAt: 321,
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          anthropic: { source: 'connected', profileId: 'work' },
        },
      },
      connectedServicesUpdatedAt: 555,
      transcriptStorage: 'direct',
    }));
    const firstSpawnCall = spawnSession.mock.calls.at(0) as [unknown] | undefined;
    const forwardedSpawn = firstSpawnCall?.[0] as
      | {
          workspaceId?: string;
          workspaceLocationId?: string;
          workspaceCheckoutId?: string;
        }
      | undefined;
    expect(forwardedSpawn?.workspaceId).toBeUndefined();
    expect(forwardedSpawn?.workspaceLocationId).toBeUndefined();
    expect(forwardedSpawn?.workspaceCheckoutId).toBeUndefined();
  });

  it('maps duplicate in-flight daemon spawn nonce envelopes to a retryable spawn timeout error', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (): Promise<any> => ({
      success: false,
      status: 'pending',
      errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
    }));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await expect(handler!({
      directory: '/tmp',
      spawnNonce: 'spawn-nonce-pending',
    })).resolves.toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
      errorMessage: 'Session startup is still pending',
    });
  });

  it('preserves async spawn acceptance on the provider-safe RPC when the daemon session id is still pending', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({
      type: 'success' as const,
      spawnNonce: 'spawn-nonce-pending-ack',
      sessionIdStatus: 'pending' as const,
    }));
    const emitActionOperationRevision = vi.fn();
    const resolveSpawnSessionByNonce = vi.fn(async () => ({
      status: 'success' as const,
      sessionId: 'session-from-custody',
    }));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        resolveSpawnSessionByNonce,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
      deps: {
        getActionOperationScope: async () => ({ accountId: 'account-1', machineId: 'machine-1' }),
        emitActionOperationRevision,
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE);
    expect(handler).toBeDefined();

    await expect(handler!({
      directory: '/tmp',
      spawnNonce: 'spawn-nonce-pending-ack',
    })).resolves.toEqual({
      type: 'success',
      spawnNonce: 'spawn-nonce-pending-ack',
      sessionIdStatus: 'pending',
    });
    await vi.waitFor(() => expect(emitActionOperationRevision).toHaveBeenLastCalledWith(expect.objectContaining({
      requestId: 'spawn-nonce-pending-ack',
      state: 'succeeded',
      result: { type: 'success', sessionId: 'session-from-custody' },
    })));
    expect(emitActionOperationRevision.mock.calls.map(([snapshot]) => snapshot.revision)).toEqual([1, 2, 3, 4, 5]);
  });

  it('resolves accepted spawn identity before returning success on the released legacy RPC', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;
    const spawnSession = vi.fn(async () => ({
      type: 'success' as const,
      spawnNonce: 'spawn-nonce-legacy-pending',
      sessionIdStatus: 'pending' as const,
    }));
    const resolveSpawnSessionByNonce = vi.fn(async () => ({
      status: 'success' as const,
      sessionId: 'session-from-legacy-contract',
    }));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        resolveSpawnSessionByNonce,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await expect(handler!({
      directory: '/tmp',
      spawnNonce: 'spawn-nonce-legacy-pending',
    })).resolves.toEqual({
      type: 'success',
      sessionId: 'session-from-legacy-contract',
    });
    expect(resolveSpawnSessionByNonce).toHaveBeenCalledWith(
      'spawn-nonce-legacy-pending',
      expect.any(Number),
    );
    expect(spawnSession).toHaveBeenCalledTimes(1);
  });

  it('preserves structured connected-service error details from daemon spawn envelopes', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;
    const errorDetail = {
      kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.CONNECTED_SERVICE_UX_DIAGNOSTIC,
      uxDiagnostic: {
        code: 'connected_service_materialization_identity_missing',
        failurePhase: 'materialization',
        source: 'spawn_resume',
        agentId: 'codex',
        retryable: false,
        suggestedActions: ['start_fresh_under_selected_account', 'resume_current_account'],
        diagnostics: {
          reason: 'missing_identity_and_resume_state',
        },
      },
    };

    const spawnSession = vi.fn(async (): Promise<any> => ({
      success: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      error: 'connected_service_materialization_identity_missing',
      errorDetail,
    }));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await expect(handler!({
      directory: '/tmp',
      spawnNonce: 'spawn-nonce-error',
    })).resolves.toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: 'connected_service_materialization_identity_missing',
      errorDetail,
    });
  });

  it('exposes optional spawn nonce resolution through machine rpc', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const resolveSpawnSessionByNonce = vi.fn(async () => ({
      status: 'success' as const,
      sessionId: 'sess-from-nonce',
    }));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
        resolveSpawnSessionByNonce,
      },
    });

    const handler = registered.get(RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE);
    expect(handler).toBeDefined();

    const result = await handler!({ spawnNonce: ' spawn-nonce-1 ' });

    expect(result).toEqual({ status: 'success', sessionId: 'sess-from-nonce' });
    expect(resolveSpawnSessionByNonce).toHaveBeenCalledWith('spawn-nonce-1');
  });

  it('reports spawn nonce resolution as unsupported when the resolver is unavailable', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE);
    expect(handler).toBeDefined();

    await expect(handler!({ spawnNonce: 'spawn-nonce-1' })).resolves.toEqual({ status: 'unsupported' });
  });

  it('exposes only a typed completed spawn-abandon result through machine rpc', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;
    const abandonSpawnSessionByNonce = vi.fn(async () => ({
      status: 'completed' as const,
      sessionId: 'session-a',
    }));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
        abandonSpawnSessionByNonce,
      },
    });

    const handler = registered.get(RPC_METHODS.DAEMON_SPAWN_SESSION_ABANDON);
    expect(handler).toBeDefined();
    await expect(handler!({ spawnNonce: ' nonce-a ' })).resolves.toEqual({
      status: 'completed',
      sessionId: 'session-a',
    });
    expect(abandonSpawnSessionByNonce).toHaveBeenCalledWith('nonce-a');
  });

  it('passes canonical spawn fields through when resuming a session and preserves sessionId aliasing', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({
      type: 'success',
      sessionId: 'sess_old',
      runnerAcceptance: 'preexisting_or_adopted',
    } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    const response = await handler!({
      type: 'resume-session',
      sessionId: 'sess_old',
      directory: '/tmp',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      spawnNonce: 'resume-nonce-1',
      pendingFirstInput: {
        text: 'Resume from here',
        localId: ' spawn-first:opaque-resume ',
      },
      profileId: 'profile-work',
      agentModeId: 'plan',
      agentModeUpdatedAt: 654,
      terminal: {
        mode: 'tmux',
        tmux: { sessionName: 'happy', isolated: true },
      },
      windowsRemoteSessionConsole: 'visible',
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          openai: { source: 'connected', profileId: 'default' },
        },
      },
      connectedServicesUpdatedAt: 777,
      transcriptStorage: 'direct',
    });

    expect(response).toEqual({
      type: 'success',
      sessionId: 'sess_old',
      runnerAcceptance: 'preexisting_or_adopted',
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      existingSessionId: 'sess_old',
      directory: '/tmp',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      spawnNonce: 'resume-nonce-1',
      pendingFirstInput: {
        text: 'Resume from here',
        localId: ' spawn-first:opaque-resume ',
      },
      profileId: 'profile-work',
      agentModeId: 'plan',
      agentModeUpdatedAt: 654,
      terminal: {
        mode: 'tmux',
        tmux: { sessionName: 'happy', isolated: true },
      },
      windowsRemoteSessionConsole: 'visible',
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          openai: { source: 'connected', profileId: 'default' },
        },
      },
      connectedServicesUpdatedAt: 777,
      transcriptStorage: 'direct',
    }));
    const firstResumeCall = spawnSession.mock.calls.at(0) as [unknown] | undefined;
    const resumedSpawn = firstResumeCall?.[0] as
      | {
          workspaceId?: string;
          workspaceLocationId?: string;
          workspaceCheckoutId?: string;
        }
      | undefined;
    expect(resumedSpawn?.workspaceId).toBeUndefined();
    expect(resumedSpawn?.workspaceLocationId).toBeUndefined();
    expect(resumedSpawn?.workspaceCheckoutId).toBeUndefined();
  });

  it('normalizes legacy experimentalCodexAcp resume requests onto canonical codexBackendMode', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      type: 'resume-session',
      sessionId: 'sess_old',
      directory: '/tmp',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      experimentalCodexAcp: true,
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      existingSessionId: 'sess_old',
      directory: '/tmp',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      codexBackendMode: 'acp',
    }));
    expect(spawnSession).toHaveBeenCalledWith(expect.not.objectContaining({
      experimentalCodexAcp: true,
    }));
  });

  it('preserves cursor-bound user execution authorization through the production resume adapter', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;
    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    await registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION)?.({
      type: 'resume-session',
      sessionId: 'sess-paused',
      directory: '/tmp',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      initialTranscriptAfterSeq: 41,
      executionAuthorization: {
        provenance: 'user_request',
        requestId: 'message-42',
      },
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      existingSessionId: 'sess-paused',
      initialTranscriptAfterSeq: 41,
      executionAuthorization: {
        provenance: 'user_request',
        requestId: 'message-42',
      },
    }));
  });

  it('passes agentRuntimeDescriptorV1 through resume requests and derives codexBackendMode from canonical providerExtra affinity', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      type: 'resume-session',
      sessionId: 'sess_old',
      directory: '/tmp',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      agentRuntimeDescriptorV1: {
        v: 1,
        providerId: 'codex',
        provider: {
          backendMode: 'mcp',
          vendorSessionId: 'codex-session-legacy',
          providerExtra: {
            owner: 'codex',
            schemaId: 'codex.agentRuntimeDescriptorExtra',
            v: 1,
            runtimeAffinity: {
              backendMode: 'appServer',
              vendorSessionId: 'codex-session-1',
            },
          },
        },
      },
    });

    expect(spawnSession).toHaveBeenCalledTimes(1);
    const spawnArgs = (spawnSession.mock.calls as any[][])[0]?.[0];
    expect(spawnArgs).toMatchObject({
      existingSessionId: 'sess_old',
      codexBackendMode: 'appServer',
      agentRuntimeDescriptorV1: {
        v: 1,
        providerId: 'codex',
        provider: {
          backendMode: 'mcp',
          vendorSessionId: 'codex-session-legacy',
          providerExtra: {
            owner: 'codex',
            schemaId: 'codex.agentRuntimeDescriptorExtra',
            v: 1,
            runtimeAffinity: {
              backendMode: 'appServer',
              vendorSessionId: 'codex-session-1',
            },
          },
        },
      },
    });
  });

  it('normalizes invalid permissionMode to undefined when spawning a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      permissionMode: 'not-a-mode',
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: undefined }));
  });

  it('passes through valid permissionMode values when spawning a session', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({ type: 'success', sessionId: 's1' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SPAWN_HAPPY_SESSION);
    expect(handler).toBeDefined();

    await handler!({
      directory: '/tmp',
      permissionMode: 'yolo',
    });

    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: 'yolo' }));
  });

  it('registers bug report diagnostics handlers', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    expect(registered.has(RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS)).toBe(true);
    expect(registered.has(RPC_METHODS.BUGREPORT_GET_LOG_TAIL)).toBe(true);
    expect(registered.has(RPC_METHODS.BUGREPORT_UPLOAD_ARTIFACT)).toBe(true);
  });

  it('registers session log tail handler (machine-scoped)', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    expect(registered.has(RPC_METHODS.SESSION_LOG_TAIL)).toBe(true);
  });

  it('reads session log tails from paths under happyHomeDir', async () => {
    const root = '/tmp/happier-test-home';
    const logPath = join(root, 'stacks', 'stack-1', 'cli', 'logs', 'session.log');
    await mkdir(join(root, 'stacks', 'stack-1', 'cli', 'logs'), { recursive: true });
    await writeFile(logPath, 'line 1\nline 2\nline 3\n', 'utf8');

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SESSION_LOG_TAIL);
    expect(handler).toBeDefined();
    const result = await handler!({ path: logPath, maxBytes: 128 });
    expect(result).toMatchObject({ success: true });
    expect(String((result as any).tail ?? '')).toContain('line 3');
  });

  it('rejects session log tail reads for paths outside happyHomeDir', async () => {
    const sandbox = await mkdtemp(join(tmpdir(), 'rpc-sessionlog-deny-'));
    const outsideLogPath = join(sandbox, 'outside.log');
    await writeFile(outsideLogPath, 'outside log\n', 'utf8');

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get(RPC_METHODS.SESSION_LOG_TAIL);
    expect(handler).toBeDefined();
    const result = await handler!({ path: outsideLogPath, maxBytes: 2048 });
    expect(result).toMatchObject({ success: false });
    expect(String((result as any).error ?? '')).toContain('allowed');
  });

  it('registers daemon terminal handlers (disabled when explicitly configured off)', async () => {
    const prev = process.env.PIGGERCODE_DAEMON_TERMINAL_ENABLED;
    process.env.PIGGERCODE_DAEMON_TERMINAL_ENABLED = '0';

    try {
      const registered = new Map<string, (params: any) => Promise<any>>();
      const rpcHandlerManager = {
        registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
          registered.set(method, handler);
        },
      } as any;

      registerMachineRpcHandlers({
        rpcHandlerManager,
        handlers: {
          spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
          stopSession: async () => true,
          requestShutdown: () => {},
        },
      });

      const ensure = registered.get((RPC_METHODS as any).DAEMON_TERMINAL_ENSURE);
      const read = registered.get((RPC_METHODS as any).DAEMON_TERMINAL_STREAM_READ);
      const input = registered.get((RPC_METHODS as any).DAEMON_TERMINAL_INPUT);
      const resize = registered.get((RPC_METHODS as any).DAEMON_TERMINAL_RESIZE);
      const close = registered.get((RPC_METHODS as any).DAEMON_TERMINAL_CLOSE);
      const restart = registered.get((RPC_METHODS as any).DAEMON_TERMINAL_RESTART);

      expect(ensure).toBeDefined();
      expect(read).toBeDefined();
      expect(input).toBeDefined();
      expect(resize).toBeDefined();
      expect(close).toBeDefined();
      expect(restart).toBeDefined();

      expect(await ensure!({ terminalKey: 'k', cols: 80, rows: 24 })).toEqual({
        ok: false,
        errorCode: 'terminal_disabled',
        error: 'terminal_disabled',
      });

      expect(await read!({ terminalId: 't1', cursor: 0 })).toEqual({
        ok: false,
        errorCode: 'terminal_disabled',
        error: 'terminal_disabled',
      });
    } finally {
      if (typeof prev === 'string') {
        process.env.PIGGERCODE_DAEMON_TERMINAL_ENABLED = prev;
      } else {
        delete process.env.PIGGERCODE_DAEMON_TERMINAL_ENABLED;
      }
    }
  });

  it('registers daemon execution run listing handler', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    expect(registered.has((RPC_METHODS as any).DAEMON_EXECUTION_RUNS_LIST)).toBe(true);

    const runId = `run-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    try {
      await writeExecutionRunMarker({
        pid: 12345,
        happySessionId: 'sess-1',
        runId,
        callId: 'call-1',
        sidechainId: 'side-1',
        intent: 'review',
        backendId: 'claude',
        runClass: 'bounded',
        ioMode: 'request_response',
        retentionPolicy: 'ephemeral',
        status: 'running',
        startedAtMs: Date.now(),
        updatedAtMs: Date.now(),
      });

      const handler = registered.get((RPC_METHODS as any).DAEMON_EXECUTION_RUNS_LIST);
      expect(handler).toBeDefined();

      psListMock.mockResolvedValueOnce([
        { pid: 12345, name: 'node', cmd: '/secret', cpu: 1, memory: 2 },
      ]);

      const res = await handler!({});
      expect(res).toEqual(expect.objectContaining({
        runs: expect.any(Array),
      }));
      expect((res.runs as any[]).some((entry) => entry?.runId === runId)).toBe(true);

      const entry = (res.runs as any[]).find((r) => r?.runId === runId);
      expect(entry?.process?.cmd).toBeUndefined();
    } finally {
      await removeExecutionRunMarker(runId);
    }
  });

  it('resolves a pending provider-native fork spawn through nonce resolution', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({
      type: 'success',
      sessionIdStatus: 'pending',
      spawnNonce: 'nonce-abc',
    } as const));
    const resolveSpawnSessionByNonce = vi.fn()
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValueOnce({ status: 'success', sessionId: 'sess_child' });
    const emitActionOperationRevision = vi.fn();
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        resolveSpawnSessionByNonce,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
      deps: {
        getActionOperationScope: async () => ({ accountId: 'account-1', machineId: 'machine-1' }),
        emitActionOperationRevision,
      },
    } as any);

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    });

    const parentMetadataPlain = JSON.stringify({
      path: '/repo',
      flavor: 'codex',
      codexSessionId: 'codex-thread-parent',
      codexBackendMode: 'appServer',
    });
    const childMetadataPlain = JSON.stringify({ path: '/repo', flavor: 'codex' });

    const getSpy = vi.spyOn(axios, 'get');
    const postSpy = vi.spyOn(axios, 'post');
    getSpy
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_parent',
            seq: 5,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            encryptionMode: 'plain',
            metadata: parentMetadataPlain,
            metadataVersion: 7,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
          },
        },
      } as any)
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_child',
            seq: 0,
            createdAt: 10,
            updatedAt: 10,
            active: true,
            activeAt: 10,
            encryptionMode: 'plain',
            metadata: childMetadataPlain,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
          },
        },
      } as any);

    updateSessionMetadataWithRetryMock.mockClear();

    const result = await handler!({
      v: 1,
      parentSessionId: 'sess_parent',
      forkPoint: { type: 'latest' },
      strategy: 'auto',
      requestId: 'fork-request-1',
    });

    expect(result).toMatchObject({ ok: true, childSessionId: 'sess_child' });
    expect(emitActionOperationRevision).toHaveBeenLastCalledWith(expect.objectContaining({
      actionId: 'session.fork',
      requestId: 'fork-request-1',
      state: 'succeeded',
      result,
    }));
    expect(resolveSpawnSessionByNonce).toHaveBeenCalledWith(
      'nonce-abc',
      // Provider-native fork has no generic deadline; only terminal daemon
      // resolution can end custody of the already-created vendor child.
      undefined,
    );
    expect(spawnSession).toHaveBeenCalledTimes(1);
    // The child is the session that spawn started: none is created beside it.
    expect(postSpy).not.toHaveBeenCalled();
    const updater = (updateSessionMetadataWithRetryMock as any).mock.calls[0][0].updater as (m: any) => any;
    const updated = updater({
      path: '/repo',
      flavor: 'codex',
      forkV1: {
        v: 1,
        parentSessionId: 'sess_parent',
        parentCutoffSeqInclusive: 3,
        createdAtMs: 1,
        strategy: 'provider_native',
        requestId: 'fork-request-1',
      },
    });
    expect(updated.forkV1).toMatchObject({ strategy: 'provider_native' });
    // Reusing a durable request identity must keep the lineage cutoff already
    // recorded on the child, rather than rewrite it to the later latest head.
    expect(updated.forkV1).toMatchObject({
      parentCutoffSeqInclusive: 3,
      requestId: 'fork-request-1',
    });
  });

  it('fails the fork when a pending provider-native spawn reaches terminal failure', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({
      type: 'success',
      sessionIdStatus: 'pending',
      spawnNonce: 'nonce-stuck',
    } as const));
    const resolveSpawnSessionByNonce = vi.fn(async () => ({
      status: 'error' as const,
      errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK,
      errorMessage: 'Child process exited before session webhook',
    }));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        resolveSpawnSessionByNonce,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    } as any);

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    });

    const parentMetadataPlain = JSON.stringify({
      path: '/repo',
      flavor: 'codex',
      codexSessionId: 'codex-thread-parent',
      codexBackendMode: 'appServer',
    });

    const getSpy = vi.spyOn(axios, 'get');
    const postSpy = vi.spyOn(axios, 'post');
    getSpy.mockResolvedValueOnce({
      status: 200,
      data: {
        session: {
          id: 'sess_parent',
          seq: 5,
          createdAt: 1,
          updatedAt: 2,
          active: true,
          activeAt: 2,
          encryptionMode: 'plain',
          metadata: parentMetadataPlain,
          metadataVersion: 7,
          agentState: null,
          agentStateVersion: 0,
          dataEncryptionKey: null,
        },
      },
    } as any);

    const result = await handler!({
      v: 1,
      parentSessionId: 'sess_parent',
      forkPoint: { type: 'latest' },
      strategy: 'auto',
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK,
    });
    expect(spawnSession).toHaveBeenCalledTimes(1);
    // The provider already has the forked conversation, so nothing else is tried for it.
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('rejects message-level fork requests with an uncommitted seq (<= 0)', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({ type: 'success', sessionId: 'sess_child' } as const));
    const stopSession = vi.fn(async () => true);
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    });

    const parentMetadataPlain = JSON.stringify({ path: '/repo', flavor: 'claude' });

    const getSpy = vi.spyOn(axios, 'get');
    getSpy
      // fetch parent session record (for fork handler)
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_parent',
            seq: 3,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            encryptionMode: 'plain',
            metadata: parentMetadataPlain,
            metadataVersion: 7,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
          },
        },
      } as any);

    const result = await handler!({
      v: 1,
      parentSessionId: 'sess_parent',
      forkPoint: { type: 'seq', upToSeqInclusive: 0 },
      strategy: 'replay',
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    });
    expect(String((result as any).errorMessage ?? '')).toMatch(/commit|uncommit|seq/i);
    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('forks latest session via ACP session/fork when supported and parent metadata indicates ACP transport', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({
      type: 'success',
      sessionIdStatus: 'pending',
      spawnNonce: 'nonce-acp',
    } as const));
    const resolveSpawnSessionByNonce = vi.fn(async () => ({
      status: 'success' as const,
      sessionId: 'sess_child',
    }));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        resolveSpawnSessionByNonce,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    const machineKey = new Uint8Array(32).fill(11);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'dataKey', machineKey, publicKey },
    });

    const sessionEncryptionKey = new Uint8Array(32).fill(5);
    const envelope = sealEncryptedDataKeyEnvelopeV1({
      dataKey: sessionEncryptionKey,
      recipientPublicKey: publicKey,
      randomBytes: (length: number) => new Uint8Array(length).fill(7),
    });

    const parentMetadataCiphertext = encodeBase64(
      encrypt(sessionEncryptionKey, 'dataKey', {
        path: '/repo',
        flavor: 'codex',
        codexSessionId: 'codex_parent',
        agentRuntimeDescriptorV1: buildCodexAgentRuntimeDescriptor({
          backendMode: 'acp',
          vendorSessionId: 'codex_parent',
          home: 'connectedService',
          connectedServiceId: 'openai-codex',
          connectedServiceGroupId: 'happier',
          connectedServiceProfileId: 'codex1',
          homePath: '/tmp/codex-home',
        }),
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'happier',
              profileId: 'codex1',
            },
          },
        },
        connectedServicesUpdatedAt: 333,
        connectedServiceMaterializationIdentityV1: {
          v: 1,
          id: 'csm_parent_acp_identity',
          createdAtMs: 100,
        },
        acpSessionModelsV1: {
          v: 1,
          provider: 'codex',
          updatedAt: 1,
          currentModelId: 'model-1',
          availableModels: [{ id: 'model-1', name: 'Model 1' }],
        },
        permissionMode: { v: 1, mode: 'default', updatedAt: 1 },
      }),
    );

    const getSpy = vi.spyOn(axios, 'get');
    getSpy
      // fetch parent session record
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_parent',
            seq: 10,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            metadata: parentMetadataCiphertext,
            metadataVersion: 7,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: encodeBase64(envelope),
          },
        },
      } as any)
      // fetch child session record for metadata update
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_child',
            seq: 0,
            createdAt: 10,
            updatedAt: 11,
            active: true,
            activeAt: 11,
            metadata: parentMetadataCiphertext,
            metadataVersion: 3,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: encodeBase64(envelope),
          },
        },
      } as any);

    const backend = {
      loadSession: vi.fn(async () => ({ sessionId: 'codex_parent' })),
      forkSession: vi.fn(async () => ({ sessionId: 'codex_forked' })),
      dispose: vi.fn(async () => {}),
    };

    createCatalogAcpBackendMock.mockResolvedValueOnce({ backend } as any);

    const result = await handler!({
      v: 1,
      parentSessionId: 'sess_parent',
      forkPoint: { type: 'latest' },
      strategy: 'auto',
    });

    expect(backend.loadSession).toHaveBeenCalledWith('codex_parent');
    expect(backend.forkSession).toHaveBeenCalledWith({ sessionId: 'codex_parent' });

    expect(spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({
        directory: '/repo',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        approvedNewDirectoryCreation: true,
        resume: 'codex_forked',
        codexBackendMode: 'acp',
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'happier',
              profileId: 'codex1',
            },
          },
        },
        connectedServicesUpdatedAt: 333,
      }),
    );

    expect(result).toMatchObject({ ok: true, childSessionId: 'sess_child' });
    expect(resolveSpawnSessionByNonce).toHaveBeenCalledWith('nonce-acp', undefined);
    const spawnOptions = (spawnSession as any).mock.calls[0]?.[0] as any;
    expect(spawnOptions.connectedServiceMaterializationIdentityV1).toEqual(expect.objectContaining({ v: 1 }));
    expect(spawnOptions.connectedServiceMaterializationIdentityV1.id).not.toBe('csm_parent_acp_identity');
    expect(updateSessionMetadataWithRetryMock).toHaveBeenCalledTimes(1);
    const updater = (updateSessionMetadataWithRetryMock as any).mock.calls[0][0].updater as (m: any) => any;
    const updated = updater({ path: '/repo', flavor: 'codex' });
    expect(updated.codexBackendMode).toBe('acp');
    expect(updated.connectedServices).toEqual(spawnOptions.connectedServices);
    expect(updated.connectedServicesUpdatedAt).toBe(333);
    expect(updated.connectedServiceMaterializationIdentityV1).toEqual(
      spawnOptions.connectedServiceMaterializationIdentityV1,
    );
    expect(updated.forkV1).toMatchObject({ v: 1, parentSessionId: 'sess_parent', strategy: 'acp_fork_latest' });
    expect(updated.forkV1.providerHint).toMatchObject({ providerId: 'codex', backendMode: 'acp', vendorSessionId: 'codex_forked' });
  });

  it('resolves the generic native fork intent through the existing ACP-native policy', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({ type: 'success', sessionId: 'sess_child' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    const machineKey = new Uint8Array(32).fill(11);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'dataKey', machineKey, publicKey },
    });

    const sessionEncryptionKey = new Uint8Array(32).fill(5);
    const envelope = sealEncryptedDataKeyEnvelopeV1({
      dataKey: sessionEncryptionKey,
      recipientPublicKey: publicKey,
      randomBytes: (length: number) => new Uint8Array(length).fill(7),
    });

    const parentMetadataCiphertext = encodeBase64(
      encrypt(sessionEncryptionKey, 'dataKey', {
        path: '/repo',
        flavor: 'codex',
        codexSessionId: 'codex_parent',
        agentRuntimeDescriptorV1: buildCodexAgentRuntimeDescriptor({
          backendMode: 'acp',
          vendorSessionId: 'codex_parent',
          home: 'connectedService',
          connectedServiceId: 'openai-codex',
          connectedServiceGroupId: 'happier',
          connectedServiceProfileId: 'codex1',
          homePath: '/tmp/codex-home',
        }),
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'happier',
              profileId: 'codex1',
            },
          },
        },
        connectedServicesUpdatedAt: 333,
        connectedServiceMaterializationIdentityV1: {
          v: 1,
          id: 'csm_parent_acp_identity',
          createdAtMs: 100,
        },
        acpSessionModelsV1: {
          v: 1,
          provider: 'codex',
          updatedAt: 1,
          currentModelId: 'model-1',
          availableModels: [{ id: 'model-1', name: 'Model 1' }],
        },
        permissionMode: { v: 1, mode: 'default', updatedAt: 1 },
      }),
    );

    const getSpy = vi.spyOn(axios, 'get');
    getSpy
      // fetch parent session record
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_parent',
            seq: 10,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            metadata: parentMetadataCiphertext,
            metadataVersion: 7,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: encodeBase64(envelope),
          },
        },
      } as any)
      // fetch child session record for metadata update
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_child',
            seq: 0,
            createdAt: 10,
            updatedAt: 11,
            active: true,
            activeAt: 11,
            metadata: parentMetadataCiphertext,
            metadataVersion: 3,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: encodeBase64(envelope),
          },
        },
      } as any);

    const backend = {
      loadSession: vi.fn(async () => ({ sessionId: 'codex_parent' })),
      forkSession: vi.fn(async () => ({ sessionId: 'codex_forked' })),
      dispose: vi.fn(async () => {}),
    };

    createCatalogAcpBackendMock.mockResolvedValueOnce({ backend } as any);

    const result = await handler!({
      v: 1,
      parentSessionId: 'sess_parent',
      forkPoint: { type: 'latest' },
      // The fork strategy modal sends the generic user intent, never an
      // internal strategy name; the daemon owns which native path applies.
      strategy: 'native',
    });

    expect(backend.loadSession).toHaveBeenCalledWith('codex_parent');
    expect(backend.forkSession).toHaveBeenCalledWith({ sessionId: 'codex_parent' });

    expect(spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({
        directory: '/repo',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        approvedNewDirectoryCreation: true,
        resume: 'codex_forked',
        codexBackendMode: 'acp',
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'happier',
              profileId: 'codex1',
            },
          },
        },
        connectedServicesUpdatedAt: 333,
      }),
    );

    expect(result).toMatchObject({ ok: true, childSessionId: 'sess_child' });
    const spawnOptions = (spawnSession as any).mock.calls[0]?.[0] as any;
    expect(spawnOptions.connectedServiceMaterializationIdentityV1).toEqual(expect.objectContaining({ v: 1 }));
    expect(spawnOptions.connectedServiceMaterializationIdentityV1.id).not.toBe('csm_parent_acp_identity');
    expect(updateSessionMetadataWithRetryMock).toHaveBeenCalledTimes(1);
    const updater = (updateSessionMetadataWithRetryMock as any).mock.calls[0][0].updater as (m: any) => any;
    const updated = updater({ path: '/repo', flavor: 'codex' });
    expect(updated.codexBackendMode).toBe('acp');
    expect(updated.connectedServices).toEqual(spawnOptions.connectedServices);
    expect(updated.connectedServicesUpdatedAt).toBe(333);
    expect(updated.connectedServiceMaterializationIdentityV1).toEqual(
      spawnOptions.connectedServiceMaterializationIdentityV1,
    );
    expect(updated.forkV1).toMatchObject({ v: 1, parentSessionId: 'sess_parent', strategy: 'acp_fork_latest' });
    expect(updated.forkV1.providerHint).toMatchObject({ providerId: 'codex', backendMode: 'acp', vendorSessionId: 'codex_forked' });
  });

  it('propagates ACP child session fetch auth failures instead of returning a generic fork error', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({ type: 'success', sessionId: 'sess_child' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    });

    const parentMetadataPlain = JSON.stringify({
      path: '/repo',
      flavor: 'codex',
      codexSessionId: 'op_parent',
      codexBackendMode: 'acp',
    });

    const getSpy = vi.spyOn(axios, 'get');
    getSpy
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_parent',
            seq: 4,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            encryptionMode: 'plain',
            metadata: parentMetadataPlain,
            metadataVersion: 7,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
          },
        },
      } as any)
      .mockResolvedValueOnce({ status: 403, data: {} } as any);

    const backend = {
      loadSession: vi.fn(async () => ({ sessionId: 'op_parent' })),
      forkSession: vi.fn(async () => ({ sessionId: 'op_forked' })),
      dispose: vi.fn(async () => {}),
    };

    createCatalogAcpBackendMock.mockResolvedValueOnce({ backend } as any);

    await expect(
      handler!({
        v: 1,
        parentSessionId: 'sess_parent',
        forkPoint: { type: 'latest' },
        strategy: 'acp_fork_latest',
      }),
    ).rejects.toMatchObject({
      name: 'HttpStatusError',
      response: { status: 403 },
      code: 'not_authenticated',
    } satisfies Partial<HttpStatusErrorWithCode>);

    expect(getSpy).toHaveBeenCalledTimes(2);
    expect(updateSessionMetadataWithRetryMock).not.toHaveBeenCalled();
  });

  it('propagates ACP child metadata update auth failures instead of returning a generic fork error', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({ type: 'success', sessionId: 'sess_child' } as const));
    const stopSession = vi.fn(async () => true);
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    });

    const parentMetadataPlain = JSON.stringify({
      path: '/repo',
      flavor: 'codex',
      codexSessionId: 'op_parent',
      codexBackendMode: 'acp',
    });
    const childMetadataPlain = JSON.stringify({ path: '/repo', flavor: 'codex' });
    const authError = Object.assign(new Error('invalid token'), {
      data: {
        statusCode: 401,
        error: 'invalid-token',
      },
    });

    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_parent',
            seq: 4,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            encryptionMode: 'plain',
            metadata: parentMetadataPlain,
            metadataVersion: 7,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
          },
        },
      } as any)
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_child',
            seq: 0,
            createdAt: 10,
            updatedAt: 10,
            active: true,
            activeAt: 10,
            encryptionMode: 'plain',
            metadata: childMetadataPlain,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
          },
        },
      } as any);

    const backend = {
      loadSession: vi.fn(async () => ({ sessionId: 'op_parent' })),
      forkSession: vi.fn(async () => ({ sessionId: 'op_forked' })),
      dispose: vi.fn(async () => {}),
    };

    createCatalogAcpBackendMock.mockResolvedValueOnce({ backend } as any);
    updateSessionMetadataWithRetryMock.mockRejectedValueOnce(authError);

    await expect(
      handler!({
        v: 1,
        parentSessionId: 'sess_parent',
        forkPoint: { type: 'latest' },
        strategy: 'acp_fork_latest',
      }),
    ).rejects.toBe(authError);

    expect(updateSessionMetadataWithRetryMock).toHaveBeenCalledTimes(1);
    expect(stopSession).not.toHaveBeenCalled();
  });

  it('propagates ACP fork auth failures', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({ type: 'success', sessionId: 'sess_child' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    });

    const parentMetadataPlain = JSON.stringify({
      path: '/repo',
      flavor: 'codex',
      codexSessionId: 'op_parent',
      codexBackendMode: 'acp',
    });

    vi.spyOn(axios, 'get')
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_parent',
            seq: 2,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            encryptionMode: 'plain',
            metadata: parentMetadataPlain,
            metadataVersion: 7,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
          },
        },
      } as any);

    const authError = {
      name: 'HttpStatusError',
      response: { status: 401 },
      code: 'not_authenticated',
    } satisfies Partial<HttpStatusErrorWithCode>;
    const backend = {
      loadSession: vi.fn(async () => {
        throw authError;
      }),
      forkSession: vi.fn(async () => ({ sessionId: 'op_forked' })),
      dispose: vi.fn(async () => {}),
    };

    createCatalogAcpBackendMock.mockResolvedValueOnce({ backend } as any);

    await expect(
      handler!({
        v: 1,
        parentSessionId: 'sess_parent',
        forkPoint: { type: 'latest' },
        strategy: 'auto',
      }),
    ).rejects.toMatchObject(authError);

    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('uses canonical Codex ACP runtime metadata for latest-fork eligibility', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({ type: 'success', sessionId: 'sess_child' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    const machineKey = new Uint8Array(32).fill(9);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'dataKey', machineKey, publicKey },
    });

    const sessionEncryptionKey = new Uint8Array(32).fill(3);
    const envelope = sealEncryptedDataKeyEnvelopeV1({
      dataKey: sessionEncryptionKey,
      recipientPublicKey: publicKey,
      randomBytes: (length: number) => new Uint8Array(length).fill(4),
    });
    const parentMetadataCiphertext = encodeBase64(
      encrypt(sessionEncryptionKey, 'dataKey', {
        path: '/repo',
        flavor: 'codex',
        codexSessionId: 'codex_parent',
        agentRuntimeDescriptorV1: {
          v: 1,
          providerId: 'codex',
          provider: { backendMode: 'acp', vendorSessionId: 'codex_parent' },
        },
      }),
    );

    const getSpy = vi.spyOn(axios, 'get');
    getSpy
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_parent',
            seq: 4,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            metadata: parentMetadataCiphertext,
            metadataVersion: 7,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: encodeBase64(envelope),
          },
        },
      } as any)
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_child',
            seq: 0,
            createdAt: 10,
            updatedAt: 11,
            active: true,
            activeAt: 11,
            metadata: encodeBase64(encrypt(sessionEncryptionKey, 'dataKey', { path: '/repo', flavor: 'codex' })),
            metadataVersion: 3,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: encodeBase64(envelope),
          },
        },
      } as any);

    const backend = {
      loadSession: vi.fn(async () => ({ sessionId: 'codex_parent' })),
      forkSession: vi.fn(async () => ({ sessionId: 'codex_forked' })),
      dispose: vi.fn(async () => {}),
    };

    createCatalogAcpBackendMock.mockResolvedValueOnce({ backend } as any);

    const result = await handler!({
      v: 1,
      parentSessionId: 'sess_parent',
      forkPoint: { type: 'latest' },
      strategy: 'auto',
    });

    expect(backend.loadSession).toHaveBeenCalledWith('codex_parent');
    expect(backend.forkSession).toHaveBeenCalledWith({ sessionId: 'codex_parent' });
    expect(spawnSession).toHaveBeenCalledWith(
      expect.objectContaining({
        directory: '/repo',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        approvedNewDirectoryCreation: true,
        resume: 'codex_forked',
        codexBackendMode: 'acp',
      }),
    );

    expect(result).toMatchObject({ ok: true, childSessionId: 'sess_child' });
    expect(updateSessionMetadataWithRetryMock).toHaveBeenCalledTimes(1);
    const updater = (updateSessionMetadataWithRetryMock as any).mock.calls[0][0].updater as (m: any) => any;
    const updated = updater({ path: '/repo', flavor: 'codex' });
    expect(updated.codexBackendMode).toBe('acp');
    expect(updated.forkV1).toMatchObject({ v: 1, parentSessionId: 'sess_parent', strategy: 'acp_fork_latest' });
    expect(updated.forkV1.providerHint).toMatchObject({ providerId: 'codex', backendMode: 'acp', vendorSessionId: 'codex_forked' });
  });

  it.each(['auto', 'native', 'acp_fork_latest', 'replay'])(
    'starts nothing for a conversation its agent has no fork of its own for (strategy %s)',
    async (strategy) => {
      const registered = new Map<string, (params: any) => Promise<any>>();
      const spawnSession = vi.fn(async (_opts: any) => ({ type: 'success', sessionId: 'sess_child' } as const));
      registerMachineRpcHandlers({
        rpcHandlerManager: {
          registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
            registered.set(method, handler);
          },
        } as any,
        handlers: { spawnSession, stopSession: async () => true, requestShutdown: () => {} },
      });
      const machineKey = new Uint8Array(32).fill(11);
      const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
      readCredentialsMock.mockResolvedValueOnce({
        token: 'token-1',
        encryption: { type: 'dataKey', machineKey, publicKey },
      });
      vi.spyOn(axios, 'get').mockResolvedValue({
        status: 200,
        data: {
          session: {
            id: 'sess_parent',
            seq: 3,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            encryptionMode: 'plain',
            metadata: JSON.stringify({ path: '/repo', flavor: 'claude', claudeSessionId: 'claude_parent' }),
            metadataVersion: 7,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
          },
        },
      } as any);
      const postSpy = vi.spyOn(axios, 'post');

      await expect(registered.get((RPC_METHODS as any).SESSION_FORK)!({
        v: 1,
        parentSessionId: 'sess_parent',
        forkPoint: { type: 'latest' },
        strategy,
      })).resolves.toEqual({
        ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        errorMessage: 'This session cannot be forked: its agent has no fork of its own for the conversation.',
      });
      expect(createCatalogAcpBackendMock).not.toHaveBeenCalled();
      expect(postSpy).not.toHaveBeenCalled();
      expect(spawnSession).not.toHaveBeenCalled();
    },
  );

  it('forks a Codex app-server session via provider-native conversation fork', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({ type: 'success', sessionId: 'sess_child' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    });

    const parentMetadataPlain = JSON.stringify({
      path: '/repo',
      flavor: 'codex',
      codexSessionId: 'codex-thread-parent',
      codexBackendMode: 'appServer',
      agentRuntimeDescriptorV1: buildCodexAgentRuntimeDescriptor({
        backendMode: 'appServer',
        vendorSessionId: 'codex-thread-parent',
        home: 'connectedService',
        connectedServiceId: 'openai-codex',
        connectedServiceGroupId: 'happier',
        connectedServiceProfileId: 'codex1',
        homePath: '/tmp/codex-home',
      }),
      connectedServiceMaterializationIdentityV1: {
        v: 1,
        id: 'csm_parent_native_identity',
        createdAtMs: 100,
      },
      permissionMode: 'acceptEdits',
      permissionModeUpdatedAt: 123,
      modelOverrideV1: { v: 1, updatedAt: 456, modelId: 'gpt-5.4' },
    });
    const childMetadataPlain = JSON.stringify({ path: '/repo', flavor: 'codex' });

    const getSpy = vi.spyOn(axios, 'get');
    getSpy
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_parent',
            seq: 5,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            encryptionMode: 'plain',
            metadata: parentMetadataPlain,
            metadataVersion: 7,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
          },
        },
      } as any)
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_child',
            seq: 0,
            createdAt: 10,
            updatedAt: 10,
            active: true,
            activeAt: 10,
            encryptionMode: 'plain',
            metadata: childMetadataPlain,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
          },
        },
      } as any);

    updateSessionMetadataWithRetryMock.mockClear();

    const result = await handler!({
      v: 1,
      parentSessionId: 'sess_parent',
      forkPoint: { type: 'latest' },
      strategy: 'provider_native',
    });

    expect(result).toMatchObject({ ok: true, childSessionId: 'sess_child' });
    expect(createCodexAppServerClientMock).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/repo' }));
    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      directory: '/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      resume: 'codex-thread-forked',
      codexBackendMode: 'appServer',
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'happier',
            profileId: 'codex1',
          },
        },
      },
    }));
    const spawnOptions = (spawnSession as any).mock.calls[0]?.[0] as any;
    expect(spawnOptions.connectedServiceMaterializationIdentityV1).toEqual(expect.objectContaining({ v: 1 }));
    expect(spawnOptions.connectedServiceMaterializationIdentityV1.id).not.toBe('csm_parent_native_identity');
    expect(updateSessionMetadataWithRetryMock).toHaveBeenCalledTimes(1);
    const updater = (updateSessionMetadataWithRetryMock as any).mock.calls[0][0].updater as (m: any) => any;
    const updated = updater({ path: '/repo', flavor: 'codex' });
    expect(updated.codexSessionId).toBe('codex-thread-forked');
    expect(updated.codexBackendMode).toBe('appServer');
    expect(updated.connectedServices).toEqual({
      v: 1,
      bindingsByServiceId: {
        'openai-codex': {
          source: 'connected',
          selection: 'group',
          groupId: 'happier',
          profileId: 'codex1',
        },
      },
    });
    expect(updated.connectedServiceMaterializationIdentityV1).toEqual(
      spawnOptions.connectedServiceMaterializationIdentityV1,
    );
    expect(updated.forkV1).toMatchObject({
      v: 1,
      parentSessionId: 'sess_parent',
      parentCutoffSeqInclusive: 5,
      strategy: 'provider_native',
      providerHint: { providerId: 'codex', backendMode: 'appServer', vendorSessionId: 'codex-thread-forked' },
    });
  });

  it('does not dispose a Codex app-server fork after an indeterminate dispatched request', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({ type: 'success', sessionId: 'sess_child' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    });

    const request = vi.fn(async () => {
      throw new Error('request timed out after 300000ms');
    });
    const dispose = vi.fn(async () => {});
    createCodexAppServerClientMock.mockResolvedValueOnce({
      request,
      notify: vi.fn(async () => {}),
      registerRequestHandler: vi.fn(() => () => {}),
      registerNotificationHandler: vi.fn(() => () => {}),
      dispose,
    } as any);

    const parentSession = {
      id: 'sess_parent',
      seq: 5,
      createdAt: 1,
      updatedAt: 2,
      active: true,
      activeAt: 2,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        path: '/repo',
        flavor: 'codex',
        codexSessionId: 'codex-thread-parent',
        codexBackendMode: 'appServer',
      }),
      metadataVersion: 7,
      agentState: null,
      agentStateVersion: 0,
      dataEncryptionKey: null,
    };
    vi.spyOn(axios, 'get').mockResolvedValueOnce({ status: 200, data: { session: parentSession } } as any);
    const postSpy = vi.spyOn(axios, 'post').mockRejectedValue(new Error('nothing is created here'));

    const result = await handler!({
      v: 1,
      parentSessionId: 'sess_parent',
      forkPoint: { type: 'latest' },
      strategy: 'auto',
    });

    expect(result).toEqual({
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
      errorMessage: 'The native fork may have completed. Check for a new session before retrying.',
    });
    expect(request).toHaveBeenCalledTimes(1);
    // Local transport cleanup cannot undo an already-dispatched remote fork.
    expect(dispose).toHaveBeenCalledOnce();
    expect(spawnSession).not.toHaveBeenCalled();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it.each(['auto', 'provider_native'] as const)(
    'surfaces a Codex initialization failure for the %s strategy',
    async (strategy) => {
      const registered = new Map<string, (params: any) => Promise<any>>();
      const rpcHandlerManager = {
        registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
          registered.set(method, handler);
        },
      } as any;

      const spawnSession = vi.fn(async (_opts: any) => ({ type: 'success', sessionId: 'sess_child' } as const));
      registerMachineRpcHandlers({
        rpcHandlerManager,
        handlers: {
          spawnSession,
          stopSession: async () => true,
          requestShutdown: () => {},
        },
      });

      const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
      expect(handler).toBeDefined();

      readCredentialsMock.mockResolvedValueOnce({
        token: 'token-1',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
      });
      createCodexAppServerClientMock.mockRejectedValueOnce(new Error('initialize rejected'));
      vi.spyOn(axios, 'get').mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_parent',
            seq: 5,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            encryptionMode: 'plain',
            metadata: JSON.stringify({
              path: '/repo',
              flavor: 'codex',
              codexSessionId: 'codex-thread-parent',
              codexBackendMode: 'appServer',
            }),
            metadataVersion: 7,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
          },
        },
      } as any);

      const result = await handler!({
        v: 1,
        parentSessionId: 'sess_parent',
        forkPoint: { type: 'latest' },
        strategy,
      });

      expect(result).toEqual({
        ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
        errorMessage: 'initialize rejected',
      });
      expect(spawnSession).not.toHaveBeenCalled();
    },
  );

  it('accepts legacy codex flavor aliases when resolving provider-native fork support', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({ type: 'success', sessionId: 'sess_child' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    });

    const parentMetadataPlain = JSON.stringify({
      path: '/repo',
      flavor: 'openai',
      codexSessionId: 'codex-thread-parent',
      codexBackendMode: 'appServer',
      sessionModelsV1: { v: 1, provider: 'codex', updatedAt: 1, currentModelId: 'gpt-5.4', availableModels: [] },
    });
    const childMetadataPlain = JSON.stringify({ path: '/repo', flavor: 'codex' });

    const getSpy = vi.spyOn(axios, 'get');
    getSpy
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_parent',
            seq: 5,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            encryptionMode: 'plain',
            metadata: parentMetadataPlain,
            metadataVersion: 7,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
          },
        },
      } as any)
      .mockResolvedValueOnce({
        status: 200,
        data: {
          session: {
            id: 'sess_child',
            seq: 0,
            createdAt: 10,
            updatedAt: 10,
            active: true,
            activeAt: 10,
            encryptionMode: 'plain',
            metadata: childMetadataPlain,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
          },
        },
      } as any);

    const result = await handler!({
      v: 1,
      parentSessionId: 'sess_parent',
      forkPoint: { type: 'latest' },
      strategy: 'provider_native',
    });

    expect(result).toMatchObject({ ok: true, childSessionId: 'sess_child' });
    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      resume: 'codex-thread-forked',
      codexBackendMode: 'appServer',
    }));
  });

  it('fails when provider-native fork cannot load the child session metadata after spawning', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({ type: 'success', sessionId: 'sess_child' } as const));
    const stopSession = vi.fn(async () => true);
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    });

    const getSpy = vi.spyOn(axios, 'get');
    getSpy.mockResolvedValueOnce({
      status: 200,
      data: {
        session: {
          id: 'sess_parent',
          seq: 5,
          createdAt: 1,
          updatedAt: 2,
          active: true,
          activeAt: 2,
          encryptionMode: 'plain',
          metadata: JSON.stringify({
            path: '/repo',
            flavor: 'codex',
            codexSessionId: 'codex-thread-parent',
            codexBackendMode: 'appServer',
          }),
          metadataVersion: 7,
          agentState: null,
          agentStateVersion: 0,
          dataEncryptionKey: null,
        },
      },
    } as any);
    getSpy.mockRejectedValue(new Error('child session fetch failed'));

    const result = await handler!({
      v: 1,
      parentSessionId: 'sess_parent',
      forkPoint: { type: 'latest' },
      strategy: 'provider_native',
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'UNEXPECTED',
      errorMessage: 'child session fetch failed',
    });
    expect(stopSession).toHaveBeenCalledWith('sess_child');
    expect(updateSessionMetadataWithRetryMock).not.toHaveBeenCalled();
  });

  it('fails closed when session metadata does not identify a provider', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 'sess_child' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    });

    vi.spyOn(axios, 'get').mockResolvedValueOnce({
      status: 200,
      data: {
        session: {
          id: 'sess_parent',
          seq: 5,
          createdAt: 1,
          updatedAt: 2,
          active: true,
          activeAt: 2,
          encryptionMode: 'plain',
          metadata: JSON.stringify({ path: '/repo' }),
          metadataVersion: 7,
          agentState: null,
          agentStateVersion: 0,
          dataEncryptionKey: null,
        },
      },
    } as any);

    const result = await handler!({
      v: 1,
      parentSessionId: 'sess_parent',
      forkPoint: { type: 'latest' },
      strategy: 'provider_native',
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'INVALID_REQUEST',
      errorMessage: 'Session metadata missing agent flavor',
    });
  });

  it('returns the actual spawn error when explicit provider-native fork support exists but spawning fails', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async () => ({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE,
      errorMessage: 'daemon unavailable',
    } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    });

    vi.spyOn(axios, 'get').mockResolvedValueOnce({
      status: 200,
      data: {
        session: {
          id: 'sess_parent',
          seq: 5,
          createdAt: 1,
          updatedAt: 2,
          active: true,
          activeAt: 2,
          encryptionMode: 'plain',
          metadata: JSON.stringify({
            path: '/repo',
            flavor: 'codex',
            codexSessionId: 'codex-thread-parent',
            codexBackendMode: 'appServer',
          }),
          metadataVersion: 7,
          agentState: null,
          agentStateVersion: 0,
          dataEncryptionKey: null,
        },
      },
    } as any);

    const result = await handler!({
      v: 1,
      parentSessionId: 'sess_parent',
      forkPoint: { type: 'latest' },
      strategy: 'provider_native',
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE,
      errorMessage: 'daemon unavailable',
    });
  });

  it('propagates parent session fetch auth failures from fork RPC', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const spawnSession = vi.fn(async (_opts: any) => ({ type: 'success', sessionId: 'sess_child' } as const));
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession,
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const handler = registered.get((RPC_METHODS as any).SESSION_FORK);
    expect(handler).toBeDefined();

    readCredentialsMock.mockResolvedValueOnce({
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    });

    vi.spyOn(axios, 'get').mockResolvedValueOnce({ status: 403, data: {} } as any);

    await expect(
      handler!({
        v: 1,
        parentSessionId: 'sess_parent',
        forkPoint: { type: 'latest' },
        strategy: 'replay',
      }),
    ).rejects.toMatchObject({
      name: 'HttpStatusError',
      response: { status: 403 },
      code: 'not_authenticated',
    } satisfies Partial<HttpStatusErrorWithCode>);

    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('includes stack diagnostics context for bug report collection when stack env is set', async () => {
    const stackHome = await mkdtemp(join(tmpdir(), 'rpc-bugreport-stack-'));
    const stackName = 'qa-stack';
    const stackBaseDir = join(stackHome, stackName);
    const stackLogsDir = join(stackBaseDir, 'logs');
    const envPath = join(stackBaseDir, 'env');
    const runtimePath = join(stackBaseDir, 'stack.runtime.json');
    const runnerLogPath = join(stackLogsDir, 'dev.log');

    await mkdir(stackLogsDir, { recursive: true });
    await writeFile(envPath, `PIGGERCODE_STACK_STACK=${stackName}\n`, 'utf8');
    await writeFile(
      runtimePath,
      JSON.stringify({
        stackName,
        logs: {
          runner: runnerLogPath,
        },
      }, null, 2),
      'utf8',
    );
    await writeFile(runnerLogPath, 'runner output\n', 'utf8');

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const previousStackName = process.env.PIGGERCODE_STACK_STACK;
    const previousEnvPath = process.env.PIGGERCODE_STACK_ENV_FILE;
    const previousRuntimePath = process.env.PIGGERCODE_STACK_RUNTIME_STATE_PATH;
    process.env.PIGGERCODE_STACK_STACK = stackName;
    process.env.PIGGERCODE_STACK_ENV_FILE = envPath;
    process.env.PIGGERCODE_STACK_RUNTIME_STATE_PATH = runtimePath;

    try {
      registerMachineRpcHandlers({
        rpcHandlerManager,
        handlers: {
          spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
          stopSession: async () => true,
          requestShutdown: () => {},
        },
      });

      const collectHandler = registered.get(RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS);
      expect(collectHandler).toBeDefined();
      const diagnostics = await collectHandler!({});
      expect(diagnostics.stackContext?.stackName).toBe(stackName);
      expect(diagnostics.stackContext?.runtimeStatePath).toBe(runtimePath);
      expect(diagnostics.stackContext?.logCandidates).toContain(runnerLogPath);
      expect(diagnostics.doctorSnapshot).toBeDefined();
    } finally {
      if (previousStackName === undefined) {
        delete process.env.PIGGERCODE_STACK_STACK;
      } else {
        process.env.PIGGERCODE_STACK_STACK = previousStackName;
      }
      if (previousEnvPath === undefined) {
        delete process.env.PIGGERCODE_STACK_ENV_FILE;
      } else {
        process.env.PIGGERCODE_STACK_ENV_FILE = previousEnvPath;
      }
      if (previousRuntimePath === undefined) {
        delete process.env.PIGGERCODE_STACK_RUNTIME_STATE_PATH;
      } else {
        process.env.PIGGERCODE_STACK_RUNTIME_STATE_PATH = previousRuntimePath;
      }
    }
  });

  it('rejects bug report log tail reads for paths outside diagnostics candidates', async () => {
    const sandbox = await mkdtemp(join(tmpdir(), 'rpc-bugreport-deny-'));
    const outsideLogPath = join(sandbox, 'outside.log');
    await writeFile(outsideLogPath, 'outside log\n', 'utf8');

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    const logTailHandler = registered.get(RPC_METHODS.BUGREPORT_GET_LOG_TAIL);
    expect(logTailHandler).toBeDefined();
    const result = await logTailHandler!({
      path: outsideLogPath,
      maxBytes: 2048,
    });

    expect(result).toMatchObject({
      ok: false,
    });
    expect(String(result.error ?? '')).toContain('not allowed');
  });

  it('bounds UTF-8 log tails by maxBytes for allowed log paths', async () => {
    const stackHome = await mkdtemp(join(tmpdir(), 'rpc-bugreport-utf8-'));
    const stackName = 'utf8-stack';
    const stackBaseDir = join(stackHome, stackName);
    const stackLogsDir = join(stackBaseDir, 'logs');
    const envPath = join(stackBaseDir, 'env');
    const runtimePath = join(stackBaseDir, 'stack.runtime.json');
    const runnerLogPath = join(stackLogsDir, 'runner.log');

    await mkdir(stackLogsDir, { recursive: true });
    await writeFile(envPath, `PIGGERCODE_STACK_STACK=${stackName}\n`, 'utf8');
    await writeFile(
      runtimePath,
      JSON.stringify({
        stackName,
        logs: {
          runner: runnerLogPath,
        },
      }, null, 2),
      'utf8',
    );
    await writeFile(runnerLogPath, `${'😀'.repeat(2_000)}\nEND\n`, 'utf8');

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const previousStackName = process.env.PIGGERCODE_STACK_STACK;
    const previousEnvPath = process.env.PIGGERCODE_STACK_ENV_FILE;
    const previousRuntimePath = process.env.PIGGERCODE_STACK_RUNTIME_STATE_PATH;
    process.env.PIGGERCODE_STACK_STACK = stackName;
    process.env.PIGGERCODE_STACK_ENV_FILE = envPath;
    process.env.PIGGERCODE_STACK_RUNTIME_STATE_PATH = runtimePath;

    try {
      registerMachineRpcHandlers({
        rpcHandlerManager,
        handlers: {
          spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
          stopSession: async () => true,
          requestShutdown: () => {},
        },
      });

      const logTailHandler = registered.get(RPC_METHODS.BUGREPORT_GET_LOG_TAIL);
      expect(logTailHandler).toBeDefined();
      const result = await logTailHandler!({
        path: runnerLogPath,
        maxBytes: 1024,
      });

      expect(result).toMatchObject({
        ok: true,
      });
      const byteLength = Buffer.byteLength(String(result.tail ?? ''), 'utf8');
      expect(byteLength).toBeLessThanOrEqual(1024);
      expect(String(result.tail ?? '')).toContain('END');
    } finally {
      if (previousStackName === undefined) {
        delete process.env.PIGGERCODE_STACK_STACK;
      } else {
        process.env.PIGGERCODE_STACK_STACK = previousStackName;
      }
      if (previousEnvPath === undefined) {
        delete process.env.PIGGERCODE_STACK_ENV_FILE;
      } else {
        process.env.PIGGERCODE_STACK_ENV_FILE = previousEnvPath;
      }
      if (previousRuntimePath === undefined) {
        delete process.env.PIGGERCODE_STACK_RUNTIME_STATE_PATH;
      } else {
        process.env.PIGGERCODE_STACK_RUNTIME_STATE_PATH = previousRuntimePath;
      }
    }
  });

  it('ignores stack runtime runner paths outside stack logs directory', async () => {
    const stackHome = await mkdtemp(join(tmpdir(), 'rpc-bugreport-stack-scope-'));
    const stackName = 'scope-stack';
    const stackBaseDir = join(stackHome, stackName);
    const stackLogsDir = join(stackBaseDir, 'logs');
    const envPath = join(stackBaseDir, 'env');
    const runtimePath = join(stackBaseDir, 'stack.runtime.json');
    const runnerLogPath = join(stackLogsDir, 'runner.log');
    const outsideRunnerPath = join(stackHome, 'outside-runner.log');

    await mkdir(stackLogsDir, { recursive: true });
    await writeFile(envPath, `PIGGERCODE_STACK_STACK=${stackName}\n`, 'utf8');
    await writeFile(
      runtimePath,
      JSON.stringify({
        stackName,
        logs: {
          runner: outsideRunnerPath,
        },
      }, null, 2),
      'utf8',
    );
    await writeFile(runnerLogPath, 'runner output\n', 'utf8');
    await writeFile(outsideRunnerPath, 'outside output\n', 'utf8');

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    const previousStackName = process.env.PIGGERCODE_STACK_STACK;
    const previousEnvPath = process.env.PIGGERCODE_STACK_ENV_FILE;
    const previousRuntimePath = process.env.PIGGERCODE_STACK_RUNTIME_STATE_PATH;
    process.env.PIGGERCODE_STACK_STACK = stackName;
    process.env.PIGGERCODE_STACK_ENV_FILE = envPath;
    process.env.PIGGERCODE_STACK_RUNTIME_STATE_PATH = runtimePath;

    try {
      registerMachineRpcHandlers({
        rpcHandlerManager,
        handlers: {
          spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
          stopSession: async () => true,
          requestShutdown: () => {},
        },
      });

      const collectHandler = registered.get(RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS);
      expect(collectHandler).toBeDefined();
      const diagnostics = await collectHandler!({});

      expect(diagnostics.stackContext?.logCandidates).toContain(runnerLogPath);
      expect(diagnostics.stackContext?.logCandidates).not.toContain(outsideRunnerPath);
    } finally {
      if (previousStackName === undefined) {
        delete process.env.PIGGERCODE_STACK_STACK;
      } else {
        process.env.PIGGERCODE_STACK_STACK = previousStackName;
      }
      if (previousEnvPath === undefined) {
        delete process.env.PIGGERCODE_STACK_ENV_FILE;
      } else {
        process.env.PIGGERCODE_STACK_ENV_FILE = previousEnvPath;
      }
      if (previousRuntimePath === undefined) {
        delete process.env.PIGGERCODE_STACK_RUNTIME_STATE_PATH;
      } else {
        process.env.PIGGERCODE_STACK_RUNTIME_STATE_PATH = previousRuntimePath;
      }
    }
  });

  it('registers daemon memory handlers when memory worker is provided', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    registerMachineMemoryRpcHandlers({
      rpcHandlerManager,
      memoryWorker: {
        stop: () => {},
        reloadSettings: async () => {},
        ensureUpToDate: async () => {},
        getEmbeddingsDiagnostics: () => ({
          mode: 'disabled' as const,
          presetId: null,
          providerKind: null,
          modelId: null,
          runtimeState: 'unavailable' as const,
          usingFallback: false,
        }),
	        getSettings: () => ({
	          v: 1,
          enabled: false,
          enabledAtMs: 0,
          indexMode: 'hints',
          defaultScope: { type: 'global' as const },
          backfillPolicy: 'new_only' as const,
          deleteOnDisable: false,
          coveragePolicy: { type: 'full' as const },
          contentPolicy: {
            includeUserMessages: true,
            includeAssistantMessages: true,
            includeReasoning: false,
            includeToolSummaries: false,
            includeToolOutputs: false,
          },
          hints: {
            summarizerBackendId: 'claude',
            summarizerModelId: 'default',
            summarizerPermissionMode: 'no_tools',
            windowSizeMessages: 40,
            targetShardMessages: 40,
            minShardMessages: 1,
            targetShardChars: 8_000,
            maxShardChars: 12_000,
            maxSummaryChars: 500,
            paddingMessagesOnVerify: 8,
            updateMode: 'onIdle',
            idleDelayMs: 30_000,
            maxRunsPerHour: 12,
            failureBackoffBaseMs: 60_000,
            failureBackoffMaxMs: 900_000,
            maxShardsPerSession: 250,
            maxKeywords: 12,
            maxEntities: 12,
            maxDecisions: 12,
          },
	          deep: {
            recentDays: 30,
            maxChunkChars: 12_000,
            maxChunkMessages: 50,
            targetChunkMessages: 50,
            minChunkMessages: 5,
	            includeAssistantAcpMessage: true,
	            includeToolOutput: false,
	            candidateLimit: 200,
	            previewChars: 800,
	            failureBackoffBaseMs: 60_000,
	            failureBackoffMaxMs: 3_600_000,
	          },
          embeddings: {
            mode: 'disabled',
            presetId: 'balanced',
            custom: null,
            blend: {
              ftsWeight: 1,
              embeddingWeight: 1,
            },
          },
          budgets: {
            maxDiskMbLight: 64,
            maxDiskMbDeep: 512,
          },
	          worker: {
	            tickIntervalMs: 10_000,
	            inventoryRefreshIntervalMs: 60_000,
	            maxSessionsPerTick: 2,
	            sessionListPageLimit: 50,
	          },
	        }),
	        getTier1DbPath: () => null,
	        getDeepDbPath: () => null,
	      },
	    });

    expect(registered.has((RPC_METHODS as any).DAEMON_MEMORY_SEARCH)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_MEMORY_GET_WINDOW)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_MEMORY_STATUS)).toBe(true);
  });

  it('registers direct sessions handlers', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    expect(registered.has((RPC_METHODS as any).DAEMON_DIRECT_SESSIONS_CANDIDATES_LIST)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_DIRECT_SESSION_LINK_ENSURE)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_DIRECT_SESSION_ATTACH)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_DIRECT_SESSION_DETACH)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_DIRECT_SESSION_FOLLOW_POLICY_SET)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_DIRECT_SESSION_STATUS_GET)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_DIRECT_SESSION_TRANSCRIPT_PAGE)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_DIRECT_SESSION_TRANSCRIPT_READ_AFTER)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_DIRECT_SESSION_TAKEOVER)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_DIRECT_SESSION_TAKEOVER_PERSIST)).toBe(true);
  });

  it('registers session handoff handlers', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
        registered.set(method, handler);
      },
    } as any;

    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 's1' } as const),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });

    expect(registered.has((RPC_METHODS as any).DAEMON_SESSION_HANDOFF_START)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_SESSION_HANDOFF_PREPARE_TARGET)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_SESSION_HANDOFF_COMMIT)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_SESSION_HANDOFF_ABORT)).toBe(true);
    expect(registered.has((RPC_METHODS as any).DAEMON_SESSION_HANDOFF_STATUS_GET)).toBe(true);
  });

});
