import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { encodeBase64, encrypt } from '@/api/encryption';
import * as processInstanceBoundary from '@piggercode/cli-common/processInstance';
import type { Metadata } from '@/api/types';
import { access, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import psList from 'ps-list';

import { createHttpStatusError } from '@/api/client/httpStatusError';
import { resolveConnectedServiceSwitchContinuity } from '@/backends/catalog';
import { SPAWN_SESSION_ERROR_CODES } from '@/rpc/handlers/registerSessionHandlers';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { writeOlderChatBorrowedTerminalFile } from '@/testkit/backends/olderChatFiles';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { FailureReasonError } from '@/utils/errors/failureReasonError';
import {
  PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY,
  parseSessionConnectedServicesBindingsJson,
} from '@/agent/runtime/sessionConnectedServicesBindingsEnv';
import { waitForSessionWebhook } from './spawn/waitForSessionWebhook';
import { parseAndStripTerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';
import { buildTerminalMetadataFromRuntimeFlags } from '@/terminal/runtime/terminalMetadata';
import { ConnectedServiceManagementDeniedError } from './connectedServices/management/connectedServiceManagement';
import { readPendingFirstInputFromEnv } from './spawn/pendingFirstInput';
import type { ConnectedServicesMaterializationDiagnostic } from './connectedServices/materialize/providerMaterializerTypes';
import type { TerminalConnectedAccountBroker } from './connectedServices/terminalSwitch/terminalConnectedAccountBroker';
import { ConnectedServiceAuthGroupQuotaProbeIncompleteError } from './connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import {
  SPAWN_SESSION_ERROR_DETAIL_KINDS,
  accountSettingsParse,
  isConnectedServiceUxDiagnosticSpawnErrorDetail,
} from '@piggercode/protocol';
import { UsageLimitRecoveryScheduler } from './connectedServices/usageLimitRecovery/UsageLimitRecoveryScheduler';
import { RuntimeAuthRecoveryScheduler } from './connectedServices/runtimeAuth/RuntimeAuthRecoveryScheduler';
import { TemporaryThrottleRecoveryScheduler } from './connectedServices/temporaryThrottle/TemporaryThrottleRecoveryScheduler';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import type { StopSessionResult } from './sessions/stopSessionContract';
import type { TerminalHostAdapter } from '@/integrations/terminalHost/_types';
import type { BoundTerminalAttachmentInfo, TerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import {
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';

/** Only the command line asks what a terminal would drop of a start; the service takes over what it is sent. */
const getTerminalLaunchOptionCheck = async () => () => [];

type ShutdownSource = 'happier-app' | 'happier-cli' | 'os-signal' | 'exception';
type BuildHappyCliSubprocessLaunchSpec = typeof import('@/utils/spawnHappyCLI').buildHappyCliSubprocessLaunchSpec;
type CreateStopSessionInput = Parameters<typeof import('./sessions/stopSession').createStopSession>[0];
type CallSessionRpc = typeof callSessionRpc;
type ReadProcessRunState = typeof import('./processRunState').readProcessRunState;
type ReadSessionRunnerLockStatus = typeof import('./sessionRunnerLock').readSessionRunnerLockStatus;

function completeReportedSession(params: Parameters<typeof waitForSessionWebhook>[0], sessionId = 'sess_plain') {
  const completion = actualSessionWebhookOwner.waitForSessionWebhook(params);
  // Simulate receipt at the report transport boundary, retaining the real
  // waiter's key ownership, timeout, promotion and callback failure behavior.
  queueMicrotask(() => params.pidToAwaiter.get(params.pid)?.({ pid: params.pid, startedBy: 'daemon', happySessionId: sessionId }));
  return completion;
}

function createRegisteredMachine(machineId: string) {
  return {
    id: machineId,
    encryptionKey: new Uint8Array([1, 2, 3, 4]),
    encryptionVariant: 'legacy' as const,
    metadata: null,
    metadataVersion: 0,
    daemonState: null,
    daemonStateVersion: 0,
  };
}

const ORIGINAL_PLATFORM_DESCRIPTOR = Object.getOwnPropertyDescriptor(process, 'platform');

async function stubRunnerProcessCensus(agent: 'claude' | 'codex') {
  const childProcessBoundary = await import('node:child_process');
  const actualChildProcessBoundary = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  // Synthetic runner PIDs need matching OS rows, not the shared host's census.
  // Keep the real process classifier, fingerprint checks and snapshot cache.
  vi.spyOn(childProcessBoundary, 'execFileSync').mockImplementation(((file, args, options) => {
    if (file === 'ps' && Array.isArray(args) && args.includes('-p')
      && (args.includes('12345') || args.includes('23456'))) {
      const command = `/test/apps/cli/dist/index.mjs ${agent} --started-by daemon`;
      if (args.includes('stat=,ucomm=,command=')) return `S node ${command}\n`;
      if (args.includes('command=')) return `${command}\n`;
    }
    return actualChildProcessBoundary.execFileSync(file, args, options);
  }) as typeof childProcessBoundary.execFileSync);
}

// No process may start here by itself: a case that needs the real tmux client stands in for its `tmux` calls.
const { spawnChildProcess } = vi.hoisted(() => ({
  spawnChildProcess: vi.fn((command: string) => { throw new Error(`Unexpected process: ${command}`); }),
}));
const resolveConnectedServiceAuthForSpawnMock = vi.hoisted(() => vi.fn(async (): Promise<{
  env: Record<string, string>;
  cleanupOnFailure: (() => void) | null;
  cleanupOnExit: (() => void) | null;
  connectedServicesBindings?: {
    v: 1;
    bindingsByServiceId: Record<string, unknown>;
  };
  diagnostics?: readonly ConnectedServicesMaterializationDiagnostic[];
}> => ({
  env: { CLAUDE_CONFIG_DIR: '/tmp/claude-connected' },
  cleanupOnFailure: null,
  cleanupOnExit: null,
})));
// The relay's list of the account's PiggerCode logins (a network boundary): one API-key account for Codex and one
// for Claude, the accounts `withPersonsAccountChoice` names.
const listPersonsApiKeyAccounts = vi.hoisted(() => async (params: { serviceId: string }): Promise<{
  serviceId: string;
  profiles: Array<{ profileId: string; status: 'connected' | 'needs_reauth'; kind?: 'oauth' | 'token' | null }>;
}> => ({
  serviceId: params.serviceId,
  profiles: params.serviceId === 'openai' || params.serviceId === 'anthropic'
    ? [{ profileId: 'key-1', status: 'connected', kind: 'token' }]
    : [],
}));
const listConnectedServiceProfilesMock = vi.hoisted(() => vi.fn(listPersonsApiKeyAccounts));
// A Codex session as every Codex session is: on one of the person's PiggerCode accounts (the API-key account the relay
// lists), with the materialization identity recorded at its first launch.
const CODEX_SESSION_ON_ACCOUNT = {
  connectedServices: {
    v: 1,
    bindingsByServiceId: { openai: { source: 'connected', selection: 'profile', profileId: 'key-1' } },
  },
  connectedServiceMaterializationIdentityV1: { v: 1, id: 'csm_fixture_codex_session', createdAtMs: 1 },
} as const;
const updateSessionMetadataWithRetryMock = vi.hoisted(() => vi.fn(async (params: {
  rawSession: { metadataVersion?: number };
  updater: (metadata: Record<string, unknown>) => Record<string, unknown>;
}) => ({
  version: (params.rawSession.metadataVersion ?? 0) + 1,
  metadata: params.updater({}),
})));
const pendingMaterializationRpcMocks = vi.hoisted(() => {
  const ctx = { encryptionKey: new Uint8Array([1, 2, 3, 4]), encryptionVariant: 'legacy' as const };
  return {
    ctx,
    callSessionRpc: vi.fn<CallSessionRpc>(async () => ({
      ok: true,
      didMaterialize: false,
      result: { type: 'no_pending' },
    })),
    resolveSessionTransportContext: vi.fn(async () => ({
      ok: true,
      sessionId: 'sess_plain',
      rawSession: {
        id: 'sess_plain',
        active: true,
        encryptionMode: 'plain',
      },
      mode: 'plain' as const,
      ctx,
    })),
  };
});
const stopSessionMocks = vi.hoisted(() => {
  const stopSession = vi.fn<(_: string) => Promise<StopSessionResult>>(async () => ({ status: 'stopped' }));
  return {
    stopSession,
    createStopSession: vi.fn<(_: CreateStopSessionInput) => typeof stopSession>(() => stopSession),
  };
});
const disconnectedTerminalHostSupervisionMock = vi.hoisted(() => vi.fn(async () => ({
  state: 'recoverable_unservable' as const,
  reason: 'control_descriptor_missing',
})));
const claudeEndpointRecoveryBoundaryMocks = vi.hoisted(() => ({
  readTerminalAttachmentInfo: vi.fn<typeof import('@/terminal/attachment/terminalAttachmentInfo').readTerminalAttachmentInfo>(async () => null),
  removeTerminalAttachmentInfo: vi.fn<typeof import('@/terminal/attachment/terminalAttachmentInfo').removeTerminalAttachmentInfo>(async () => false),
  hasClaudeEndpointDescriptorForSession: vi.fn(async () => false),
  evaluateLiveness: vi.fn<TerminalHostAdapter['evaluateLiveness']>(async () => 'alive' as const),
  dispose: vi.fn<TerminalHostAdapter['dispose']>(async () => {}),
}));
const sessionRunnerActivityBoundaryMocks = vi.hoisted(() => ({
  readProcessRunState: vi.fn<ReadProcessRunState>(async () => 'dead'),
  readSessionRunnerLockStatus: vi.fn<ReadSessionRunnerLockStatus>(async () => ({ ok: false, reason: 'not_found' })),
}));
const ensureSessionMachineAccessKeyBindingMock = vi.hoisted(() => vi.fn(async () => {}));
const harness = vi.hoisted(() => {
  let resolveShutdown: ((value: { source: ShutdownSource; errorMessage?: string }) => void) | null = null;
  let requestShutdownRef: ((source: ShutdownSource, errorMessage?: string) => void) | null = null;
  let spawnSessionRef: ((options: any, hooks?: any) => Promise<any>) | null = null;
  let spawnSessionAsSentRef: ((options: any, hooks?: any) => Promise<any>) | null = null;
  let stopSessionRef: ((sessionId: string) => Promise<import('./sessions/stopSessionContract').StopSessionResult>) | null = null;
  let prepareStopSessionRef: ((child: any) => Promise<void> | void) | null = null;
  let beforeShutdownRef: (() => Promise<void>) | null = null;
  let isShuttingDownRef: (() => boolean) | null = null;
  let turnLifecycleHandlerRef: ((input: {
    sessionId: string;
    event: string;
    terminalStatus?: string;
    turnId?: string;
  }) => Promise<unknown>) | null = null;
  let resolveSpawnSessionByNonceRef: ((spawnNonce: string) => Promise<unknown> | unknown) | null = null;
  let onSessionStartFailedRef: ((failure: { pid: number; errorMessage: string }) => void) | null = null;
  let sessionRunnerStatusHandlerRef: ((input: { sessionId: string }) => Promise<any>) | null = null;
  let terminalAccountSessionHandlerRef: TerminalConnectedAccountBroker['handleSession'] | null = null;

  // Codex and Claude launch only on a PiggerCode account (never the machine's own CLI login). A launch request here
  // that names none stands for one whose account the person chose in the app: the API-key account the relay lists.
  // Tests about the account choice send their request as it is (`waitForSpawnSessionRegistration({ asSent: true })`).
  const withPersonsAccountChoice = (options: any): any => {
    const agentId = options?.backendTarget?.kind === 'builtInAgent' ? options.backendTarget.agentId : null;
    const serviceId = agentId === 'codex' ? 'openai' : agentId === 'claude' ? 'anthropic' : null;
    if (!serviceId || options.connectedServices !== undefined || options.terminalAccountAssignmentV1 !== undefined) {
      return options;
    }
    return {
      ...options,
      terminalAccountAssignmentV1: { v: 1, mode: 'profile', serviceId, profileId: 'key-1', assignedAtMs: 1 },
    };
  };

  const createDaemonShutdownController = vi.fn(() => {
    const resolvesWhenShutdownRequested = new Promise<{ source: ShutdownSource; errorMessage?: string }>((resolve) => {
      resolveShutdown = resolve;
    });
    const requestShutdown = (source: ShutdownSource, errorMessage?: string) => {
      resolveShutdown?.({ source, errorMessage });
    };
    requestShutdownRef = requestShutdown;
    return {
      requestShutdown,
      resolvesWhenShutdownRequested,
    };
  });

  const apiMachine = {
    recoverDaemonTerminalSessionMutationJournals: vi.fn(async () => {}),
    enqueueDaemonTerminalExactTurnEnd: vi.fn(async () => {}),
    setRPCHandlers: vi.fn(),
    onUpdate: vi.fn(),
    onAccountSettingsVersionHint: vi.fn(() => () => {}),
    onConnectedServicesProjectionChange: vi.fn(() => () => {}),
    onConnectionStateChange: vi.fn(() => () => {}),
    onMachineTransferEnvelope: vi.fn(() => () => {}),
    sendMachineTransferEnvelope: vi.fn(async () => {}),
    connect: vi.fn(),
    updateMachineMetadata: vi.fn(async () => {}),
    updateDaemonState: vi.fn(async () => {}),
    awaitPendingRpcRequests: vi.fn(async () => {}),
    getActiveRpcHandlerExecutions: vi.fn(() => []),
    shutdown: vi.fn(),
  };

  return {
    apiMachine,
    createDaemonShutdownController,
    requestShutdown: (source: ShutdownSource) => requestShutdownRef?.(source),
    setSpawnSession: (fn: (options: any, hooks?: any) => Promise<any>) => {
      spawnSessionAsSentRef = fn;
      spawnSessionRef = (options, hooks) => fn(withPersonsAccountChoice(options), hooks);
    },
    getSpawnSession: () => spawnSessionRef,
    getSpawnSessionAsSent: () => spawnSessionAsSentRef,
    setResolveSpawnSessionByNonce: (fn: (spawnNonce: string) => Promise<unknown> | unknown) => {
      resolveSpawnSessionByNonceRef = fn;
    },
    getResolveSpawnSessionByNonce: () => resolveSpawnSessionByNonceRef,
    setOnSessionStartFailed: (fn: typeof onSessionStartFailedRef) => {
      onSessionStartFailedRef = fn;
    },
    getOnSessionStartFailed: () => onSessionStartFailedRef,
    setSessionRunnerStatusHandler: (fn: (input: { sessionId: string }) => Promise<any>) => {
      sessionRunnerStatusHandlerRef = fn;
    },
    getSessionRunnerStatusHandler: () => sessionRunnerStatusHandlerRef,
    setTerminalAccountSessionHandler: (fn: TerminalConnectedAccountBroker['handleSession']) => {
      terminalAccountSessionHandlerRef = fn;
    },
    getTerminalAccountSessionHandler: () => terminalAccountSessionHandlerRef,
    setStopSession: (fn: (sessionId: string) => Promise<import('./sessions/stopSessionContract').StopSessionResult>) => {
      stopSessionRef = fn;
    },
    getStopSession: () => stopSessionRef,
    setPrepareStopSession: (fn: (child: any) => Promise<void> | void) => {
      prepareStopSessionRef = fn;
    },
    getPrepareStopSession: () => prepareStopSessionRef,
    setBeforeShutdown: (fn: () => Promise<void>) => {
      beforeShutdownRef = fn;
    },
    getBeforeShutdown: () => beforeShutdownRef,
    setIsShuttingDown: (fn: () => boolean) => {
      isShuttingDownRef = fn;
    },
    getIsShuttingDown: () => isShuttingDownRef,
    setTurnLifecycleHandler: (fn: (input: {
      sessionId: string;
      event: string;
      terminalStatus?: string;
    }) => Promise<unknown>) => {
      turnLifecycleHandlerRef = fn;
    },
    getTurnLifecycleHandler: () => turnLifecycleHandlerRef,
    resetControlRefs: () => {
      spawnSessionRef = null;
      spawnSessionAsSentRef = null;
      stopSessionRef = null;
      prepareStopSessionRef = null;
      beforeShutdownRef = null;
      isShuttingDownRef = null;
      turnLifecycleHandlerRef = null;
      resolveSpawnSessionByNonceRef = null;
      onSessionStartFailedRef = null;
      sessionRunnerStatusHandlerRef = null;
      terminalAccountSessionHandlerRef = null;
    },
  };
});

/** The daemon's spawn handler; `asSent` sends each request exactly as given, without the person's account choice. */
async function waitForSpawnSessionRegistration(options: Readonly<{ asSent?: boolean }> = {}) {
  const read = () => (options.asSent ? harness.getSpawnSessionAsSent() : harness.getSpawnSession());
  let spawnSession = read();
  for (let attempt = 0; attempt < 500 && !spawnSession; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    spawnSession = read();
  }
  if (!spawnSession) {
    throw new Error('Expected spawnSession to be registered');
  }
  return spawnSession;
}

vi.mock('@/api/api', () => ({
  ApiClient: {
    create: vi.fn(async () => ({
      machineSyncClient: () => harness.apiMachine,
      listConnectedServiceProfiles: listConnectedServiceProfilesMock,
    })),
  },
  isMachineContentPublicKeyMismatchError: vi.fn(() => false),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: spawnChildProcess,
  };
});

vi.mock('ps-list', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ps-list')>();
  return { ...actual, default: vi.fn(actual.default) };
});

vi.mock('@/api/machine/ensureMachineRegistered', () => ({
  ensureMachineRegistered: vi.fn(async ({ machineId }: { machineId: string }) => ({
    machineId,
    didRotateMachineId: false,
    machine: createRegisteredMachine(machineId),
  })),
}));

vi.mock('@/api/session/ensureSessionMachineAccessKeyBinding', () => ({
  ensureSessionMachineAccessKeyBinding: ensureSessionMachineAccessKeyBindingMock,
}));

vi.mock('@/ui/logger', () => ({
  logger: {
    debug: vi.fn(),
    debugLargeJson: vi.fn(),
    info: vi.fn(),
    infoFile: vi.fn(),
    warn: vi.fn(),
    warnFile: vi.fn(),
    logFilePath: '/tmp/piggercode-daemon.log',
  },
}));

vi.mock('@/ui/auth', () => ({
  authAndSetupMachineIfNeeded: vi.fn(async () => ({
    credentials: {
      token: 'token-daemon',
      encryption: { type: 'dataKey', publicKey: new Uint8Array(32).fill(1), machineKey: new Uint8Array(32).fill(2) },
    },
    machineId: 'machine-1',
  })),
}));

vi.mock('@/configuration', () => ({
  configuration: {
    privateKeyFile: '/tmp/key',
    happyHomeDir: '/tmp/happy-home',
    activeServerDir: '/tmp/happy-home/servers/active',
    activeServerId: 'test-server',
    apiServerUrl: 'http://localhost:9999',
    currentCliVersion: '0.0.0-test',
    installationIdentityFile: '/tmp/happy-home/installation-identity.json',
    publicReleaseRing: 'stable',
    serverUrl: 'http://localhost:9999',
    webappUrl: 'http://localhost:9999',
    daemonSpawnExistingSessionWaitForExitMs: 5_000,
    daemonSpawnExistingSessionWaitForExitPollIntervalMs: 50,
    daemonReattachCatchUpConcurrency: 4,
    daemonStopSessionWaitForExitMs: 15_000,
    daemonStopSessionWaitForExitPollIntervalMs: 100,
    claudeUnifiedTerminalHostActionTimeoutMs: 15_000,
  },
}));

vi.mock('@/integrations/caffeinate', () => ({
  startCaffeinate: vi.fn(() => false),
  stopCaffeinate: vi.fn(async () => {}),
}));

vi.mock('@/ui/doctor', () => ({
  getEnvironmentInfo: vi.fn(() => ({})),
}));

const sessionRespawnManagerCapture = vi.hoisted(() => {
  const capture = {
    instances: [] as Array<{
      markStopRequested: ReturnType<typeof vi.fn>;
      clearStopRequested: ReturnType<typeof vi.fn>;
      handleUnexpectedExit: ReturnType<typeof vi.fn>;
      __params: {
        enabled: boolean;
        spawnSession: (options: import('@/rpc/handlers/registerSessionHandlers').SpawnSessionOptions) => Promise<unknown>;
        onRespawnSuccess?: (input: { sessionId: string; previousPid: number; result: unknown }) => void;
        onRespawnTerminal?: (input: {
          sessionId: string;
          previousPid: number;
          reason: string;
          detail?: string;
        }) => void;
      };
    }>,
    createSessionRunnerRespawnManager: vi.fn((params: {
      enabled: boolean;
      spawnSession: (options: import('@/rpc/handlers/registerSessionHandlers').SpawnSessionOptions) => Promise<unknown>;
      onRespawnSuccess?: (input: { sessionId: string; previousPid: number; result: unknown }) => void;
      onRespawnTerminal?: (input: {
        sessionId: string;
        previousPid: number;
        reason: string;
        detail?: string;
      }) => void;
    }) => {
      const manager = {
        markStopRequested: vi.fn(),
        clearStopRequested: vi.fn(),
        handleUnexpectedExit: vi.fn(),
        __params: params,
      };
      capture.instances.push(manager);
      return manager;
    }),
  };
  return capture;
});
const sessionRegistryCapture = vi.hoisted(() => ({
  clearSessionMarkerConnectedServiceRestartIntent: vi.fn(async (_pid: number) => {}),
  refreshSessionMarkerRespawn: vi.fn(async () => {}),
  removeSessionMarker: vi.fn(async (_pid: number) => {}),
  writeSessionMarker: vi.fn<typeof import('./sessionRegistry').writeSessionMarker>(async () => {}),
}));
const acceptedMarkerBoundary = vi.hoisted(() => ({
  beforeCommit: null as ((target: unknown) => Promise<void>) | null,
  afterCommit: null as ((target: unknown) => Promise<void>) | null,
}));
// Gate only the atomic filesystem commit; marker serialization and webhook owners stay real.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, rename: async (...args: Parameters<typeof actual.rename>) => {
    await acceptedMarkerBoundary.beforeCommit?.(args[1]);
    const result = await actual.rename(...args);
    await acceptedMarkerBoundary.afterCommit?.(args[1]);
    return result;
  } };
});
const orphanedStartupSessionEndsCapture = vi.hoisted(() => ({
  publishOrphanedStartupSessionEnds: vi.fn((_params: {
    orphanedDeadDaemonSessions: ReadonlyArray<{ sessionId: string; pid: number }>;
  }) => {}),
}));
const providerActivityRecorderCapture = vi.hoisted(() => ({
  record: vi.fn(async () => {}),
  createConnectedServiceProviderActivityProofRecorder: vi.fn(() => providerActivityRecorderCapture.record),
}));

vi.mock('@/utils/spawnHappyCLI', () => ({
  buildHappyCliSubprocessLaunchSpec: vi.fn<BuildHappyCliSubprocessLaunchSpec>((args) => ({
    runtime: 'node', filePath: '/test/admitted-happier', args: [...args],
  })),
}));

vi.mock('./processSupervision/sessionRunnerRespawn', () => ({
  createSessionRunnerRespawnManager: sessionRespawnManagerCapture.createSessionRunnerRespawnManager,
}));

vi.mock('./sessionRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sessionRegistry')>();
  return {
    ...actual,
    clearSessionMarkerConnectedServiceRestartIntent:
      sessionRegistryCapture.clearSessionMarkerConnectedServiceRestartIntent,
    refreshSessionMarkerRespawn: sessionRegistryCapture.refreshSessionMarkerRespawn,
    removeSessionMarker: sessionRegistryCapture.removeSessionMarker,
    writeSessionMarker: sessionRegistryCapture.writeSessionMarker,
  };
});

vi.mock('./sessions/publishOrphanedStartupSessionEnds', () => ({
  publishOrphanedStartupSessionEnds: orphanedStartupSessionEndsCapture.publishOrphanedStartupSessionEnds,
}));

vi.mock('./connectedServices/recovery/providerActivityProofRecorder', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./connectedServices/recovery/providerActivityProofRecorder')>();
  return {
    ...actual,
    createConnectedServiceProviderActivityProofRecorder:
      providerActivityRecorderCapture.createConnectedServiceProviderActivityProofRecorder,
  };
});

vi.mock('@/backends/catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/backends/catalog')>();
  return {
    ...actual,
    AGENTS: {
      ...actual.AGENTS,
      codex: {
        ...actual.AGENTS.codex,
        id: 'codex',
        cliSubcommand: 'codex',
        vendorResumeSupport: 'supported',
      },
      claude: {
        ...actual.AGENTS.claude,
        id: 'claude',
        cliSubcommand: 'claude',
        vendorResumeSupport: 'supported',
      },
    },
    requireCatalogEntry: vi.fn((agentId: string = 'codex') => ({
      id: agentId === 'claude' ? 'claude' : 'codex',
      cliSubcommand: agentId === 'claude' ? 'claude' : 'codex',
      vendorResumeSupport: 'supported',
    })),
    getVendorResumeSupport: vi.fn(async () => () => true),
    resolveConnectedServiceSwitchContinuity: vi.fn(async (_agentId: string, { serviceId }: { serviceId: string }) => (
      serviceId === 'anthropic' || serviceId === 'claude-subscription'
        ? { mode: 'restart_same_home' }
        : { mode: 'unsupported', reason: 'unsupported_service' }
    )),
    resolveAgentCliSubcommand: vi.fn((agentId: string = 'codex') => (agentId === 'claude' ? 'claude' : 'codex')),
    resolveCatalogAgentId: vi.fn((agentId: string = 'codex') => (agentId === 'claude' ? 'claude' : 'codex')),
    resolveCatalogAgentIdForCliSubcommand: vi.fn((subcommand: string) => {
      const normalized = subcommand.trim();
      return normalized === 'claude' ? 'claude' : 'codex';
    }),
  };
});

vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  writeDaemonState: vi.fn(),
  writeDaemonStateIfLockOwned: vi.fn(() => true),
  writeConnectedServiceBrokerState: vi.fn(),
  acquireDaemonLock: vi.fn(async () => ({ release: vi.fn(async () => {}) })),
  releaseDaemonLock: vi.fn(async () => {}),
  readCredentials: vi.fn(async () => null),
  readSettings: vi.fn(async () => ({})),
}));

vi.mock('@/session/metadata/updateSessionMetadataWithRetry', () => ({
  updateSessionMetadataWithRetry: updateSessionMetadataWithRetryMock,
}));

// The relay's account profile (a network boundary), read when a session on an account reports ready: no account
// groups and no credential revisions to apply here.
vi.mock('@/api/accountProfile', () => ({
  fetchAccountProfile: async () => ({
    connectedServicesV2: [],
    connectedServiceCredentialRevisionsV1: [],
  }),
}));

vi.mock('./connectedServices/resolveConnectedServiceAuthForSpawn', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./connectedServices/resolveConnectedServiceAuthForSpawn')>();
  return {
    ...actual,
    resolveConnectedServiceAuthForSpawn: resolveConnectedServiceAuthForSpawnMock,
  };
});

vi.mock('./controlClient', () => ({
  cleanupDaemonState: vi.fn(async () => {}),
  forceStopKnownDaemonPid: vi.fn(async () => {}),
  isDaemonRunningCurrentlyInstalledHappyVersion: vi.fn(async () => false),
  resolveDaemonSpawnSessionByNonce: vi.fn(async () => ({ status: 'not_found' as const })),
  stopDaemon: vi.fn(async () => {}),
}));

vi.mock('@/daemon/ownership/evaluateCurrentDaemonOwner', () => ({
  evaluateCurrentDaemonOwner: vi.fn(async () => ({ kind: 'none' })),
}));

vi.mock('@/daemon/ownership/daemonServiceInventory', () => ({
  evaluateDaemonStartupServiceConflict: vi.fn(async () => ({ kind: 'none' })),
}));

vi.mock('./controlServer', () => ({
  startDaemonControlServer: vi.fn(async ({
    spawnSession,
    stopSession,
    prepareStopSession,
    beforeShutdown,
    isShuttingDown,
    handleConnectedServiceTurnLifecycle,
    resolveSpawnSessionByNonce,
    onSessionStartFailed,
    handleSessionRunnerStatusGet,
    handleTerminalAccountSession,
  }: {
    spawnSession: (options: any) => Promise<any>;
    stopSession: (sessionId: string) => Promise<import('./sessions/stopSessionContract').StopSessionResult>;
    prepareStopSession?: (child: any) => Promise<void> | void;
    beforeShutdown?: () => Promise<void>;
    isShuttingDown?: () => boolean;
    handleConnectedServiceTurnLifecycle?: (input: {
      sessionId: string;
      event: string;
      terminalStatus?: string;
    }) => Promise<unknown>;
    resolveSpawnSessionByNonce?: (spawnNonce: string) => Promise<unknown> | unknown;
    onSessionStartFailed?: Parameters<typeof harness.setOnSessionStartFailed>[0];
    handleSessionRunnerStatusGet?: (input: { sessionId: string }) => Promise<any>;
    handleTerminalAccountSession?: TerminalConnectedAccountBroker['handleSession'];
  }) => {
    harness.setOnSessionStartFailed(onSessionStartFailed ?? null);
    harness.setSpawnSession(spawnSession);
    harness.setStopSession(stopSession);
    if (prepareStopSession) {
      harness.setPrepareStopSession(prepareStopSession);
    }
    if (beforeShutdown) {
      harness.setBeforeShutdown(beforeShutdown);
    }
    if (isShuttingDown) {
      harness.setIsShuttingDown(isShuttingDown);
    }
    if (handleConnectedServiceTurnLifecycle) {
      harness.setTurnLifecycleHandler(handleConnectedServiceTurnLifecycle);
    }
    if (resolveSpawnSessionByNonce) {
      harness.setResolveSpawnSessionByNonce(resolveSpawnSessionByNonce);
    }
    if (handleSessionRunnerStatusGet) {
      harness.setSessionRunnerStatusHandler(handleSessionRunnerStatusGet);
    }
    if (handleTerminalAccountSession) {
      harness.setTerminalAccountSessionHandler(handleTerminalAccountSession);
    }
    return {
      port: 43210,
      stop: vi.fn(async () => {}),
    };
  }),
}));

vi.mock('./sessions/reattachFromMarkers', () => ({
  reattachTrackedSessionsFromMarkers: vi.fn(async () => ({
    orphanedDeadDaemonSessions: [],
    connectedServiceRestartIntents: [],
  })),
}));

vi.mock('./sessions/disconnectedTerminalHostSupervision', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sessions/disconnectedTerminalHostSupervision')>();
  return {
    ...actual,
    superviseDisconnectedTerminalHostCandidate: disconnectedTerminalHostSupervisionMock,
  };
});

type WriteTerminalAttachmentInfo = typeof import('@/terminal/attachment/terminalAttachmentInfo').writeTerminalAttachmentInfo;
async function recordBoundWindow({ sessionId, attachmentId, handle, terminal }: Parameters<WriteTerminalAttachmentInfo>[0]): ReturnType<WriteTerminalAttachmentInfo> {
  if (!attachmentId || !handle) throw new Error('Expected the exact window of the started session');
  const exactId = attachmentId as BoundTerminalAttachmentInfo['attachmentId'];
  return { version: 2, attachmentId: exactId, sessionId, handle: { ...handle, attachmentId: exactId }, terminal, updatedAt: 1 };
}

vi.mock('@/terminal/attachment/terminalAttachmentInfo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/terminal/attachment/terminalAttachmentInfo')>();
  return {
    ...actual,
    readTerminalAttachmentInfo: claudeEndpointRecoveryBoundaryMocks.readTerminalAttachmentInfo,
    removeTerminalAttachmentInfo: claudeEndpointRecoveryBoundaryMocks.removeTerminalAttachmentInfo,
    writeTerminalAttachmentInfo: vi.fn(recordBoundWindow),
  };
});

vi.mock('@/backends/claude/endpointRecovery/claudeEndpointArtifacts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/backends/claude/endpointRecovery/claudeEndpointArtifacts')>();
  return {
    ...actual,
    hasClaudeEndpointDescriptorForSession: claudeEndpointRecoveryBoundaryMocks.hasClaudeEndpointDescriptorForSession,
  };
});

vi.mock('@/integrations/terminalHost/defaultRegistry', async importOriginal => ({
  ...await importOriginal<typeof import('@/integrations/terminalHost/defaultRegistry')>(),
  createDefaultTerminalHostRegistry: vi.fn(async () => ({
    zellij: {
      kind: 'zellij' as const,
      evaluateLiveness: vi.fn(async () => 'alive' as const),
      dispose: vi.fn(async () => {}),
    },
    herdr: {
      kind: 'herdr' as const,
      evaluateLiveness: vi.fn(async () => 'alive' as const),
      dispose: vi.fn(async () => {}),
    },
  })),
}));

vi.mock('./sessions/onHappySessionWebhook', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sessions/onHappySessionWebhook')>();
  return { ...actual, createOnHappySessionWebhook: vi.fn(actual.createOnHappySessionWebhook) };
});

vi.mock('./processRunState', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./processRunState')>();
  return {
    ...actual,
    readProcessRunState: sessionRunnerActivityBoundaryMocks.readProcessRunState,
  };
});

vi.mock('./sessionRunnerLock', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sessionRunnerLock')>();
  return {
    ...actual,
    readSessionRunnerLockStatus: sessionRunnerActivityBoundaryMocks.readSessionRunnerLockStatus,
  };
});

vi.mock('@/session/transport/rpc/sessionRpc', () => ({
  callSessionRpc: pendingMaterializationRpcMocks.callSessionRpc,
}));

vi.mock('@/session/services/resolveSessionTransportContext', () => ({
  resolveSessionTransportContext: pendingMaterializationRpcMocks.resolveSessionTransportContext,
}));

vi.mock('./sessions/onChildExited', () => ({
  createOnChildExited: vi.fn(() => vi.fn()),
}));

vi.mock('./sessions/stopSession', () => ({
  createStopSession: stopSessionMocks.createStopSession,
}));

vi.mock('./sessions/resolveSpawnWebhookResult', () => ({
  resolveSpawnWebhookResult: vi.fn(({ result }: { result: any }) => result),
}));

vi.mock('./lifecycle/heartbeat', () => ({
  startDaemonHeartbeatLoop: vi.fn(() => setInterval(() => {}, 60_000)),
}));

vi.mock('@/projectPath', () => ({
  projectPath: vi.fn(() => '/tmp/project'),
}));

vi.mock('@/runtime/assets/resolveCliRuntimeAssetPath', () => ({
  resolveCliRuntimeAssetPath: vi.fn((...segments: string[]) => join(process.cwd(), ...segments)),
}));

// The tmux server is the process boundary of every start: a window it opens is one runner launch, whose command line,
// folder and environment are what the daemon decided. A case about tmux's own answers sets `actualClient` and stands in
// for the `tmux` process instead.
const tmuxServer = vi.hoisted(() => ({ actualClient: false, killedWindows: [] as string[] }));
const launchRunner = vi.fn((_argv: string[], _options: Readonly<{ cwd?: string; env?: Record<string, string> }>) => ({ pid: 12345 }));
vi.mock('@/integrations/tmux', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/integrations/tmux')>();
  class TmuxServerClient extends actual.TmuxUtilities {
    override async spawnInTmux(...call: Parameters<InstanceType<typeof actual.TmuxUtilities>['spawnInTmux']>) {
      if (tmuxServer.actualClient) return await super.spawnInTmux(...call);
      const [commandTokens, options, env] = call;
      const sessionName = options?.sessionName || 'happy';
      const windowName = options?.windowName;
      const { pid } = launchRunner(commandTokens.slice(1), { ...(typeof options?.cwd === 'string' ? { cwd: options.cwd } : {}), env });
      return { success: true as const, pid, sessionName, sessionId: `${sessionName}:${windowName}`, windowName, windowId: '@1' };
    }
    override async killWindow(target: string) {
      if (tmuxServer.actualClient) return await super.killWindow(target);
      tmuxServer.killedWindows.push(target);
      return true;
    }
  }
  return { ...actual, TmuxUtilities: TmuxServerClient,
    selectPreferredTmuxSessionName: vi.fn(actual.selectPreferredTmuxSessionName),
    isTmuxAvailable: vi.fn(async () => true) };
});

vi.mock('./lifecycle/shutdown', () => ({
  createDaemonShutdownController: harness.createDaemonShutdownController,
}));

vi.mock('./startup/waitForAuthConfig', () => ({
  resolveWaitForAuthConfig: vi.fn(() => ({
    waitForAuthEnabled: false,
    waitForAuthTimeoutMs: 0,
  })),
}));

vi.mock('./startup/waitForInitialCredentials', () => ({
  waitForInitialCredentials: vi.fn(async () => ({
    action: 'continue',
    daemonLockHandle: { release: vi.fn(async () => {}) },
  })),
}));

vi.mock('./startup/ensureSessionDirectory', () => ({
  ensureSessionDirectory: vi.fn(async () => ({ ok: true, directoryCreated: false })),
}));

vi.mock('./spawn/waitForSessionWebhook', async () => {
  const actual = await vi.importActual<typeof import('./spawn/waitForSessionWebhook')>('./spawn/waitForSessionWebhook');
  return { waitForSessionWebhook: vi.fn((params: Parameters<typeof actual.waitForSessionWebhook>[0]) => {
    // A canonical report delivered at the transport boundary, not a seeded-ID
    // success shortcut; timeout, cleanup and promotion use the real waiter owner.
    const completion = actual.waitForSessionWebhook(params);
    queueMicrotask(() => params.pidToAwaiter.get(params.pid)?.({ pid: params.pid, startedBy: 'daemon', happySessionId: 'sess_plain' }));
    return completion;
  }) };
});

vi.mock('./automation/automationWorker', () => ({
  startAutomationWorker: vi.fn(() => ({
    stop: vi.fn(),
    refreshAssignments: vi.fn(async () => {}),
    handleServerUpdate: vi.fn(),
  })),
}));

vi.mock('./shutdownPolicy', () => ({
  getDaemonShutdownExitCode: vi.fn(() => 0),
  getDaemonShutdownWatchdogTimeoutMs: vi.fn(() => 10_000),
}));

vi.mock('@/session/transport/http/sessionsHttp', () => ({
  fetchSessionByIdCompat: vi.fn(async () =>
    createSessionRecordFixture({
      id: 'sess_plain',
      encryptionMode: 'plain',
      metadata: JSON.stringify({ flavor: 'codex', codexSessionId: 'vendor-plain-1', path: '/tmp' }),
      dataEncryptionKey: null,
    }),
  ),
}));

vi.mock('./sessionAttachFile', () => ({
  createSessionAttachFile: vi.fn(async () => ({
    filePath: '/tmp/attach.json',
    cleanup: vi.fn(async () => {}),
  })),
}));

vi.mock('./machine/metadata', () => ({
  getPreferredHostName: vi.fn(async () => 'host.local'),
  initialMachineMetadata: {},
}));

vi.mock('./connectedServices/quotas/resolveConnectedServicesQuotasDaemonEnabled', () => ({
  resolveConnectedServicesQuotasDaemonEnabled: vi.fn(async () => false),
}));

// Load the real startup corridor during collection, not inside a timed lifecycle case.
const [actualReattachmentOwner, actualChildExitOwner, actualMetadataUpdateOwner, daemonStartupOwner, actualSessionWebhookOwner] = await Promise.all([
  vi.importActual<typeof import('./sessions/reattachFromMarkers')>('./sessions/reattachFromMarkers'),
  vi.importActual<typeof import('./sessions/onChildExited')>('./sessions/onChildExited'),
  vi.importActual<typeof import('@/session/metadata/updateSessionMetadataWithRetry')>('@/session/metadata/updateSessionMetadataWithRetry'),
  import('./startDaemon'),
  vi.importActual<typeof import('./spawn/waitForSessionWebhook')>('./spawn/waitForSessionWebhook'),
]);

describe('startDaemon spawn resume wiring (integration)', () => {
  let deliverShutdownWatchdog: (() => unknown) | undefined;
  let firedShutdownTimerWork: Promise<unknown>[] = [];

  async function restoreDaemonExitBoundary(exitSpy: MockInstance) {
    // clearTimeout cannot retire an async watchdog callback that already fired.
    // Real process.exit ends it; the in-process OS fixture must await it instead.
    await Promise.all(firedShutdownTimerWork);
    exitSpy.mockRestore();
  }

  beforeEach(async () => {
    deliverShutdownWatchdog = undefined;
    firedShutdownTimerWork = [];
    const { getDaemonShutdownWatchdogTimeoutMs } = await import('./shutdownPolicy');
    const scheduleTimeout = globalThis.setTimeout;
    vi.stubGlobal('setTimeout', ((...timerArgs: Parameters<typeof setTimeout>) => {
      const [callback, delay, ...callbackArgs] = timerArgs;
      if (delay !== getDaemonShutdownWatchdogTimeoutMs()) return scheduleTimeout(...timerArgs);
      const watchdogCallback = () => {
        const result: unknown = callback(...callbackArgs);
        if (result instanceof Promise) firedShutdownTimerWork.push(result);
        return result;
      };
      deliverShutdownWatchdog = watchdogCallback;
      return scheduleTimeout(watchdogCallback, delay);
    }) as typeof setTimeout);
    if (ORIGINAL_PLATFORM_DESCRIPTOR) {
      // Most cases exercise platform-independent daemon lifecycle behavior. Keep their
      // launch adapter deterministic; dedicated cases below opt into Linux/macOS behavior.
      Object.defineProperty(process, 'platform', { ...ORIGINAL_PLATFORM_DESCRIPTOR, value: 'darwin' });
    }
  });

  afterEach(async () => {
    await Promise.all(firedShutdownTimerWork);
    resetActiveAccountSettingsSnapshotForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    harness.resetControlRefs();
    harness.apiMachine.recoverDaemonTerminalSessionMutationJournals.mockClear();
    launchRunner.mockReset();
    tmuxServer.actualClient = false;
    tmuxServer.killedWindows.length = 0;
    spawnChildProcess.mockClear();
    sessionRespawnManagerCapture.createSessionRunnerRespawnManager.mockClear();
    sessionRespawnManagerCapture.instances.length = 0;
    sessionRegistryCapture.clearSessionMarkerConnectedServiceRestartIntent.mockClear();
    sessionRegistryCapture.refreshSessionMarkerRespawn.mockClear();
    sessionRegistryCapture.removeSessionMarker.mockClear();
    sessionRegistryCapture.writeSessionMarker.mockClear();
    orphanedStartupSessionEndsCapture.publishOrphanedStartupSessionEnds.mockClear();
    providerActivityRecorderCapture.createConnectedServiceProviderActivityProofRecorder.mockClear();
    providerActivityRecorderCapture.record.mockClear();
    updateSessionMetadataWithRetryMock.mockReset();
    updateSessionMetadataWithRetryMock.mockImplementation(async (params) => ({
      version: (params.rawSession.metadataVersion ?? 0) + 1,
      metadata: params.updater({}),
    }));
    vi.mocked(callSessionRpc).mockClear();
    vi.mocked(resolveSessionTransportContext).mockClear();
    stopSessionMocks.createStopSession.mockClear();
    stopSessionMocks.stopSession.mockClear();
    stopSessionMocks.stopSession.mockResolvedValue({ status: 'stopped' });
    sessionRunnerActivityBoundaryMocks.readProcessRunState.mockReset();
    sessionRunnerActivityBoundaryMocks.readProcessRunState.mockResolvedValue('dead');
    sessionRunnerActivityBoundaryMocks.readSessionRunnerLockStatus.mockReset();
    sessionRunnerActivityBoundaryMocks.readSessionRunnerLockStatus.mockResolvedValue({ ok: false, reason: 'not_found' });
    ensureSessionMachineAccessKeyBindingMock.mockReset();
    ensureSessionMachineAccessKeyBindingMock.mockResolvedValue(undefined);
    pendingMaterializationRpcMocks.callSessionRpc.mockImplementation(async (params) =>
      params.method.endsWith('wakeCapability.v1.get')
        ? { ok: true, capability: 'pending_queue_wake_v1', protocolVersion: 1, method: 'session.pendingQueue.wake.v1' }
        : { ok: true, result: 'wake_published' });
    pendingMaterializationRpcMocks.resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess_plain',
      rawSession: {
        id: 'sess_plain',
        active: true,
        encryptionMode: 'plain',
      },
      mode: 'plain',
      ctx: pendingMaterializationRpcMocks.ctx,
    });
    if (ORIGINAL_PLATFORM_DESCRIPTOR) {
      Object.defineProperty(process, 'platform', ORIGINAL_PLATFORM_DESCRIPTOR);
    }
    delete process.env.PIGGERCODE_DAEMON_STARTUP_SOURCE;
    delete process.env.PIGGERCODE_DAEMON_SELF_RESTART_CORRELATION_ID;
    delete process.env.PIGGERCODE_DAEMON_SELF_RESTART_DEADLINE_MS;
    delete process.env.PIGGERCODE_DAEMON_DIAGNOSTIC_DISABLE_MACHINE_SYNC;
    delete process.env.PIGGERCODE_DAEMON_DIAGNOSTIC_DISABLE_AUTOMATION_WORKER;
    delete process.env.PIGGERCODE_DAEMON_SESSION_RESPAWN_ENABLED;
    delete process.env.PIGGERCODE_DAEMON_STOP_SESSION_WAIT_FOR_EXIT_MS;
    delete process.env.PIGGERCODE_DAEMON_STOP_SESSION_WAIT_FOR_EXIT_POLL_INTERVAL_MS;
  });

  it('binds startup-reattached live sessions to the daemon final machine identity', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    try {
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async ({ pidToTrackedSession }) => {
        pidToTrackedSession.set(7788, {
          pid: 7788,
          startedBy: 'daemon',
          happySessionId: 'session-reattached-control',
          reattachedFromDiskMarker: true,
        });
        return {
          orphanedDeadDaemonSessions: [],
          recoveredLiveSessionIds: ['session-reattached-control'],
          connectedServiceRestartIntents: [],
        };
      });

      let resolveBound!: () => void;
      const bound = new Promise<void>((resolve) => { resolveBound = resolve; });
      ensureSessionMachineAccessKeyBindingMock.mockImplementationOnce(async () => { resolveBound(); });
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      await bound;
      expect(ensureSessionMachineAccessKeyBindingMock).toHaveBeenCalledWith({
        serverUrl: expect.any(String),
        token: 'token-daemon',
        sessionId: 'session-reattached-control',
        machineId: 'machine-1',
      });

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run.catch(() => {});
      }
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async () => ({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [],
      }));
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('leaves daemon session runner respawn disabled unless explicitly enabled', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    delete process.env.PIGGERCODE_DAEMON_SESSION_RESPAWN_ENABLED;

    try {
      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (sessionRespawnManagerCapture.createSessionRunnerRespawnManager.mock.calls.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      expect(sessionRespawnManagerCapture.createSessionRunnerRespawnManager).toHaveBeenCalledWith(
        expect.objectContaining({ enabled: false }),
      );
      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('enables daemon session runner respawn when explicitly requested', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    process.env.PIGGERCODE_DAEMON_SESSION_RESPAWN_ENABLED = 'true';

    try {
      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (sessionRespawnManagerCapture.createSessionRunnerRespawnManager.mock.calls.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      expect(sessionRespawnManagerCapture.createSessionRunnerRespawnManager).toHaveBeenCalledWith(
        expect.objectContaining({ enabled: true }),
      );

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      delete process.env.PIGGERCODE_DAEMON_SESSION_RESPAWN_ENABLED;
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('settles an accepted nonce when the child exits before its webhook', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    const waitForSessionWebhookMock = vi.mocked(waitForSessionWebhook);
    const webhookControl: {
      resolve: ((value:
        | { type: 'success'; sessionId: string }
        | { type: 'error'; errorCode: 'CHILD_EXITED_BEFORE_WEBHOOK'; errorMessage: string }
      ) => void) | null;
    } = { resolve: null };
    waitForSessionWebhookMock.mockImplementationOnce((params) => {
      const completion = actualSessionWebhookOwner.waitForSessionWebhook(params);
      webhookControl.resolve = params.pidToSpawnResultResolver.get(params.pid) ?? null;
      return completion;
    });
    let run: Promise<void> | null = null;
    const featureDecisionModule = await import('@/features/featureDecisionService');
    const featureDecisionSpy = vi.spyOn(featureDecisionModule, 'resolveCliFeatureDecisionForServer')
      .mockImplementation(async ({ featureId, env }) => {
        const serverSnapshot = { status: 'unsupported' as const, reason: 'endpoint_missing' as const };
        return { decision: featureDecisionModule.resolveCliFeatureDecision({ featureId, env, serverSnapshot }), serverSnapshot };
      });

    try {
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      let spawnSession = harness.getSpawnSession();
      for (let attempt = 0; attempt < 200 && !spawnSession; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        spawnSession = harness.getSpawnSession();
      }
      if (!spawnSession) {
        throw new Error('Expected spawnSession to be registered');
      }

      const spawnOptions = {
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        token: 'token-daemon',
        spawnNonce: 'spawn-nonce-fast-ack',
        pendingFirstInput: {
          text: 'Promote this first prompt once.',
          localId: 'spawn-first:fast-ack',
        },
      };
      const claimRunner = vi.fn(async () => {
        expect(launchRunner).not.toHaveBeenCalled();
      });
      // The runner's report is held back until later in this case: a start that waited for it would never answer.
      const result = await spawnSession(spawnOptions, { onBeforeRunnerLaunchAccepted: claimRunner });
      expect(result).toEqual({
        type: 'success',
        runnerAcceptance: 'newly_accepted',
        spawnNonce: 'spawn-nonce-fast-ack',
        sessionIdStatus: 'pending',
      });
      expect(claimRunner).toHaveBeenCalledTimes(1);
      expect(sessionRegistryCapture.writeSessionMarker).toHaveBeenCalledTimes(1);
      expect(sessionRegistryCapture.writeSessionMarker).toHaveBeenCalledWith(expect.objectContaining({
        pid: 12345,
        happySessionId: 'PID-12345',
        startedBy: 'daemon',
        cwd: '/tmp',
        respawn: expect.objectContaining({
          version: 1,
          directory: '/tmp',
          spawnNonce: 'spawn-nonce-fast-ack',
        }),
      }));
      expect(sessionRegistryCapture.writeSessionMarker.mock.calls[0]?.[0]?.respawn)
        .not.toHaveProperty('pendingFirstInput');

      const duplicateResult = await spawnSession(spawnOptions);
      expect(duplicateResult).toEqual({
        ...result,
        runnerAcceptance: 'same_request_runner',
      });
      expect(launchRunner).toHaveBeenCalledTimes(1);
      expect(waitForSessionWebhookMock).toHaveBeenCalledTimes(1);
      expect(sessionRegistryCapture.writeSessionMarker).toHaveBeenCalledTimes(1);
      expect(readPendingFirstInputFromEnv(launchRunner.mock.calls[0]?.[1].env)).toEqual(spawnOptions.pendingFirstInput);

      const childExitError = {
        type: 'error' as const,
        errorCode: 'CHILD_EXITED_BEFORE_WEBHOOK' as const,
        errorMessage: 'Child process exited before session webhook (pid=12345, code=1, signal=null)',
      };
      webhookControl.resolve?.(childExitError);
      await new Promise((resolve) => setTimeout(resolve, 0));

      const resolveSpawnSessionByNonce = harness.getResolveSpawnSessionByNonce();
      expect(resolveSpawnSessionByNonce).not.toBeNull();
      await expect(resolveSpawnSessionByNonce?.('spawn-nonce-fast-ack')).resolves.toEqual({
        status: 'error',
        errorCode: 'CHILD_EXITED_BEFORE_WEBHOOK',
        errorMessage: childExitError.errorMessage,
      });
      await expect(spawnSession(spawnOptions)).resolves.toEqual(childExitError);
      expect(launchRunner).toHaveBeenCalledTimes(1);

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      webhookControl.resolve?.({ type: 'success', sessionId: 'sess_late_webhook' });
      waitForSessionWebhookMock.mockReset();
      waitForSessionWebhookMock.mockImplementation(completeReportedSession);
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
      featureDecisionSpy.mockRestore();
    }
  }, 120_000);

  it.each(['existing', 'fresh', 'encrypted', 'stale_pid', 'legacy', 'other_machine', 'unknown_process', 'lookup_failed', 'webhook_during_lookup', 'exit_during_lookup', 'locked_runner', 'wrapper'] as const)('handles an accepted %s launch before its session webhook', async (startup) => {
    await stubRunnerProcessCensus('codex');
    const isFresh = startup !== 'existing';
    const actualPsList = await vi.importActual<typeof import('ps-list')>('ps-list');
    const { clearProcessSnapshotCacheForTests } = await import('./processSnapshotCache');
    // These runners have fixture PIDs; their OS inventory must describe the same
    // processes as the run-state and fingerprint boundaries below.
    vi.mocked(psList).mockResolvedValue([12345, 23456].map(pid => ({
      pid, ppid: process.pid, name: 'node',
      cmd: 'node /tmp/lib/dist/index.mjs codex --started-by daemon',
    })));
    clearProcessSnapshotCacheForTests();
    launchRunner.mockImplementationOnce(() => ({ pid: 12345 })).mockImplementationOnce(() => ({ pid: 12346 }));
    const readFingerprint = processInstanceBoundary.readProcessInstanceFingerprintSync;
    const fingerprintSpy = vi.spyOn(processInstanceBoundary, 'readProcessInstanceFingerprintSync')
      .mockImplementation(pid => pid === 23456 ? 'fixture-current-generation'
        : pid === 12345 ? (startup === 'wrapper' ? 'fixture-wrapper-generation' : 'fixture-current-generation')
          : readFingerprint(pid));
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    sessionRunnerActivityBoundaryMocks.readProcessRunState.mockResolvedValue('servable');
    pendingMaterializationRpcMocks.callSessionRpc.mockResolvedValue({
      ok: false,
      errorCode: 'rpc_method_unavailable',
    });
    const explicitRecoveryCheckSpy = vi.spyOn(UsageLimitRecoveryScheduler.prototype, 'checkNow');
    const featureDecisionModule = await import('@/features/featureDecisionService');
    const featureDecisionSpy = vi.spyOn(featureDecisionModule, 'resolveCliFeatureDecisionForServer')
      .mockImplementation(async ({ featureId, env }) => {
        const serverSnapshot = { status: 'unsupported' as const, reason: 'endpoint_missing' as const };
        return {
          decision: featureDecisionModule.resolveCliFeatureDecision({ featureId, env, serverSnapshot }),
          serverSnapshot,
        };
      });
    const waitForSessionWebhookMock = vi.mocked(waitForSessionWebhook);
    const actualWebhookModule = await vi.importActual<typeof import('./spawn/waitForSessionWebhook')>(
      './spawn/waitForSessionWebhook',
    );
    const webhookControl: {
      resolve: ((session: import('./types').TrackedSession) => void) | null;
    } = { resolve: null };
    waitForSessionWebhookMock.mockImplementationOnce((params) => {
      const completion = actualWebhookModule.waitForSessionWebhook(params);
      webhookControl.resolve = params.pidToAwaiter.get(params.pid) ?? null;
      return completion;
    });
    const sessionId = 'sess_existing_startup_pending';
    const metadata: Metadata = {
      flavor: 'codex', codexSessionId: 'vendor-existing-startup-pending', path: '/tmp',
      machineId: startup === 'other_machine' ? 'machine-other' : 'machine-1',
      hostPid: startup === 'wrapper' ? 23456 : 12345, startedBy: 'daemon', happyHomeDir: '/tmp/happy-home',
      host: 'fixture-host', homeDir: '/tmp', happyLibDir: '/tmp/lib', happyToolsDir: '/tmp/tools',
      ...(startup === 'legacy' ? {} : { hostProcessInstanceFingerprint:
        startup === 'stale_pid' ? 'fixture-previous-generation' : 'fixture-current-generation' }),
    };
    const rawSession = createSessionRecordFixture({
      id: sessionId,
      encryptionMode: startup === 'encrypted' ? 'e2ee' : 'plain',
      metadata: startup === 'encrypted'
        ? encodeBase64(encrypt(new Uint8Array(32).fill(2), 'dataKey', metadata), 'base64')
        : JSON.stringify(metadata),
      dataEncryptionKey: null,
    });
    vi.mocked(fetchSessionByIdCompat).mockResolvedValue(rawSession);
    pendingMaterializationRpcMocks.resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId,
      rawSession: {
        id: sessionId,
        active: true,
        encryptionMode: 'plain',
      },
      mode: 'plain',
      ctx: pendingMaterializationRpcMocks.ctx,
    });
    let run: Promise<void> | null = null;

    try {
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      const spawnSession = await waitForSpawnSessionRegistration();
      const baseOptions = {
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent' as const, agentId: 'codex' as const },
        existingSessionId: sessionId,
        token: 'token-daemon',
        initialTranscriptAfterSeq: 17,
      };

      const firstResult = await spawnSession({
        ...baseOptions,
        ...(isFresh ? { existingSessionId: undefined, spawnNonce: 'fresh-startup-nonce' } : {}),
        executionAuthorization: { provenance: 'user_request', requestId: 'pending-local-first' },
      });
      expect(firstResult).toEqual(isFresh ? {
        type: 'success',
        sessionIdStatus: 'pending',
        spawnNonce: 'fresh-startup-nonce',
        runnerAcceptance: 'newly_accepted',
      } : {
        type: 'success',
        sessionId,
        runnerAcceptance: 'newly_accepted',
        spawnNonce: expect.any(String),
      });
      expect(webhookControl.resolve).not.toBeNull();

      const webhookModule = await import('./sessions/onHappySessionWebhook');
      const reportFactory = vi.mocked(webhookModule.createOnHappySessionWebhook);
      const reportParams = reportFactory.mock.calls.at(-1)?.[0];
      const report = reportFactory.mock.results.at(-1)?.value;
      if (!reportParams || typeof report !== 'function') throw new Error('Expected real report owner');
      const trackedChild = reportParams.pidToTrackedSession.get(12345);
      if (!trackedChild) throw new Error('Expected accepted child');
      if (startup === 'wrapper') {
        trackedChild.sessionRunnerPid = 23456;
      }
      if (startup === 'locked_runner') {
        sessionRunnerActivityBoundaryMocks.readSessionRunnerLockStatus.mockResolvedValue({
          ok: true, lock: { sessionId, pid: 54321, acquiredAtMs: 1 },
        });
        pendingMaterializationRpcMocks.callSessionRpc.mockImplementation(async params =>
          params.method.endsWith('wakeCapability.v1.get')
            ? { ok: true, capability: 'pending_queue_wake_v1', protocolVersion: 1, method: 'session.pendingQueue.wake.v1' }
            : { ok: true, result: 'wake_published' });
      }
      if (startup === 'unknown_process') {
        sessionRunnerActivityBoundaryMocks.readProcessRunState.mockRejectedValue(new Error('OS state unavailable'));
      }
      if (startup === 'lookup_failed') {
        vi.mocked(fetchSessionByIdCompat).mockRejectedValueOnce(new Error('Server unavailable'));
      }
      if (startup === 'webhook_during_lookup') {
        pendingMaterializationRpcMocks.callSessionRpc.mockImplementation(async params =>
          params.method.endsWith('wakeCapability.v1.get')
            ? { ok: true, capability: 'pending_queue_wake_v1', protocolVersion: 1, method: 'session.pendingQueue.wake.v1' }
            : { ok: true, result: 'wake_published' });
        vi.mocked(fetchSessionByIdCompat).mockImplementationOnce(async () => {
          await report(sessionId, metadata);
          return rawSession;
        });
      }
      if (startup === 'exit_during_lookup') {
        vi.mocked(fetchSessionByIdCompat).mockImplementationOnce(async () => {
          reportParams.pidToTrackedSession.delete(12345);
          reportParams.pidToAwaiter.delete(12345);
          return rawSession;
        });
      }
      const resumeResult = await spawnSession({
        ...baseOptions,
        executionAuthorization: { provenance: 'user_request', requestId: 'pending-local-retry' },
      });
      const shouldFence = startup === 'legacy' || startup === 'unknown_process' || startup === 'lookup_failed';
      const shouldSpawn = startup === 'stale_pid' || startup === 'other_machine' || startup === 'exit_during_lookup';
      if (shouldFence) {
        expect(resumeResult).toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED });
      } else {
        // A start that is still under way is joined under its own nonce; a session that already runs has none to wait for.
        const alreadyRunning = startup === 'webhook_during_lookup' || startup === 'locked_runner';
        expect(resumeResult).toEqual({
          type: 'success', sessionId,
          runnerAcceptance: shouldSpawn ? 'newly_accepted' : 'preexisting_or_adopted',
          ...(alreadyRunning ? {} : { spawnNonce: shouldSpawn ? expect.any(String) : firstResult.spawnNonce }),
        });
      }
      expect(launchRunner).toHaveBeenCalledTimes(shouldSpawn ? 2 : 1);
      expect(waitForSessionWebhookMock).toHaveBeenCalledTimes(shouldSpawn ? 2 : 1);
      if (startup !== 'webhook_during_lookup' && startup !== 'locked_runner') {
        expect(pendingMaterializationRpcMocks.callSessionRpc).not.toHaveBeenCalled();
        expect(explicitRecoveryCheckSpy).not.toHaveBeenCalled();
      }
      if (startup === 'stale_pid' || startup === 'legacy' || startup === 'lookup_failed' || startup === 'other_machine' || startup === 'locked_runner') {
        expect(trackedChild.happySessionId).toBeUndefined();
        // A later genuine webhook must still be able to bind the actual new Session.
        if (startup === 'stale_pid') {
          await report('sess_actual_fresh_child', { ...metadata, hostProcessInstanceFingerprint: 'fixture-current-generation' });
          expect(trackedChild.happySessionId).toBe('sess_actual_fresh_child');
        }
      }
      if (startup === 'fresh' || startup === 'encrypted' || startup === 'unknown_process' || startup === 'wrapper') {
        expect(trackedChild.happySessionId).toBe(sessionId);
        expect(reportParams.pidToAwaiter.has(12345)).toBe(true);
      }

      webhookControl.resolve?.({
        pid: 12345,
        startedBy: 'daemon',
        happySessionId: sessionId,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      webhookControl.resolve?.({
        pid: 12345,
        startedBy: 'daemon',
        happySessionId: sessionId,
      });
      waitForSessionWebhookMock.mockReset();
      waitForSessionWebhookMock.mockImplementation(completeReportedSession);
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      if (refreshEnvOriginal === undefined) delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      else process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      await restoreDaemonExitBoundary(exitSpy);
      featureDecisionSpy.mockRestore();
      fingerprintSpy.mockRestore();
      vi.mocked(psList).mockImplementation(actualPsList.default);
      clearProcessSnapshotCacheForTests();
    }
  });

  type SpawnSessionHandler = Awaited<ReturnType<typeof waitForSpawnSessionRegistration>>;

  /** Runs the daemon for one case and shuts it down again, whatever the case did. */
  async function withRunningDaemon(body: (spawnSession: SpawnSessionHandler) => Promise<void>): Promise<void> {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const env = createEnvKeyScope(['PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED']);
    env.patch({ PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED: 'false' });
    const run = daemonStartupOwner.startDaemon();
    try {
      await body(await waitForSpawnSessionRegistration());
    } finally {
      harness.requestShutdown('happier-cli');
      await run;
      env.restore();
      await restoreDaemonExitBoundary(exitSpy);
    }
  }

  /** Started runners report only when the case says so; the waiter and its timeout stay the real ones. */
  function holdRunnerReports() {
    const starts: Parameters<typeof waitForSessionWebhook>[0][] = [];
    vi.mocked(waitForSessionWebhook).mockImplementation((params) => {
      starts.push(params);
      return actualSessionWebhookOwner.waitForSessionWebhook(params);
    });
    const start = () => {
      const last = starts.at(-1);
      if (!last) throw new Error('Expected a started runner');
      return last;
    };
    return {
      report: async (sessionId: string) => {
        const { pid, pidToAwaiter } = start();
        await pidToAwaiter.get(pid)?.({ pid, startedBy: 'daemon', happySessionId: sessionId });
      },
      exitBeforeReport: () => {
        const { pid, pidToSpawnResultResolver, pidToSpawnWebhookTimeout } = start();
        clearTimeout(pidToSpawnWebhookTimeout.get(pid));
        pidToSpawnResultResolver.get(pid)?.({
          type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK, errorMessage: 'The runner exited first',
        });
      },
    };
  }

  const startOutcome = async (spawnNonce: string) => await harness.getResolveSpawnSessionByNonce()!(spawnNonce);
  const settledStartOutcome = async (spawnNonce: string) => await vi.waitFor(async () => {
    const outcome = await startOutcome(spawnNonce);
    expect(outcome).not.toMatchObject({ status: 'pending' });
    return outcome;
  });
  const REOPEN = {
    directory: '/tmp', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, existingSessionId: 'sess_plain', token: 't',
  } as const;
  const FIRST_INPUT = { text: 'Say hello', localId: 'spawn-first:hello' } as const;

  const START_NONCE = 'start-through-real-owners';
  type RealStartOwners = Readonly<{
    tracked: Map<number, import('./types').TrackedSession>;
    awaiters: Map<number, (session: import('./types').TrackedSession) => void>;
    reportTimeouts: Map<number, NodeJS.Timeout>;
  }>;
  type RealStart = Readonly<{
    spawn: () => Promise<Record<string, unknown>>;
    /** The runner reports, with the terminal its own launch flags describe. */
    report: () => Promise<void>;
    exit: () => void;
    /** The runner exits and the daemon has noticed. */
    exitObserved: () => Promise<void>;
    owners: () => RealStartOwners;
    respawnManager: () => import('./processSupervision/sessionRunnerRespawn').SessionRunnerRespawnManager;
    markerPath: string;
    bindingPath: string;
    readMarker: () => Promise<unknown>;
    readBinding: () => Promise<TerminalAttachmentInfo | null>;
    writeBinding: (binding: Omit<Parameters<WriteTerminalAttachmentInfo>[0], 'happyHomeDir' | 'sessionId'>) => Promise<void>;
    /** Stops the daemon at the moment it saves this file, until released. */
    holdFile: (file: 'marker' | 'binding', options?: Readonly<{ after?: boolean; fails?: boolean }>) => Readonly<{ entered: Promise<void>; release: () => void }>;
    tmuxLaunchHandoffPath: () => string;
  }>;

  /**
   * Runs the daemon for one reopened Claude session with the owners of a start left as they are: catalog, waiter, report
   * and exit handling, marker, window binding, respawn. Replaced stay the operating system's edges: the tmux server (or,
   * for a case about its answers, the `tmux` process), whether the runner's process is alive, and saving a file.
   */
  async function withRealStartOwners(
    options: Readonly<{ tmuxAnswer?: 'window_unconfirmed' | 'window_not_started'; respawnEnabled?: boolean; failingFile?: 'marker' | 'binding' }>,
    body: (start: RealStart) => Promise<void>,
  ): Promise<void> {
    const { configuration } = await import('@/configuration');
    const originalHome = configuration.happyHomeDir;
    const fixtureHome = await mkdtemp(join(tmpdir(), 'happier-start-owners-'));
    const markerPath = join(fixtureHome, 'tmp', 'daemon-sessions', 'pid-12345.json');
    const bindingPath = join(fixtureHome, 'terminal', 'sessions', 'sess_plain.json');
    const env = createEnvKeyScope([
      'PIGGERCODE_CLAUDE_PATH', 'PIGGERCODE_CLI_TMUX_INLINE_SPAWN_MAX_CHARS', 'PIGGERCODE_DAEMON_HEARTBEAT_INTERVAL',
      'PIGGERCODE_DAEMON_SESSION_RESPAWN_ENABLED', 'PIGGERCODE_DAEMON_SESSION_RESPAWN_BASE_DELAY_MS', 'PIGGERCODE_DAEMON_SESSION_RESPAWN_JITTER_MS',
    ]);
    env.patch({
      PIGGERCODE_CLAUDE_PATH: await writeExecutableShim({
        dir: fixtureHome, fileName: 'claude', contents: `#!${process.execPath}\nprocess.exit(0);\n`,
      }),
      PIGGERCODE_DAEMON_HEARTBEAT_INTERVAL: '10',
      PIGGERCODE_DAEMON_SESSION_RESPAWN_ENABLED: options.respawnEnabled ? 'true' : 'false',
      PIGGERCODE_DAEMON_SESSION_RESPAWN_BASE_DELAY_MS: '50',
      PIGGERCODE_DAEMON_SESSION_RESPAWN_JITTER_MS: '0',
      // A command line this long always travels in a file, which is what the cases about tmux's answer look at.
      ...(options.tmuxAnswer ? { PIGGERCODE_CLI_TMUX_INLINE_SPAWN_MAX_CHARS: '1' } : {}),
    });
    Object.defineProperty(configuration, 'happyHomeDir', { value: fixtureHome });
    setActiveAccountSettingsSnapshot({
      source: 'network', settingsVersion: 1, loadedAtMs: Date.now(), settingsSecretsReadKeys: [], settings: accountSettingsParse({}),
    });
    await stubRunnerProcessCensus('claude');

    const restores: Array<() => void> = [];
    const useReal = <T extends (...args: never[]) => unknown>(target: MockInstance<T>, real: Parameters<MockInstance<T>['mockImplementation']>[0]) => {
      const previous = target.getMockImplementation();
      target.mockImplementation(real);
      restores.push(() => {
        target.mockReset();
        if (previous) target.mockImplementation(previous);
      });
    };
    const [catalog, realCatalog, waiter, resolver, realResolver, webhook, realWebhook, respawn, realRespawn, exits, attachments, realAttachments,
      heartbeat, realHeartbeat, realMarkers, realProcessState, runtime] = await Promise.all([
      import('@/backends/catalog'), vi.importActual<typeof import('@/backends/catalog')>('@/backends/catalog'),
      import('./spawn/waitForSessionWebhook'),
      import('./sessions/resolveSpawnWebhookResult'), vi.importActual<typeof import('./sessions/resolveSpawnWebhookResult')>('./sessions/resolveSpawnWebhookResult'),
      import('./sessions/onHappySessionWebhook'), vi.importActual<typeof import('./sessions/onHappySessionWebhook')>('./sessions/onHappySessionWebhook'),
      import('./processSupervision/sessionRunnerRespawn'), vi.importActual<typeof import('./processSupervision/sessionRunnerRespawn')>('./processSupervision/sessionRunnerRespawn'),
      import('./sessions/onChildExited'),
      import('@/terminal/attachment/terminalAttachmentInfo'), vi.importActual<typeof import('@/terminal/attachment/terminalAttachmentInfo')>('@/terminal/attachment/terminalAttachmentInfo'),
      import('./lifecycle/heartbeat'), vi.importActual<typeof import('./lifecycle/heartbeat')>('./lifecycle/heartbeat'),
      vi.importActual<typeof import('./sessionRegistry')>('./sessionRegistry'),
      vi.importActual<typeof import('./processRunState')>('./processRunState'),
      import('@/utils/spawnHappyCLI'),
    ]);
    useReal(vi.mocked(catalog.requireCatalogEntry), realCatalog.requireCatalogEntry);
    useReal(vi.mocked(catalog.resolveCatalogAgentId), realCatalog.resolveCatalogAgentId);
    useReal(vi.mocked(catalog.resolveAgentCliSubcommand), realCatalog.resolveAgentCliSubcommand);
    useReal(vi.mocked(catalog.getVendorResumeSupport), realCatalog.getVendorResumeSupport);
    useReal(vi.mocked(resolver.resolveSpawnWebhookResult), realResolver.resolveSpawnWebhookResult);
    useReal(vi.mocked(exits.createOnChildExited), actualChildExitOwner.createOnChildExited);
    useReal(vi.mocked(attachments.writeTerminalAttachmentInfo), realAttachments.writeTerminalAttachmentInfo);
    useReal(vi.mocked(heartbeat.startDaemonHeartbeatLoop), realHeartbeat.startDaemonHeartbeatLoop);
    useReal(sessionRegistryCapture.writeSessionMarker, realMarkers.writeSessionMarker);
    useReal(sessionRegistryCapture.removeSessionMarker, realMarkers.removeSessionMarker);
    useReal(sessionRunnerActivityBoundaryMocks.readProcessRunState, realProcessState.readProcessRunState);
    useReal(vi.mocked(fetchSessionByIdCompat), async () => createSessionRecordFixture({
      id: 'sess_plain', encryptionMode: 'plain', dataEncryptionKey: null,
      metadata: JSON.stringify({ flavor: 'claude', claudeSessionId: 'vendor-claude-1', path: '/tmp' }),
    }));

    let reportTimeouts: RealStartOwners['reportTimeouts'] | undefined;
    let reportResolvers: Parameters<typeof waitForSessionWebhook>[0]['pidToSpawnResultResolver'] | undefined;
    useReal(vi.mocked(waiter.waitForSessionWebhook), (params) => {
      reportTimeouts = params.pidToSpawnWebhookTimeout;
      reportResolvers = params.pidToSpawnResultResolver;
      return actualSessionWebhookOwner.waitForSessionWebhook(params);
    });
    let respawnManager: ReturnType<RealStart['respawnManager']> | undefined;
    useReal(vi.mocked(respawn.createSessionRunnerRespawnManager), (params) => (respawnManager = realRespawn.createSessionRunnerRespawnManager(params)));
    let report: ReturnType<typeof realWebhook.createOnHappySessionWebhook> | undefined;
    let tracked: RealStartOwners['tracked'] | undefined;
    let awaiters: RealStartOwners['awaiters'] | undefined;
    useReal(vi.mocked(webhook.createOnHappySessionWebhook), (params) => {
      tracked = params.pidToTrackedSession;
      awaiters = params.pidToAwaiter;
      return (report = realWebhook.createOnHappySessionWebhook(params));
    });

    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const realKill = process.kill.bind(process);
    let runnerAlive = true;
    let exitSeen = false;
    vi.spyOn(process, 'kill').mockImplementation(((pid, signal) => {
      if (pid !== 12345 || signal !== 0) return realKill(pid, signal);
      if (runnerAlive) return true;
      exitSeen = true;
      throw Object.assign(new Error('Fixture runner exited'), { code: 'ESRCH' });
    }) as typeof process.kill);

    let tmuxLaunchHandoffPath: string | undefined;
    if (options.tmuxAnswer) {
      tmuxServer.actualClient = true;
      const childProcess = await import('node:child_process');
      useReal(vi.mocked(childProcess.spawn), ((command: string, args: readonly string[]) => {
        if (command !== 'tmux') throw new Error(`Unexpected process: ${command}`);
        const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
        queueMicrotask(() => {
          if (!args.includes('new-window')) child.stdout.emit('data', 'happy\n');
          else {
            tmuxLaunchHandoffPath = /'([^']*happier-tmux-spawn-[^']*\/spawn\.sh)'/.exec(args.at(-1) ?? '')?.[1];
            if (options.tmuxAnswer === 'window_unconfirmed') child.stdout.emit('data', '12345\tmalformed-window-id\n');
            else child.stderr.emit('data', 'create window failed: index 1 in use.');
          }
          child.emit('close', args.includes('new-window') && options.tmuxAnswer === 'window_not_started' ? 1 : 0);
        });
        return child;
      }) as unknown as typeof childProcess.spawn);
    }

    const fileOf = (target: unknown) => (String(target) === markerPath ? 'marker' : String(target) === bindingPath ? 'binding' : null);
    const releases: Array<() => void> = [];
    const holds: Array<Readonly<{ file: 'marker' | 'binding'; after: boolean; pass: () => Promise<void> }>> = [];
    const holdFile: RealStart['holdFile'] = (file, { after = false, fails = false } = {}) => {
      let enter!: () => void;
      let release!: () => void;
      const entered = new Promise<void>((resolve) => { enter = resolve; });
      const released = new Promise<void>((resolve) => { release = resolve; });
      releases.push(release);
      holds.push({ file, after, pass: async () => {
        enter();
        await released;
        if (fails) throw Object.assign(new Error('Fixture file system refused the file'), { code: 'EACCES' });
      } });
      return { entered, release };
    };
    const passHolds = async (target: unknown, after: boolean) => {
      const file = fileOf(target);
      const index = holds.findIndex((hold) => hold.file === file && hold.after === after);
      if (index >= 0) await holds.splice(index, 1)[0]!.pass();
      if (!after && file && file === options.failingFile) {
        throw Object.assign(new Error('Fixture file system refused the file'), { code: 'EACCES' });
      }
    };
    acceptedMarkerBoundary.beforeCommit = async (target) => await passHolds(target, false);
    acceptedMarkerBoundary.afterCommit = async (target) => await passHolds(target, true);

    try {
      await withRunningDaemon(async (spawnSession) => {
        const owners = (): RealStartOwners => {
          if (!tracked || !awaiters) throw new Error('Expected the daemon to be running');
          return { tracked, awaiters, reportTimeouts: reportTimeouts ?? new Map() };
        };
        try {
          await body({
            spawn: async () => await spawnSession({
              directory: '/tmp', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, existingSessionId: 'sess_plain',
              token: 'token-daemon', spawnNonce: START_NONCE,
              // tmux's socket folder stays inside this fixture.
              terminal: { mode: 'tmux', tmux: { sessionName: 'happy', isolated: true, tmpDir: join(fixtureHome, 'tmux') } },
            }),
            report: async () => {
              const launchArgs = vi.mocked(runtime.buildHappyCliSubprocessLaunchSpec).mock.calls.at(-1)?.[0];
              await report!('sess_plain', {
                path: '/tmp', host: 'test-host', homeDir: '/tmp/home', happyHomeDir: fixtureHome,
                happyLibDir: '/tmp/lib', happyToolsDir: '/tmp/tools', hostPid: 12345, startedBy: 'daemon', flavor: 'claude',
                claudeSessionId: 'vendor-claude-1', nativeTerminal: true,
                terminal: buildTerminalMetadataFromRuntimeFlags(parseAndStripTerminalRuntimeFlags([...launchArgs ?? []]).terminal),
              });
            },
            exit: () => { runnerAlive = false; },
            exitObserved: async () => {
              runnerAlive = false;
              await vi.waitFor(() => expect(exitSeen).toBe(true));
            },
            owners,
            respawnManager: () => respawnManager!,
            markerPath,
            bindingPath,
            readMarker: async () => await realMarkers.readSessionMarkerForPid(12345),
            readBinding: async () => await realAttachments.readTerminalAttachmentInfo({ happyHomeDir: fixtureHome, sessionId: 'sess_plain' }),
            writeBinding: async (binding) => { await realAttachments.writeTerminalAttachmentInfo({ happyHomeDir: fixtureHome, sessionId: 'sess_plain', ...binding }); },
            holdFile,
            tmuxLaunchHandoffPath: () => {
              if (!tmuxLaunchHandoffPath) throw new Error('Expected the launch to be handed over in a file');
              return tmuxLaunchHandoffPath;
            },
          });
        } finally {
          // Let everything the start still owns finish before its files go.
          for (const release of releases) release();
          for (const timeout of reportTimeouts?.values() ?? []) clearTimeout(timeout);
          for (const resolve of reportResolvers?.values() ?? []) {
            resolve({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK, errorMessage: 'Fixture cleanup' });
          }
          await Promise.all([...tracked?.values() ?? []].flatMap((session) => [session.startupCustody?.finalization, session.reportMarkerCustody?.pending]));
        }
      });
    } finally {
      acceptedMarkerBoundary.beforeCommit = null;
      acceptedMarkerBoundary.afterCommit = null;
      for (const restore of restores) restore();
      Object.defineProperty(configuration, 'happyHomeDir', { value: originalHome });
      env.restore();
      if (tmuxLaunchHandoffPath) await rm(dirname(tmuxLaunchHandoffPath), { recursive: true, force: true });
      await rm(fixtureHome, { recursive: true, force: true });
    }
  }

  it.each(['claude', 'codex'] as const)('opens the terminal of %s in a tmux window for a start that asks for no terminal', async (agentId) => {
    await withRunningDaemon(async (spawnSession) => {
      expect(await spawnSession({ directory: '/tmp', backendTarget: { kind: 'builtInAgent', agentId }, token: 't' }))
        .toMatchObject({ type: 'success' });
      expect(launchRunner).toHaveBeenCalledTimes(1);
      const [argv, launch] = launchRunner.mock.calls[0]!;
      expect(argv).toEqual(expect.arrayContaining([agentId, '--happy-starting-mode', 'local', '--happy-terminal-mode', 'tmux', '--native-terminal']));
      expect(launch.cwd).toBe('/tmp');
    });
  });

  it('refuses a start on a machine without tmux and launches nothing in its place', async () => {
    const tmux = await import('@/integrations/tmux');
    vi.mocked(tmux.isTmuxAvailable).mockResolvedValue(false);
    await withRunningDaemon(async (spawnSession) => {
      expect(await spawnSession({ directory: '/tmp', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, token: 't' })).toEqual({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
        errorMessage: 'Terminal sessions need tmux on this machine. Install tmux, then try again.',
        errorDetail: { kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.FAILURE_REASON, failureReason: { code: 'tmux_missing' } },
      });
      expect(launchRunner).not.toHaveBeenCalled();
    });
  });

  it('hands the first input of a reopened session to its new runner', async () => {
    await withRunningDaemon(async (spawnSession) => {
      expect(await spawnSession({ ...REOPEN, pendingFirstInput: FIRST_INPUT })).toMatchObject({ type: 'success', sessionId: 'sess_plain' });
      expect(readPendingFirstInputFromEnv(launchRunner.mock.calls[0]![1].env)).toEqual(FIRST_INPUT);
    });
  });

  it('names the start of a reopened session, so whoever asked can wait for that start', async () => {
    const runner = holdRunnerReports();
    await withRunningDaemon(async (spawnSession) => {
      const accepted = await spawnSession(REOPEN);
      expect(accepted).toMatchObject({ type: 'success', sessionId: 'sess_plain', runnerAcceptance: 'newly_accepted', spawnNonce: expect.any(String) });
      expect(await startOutcome(accepted.spawnNonce)).toEqual({ status: 'pending' });
      await runner.report('sess_plain');
      expect(await settledStartOutcome(accepted.spawnNonce)).toEqual({ status: 'success', sessionId: 'sess_plain' });
    });
  });

  it('joins a reopen to the start already under way and refuses one that brings a first input', async () => {
    await stubRunnerProcessCensus('codex');
    sessionRunnerActivityBoundaryMocks.readProcessRunState.mockResolvedValue('servable');
    const runner = holdRunnerReports();
    await withRunningDaemon(async (spawnSession) => {
      const first = await spawnSession({ ...REOPEN, spawnNonce: 'first-start', pendingFirstInput: FIRST_INPUT });
      expect(first).toMatchObject({ type: 'success', spawnNonce: 'first-start' });

      expect(await spawnSession({ ...REOPEN, spawnNonce: 'second-start' })).toEqual({
        type: 'success', sessionId: 'sess_plain', runnerAcceptance: 'preexisting_or_adopted', spawnNonce: 'first-start',
      });
      expect(await spawnSession({ ...REOPEN, spawnNonce: 'third-start', pendingFirstInput: { ...FIRST_INPUT, localId: 'spawn-first:other' } }))
        .toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_ALREADY_RUNNING });
      // The request that started it may be sent again: its input is already with the runner.
      expect(await spawnSession({ ...REOPEN, spawnNonce: 'first-start', pendingFirstInput: FIRST_INPUT }))
        .toMatchObject({ type: 'success', runnerAcceptance: 'same_request_runner' });

      expect(launchRunner).toHaveBeenCalledTimes(1);
      await runner.report('sess_plain');
      expect(await settledStartOutcome('first-start')).toEqual({ status: 'success', sessionId: 'sess_plain' });
    });
  });

  it.each([
    ['bound', { status: 'success', sessionId: 'sess_plain' }],
    ['lost', { status: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, errorMessage: 'The descriptor could not be written' }],
  ] as const)('counts a session as starting until its window is bound (%s)', async (binding, outcome) => {
    await stubRunnerProcessCensus('codex');
    sessionRunnerActivityBoundaryMocks.readProcessRunState.mockResolvedValue('servable');
    const attachments = await import('@/terminal/attachment/terminalAttachmentInfo');
    let releaseBinding!: () => void;
    const bindingReleased = new Promise<void>((resolve) => { releaseBinding = resolve; });
    vi.mocked(attachments.writeTerminalAttachmentInfo).mockImplementationOnce(async (params) => {
      await bindingReleased;
      if (binding === 'lost') throw new Error('The descriptor could not be written');
      return await recordBoundWindow(params);
    });
    const runner = holdRunnerReports();
    await withRunningDaemon(async (spawnSession) => {
      try {
        await spawnSession({ ...REOPEN, spawnNonce: 'first-start' });
        await runner.report('sess_plain');

        expect(await spawnSession({ ...REOPEN, spawnNonce: 'second-start' })).toMatchObject({ type: 'success', spawnNonce: 'first-start' });
        expect(await startOutcome('first-start')).toEqual({ status: 'pending' });
        expect(await spawnSession({ ...REOPEN, spawnNonce: 'third-start', pendingFirstInput: FIRST_INPUT }))
          .toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_ALREADY_RUNNING });
      } finally {
        releaseBinding();
      }
      expect(await settledStartOutcome('first-start')).toEqual(outcome);
      expect(tmuxServer.killedWindows).toHaveLength(binding === 'lost' ? 1 : 0);
      expect(launchRunner).toHaveBeenCalledTimes(1);
    });
  });

  it('refuses a first input for a session that already runs, before touching that session', async () => {
    await stubRunnerProcessCensus('codex');
    await withRunningDaemon(async (spawnSession) => {
      expect(await settledStartOutcome((await spawnSession(REOPEN)).spawnNonce)).toEqual({ status: 'success', sessionId: 'sess_plain' });
      sessionRunnerActivityBoundaryMocks.readProcessRunState.mockResolvedValue('servable');
      vi.mocked(fetchSessionByIdCompat).mockClear();
      vi.mocked(callSessionRpc).mockClear();

      expect(await spawnSession({ ...REOPEN, spawnNonce: 'late-start', pendingFirstInput: FIRST_INPUT }))
        .toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_ALREADY_RUNNING });
      expect(await startOutcome('late-start')).toEqual({ status: 'not_found' });
      expect(fetchSessionByIdCompat).not.toHaveBeenCalled();
      expect(vi.mocked(callSessionRpc).mock.calls.filter(([params]) => params.method.endsWith('pendingQueue.wake.v1'))).toEqual([]);
      expect(launchRunner).toHaveBeenCalledTimes(1);

      // Without an input the request is a plain reopen of the running session, as before.
      expect(await spawnSession({ ...REOPEN, spawnNonce: 'plain-start' }))
        .toEqual({ type: 'success', sessionId: 'sess_plain', runnerAcceptance: 'preexisting_or_adopted' });
    });
  });

  it('still answers for a start that took longer than an outcome is kept', async () => {
    const env = createEnvKeyScope(['PIGGERCODE_DAEMON_SPAWN_ACCEPTED_NONCE_TTL_MS']);
    env.patch({ PIGGERCODE_DAEMON_SPAWN_ACCEPTED_NONCE_TTL_MS: '1000' });
    const realNow = Date.now.bind(Date);
    let clockOffsetMs = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffsetMs);
    const runner = holdRunnerReports();
    try {
      await withRunningDaemon(async (spawnSession) => {
        await spawnSession({ ...REOPEN, existingSessionId: undefined, spawnNonce: 'slow-start' });
        clockOffsetMs = 2_000;
        runner.exitBeforeReport();
        expect(await settledStartOutcome('slow-start')).toMatchObject({
          status: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK,
        });
      });
    } finally {
      env.restore();
    }
  });

  it('lets automations ask for the outcome of the starts they asked for', async () => {
    const { startAutomationWorker } = await import('./automation/automationWorker');
    vi.mocked(startAutomationWorker).mockClear();
    await withRunningDaemon(async (spawnSession) => {
      await vi.waitFor(() => expect(startAutomationWorker).toHaveBeenCalled());
      const accepted = await spawnSession(REOPEN);
      const { resolveSpawnSessionByNonce } = vi.mocked(startAutomationWorker).mock.calls[0]![0];
      await vi.waitFor(async () => expect(await resolveSpawnSessionByNonce(accepted.spawnNonce)).toEqual({ status: 'success', sessionId: 'sess_plain' }));
    });
  });

  it('does not launch a runner when the handoff acceptance claim fails', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;
    const featureDecisionModule = await import('@/features/featureDecisionService');
    const featureDecisionSpy = vi.spyOn(featureDecisionModule, 'resolveCliFeatureDecisionForServer')
      .mockImplementation(async ({ featureId, env }) => {
        const serverSnapshot = { status: 'unsupported' as const, reason: 'endpoint_missing' as const };
        return { decision: featureDecisionModule.resolveCliFeatureDecision({ featureId, env, serverSnapshot }), serverSnapshot };
      });

    try {
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      let spawnSession = harness.getSpawnSession();
      for (let attempt = 0; attempt < 200 && !spawnSession; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        spawnSession = harness.getSpawnSession();
      }
      if (!spawnSession) throw new Error('Expected spawnSession to be registered');

      const claimError = new Error('durable handoff claim failed');
      const claimAttemptIdentity = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const spawnOptions = {
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        token: 'token-daemon',
        spawnNonce: `handoff-claim-failure-${claimAttemptIdentity}`,
        pendingFirstInput: {
          text: 'Keep this Pending input with the caller when acceptance fails.',
          localId: `spawn-first:${claimAttemptIdentity}`,
        },
        executionAuthorization: {
          provenance: 'user_request' as const,
          requestId: `handoff-claim-failure-local-id-${claimAttemptIdentity}`,
        },
      };
      await expect(spawnSession(spawnOptions, {
        onBeforeRunnerLaunchAccepted: async () => { throw claimError; },
      })).resolves.toMatchObject({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
        errorMessage: expect.stringContaining(claimError.message),
      });
      expect(launchRunner).not.toHaveBeenCalled();
      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (refreshEnvOriginal === undefined) delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      else process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      featureDecisionSpy.mockRestore();
      if (run) {
        harness.requestShutdown('happier-cli');
        await run.catch(() => undefined);
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('does not treat webhook metadata bindings and task start as provider activity recovery proof', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const shutdownExitCalls = exitSpy.mock.calls;
    let watchdogCompletion: unknown;
    let firingWatchdog = false;
    let releaseWatchdogGrace!: () => void;
    let observeWatchdogGrace!: () => void;
    const watchdogGraceElapsed = new Promise<void>(resolve => { observeWatchdogGrace = resolve; });
    const scheduleTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((...timerArgs: Parameters<typeof setTimeout>) => {
      if (firingWatchdog && timerArgs[1] === 100) {
        const [callback, delay, ...callbackArgs] = timerArgs;
        // The watchdog's existing grace timer elapses normally; its OS delivery
        // is held until ordinary cleanup has returned, reproducing the CI overlap.
        releaseWatchdogGrace = () => callback(...callbackArgs);
        return scheduleTimeout(observeWatchdogGrace, delay);
      }
      return scheduleTimeout(...timerArgs);
    }) as typeof setTimeout);
    let enterCleanup!: () => void;
    let releaseCleanup!: () => void;
    const cleanupEntered = new Promise<void>(resolve => { enterCleanup = resolve; });
    const cleanupReleased = new Promise<void>(resolve => { releaseCleanup = resolve; });
    const { stopCaffeinate } = await import('@/integrations/caffeinate');
    vi.mocked(stopCaffeinate).mockImplementationOnce(async () => {
      enterCleanup();
      await cleanupReleased;
    });
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
    const trackedSessionCapture: {
      current: Map<number, {
        pid: number;
        startedBy: string;
        happySessionId?: string;
        happySessionMetadataFromLocalWebhook?: Record<string, unknown>;
        spawnOptions?: Record<string, unknown>;
      }> | null;
    } = { current: null };
    vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(({ pidToTrackedSession }) => {
      trackedSessionCapture.current = pidToTrackedSession as typeof trackedSessionCapture.current;
      return vi.fn();
    });

    try {
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (harness.getTurnLifecycleHandler() && trackedSessionCapture.current) break;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      const turnLifecycleHandler = harness.getTurnLifecycleHandler();
      if (!turnLifecycleHandler) {
        throw new Error('Expected connected-service turn lifecycle handler to be registered');
      }
      const trackedSessions = trackedSessionCapture.current;
      if (!trackedSessions) {
        throw new Error('Expected tracked session map from webhook wiring');
      }

      trackedSessions.set(7301, {
        pid: 7301,
        startedBy: 'daemon',
        happySessionId: 'sess_metadata_bindings',
        spawnOptions: {
          directory: '/tmp/workspace',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        },
        happySessionMetadataFromLocalWebhook: {
          id: 'sess_metadata_bindings',
          flavor: 'claude',
          connectedServices: {
            v: 1,
            bindingsByServiceId: {
              'claude-subscription': {
                source: 'connected',
                selection: 'group',
                groupId: 'claude',
                profileId: 'leeroy_bat',
              },
            },
          },
        },
      });

      await expect(turnLifecycleHandler({
        sessionId: 'sess_metadata_bindings',
        event: 'task_started',
      })).resolves.toEqual({
        status: 'continue',
        turnCustody: {
          status: 'ignored_missing_exact_turn',
          activeTurnId: null,
        },
      });

      expect(providerActivityRecorderCapture.record).not.toHaveBeenCalled();

      harness.requestShutdown('happier-cli');
      // Capture the timer armed at shutdown admission before later drain budgets
      // install their own timers with the same duration.
      await Promise.resolve();
      const fireWatchdog = deliverShutdownWatchdog;
      await cleanupEntered;
      // Deliver the existing watchdog at the OS timer boundary while cleanup is
      // pending. Its real 100ms grace period then overlaps normal completion.
      if (!fireWatchdog) throw new Error('Expected the shutdown watchdog to be armed');
      firingWatchdog = true;
      watchdogCompletion = fireWatchdog();
      firingWatchdog = false;
      expect(releaseWatchdogGrace).toBeTypeOf('function');
      await watchdogGraceElapsed;
      releaseCleanup();
      await run;
      run = null;
    } finally {
      releaseCleanup();
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(() => vi.fn());
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      if (watchdogCompletion) {
        releaseWatchdogGrace();
      }
      await restoreDaemonExitBoundary(exitSpy);
      if (watchdogCompletion) {
        await expect(watchdogCompletion).resolves.toBeUndefined();
        expect([...new Set(shutdownExitCalls.map(([code]) => code))]).toEqual([0]);
      }
    }
  });

  it('ignores dead connected-service restart intents during startup without respawning', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    try {
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async () => ({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [
          {
            kind: 'dead',
            sessionId: 'sess-durable-restart',
            pid: 7301,
            requestedAtMs: 1_000,
            spawnOptions: {
              directory: '/tmp/workspace-durable',
              backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
              resume: 'claude-durable-thread',
              approvedNewDirectoryCreation: true,
            },
            vendorResumeId: 'claude-durable-thread',
          },
        ] as any,
      }));

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      await new Promise((resolve) => setTimeout(resolve, 0));

      const manager = sessionRespawnManagerCapture.instances[0];
      expect(manager?.handleUnexpectedExit).not.toHaveBeenCalled();

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async () => ({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [],
      }));
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('ignores dead connected-service restart intents during startup when only the happy session id is resumable', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    try {
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async () => ({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [
          {
            kind: 'dead',
            sessionId: 'sess-existing-session-restart',
            pid: 7303,
            requestedAtMs: 1_250,
            spawnOptions: {
              directory: '/tmp/workspace-existing-session',
              backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
              existingSessionId: 'sess-existing-session-restart',
              approvedNewDirectoryCreation: true,
            },
            vendorResumeId: null,
          },
        ] as any,
      }));

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      await new Promise((resolve) => setTimeout(resolve, 0));

      const manager = sessionRespawnManagerCapture.instances[0];
      expect(manager?.handleUnexpectedExit).not.toHaveBeenCalled();

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async () => ({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [],
      }));
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('does not force-respawn orphaned dead Codex startup markers', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    try {
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async () => ({
        orphanedDeadDaemonSessions: [
          {
            sessionId: 'sess-codex-startup-restart',
            pid: 7302,
          },
        ],
        connectedServiceRestartIntents: [],
      }));

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      await new Promise((resolve) => setTimeout(resolve, 0));

      const manager = sessionRespawnManagerCapture.instances[0];
      expect(manager?.handleUnexpectedExit).not.toHaveBeenCalled();
      expect(sessionRegistryCapture.removeSessionMarker).not.toHaveBeenCalledWith(7302);

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async () => ({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [],
      }));
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('does not route dead startup terminal markers through the respawn manager', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    try {
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async () => ({
        orphanedDeadDaemonSessions: [{ sessionId: 'sess-terminal-startup-restart', pid: 7304 }],
        connectedServiceRestartIntents: [],
      }));

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      for (let attempt = 0; attempt < 80; attempt += 1) {
        if (sessionRespawnManagerCapture.createSessionRunnerRespawnManager.mock.calls.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      const manager = sessionRespawnManagerCapture.instances[0];
      expect(manager?.handleUnexpectedExit).not.toHaveBeenCalled();

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async () => ({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [],
      }));
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('publishes passive orphan state without attempting terminal recovery', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    try {
      harness.apiMachine.connect.mockClear();
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async () => ({
        orphanedDeadDaemonSessions: [{ sessionId: 'sess-terminal-already-running', pid: 7305 }],
        connectedServiceRestartIntents: [],
      }));

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      for (let attempt = 0; attempt < 500; attempt += 1) {
        if (orphanedStartupSessionEndsCapture.publishOrphanedStartupSessionEnds.mock.calls.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const manager = sessionRespawnManagerCapture.instances[0];
      expect(manager).toBeDefined();
      expect(manager?.handleUnexpectedExit).not.toHaveBeenCalled();
      expect(orphanedStartupSessionEndsCapture.publishOrphanedStartupSessionEnds).toHaveBeenCalled();

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async () => ({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [],
      }));
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('tracks respawn environment variables from the effective launched Claude child env', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    const claudeConfigDirOriginal = process.env.CLAUDE_CONFIG_DIR;
    const startupSourceOriginal = process.env.PIGGERCODE_DAEMON_STARTUP_SOURCE;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    process.env.CLAUDE_CONFIG_DIR = '/tmp/claude-config';
    delete process.env.PIGGERCODE_DAEMON_STARTUP_SOURCE;

    try {
      const backendsCatalog = await import('@/backends/catalog');
      const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
      const { claudeDaemonSpawnHooks } = await import('@/backends/claude/daemon/spawnHooks');

      const trackedSessionCapture: {
        current: Map<number, {
          pid: number;
          spawnOptions?: {
            environmentVariables?: Record<string, string>;
          };
        }> | null;
      } = { current: null };

      vi.mocked(backendsCatalog.requireCatalogEntry).mockImplementation(() => ({
        id: 'claude',
        cliSubcommand: 'claude',
        vendorResumeSupport: 'supported',
        getTerminalLaunchOptionCheck,
        getDaemonSpawnHooks: async () => ({
          ...claudeDaemonSpawnHooks,
          validateSpawn: async () => ({ ok: true as const }),
        }),
      }));
      vi.mocked(backendsCatalog.resolveCatalogAgentId).mockReturnValue('claude');
      vi.mocked(backendsCatalog.resolveAgentCliSubcommand).mockReturnValue('claude');
      vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(({ pidToTrackedSession }) => {
        trackedSessionCapture.current = pidToTrackedSession as typeof trackedSessionCapture.current;
        return vi.fn();
      });

      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      let spawnSession = harness.getSpawnSession();
      for (let attempt = 0; !spawnSession && attempt < 100; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        spawnSession = harness.getSpawnSession();
      }
      if (!spawnSession) {
        throw new Error('Expected spawnSession to be registered');
      }

      const spawnResult = await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        token: 't',
      });

      expect(spawnResult.type).toBe('success');

      const launchedEnv = launchRunner.mock.calls.at(-1)?.[1].env;
      if (!launchedEnv) throw new Error('Expected the environment of the launched runner');

      // The Claude child runs on its PiggerCode account: its config dir is the account's, never the machine's own.
      expect(launchedEnv?.CLAUDE_CONFIG_DIR).toBe('/tmp/claude-connected');

      const trackedSessions = trackedSessionCapture.current;
      if (!trackedSessions) {
        throw new Error('Expected tracked session map from webhook wiring');
      }

      expect(trackedSessions.get(12345)?.spawnOptions?.environmentVariables?.CLAUDE_CONFIG_DIR).toBe('/tmp/claude-connected');

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      const backendsCatalog = await import('@/backends/catalog');
      const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
      vi.mocked(backendsCatalog.requireCatalogEntry).mockImplementation(() => ({
        id: 'codex',
        cliSubcommand: 'codex',
        vendorResumeSupport: 'supported',
        getTerminalLaunchOptionCheck,
      }));
      vi.mocked(backendsCatalog.resolveCatalogAgentId).mockReturnValue('codex');
      vi.mocked(backendsCatalog.resolveAgentCliSubcommand).mockReturnValue('codex');
      vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(() => vi.fn());
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      if (claudeConfigDirOriginal === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR;
      } else {
        process.env.CLAUDE_CONFIG_DIR = claudeConfigDirOriginal;
      }
      if (startupSourceOriginal === undefined) {
        delete process.env.PIGGERCODE_DAEMON_STARTUP_SOURCE;
      } else {
        process.env.PIGGERCODE_DAEMON_STARTUP_SOURCE = startupSourceOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it.each([
    'resume_after_stop', 'respawn', 'early_report', 'exit_before_report',
    'marker_write_failed', 'early_report_marker_failed', 'window_unconfirmed', 'window_not_started',
    'binding_write_failed', 'exit_before_binding', 'exit_after_binding',
  ] as const)('completes an accepted start through its real owners (%s)', async (contract) => {
    await withRealStartOwners({
      // Only a case about tmux's own answer runs the real client.
      ...(contract === 'window_unconfirmed' || contract === 'window_not_started' ? { tmuxAnswer: contract } : {}),
      respawnEnabled: contract === 'resume_after_stop' || contract === 'respawn',
      failingFile: contract === 'marker_write_failed' ? 'marker' : contract === 'binding_write_failed' ? 'binding' : undefined,
    }, async (start) => {
      const heldMarker = contract === 'early_report' || contract === 'early_report_marker_failed' || contract === 'exit_before_report'
        ? start.holdFile('marker', { fails: contract === 'early_report_marker_failed' }) : undefined;
      const heldBinding = contract === 'exit_before_binding' ? start.holdFile('binding')
        : contract === 'exit_after_binding' ? start.holdFile('binding', { after: true }) : undefined;
      if (contract === 'resume_after_stop') await harness.getStopSession()!('sess_plain');
      const accepting = start.spawn();

      if (contract === 'early_report' || contract === 'early_report_marker_failed') {
        await heldMarker!.entered;
        await start.report();
        expect(await startOutcome(START_NONCE)).not.toMatchObject({ status: 'success' });
        const lateBinding = contract === 'early_report' ? start.holdFile('binding') : undefined;
        heldMarker!.release();
        if (lateBinding) {
          expect(await accepting).toMatchObject({ type: 'success', sessionId: 'sess_plain' });
          await lateBinding.entered;
          expect(await startOutcome(START_NONCE)).toEqual({ status: 'pending' });
          lateBinding.release();
          expect(await settledStartOutcome(START_NONCE)).toEqual({ status: 'success', sessionId: 'sess_plain' });
          return;
        }
      }
      if (contract === 'exit_before_report') {
        await heldMarker!.entered;
        start.exit();
        heldMarker!.release();
      }

      const accepted = await accepting;
      if (contract === 'window_unconfirmed' || contract === 'window_not_started') {
        expect(accepted).toMatchObject({
          type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
          errorDetail: { failureReason: { code: contract === 'window_unconfirmed' ? 'tmux_window_unconfirmed' : 'tmux_window_failed' } },
        });
        expect(start.owners().tracked.size).toBe(0);
        expect(start.owners().awaiters.size).toBe(0);
        // The window may still open and read its launch handoff when tmux's answer was lost.
        const handoff = access(start.tmuxLaunchHandoffPath());
        if (contract === 'window_unconfirmed') await expect(handoff).resolves.toBeUndefined();
        else await expect(handoff).rejects.toMatchObject({ code: 'ENOENT' });
        return;
      }
      if (contract === 'marker_write_failed' || contract === 'early_report_marker_failed') {
        expect(accepted).toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED });
        expect(start.owners().awaiters.size).toBe(0);
        expect(start.owners().reportTimeouts.size).toBe(0);
        expect(await start.readBinding()).toBeNull();
        return;
      }
      expect(accepted).toMatchObject({ type: 'success', sessionId: 'sess_plain' });
      if (contract === 'exit_before_report') {
        expect(await settledStartOutcome(START_NONCE)).toMatchObject({
          status: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK,
        });
        await vi.waitFor(() => expect(start.owners().tracked.size).toBe(0));
        expect(start.owners().reportTimeouts.size).toBe(0);
        await vi.waitFor(async () => expect(await start.readMarker()).toBeNull());
        return;
      }

      await start.report();
      if (contract === 'exit_before_binding' || contract === 'exit_after_binding') {
        await heldBinding!.entered;
        expect(await start.readBinding()).toEqual(contract === 'exit_after_binding' ? expect.objectContaining({ version: 2 }) : null);
        await start.exitObserved();
        // The exit waits for the binding it overlapped with, so that nobody is told of a session that is gone.
        expect(await startOutcome(START_NONCE)).toEqual({ status: 'pending' });
        expect(start.owners().tracked.has(12345)).toBe(true);
        heldBinding!.release();
        expect(await settledStartOutcome(START_NONCE)).toMatchObject({
          status: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK,
        });
        await vi.waitFor(() => expect(start.owners().tracked.has(12345)).toBe(false));
        return;
      }
      if (contract === 'binding_write_failed') {
        expect(await settledStartOutcome(START_NONCE)).toMatchObject({ status: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED });
        expect(tmuxServer.killedWindows).toEqual(['happy:@1']);
        expect(await start.readBinding()).toBeNull();
        return;
      }

      expect(await settledStartOutcome(START_NONCE)).toEqual({ status: 'success', sessionId: 'sess_plain' });
      expect(await start.readBinding()).toMatchObject({ version: 2, handle: { kind: 'tmux', sessionName: 'happy', paneId: '@1' } });
      // An explicit reopen ends the stop, and each launch has its own attempt.
      const crashed = start.owners().tracked.get(12345)!;
      start.owners().tracked.delete(12345);
      start.respawnManager().handleUnexpectedExit(crashed, { reason: 'process-exited', code: 1, signal: null });
      await vi.waitFor(() => expect(launchRunner).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(start.owners().awaiters.has(12345)).toBe(true));
      await start.report();
      expect(await startOutcome(START_NONCE)).toEqual({ status: 'success', sessionId: 'sess_plain' });
    });
  });

  it('ends a start with the words of its process, long before it notices the exit', async () => {
    await withRealStartOwners({}, async (start) => {
      expect(await start.spawn()).toMatchObject({ type: 'success', sessionId: 'sess_plain' });

      harness.getOnSessionStartFailed()!({ pid: 12345, errorMessage: 'The relay cannot be reached.' });

      expect(await settledStartOutcome(START_NONCE)).toEqual({
        status: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK, errorMessage: 'The relay cannot be reached.',
      });
      expect(start.owners().tracked.has(12345)).toBe(true);
      await start.exitObserved();
      await vi.waitFor(() => expect(start.owners().tracked.size).toBe(0));
      await vi.waitFor(async () => expect(await start.readMarker()).toBeNull());
    });
  });

  // The daemon forgot the outcome (it restarted, or the outcome is no longer kept): what it finds on disk and what the
  // runner answers decide whether that start counts as finished.
  it.each([
    ['ready', 'success'], ['ready_without_published_id', 'success'],
    ['runner_not_answering', 'pending'], ['unbound', 'pending'], ['bound_to_another_server', 'pending'],
    ['marker_of_another_session', 'pending'], ['marker_of_another_process', 'pending'], ['marker_of_another_run', 'pending'],
    ['rebound_meanwhile', 'pending'], ['stopping_meanwhile', 'pending'], ['taken_over_meanwhile', 'pending'],
  ] as const)('answers for a start whose outcome it no longer has (%s)', async (contract, expected) => {
    const env = createEnvKeyScope(['PIGGERCODE_DAEMON_SPAWN_ACCEPTED_NONCE_TTL_MS']);
    env.patch({ PIGGERCODE_DAEMON_SPAWN_ACCEPTED_NONCE_TTL_MS: '3000' });
    const realNow = Date.now.bind(Date);
    let clockOffsetMs = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffsetMs);
    try {
      await withRealStartOwners({}, async (start) => {
        expect(await start.spawn()).toMatchObject({ type: 'success', sessionId: 'sess_plain' });
        await start.report();
        expect(await settledStartOutcome(START_NONCE)).toEqual({ status: 'success', sessionId: 'sess_plain' });
        const runner = start.owners().tracked.get(12345)!;
        await runner.startupCustody?.finalization;
        await runner.reportMarkerCustody?.pending;

        const rebind = async (change: Readonly<{ attachmentId?: string; tmpDir?: string }>) => {
          const bound = await start.readBinding();
          if (!bound || bound.version === 1 || bound.terminal.mode !== 'tmux') throw new Error('Expected the bound window');
          const attachmentId = change.attachmentId ?? bound.attachmentId;
          const tmpDir = change.tmpDir ?? bound.handle.socketDir;
          await start.writeBinding({
            attachmentId, handle: { ...bound.handle, attachmentId: attachmentId as typeof bound.attachmentId, socketDir: tmpDir },
            terminal: { ...bound.terminal, tmux: { ...bound.terminal.tmux!, tmpDir } },
          });
        };
        const rewriteMarker = async (change: Record<string, unknown>) => {
          const marker = JSON.parse(await readFile(start.markerPath, 'utf8')) as Record<string, unknown>;
          await writeFile(start.markerPath, JSON.stringify({ ...marker, ...change }));
        };
        const meanwhile: Partial<Record<typeof contract, () => Promise<void> | void>> = {
          rebound_meanwhile: async () => await rebind({ attachmentId: 'replacement-attachment' }),
          stopping_meanwhile: () => { runner.reportMarkerCustody = { pending: Promise.resolve(), retiring: true }; },
          taken_over_meanwhile: () => { start.owners().tracked.set(12345, { ...runner, happySessionId: 'sess_changed' }); },
        };
        if (contract === 'ready_without_published_id') delete runner.publishedTerminalControlServiceabilityAttachmentId;
        if (contract === 'unbound') await unlink(start.bindingPath);
        if (contract === 'bound_to_another_server') await rebind({ tmpDir: '/tmp/another-tmux-server' });
        if (contract === 'marker_of_another_session') await rewriteMarker({ happySessionId: 'different-session' });
        if (contract === 'marker_of_another_process') await rewriteMarker({ pid: 23456 });
        if (contract === 'marker_of_another_run') {
          runner.processInstanceFingerprint = 'accepted-runner-instance';
          await rewriteMarker({ processInstanceFingerprint: 'different-runner-instance' });
        }
        let asked = false;
        vi.mocked(callSessionRpc).mockImplementation(async () => {
          if (!asked) await meanwhile[contract]?.();
          asked = true;
          if (contract === 'runner_not_answering') return { ok: false, errorCode: 'rpc_method_unavailable' };
          return { ok: true, capability: 'pending_queue_wake_v1', protocolVersion: 1, method: 'session.pendingQueue.wake.v1' };
        });

        clockOffsetMs = 3_001;
        expect(await startOutcome(START_NONCE)).toEqual(
          expected === 'success' ? { status: 'success', sessionId: 'sess_plain' } : { status: 'pending' });
        // The request itself may come again as well: it never launches a second runner.
        expect(await start.spawn()).toMatchObject({ type: 'success', runnerAcceptance: 'same_request_runner' });
        expect(launchRunner).toHaveBeenCalledTimes(1);
      });
    } finally {
      env.restore();
    }
  });

  it('on a computer connected through the desktop app, refuses to start any agent session there', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const previousRefresh = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    const previousManagedBy = process.env.PIGGERCODE_DAEMON_SERVICE_MANAGED_BY;
    const fixtureHome = await mkdtemp(join(tmpdir(), 'happier-agents-not-hosted-'));
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    process.env.PIGGERCODE_DAEMON_SERVICE_MANAGED_BY = 'desktop';
    let run: Promise<void> | null = null;
    launchRunner.mockClear();
    try {
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      const spawnSession = await waitForSpawnSessionRegistration();
      const result = await spawnSession({
        directory: fixtureHome, backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, token: 't',
      });
      expect(result).toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.AGENTS_NOT_HOSTED });
      expect(launchRunner).not.toHaveBeenCalled();
    } finally {
      if (run) { harness.requestShutdown('happier-cli'); await run; }
      if (previousRefresh === undefined) delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      else process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = previousRefresh;
      if (previousManagedBy === undefined) delete process.env.PIGGERCODE_DAEMON_SERVICE_MANAGED_BY;
      else process.env.PIGGERCODE_DAEMON_SERVICE_MANAGED_BY = previousManagedBy;
      await restoreDaemonExitBoundary(exitSpy);
      await rm(fixtureHome, { recursive: true, force: true });
    }
  });

  it('refuses a session whose tmux socket folder lies in a shared folder whose computer is away, and only then', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const previousRefresh = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    // The actual shared-folder check over a temp home whose authorized_keys lets the computer "laptop" mount a folder
    // at ~/code; nothing is mounted there, so that computer is away.
    const home = await mkdtemp(join(tmpdir(), 'piggercode-tmux-share-'));
    await mkdir(join(home, '.ssh'));
    await writeFile(join(home, '.ssh', 'authorized_keys'), `restrict,command="'/opt/piggercode' 'machine' 'shared-folders' 'serve' '--label' 'laptop' '--place' 'code'" `
      + 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAJVPx8qobM6cn2cdoT1VJ30fi/QBW/E9V0nQAWskEj9 piggercode-shared-folders:machine-1\n');
    const homeOriginal = process.env.HOME;
    const terminal = { mode: 'tmux', tmux: { sessionName: 'happy', isolated: true, tmpDir: join(home, 'code', 'tmux') } } as const;
    const laptopAway = { code: 'shared_folder_unavailable', params: { path: '~/code', computer: 'laptop' } };
    let run: Promise<void> | null = null;
    try {
      const catalog = await import('@/backends/catalog');
      const { codexDaemonSpawnHooks } = await import('@/backends/codex/daemon/spawnHooks');
      vi.mocked(catalog.requireCatalogEntry).mockImplementation(() => ({
        id: 'codex',
        cliSubcommand: 'codex',
        vendorResumeSupport: 'supported',
        getTerminalLaunchOptionCheck,
        getDaemonSpawnHooks: async () => ({
          ...codexDaemonSpawnHooks,
          validateSpawn: async () => ({ ok: true as const }),
        }),
      }));
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      const spawnSession = await waitForSpawnSessionRegistration();
      process.env.HOME = home;

      expect(await spawnSession({ directory: '/tmp', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, terminal, token: 't' }))
        .toMatchObject({
          type: 'error',
          errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
          errorMessage: expect.stringContaining('laptop'),
          errorDetail: { kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.FAILURE_REASON, failureReason: laptopAway },
        });
      // And a session in a folder of that computer.
      expect(await spawnSession({ directory: join(home, 'code', 'app'), backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, token: 't' }))
        .toEqual({
          type: 'error',
          errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
          errorMessage: expect.stringContaining('laptop'),
          errorDetail: { kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.FAILURE_REASON, failureReason: laptopAway },
        });
      await expect(access(join(home, 'code'))).rejects.toThrow();
      expect(launchRunner).not.toHaveBeenCalled();

      // A socket folder on this machine is nobody else's business.
      expect(await spawnSession({ directory: '/tmp', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        terminal: { mode: 'tmux', tmux: { ...terminal.tmux, tmpDir: join(home, 'tmux') } }, token: 't' })).toMatchObject({ type: 'success' });
    } finally {
      if (homeOriginal === undefined) delete process.env.HOME;
      else process.env.HOME = homeOriginal;
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const catalog = await import('@/backends/catalog');
      vi.mocked(catalog.requireCatalogEntry).mockImplementation(() => ({
        id: 'codex', cliSubcommand: 'codex', vendorResumeSupport: 'supported', getTerminalLaunchOptionCheck,
      }));
      await rm(home, { recursive: true, force: true });
      if (previousRefresh === undefined) delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      else process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = previousRefresh;
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('says that the window could not open when the tmux socket folder cannot be used', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const previousRefresh = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    const root = await mkdtemp(join(tmpdir(), 'piggercode-tmux-unsafe-root-'));
    const badTmpDir = join(root, 'socket-root-blocked-by-file');
    await writeFile(badTmpDir, 'not-a-directory');
    const terminal = { mode: 'tmux', tmux: { sessionName: '', isolated: true, tmpDir: badTmpDir } } as const;
    let run: Promise<void> | null = null;
    try {
      const catalog = await import('@/backends/catalog');
      const { codexDaemonSpawnHooks } = await import('@/backends/codex/daemon/spawnHooks');
      vi.mocked(catalog.requireCatalogEntry).mockImplementation(() => ({
        id: 'codex',
        cliSubcommand: 'codex',
        vendorResumeSupport: 'supported',
        getTerminalLaunchOptionCheck,
        getDaemonSpawnHooks: async () => ({
          ...codexDaemonSpawnHooks,
          validateSpawn: async () => ({ ok: true as const }),
        }),
      }));

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      const spawnSession = await waitForSpawnSessionRegistration();

      expect(await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        terminal,
        token: 't',
      })).toMatchObject({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
        errorMessage: expect.stringMatching(/^The terminal session could not open a tmux window: .*EEXIST/),
        errorDetail: {
          kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.FAILURE_REASON,
          failureReason: { code: 'tmux_window_failed', params: { detail: expect.stringContaining('EEXIST') } },
        },
      });
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const catalog = await import('@/backends/catalog');
      vi.mocked(catalog.requireCatalogEntry).mockImplementation(() => ({
        id: 'codex', cliSubcommand: 'codex', vendorResumeSupport: 'supported', getTerminalLaunchOptionCheck,
      }));
      await rm(root, { recursive: true, force: true });
      if (previousRefresh === undefined) delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      else process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = previousRefresh;
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('propagates canonicalized connected-service group bindings into the launched child env and tracked spawn options', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';

    try {
      const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
      const trackedSessionCapture: {
        current: Map<number, {
          pid: number;
          spawnOptions?: {
            connectedServices?: unknown;
          };
        }> | null;
      } = { current: null };

      vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(({ pidToTrackedSession }) => {
        trackedSessionCapture.current = pidToTrackedSession as typeof trackedSessionCapture.current;
        return vi.fn();
      });

      resolveConnectedServiceAuthForSpawnMock.mockResolvedValueOnce({
        env: { CODEX_HOME: '/tmp/codex-connected' },
        cleanupOnFailure: null,
        cleanupOnExit: null,
        connectedServicesBindings: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'happier',
              profileId: 'codex4',
            },
          },
        },
      });

      const { startDaemon } = await import('./startDaemon');
      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      let spawnSession = harness.getSpawnSession();
      for (let attempt = 0; !spawnSession && attempt < 100; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        spawnSession = harness.getSpawnSession();
      }
      if (!spawnSession) {
        throw new Error('Expected spawnSession to be registered');
      }

      const spawnResult = await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'happier',
              profileId: 'we-are',
            },
          },
        },
        token: 't',
      });

      expect(spawnResult.type).toBe('success');

      const launchedEnv = launchRunner.mock.calls.at(-1)?.[1].env;
      if (!launchedEnv) throw new Error('Expected the environment of the launched runner');

      expect(parseSessionConnectedServicesBindingsJson(
        launchedEnv[PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY] ?? null,
      )).toEqual({
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'happier',
            profileId: 'codex4',
          },
        },
      });

      const trackedSessions = trackedSessionCapture.current;
      if (!trackedSessions) {
        throw new Error('Expected tracked session map from webhook wiring');
      }
      expect(trackedSessions.get(12345)?.spawnOptions?.connectedServices).toEqual({
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'happier',
            profileId: 'codex4',
          },
        },
      });

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
      vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(() => vi.fn());
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it.each([
    ['may not be used on this machine', new ConnectedServiceManagementDeniedError({
      serviceId: 'openai-codex', reason: 'outdated_machines', managingMachineId: 'machine-1', outdatedMachines: ['mini', 'tower'],
    }), { code: 'subscription_machines_outdated', params: { machines: 'mini, tower' } }],
    ['needs another program than this machine has', new FailureReasonError('Claude Code is too old.', {
      code: 'third_party_claude_outdated', params: { version: '2.1.300' },
    }), { code: 'third_party_claude_outdated', params: { version: '2.1.300' } }],
  ])('gives the reason when the account of a launch %s', async (_what, refusal, failureReason) => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<unknown> | null = null;
    let shutdownRequested = false;
    try {
      resolveConnectedServiceAuthForSpawnMock.mockRejectedValueOnce(refusal);
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const spawnSession = await waitForSpawnSessionRegistration();

      await expect(spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': { source: 'connected', selection: 'group', groupId: 'happier', profileId: 'primary' },
          },
        },
        token: 't',
      })).resolves.toEqual({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: refusal.message,
        errorDetail: {
          kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.FAILURE_REASON,
          failureReason,
        },
      });
      expect(launchRunner).not.toHaveBeenCalled();

      shutdownRequested = true;
      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (!shutdownRequested) {
        harness.requestShutdown('happier-cli');
        await run?.catch(() => {});
      }
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('fails closed with a stable validation result when hard-limit quota evidence is incomplete', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<unknown> | null = null;
    let shutdownRequested = false;
    try {
      resolveConnectedServiceAuthForSpawnMock.mockRejectedValueOnce(
        new ConnectedServiceAuthGroupQuotaProbeIncompleteError('deadline_exceeded'),
      );
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const spawnSession = await waitForSpawnSessionRegistration();

      await expect(spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'group',
              groupId: 'happier',
              profileId: 'primary',
            },
          },
        },
        token: 't',
      })).resolves.toEqual({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: 'Connected service account availability could not be verified before launch. Please retry.',
        errorDetail: { kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.FAILURE_REASON, failureReason: { code: 'subscription_quota_unknown' } },
      });
      expect(launchRunner).not.toHaveBeenCalled();

      shutdownRequested = true;
      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (!shutdownRequested) {
        harness.requestShutdown('happier-cli');
        await run?.catch(() => {});
      }
      if (refreshEnvOriginal === undefined) delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      else process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('tracks connected-service materialization diagnostics on spawn options for downstream switch surfaces', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';

    const diagnostics = [{
      code: 'state_sharing_degraded',
      providerId: 'claude',
      serviceId: 'anthropic',
      requestedStateMode: 'shared',
      effectiveStateMode: 'isolated',
      reason: 'provider_state_unavailable',
    }] as const;

    let run: Promise<void> | null = null;
    try {
      const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
      const trackedSessionCapture: {
        current: Map<number, {
          pid: number;
          spawnOptions?: {
            materializationDiagnostics?: readonly ConnectedServicesMaterializationDiagnostic[];
          };
        }> | null;
      } = { current: null };

      vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(({ pidToTrackedSession }) => {
        trackedSessionCapture.current = pidToTrackedSession as typeof trackedSessionCapture.current;
        return vi.fn();
      });

      resolveConnectedServiceAuthForSpawnMock.mockResolvedValueOnce({
        env: { CLAUDE_CONFIG_DIR: '/tmp/claude-connected' },
        cleanupOnFailure: null,
        cleanupOnExit: null,
        diagnostics,
      });

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      let spawnSession = harness.getSpawnSession();
      for (let attempt = 0; !spawnSession && attempt < 20; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        spawnSession = harness.getSpawnSession();
      }
      if (!spawnSession) {
        throw new Error('Expected spawnSession to be registered');
      }

      const spawnResult = await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            anthropic: {
              source: 'connected',
              selection: 'profile',
              profileId: 'key-1',
            },
          },
        },
        token: 't',
      });

      expect(spawnResult).toMatchObject({ type: 'success' });
      const trackedSessions = trackedSessionCapture.current;
      if (!trackedSessions) {
        throw new Error('Expected tracked session map from webhook wiring');
      }
      expect(trackedSessions.get(12345)?.spawnOptions?.materializationDiagnostics).toEqual(diagnostics);

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
      vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(() => vi.fn());
      if (run) {
        harness.requestShutdown('happier-cli');
        await run.catch(() => {});
      }
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('derives vendor resume id from existing session metadata and passes --resume to the spawned runner', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';

    try {
      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      let spawnSession = harness.getSpawnSession();
      for (let attempt = 0; !spawnSession && attempt < 20; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        spawnSession = harness.getSpawnSession();
      }
      if (!spawnSession) {
        throw new Error('Expected spawnSession to be registered');
      }

      await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        existingSessionId: 'sess_plain',
        token: 't',
      });

      expect(launchRunner).toHaveBeenCalledTimes(1);
      const firstCall = launchRunner.mock.calls[0]!;
      const argv = firstCall[0];
      expect(argv).toEqual(expect.arrayContaining(['--existing-session', 'sess_plain']));
      expect(argv).toEqual(expect.arrayContaining(['--resume', 'vendor-plain-1']));

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  // The daemon opens a session again by itself after a crash or for another account. It remembers the conversation the
  // session was started with, but the session may have moved to another one since, and its metadata say so.
  const metadataAtRelay = (metadata: Record<string, unknown> | string) => createSessionRecordFixture({
    id: 'sess_plain', encryptionMode: 'plain', dataEncryptionKey: null,
    metadata: typeof metadata === 'string' ? metadata : JSON.stringify(metadata),
  });

  it.each([
    ['the conversation its metadata name', { codexSessionId: 'conversation-shown-now' }, 'conversation-of-the-start', 'conversation-shown-now'],
    ['the remembered one while its metadata name none', {}, 'conversation-of-the-start', 'conversation-of-the-start'],
    ['a new one when neither knows any', {}, null, null],
  ] as const)('opens a session again by itself in %s', async (_case, shown, rememberedResume, opened) => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(metadataAtRelay({ flavor: 'codex', path: '/tmp', ...shown }));
    await withRunningDaemon(async (spawnSession) => {
      expect(await spawnSession({ ...REOPEN, rememberedResume })).toMatchObject({ type: 'success', sessionId: 'sess_plain' });
    });

    const launch = launchRunner.mock.calls[0]!;
    if (opened) expect(launch[0]).toEqual(expect.arrayContaining(['--resume', opened]));
    else expect(launch[0]).not.toContain('--resume');
    if (opened !== rememberedResume) expect(JSON.stringify(launch)).not.toContain(rememberedResume);
  });

  it.each(['conversation-of-the-start', null])('opens nothing by itself while the metadata cannot be read (remembered: %s)', async (rememberedResume) => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(metadataAtRelay('not readable'));
    await withRunningDaemon(async (spawnSession) => {
      expect(await spawnSession({ ...REOPEN, rememberedResume })).toMatchObject({
        type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'Failed to fetch existing session for resume.',
      });
    });
    expect(launchRunner).not.toHaveBeenCalled();
  });

  it('opens a session again by itself with what was chosen since its last start', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(metadataAtRelay({
      flavor: 'claude', claudeSessionId: 'conversation-1', path: '/tmp',
      permissionMode: 'yolo', permissionModeUpdatedAt: 710,
      modelOverrideV1: { v: 1, modelId: 'claude-opus-chosen-since', updatedAt: 730 },
    }));
    await withRunningDaemon(async (spawnSession) => {
      expect(await spawnSession({
        ...REOPEN, backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, rememberedResume: 'conversation-1',
        permissionMode: 'default', permissionModeUpdatedAt: 100, modelId: 'claude-opus-of-the-start', modelUpdatedAt: 100,
      })).toMatchObject({ type: 'success', sessionId: 'sess_plain' });
    });

    expect(launchRunner.mock.calls[0]![0]).toEqual(expect.arrayContaining([
      '--permission-mode', 'bypassPermissions', '--model', 'claude-opus-chosen-since',
    ]));
  });

  it.each([
    ['shows it now', { claudeSessionId: 'vendor-claude-1' }, 'session_open_elsewhere'],
    ['shows a conversation nobody can tell', 'not readable', 'session_state_unknown'],
    ['has left it', { claudeSessionId: 'conversation-it-moved-to' }, null],
    ['was deleted for good and nobody will ever tell', null, null],
  ] as const)('opens a conversation unless another running session %s', async (_state, shown, refusal) => {
    await withRealStartOwners({}, async (start) => {
      const ownSession = vi.mocked(fetchSessionByIdCompat).getMockImplementation()!;
      vi.mocked(fetchSessionByIdCompat).mockImplementation(async (params) => {
        if (params.sessionId !== 'sess_other') return await ownSession(params);
        return shown && { ...metadataAtRelay(typeof shown === 'string' ? shown : { flavor: 'claude', path: '/tmp', ...shown }), id: 'sess_other' };
      });
      const startedWith = refusal === 'session_state_unknown' || !shown ? 'conversation-of-its-start' : 'vendor-claude-1';
      start.owners().tracked.set(process.pid, {
        pid: process.pid, startedBy: 'daemon', happySessionId: 'sess_other', vendorResumeId: startedWith,
        spawnOptions: { directory: '/tmp', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, resume: startedWith },
      });

      expect(await start.spawn()).toMatchObject(refusal
        ? { type: 'error', errorDetail: { failureReason: { code: refusal } } }
        : { type: 'success', sessionId: 'sess_plain' });
      expect(launchRunner).toHaveBeenCalledTimes(refusal ? 0 : 1);
      start.owners().tracked.delete(process.pid);
      if (!refusal) await start.report();
    });
  });

  const titleOf = (sessionId: string) => ({
    summary: { text: 'Fix login', updatedAt: 1 },
    providerSessionInfoV1: { v: 1, provider: 'claude', sessionId, observedAt: 1, title: 'Fix login' },
  });
  it.each<[string, Readonly<{ isKept?: boolean; metadata?: Record<string, unknown> }>, boolean]>([
    ['with the folder of a worktree', { isKept: true }, true],
    ['nowhere, as it never got a message', {}, false],
    ['nowhere, as `/clear` began it a moment ago', { metadata: titleOf('conversation-before-the-clear') }, false],
    ['nowhere, although it has a title', { metadata: titleOf('vendor-claude-1') }, true],
  ])('has the account of a Claude session checked for a conversation Claude keeps %s', async (_place, { isKept, metadata }, isChecked) => {
    const env = createEnvKeyScope(['CLAUDE_CONFIG_DIR']);
    const claudeConfigDir = await mkdtemp(join(tmpdir(), 'happier-claude-config-'));
    env.patch({ CLAUDE_CONFIG_DIR: claudeConfigDir });
    try {
      const project = join(claudeConfigDir, 'projects', 'a-worktree');
      await mkdir(project, { recursive: true });
      if (isKept) await writeFile(join(project, 'vendor-claude-1.jsonl'), '{}\n');
      await withRealStartOwners({}, async (start) => {
        vi.mocked(fetchSessionByIdCompat).mockImplementation(async () => metadataAtRelay({
          flavor: 'claude', claudeSessionId: 'vendor-claude-1', path: '/tmp', ...metadata,
        }));
        expect(await start.spawn()).toMatchObject({ type: 'success', sessionId: 'sess_plain' });
        expect(resolveConnectedServiceAuthForSpawnMock).toHaveBeenLastCalledWith(expect.objectContaining({
          vendorResumeId: isChecked ? 'vendor-claude-1' : null,
        }));
        await start.report();
      });
    } finally {
      env.restore();
      await rm(claudeConfigDir, { recursive: true, force: true });
    }
  });

  it('waits for the relay before it opens a crashed session again, in the conversation the session had moved to', async () => {
    await withRealStartOwners({ respawnEnabled: true }, async (start) => {
      expect(await start.spawn()).toMatchObject({ type: 'success', sessionId: 'sess_plain' });
      await start.report();
      expect(await settledStartOutcome(START_NONCE)).toEqual({ status: 'success', sessionId: 'sess_plain' });

      vi.mocked(fetchSessionByIdCompat)
        .mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
        .mockResolvedValueOnce(metadataAtRelay('not readable'))
        .mockResolvedValue(metadataAtRelay({ flavor: 'claude', claudeSessionId: 'conversation-shown-now', path: '/tmp' }));
      const crashed = start.owners().tracked.get(12345)!;
      start.owners().tracked.delete(12345);
      start.respawnManager().handleUnexpectedExit(crashed, { reason: 'process-exited', code: 1, signal: null });

      await vi.waitFor(() => expect(launchRunner).toHaveBeenCalledTimes(2), { timeout: 5_000 });
      expect(launchRunner.mock.calls[1]![0]).toEqual(expect.arrayContaining(['--resume', 'conversation-shown-now']));
      await vi.waitFor(() => expect(start.owners().awaiters.has(12345)).toBe(true));
      await start.report();
    });
  });

  it('does not keep trying to open a crashed session again once the relay refuses the login', async () => {
    await withRealStartOwners({ respawnEnabled: true }, async (start) => {
      expect(await start.spawn()).toMatchObject({ type: 'success', sessionId: 'sess_plain' });
      await start.report();
      expect(await settledStartOutcome(START_NONCE)).toEqual({ status: 'success', sessionId: 'sess_plain' });

      vi.mocked(fetchSessionByIdCompat).mockClear().mockRejectedValue(createHttpStatusError(401, 'Unauthorized (401)', 'not_authenticated'));
      const crashed = start.owners().tracked.get(12345)!;
      start.owners().tracked.delete(12345);
      start.respawnManager().handleUnexpectedExit(crashed, { reason: 'process-exited', code: 1, signal: null });

      await vi.waitFor(() => expect(fetchSessionByIdCompat).toHaveBeenCalled());
      // Two more tries would have come within this time.
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(fetchSessionByIdCompat).toHaveBeenCalledTimes(1);
      expect(launchRunner).toHaveBeenCalledTimes(1);
    });
  });

  it('resolves persisted runtime state before spawning an existing session with stale incoming controls', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';

    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
      createSessionRecordFixture({
        id: 'sess_yolo_restore',
        encryptionMode: 'plain',
        metadata: JSON.stringify({
          flavor: 'claude',
          claudeSessionId: 'vendor-claude-restore',
          path: '/tmp',
          permissionMode: 'yolo',
          permissionModeUpdatedAt: 200,
        }),
        dataEncryptionKey: null,
      }),
    );
    vi.mocked(waitForSessionWebhook).mockImplementationOnce((params) => completeReportedSession(params, 'sess_claude_repair'));

    try {
      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      let spawnSession = harness.getSpawnSession();
      for (let attempt = 0; !spawnSession && attempt < 20; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        spawnSession = harness.getSpawnSession();
      }
      if (!spawnSession) {
        throw new Error('Expected spawnSession to be registered');
      }

      await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        existingSessionId: 'sess_yolo_restore',
        permissionMode: 'default',
        permissionModeUpdatedAt: 100,
        token: 't',
      });

      expect(launchRunner).toHaveBeenCalledTimes(1);
      const firstCall = launchRunner.mock.calls[0]!;
      const argv = firstCall[0];
      expect(argv).toEqual(expect.arrayContaining(['--existing-session', 'sess_yolo_restore']));
      expect(argv).toEqual(expect.arrayContaining(['--resume', 'vendor-claude-restore']));
      expect(argv).toEqual(expect.arrayContaining(['--permission-mode', 'bypassPermissions']));

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('keeps live reattached daemon sessions running under their original CLI runtime during startup', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';

    try {
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async ({ pidToTrackedSession }) => {
        pidToTrackedSession.set(6480, {
          pid: 6480,
          startedBy: 'daemon',
          happySessionId: 'sess-stale-6480',
          reattachedFromDiskMarker: true,
          processCommand:
            'bun C:/hq/windetachedfix-007/happier-v0.2.4-windows-x64/package-dist/index.mjs codex --happy-starting-mode remote --started-by daemon --existing-session sess-stale-6480',
          spawnOptions: {
            directory: '/tmp/workspace-stale',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          },
        } as any);
        return { orphanedDeadDaemonSessions: [], connectedServiceRestartIntents: [] };
      });

      const stopSessionModule = await import('./sessions/stopSession');
      const stopSessionSpy = vi.fn(async () => ({ status: 'stopped' as const }));
      vi.mocked(stopSessionModule.createStopSession).mockReturnValue(stopSessionSpy as any);

      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();

      for (let attempt = 0; attempt < 20; attempt += 1) {
        if (harness.getSpawnSession()) break;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      expect(stopSessionSpy).not.toHaveBeenCalled();
      expect(launchRunner).not.toHaveBeenCalled();

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  type StaleRunnerOnUpdateScenario = Readonly<{
    run: Promise<void>;
    isSignalled: (pid: number) => boolean;
    waitUntil: (condition: () => boolean, attempts?: number) => Promise<void>;
    exitObservers: Array<(pid: number, exit: { reason: string; code: number | null; signal: string | null }) => void>;
  }>;

  async function runStaleRunnerOnUpdateScenario(
    body: (scenario: StaleRunnerOnUpdateScenario) => Promise<void>,
    options: Readonly<{
      isPidSafe?: () => Promise<boolean>;
      env?: Record<string, string>;
      onStarted?: (sessions: Map<number, import('./types').TrackedSession>) => void;
    }> = {},
  ): Promise<void> {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    // OS boundaries only: process signalling, the pid identity probe, and the exit poller.
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((() => true) as never);
    const pidSafetyModule = await import('@/daemon/pidSafety');
    const pidSafetySpy = vi.spyOn(pidSafetyModule, 'isPidSafeHappySessionProcess')
      .mockImplementation(options.isPidSafe ?? (async () => true));
    const exitObservers: StaleRunnerOnUpdateScenario['exitObservers'] = [];
    const waitForExitModule = await import('./sessions/waitForExistingSessionExitIfStopRequested');
    const waitForExitSpy = vi.spyOn(waitForExitModule, 'waitForExistingSessionExitIfStopRequested')
      .mockImplementation(async (params: any) => {
        exitObservers.push((pid, exit) => {
          params.onExitObserved?.(pid, exit);
          params.pidToTrackedSession.delete(pid);
        });
      });
    const persistence = await import('@/persistence');
    vi.mocked(persistence.readSettings).mockResolvedValue({
      schemaVersion: 6,
      onboardingCompleted: true,
      restartSessionRunnersOnUpdate: true,
    });
    const { buildHappyCliSubprocessLaunchSpec } = await import('@/utils/spawnHappyCLI');
    vi.mocked(buildHappyCliSubprocessLaunchSpec).mockImplementation((args) => ({
      runtime: 'node',
      filePath: process.execPath,
      args: ['/home/alice/.piggercode/cli/versions/0.2.11/package-dist/index.mjs', ...args],
    }));
    const envKeys = ['PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED', ...Object.keys(options.env ?? {})];
    const envBackup = new Map(envKeys.map((key) => [key, process.env[key]]));
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    for (const [key, value] of Object.entries(options.env ?? {})) process.env[key] = value;
    let run: Promise<void> | null = null;
    let finished = false;

    try {
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async ({ pidToTrackedSession }) => {
        pidToTrackedSession.set(6480, {
          pid: 6480,
          startedBy: 'daemon',
          happySessionId: 'sess-stale-on-update',
          reattachedFromDiskMarker: true,
          processCommand:
            'node /home/alice/.piggercode/cli/versions/0.2.10/package-dist/index.mjs claude --happy-starting-mode remote --started-by daemon',
          vendorResumeId: 'claude-stale-thread',
          spawnOptions: {
            directory: '/tmp/workspace-stale-on-update',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            resume: 'claude-stale-thread',
          },
        });
        pidToTrackedSession.set(6481, {
          pid: 6481,
          startedBy: 'daemon',
          happySessionId: 'sess-current-on-update',
          reattachedFromDiskMarker: true,
          processCommand:
            'node /home/alice/.piggercode/cli/versions/0.2.11/package-dist/index.mjs claude --happy-starting-mode remote --started-by daemon',
          vendorResumeId: 'claude-current-thread',
          spawnOptions: {
            directory: '/tmp/workspace-current-on-update',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            resume: 'claude-current-thread',
          },
        });
        options.onStarted?.(pidToTrackedSession);
        return { orphanedDeadDaemonSessions: [], connectedServiceRestartIntents: [] };
      });

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon().finally(() => {
        finished = true;
      });

      const isSignalled = (pid: number) => killSpy.mock.calls.some(
        ([target, signal]) => (target === pid || target === -pid) && signal === 'SIGTERM',
      );
      const waitUntil = async (condition: () => boolean, attempts = 200) => {
        for (let attempt = 0; attempt < attempts && !condition(); attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      };
      await body({ run, isSignalled, waitUntil, exitObservers });
    } finally {
      if (run && !finished) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async () => ({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [],
      }));
      vi.mocked(persistence.readSettings).mockResolvedValue({ schemaVersion: 6, onboardingCompleted: true });
      vi.mocked(buildHappyCliSubprocessLaunchSpec).mockReset();
      for (const [key, value] of envBackup) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      waitForExitSpy.mockRestore();
      pidSafetySpy.mockRestore();
      killSpy.mockRestore();
      await restoreDaemonExitBoundary(exitSpy);
    }
  }

  it('restarts stale reattached runners onto the current CLI after startup when restartSessionRunnersOnUpdate is on', async () => {
    await runStaleRunnerOnUpdateScenario(async ({ run, isSignalled, waitUntil }) => {
      await waitUntil(() => isSignalled(6480));

      expect(isSignalled(6480)).toBe(true);
      expect(isSignalled(6481)).toBe(false);

      harness.requestShutdown('happier-cli');
      await run;
    });
  });

  it('does not signal a stale runner once shutdown begins during the final safety probe', async () => {
    let probeStarted = false;
    let probeFinished = false;
    await runStaleRunnerOnUpdateScenario(async ({ run, isSignalled, waitUntil }) => {
      await waitUntil(() => probeStarted);
      harness.requestShutdown('happier-cli');
      await run;
      await waitUntil(() => probeFinished);
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(probeFinished).toBe(true);
      expect(isSignalled(6480)).toBe(false);
    }, {
      isPidSafe: async () => {
        probeStarted = true;
        // Hold the awaited identity probe open until shutdown has begun.
        await new Promise((resolve) => setTimeout(resolve, 50));
        probeFinished = true;
        return true;
      },
    });
  });

  it('keeps shutdown open until an already-signalled restart has respawned', async () => {
    await runStaleRunnerOnUpdateScenario(async ({ run, isSignalled, waitUntil }) => {
      await waitUntil(() => isSignalled(6480));
      expect(isSignalled(6480)).toBe(true);

      let shutdownFinished = false;
      void run.then(() => {
        shutdownFinished = true;
      });
      harness.requestShutdown('happier-cli');
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(shutdownFinished).toBe(false);

      // The respawn manager is the mocked process-supervision boundary; report the replacement.
      const manager = sessionRespawnManagerCapture.instances.at(-1);
      manager?.__params.onRespawnSuccess?.({ sessionId: 'sess-stale-on-update', previousPid: 6480, result: {} });
      await run;
      expect(shutdownFinished).toBe(true);
    }, { env: { PIGGERCODE_DAEMON_SHUTDOWN_SPAWN_DRAIN_GRACE_MS: '5000' } });
  });

  it('records a turn start as in flight before its marker write finishes', async () => {
    const sessionRegistryModule = await import('./sessionRegistry');
    let releaseMarkerWrite: (() => void) | null = null;
    const markerSpy = vi.spyOn(sessionRegistryModule, 'updateSessionMarkerActiveTurn')
      .mockImplementation(async () => {
        // Persistent marker storage is the boundary; hold the write open.
        await new Promise<void>((resolve) => {
          releaseMarkerWrite = resolve;
        });
        return true;
      });
    try {
      await runStaleRunnerOnUpdateScenario(async ({ run, waitUntil }) => {
        await waitUntil(() => harness.getTurnLifecycleHandler() !== null && harness.getSessionRunnerStatusHandler() !== null);
        const turnLifecycleHandler = harness.getTurnLifecycleHandler()!;
        const statusHandler = harness.getSessionRunnerStatusHandler()!;

        const lifecycle = turnLifecycleHandler({
          sessionId: 'sess-current-on-update',
          event: 'prompt_or_steer',
          turnId: 'turn-1',
        });
        await waitUntil(() => releaseMarkerWrite !== null);

        const status = await statusHandler({ sessionId: 'sess-current-on-update' });
        expect(status.plannedRestart.disabledReason).toBe('turn_in_progress');

        releaseMarkerWrite!();
        await lifecycle;
        harness.requestShutdown('happier-cli');
        await run;
      }, {
        // Keep the startup pass from signalling so the scenario isolates turn-lifecycle ordering.
        isPidSafe: async () => false,
      });
    } finally {
      markerSpy.mockRestore();
    }
  });

  it('records a turn end before throttle recovery cleanup settles', async () => {
    const sessionRegistryModule = await import('./sessionRegistry');
    const { withJsonOwnerFileLock } = await import('@/utils/fs/jsonOwnerFileLock');
    const markerSpy = vi.spyOn(sessionRegistryModule, 'updateSessionMarkerActiveTurn').mockResolvedValue(true);
    const throttleStorePath = '/tmp/happy-home/servers/active/connected-services/temporary-throttle-recovery.json';
    let releaseStoreLock: (() => void) | null = null;
    let storeLock: Promise<void> | null = null;
    try {
      await runStaleRunnerOnUpdateScenario(async ({ run, waitUntil }) => {
        await waitUntil(() => harness.getTurnLifecycleHandler() !== null && harness.getSessionRunnerStatusHandler() !== null);
        const turnLifecycleHandler = harness.getTurnLifecycleHandler()!;
        const statusHandler = harness.getSessionRunnerStatusHandler()!;
        await turnLifecycleHandler({ sessionId: 'sess-current-on-update', event: 'prompt_or_steer', turnId: 'turn-1' });

        // An armed capacity recovery makes a completed turn clear it from the durable store.
        await mkdir(dirname(throttleStorePath), { recursive: true });
        await writeFile(throttleStorePath, JSON.stringify({
          v: 1,
          intentsBySessionId: {
            'sess-current-on-update': {
              v: 1, status: 'waiting', issueFingerprint: 'temporary-throttle:test', armedAtMs: 0,
              nextRetryAtMs: Date.now() + 3_600_000, retryAfterMs: null, resetAtMs: null,
              attemptCount: 0, capacityFailureCount: 1, maxAttempts: 0, lastError: null, continuation: null,
            },
          },
        }));
        // Hold the store's real file lock so that cleanup stays pending.
        let storeLockHeld = false;
        storeLock = withJsonOwnerFileLock({
          lockPath: `${throttleStorePath}.lock`,
          timeoutMs: 10_000,
          staleAfterMs: 30_000,
          errorCode: 'test_lock_timeout',
        }, async () => {
          storeLockHeld = true;
          await new Promise<void>((resolve) => { releaseStoreLock = resolve; });
        });
        await waitUntil(() => storeLockHeld);

        const lifecycle = turnLifecycleHandler({
          sessionId: 'sess-current-on-update',
          event: 'assistant_message_end',
          terminalStatus: 'completed',
          turnId: 'turn-1',
        });
        let disabledReason: unknown = 'turn_in_progress';
        for (let attempt = 0; attempt < 100 && disabledReason === 'turn_in_progress'; attempt += 1) {
          disabledReason = (await statusHandler({ sessionId: 'sess-current-on-update' })).plannedRestart.disabledReason;
          if (disabledReason === 'turn_in_progress') await new Promise((resolve) => setTimeout(resolve, 5));
        }
        expect(disabledReason).not.toBe('turn_in_progress');

        releaseStoreLock!();
        await storeLock;
        await lifecycle;
        harness.requestShutdown('happier-cli');
        await run;
      }, {
        // Keep the startup pass from signalling so the scenario isolates turn-lifecycle ordering.
        isPidSafe: async () => false,
      });
    } finally {
      (releaseStoreLock as (() => void) | null)?.();
      await storeLock;
      await rm(throttleStorePath, { force: true });
      markerSpy.mockRestore();
    }
  });

  it('ignores live connected-service restart intents during startup without signalling the runner', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: NodeJS.Signals | number) => {
      if (signal === 0) {
        throw Object.assign(new Error(`process ${pid} is not alive`), { code: 'ESRCH' });
      }
      return true;
    }) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    try {
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async ({ pidToTrackedSession }) => {
        pidToTrackedSession.set(6480, {
          pid: 6480,
          startedBy: 'daemon',
          happySessionId: 'sess-live-restart-intent',
          reattachedFromDiskMarker: true,
          spawnOptions: {
            directory: '/tmp/workspace-live-restart',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            resume: 'claude-live-thread',
            approvedNewDirectoryCreation: true,
          },
          vendorResumeId: 'claude-live-thread',
        } as any);
        return {
          orphanedDeadDaemonSessions: [],
          connectedServiceRestartIntents: [
            {
              kind: 'live',
              sessionId: 'sess-live-restart-intent',
              pid: 6480,
              requestedAtMs: 1_000,
            },
          ] as any,
        };
      });

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(killSpy.mock.calls).not.toContainEqual([-6480, 'SIGTERM']);
      const manager = sessionRespawnManagerCapture.instances[0];
      expect(manager?.handleUnexpectedExit).not.toHaveBeenCalled();

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async () => ({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [],
      }));
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      killSpy.mockRestore();
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('passively reattaches a live runner without signalling it', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: NodeJS.Signals | number) => {
      if (signal === 0) {
        return true;
      }
      return true;
    }) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    try {
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async ({ pidToTrackedSession }) => {
        pidToTrackedSession.set(6481, {
          pid: 6481,
          startedBy: 'daemon',
          happySessionId: 'sess-live-terminal-restart',
          reattachedFromDiskMarker: true,
          spawnOptions: {
            directory: '/tmp/workspace-live-terminal',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            resume: 'claude-live-terminal-thread',
            approvedNewDirectoryCreation: true,
          },
          vendorResumeId: 'claude-live-terminal-thread',
        } as any);
        return {
          orphanedDeadDaemonSessions: [],
          connectedServiceRestartIntents: [],
        };
      });

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(killSpy.mock.calls).not.toContainEqual([-6481, 'SIGTERM']);
      const manager = sessionRespawnManagerCapture.instances[0];
      expect(manager?.handleUnexpectedExit).not.toHaveBeenCalled();

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async () => ({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [],
      }));
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      killSpy.mockRestore();
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('observes an already-missing tracked runner before stop attempts signaling', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;
    let loadTerminalHostAdapters: (() => Promise<unknown>) | undefined;

    try {
      harness.resetControlRefs();
      const terminalHostRegistryModule = await import('@/integrations/terminalHost/defaultRegistry');
      vi.mocked(terminalHostRegistryModule.createDefaultTerminalHostRegistry).mockClear();
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async ({ pidToTrackedSession }) => {
        pidToTrackedSession.set(6480, {
          pid: 6480,
          startedBy: 'daemon',
          happySessionId: 'sess-stop-6480',
          reattachedFromDiskMarker: true,
          stopRequestedAtMs: 123,
        } as any);
        return { orphanedDeadDaemonSessions: [], connectedServiceRestartIntents: [] };
      });

      const onChildExitedModule = await import('./sessions/onChildExited');
      const onChildExitedSpy = vi.fn();
      vi.mocked(onChildExitedModule.createOnChildExited).mockReturnValue(onChildExitedSpy);

      const waitForExitModule = await import('./sessions/waitForExistingSessionExitIfStopRequested');
      const waitForExitSpy = vi.spyOn(waitForExitModule, 'waitForExistingSessionExitIfStopRequested')
        .mockImplementation(async (params: any) => {
          params.onExitObserved?.(6480, { reason: 'process-missing', code: null, signal: null });
          params.pidToTrackedSession.delete(6480);
        });

      const stopSessionModule = await import('./sessions/stopSession');
      const actualStopSessionModule = await vi.importActual<typeof import('./sessions/stopSession')>('./sessions/stopSession');
      vi.mocked(stopSessionModule.createStopSession).mockImplementation((params) => {
        loadTerminalHostAdapters = params.loadTerminalHostAdapters;
        return actualStopSessionModule.createStopSession({
          ...params,
          readAttachmentState: async () => ({ status: 'absent' }),
        });
      });
      const killSpy = vi.spyOn(process, 'kill');

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      for (let attempt = 0; attempt < 20; attempt += 1) {
        if (harness.getStopSession()) break;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      const stopSession = harness.getStopSession();
      if (!stopSession) {
        throw new Error('Expected stopSession to be registered');
      }

      await expect(stopSession('sess-stop-6480')).resolves.toEqual({ status: 'stopped' });

      expect(waitForExitSpy).not.toHaveBeenCalled();
      expect(onChildExitedSpy).toHaveBeenCalledWith(6480, {
        reason: 'process-missing',
        code: null,
        signal: null,
      });
      expect(killSpy).not.toHaveBeenCalledWith(6480, 'SIGTERM');
      expect(killSpy).not.toHaveBeenCalledWith(-6480, 'SIGTERM');
      expect(loadTerminalHostAdapters).toEqual(expect.any(Function));
      const firstRegistry = await loadTerminalHostAdapters!();
      const secondRegistry = await loadTerminalHostAdapters!();
      expect(secondRegistry).toBe(firstRegistry);
      expect(terminalHostRegistryModule.createDefaultTerminalHostRegistry).toHaveBeenCalledTimes(1);
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it.each(['released', 'replaced', 'owned_dead', 'owned_alive', 'owned_replaced', 'owned_concurrent'] as const)('projects exact startup-reattached terminal custody after its descriptor is %s', async (descriptorCase) => {
    const owned = descriptorCase.startsWith('owned_');
    const { configuration } = await import('@/configuration');
    const originalHome = configuration.happyHomeDir;
    const fixtureHome = await mkdtemp(join(tmpdir(), 'happier-reattached-borrowed-'));
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    Object.defineProperty(configuration, 'happyHomeDir', { value: fixtureHome });
    const pid = 2_147_482_911;
    const sessionId = 'sess-reattached-borrowed';
    const attachmentId = 'attachment-reattached-borrowed';
    const terminal = {
      mode: 'herdr' as const,
      herdr: { sessionName: 'default', socketPath: '/tmp/herdr.sock', terminalId: 'user-terminal' },
      controlServiceabilityV1: { v: 1 as const, attachmentId, state: 'servable' as const, observedAt: 1 },
    };
    const metadata = {
      path: '/tmp/project', host: 'test-host', homeDir: '/tmp/home', happyHomeDir: fixtureHome,
      happyLibDir: '/tmp/lib', happyToolsDir: '/tmp/tools', terminal,
    };
    let serverMetadata: Record<string, unknown> = metadata;
    let metadataVersion = 1;
    const secondSessionId = `${sessionId}-second`;
    const secondAttachmentId = `${attachmentId}-second`;
    const secondTerminal = { ...terminal,
      herdr: { ...terminal.herdr, terminalId: 'second-terminal' },
      controlServiceabilityV1: { ...terminal.controlServiceabilityV1, attachmentId: secondAttachmentId } };
    const secondServer = { metadata: { ...metadata, terminal: secondTerminal } as Record<string, unknown>, version: 1 };
    const markers = await vi.importActual<typeof import('./sessionRegistry')>('./sessionRegistry');
    const attachments = await vi.importActual<typeof import('@/terminal/attachment/terminalAttachmentInfo')>('@/terminal/attachment/terminalAttachmentInfo');
    const { buildTerminalHostHandleFromAttachmentMetadata } = await import('@/agent/runtime/terminal/attachmentMetadata');
    const reattach = await import('./sessions/reattachFromMarkers');
    const exits = await import('./sessions/onChildExited');
    const updates = await import('@/session/metadata/updateSessionMetadataWithRetry');
    const doctor = await import('./doctor');
    const sockets = await import('@/api/session/sockets');
    const supervision = await import('./sessions/disconnectedTerminalHostSupervision');
    const actualSupervision = await vi.importActual<typeof supervision>('./sessions/disconnectedTerminalHostSupervision');
    const hosts = await import('@/integrations/terminalHost/defaultRegistry');
    const terminalHostRegistry = await hosts.createDefaultTerminalHostRegistry();
    const hostAdapter = terminalHostRegistry.herdr!;
    vi.spyOn(hosts, 'createDefaultTerminalHostRegistry').mockResolvedValue(terminalHostRegistry);
    // This adapter is the terminal-host OS boundary; liveness/retirement policy stays real.
    let resolveProbeStarted!: () => void;
    let releaseProbe!: () => void;
    const probeStarted = new Promise<void>((resolve) => { resolveProbeStarted = resolve; });
    const probeReleased = new Promise<void>((resolve) => { releaseProbe = resolve; });
    let secondExitStarted = false;
    let resolveSecondExitRead!: () => void;
    const secondExitRead = new Promise<void>((resolve) => { resolveSecondExitRead = resolve; });
    vi.spyOn(hostAdapter, 'evaluateLiveness').mockImplementation(async (handle) => {
      if (descriptorCase === 'owned_concurrent' && handle.terminalId === terminal.herdr.terminalId) {
        resolveProbeStarted();
        await probeReleased;
      }
      return descriptorCase === 'owned_alive' ? 'alive' : 'dead';
    });
    vi.mocked(supervision.superviseDisconnectedTerminalHostCandidate).mockImplementation(actualSupervision.superviseDisconnectedTerminalHostCandidate);
    let exitHandler: ReturnType<typeof exits.createOnChildExited> | undefined;
    let resolveExitReady!: () => void;
    const exitReady = new Promise<void>((resolve) => { resolveExitReady = resolve; });
    let trackedSessions: Map<number, import('./types').TrackedSession> | undefined;
    let run: Promise<void> | null = null;
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const originalKill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation(((targetPid, signal) => {
      if ((targetPid === pid || targetPid === pid + 1) && signal === 0) return true;
      return originalKill(targetPid, signal);
    }) as typeof process.kill);
    vi.spyOn(doctor, 'findAllHappyProcesses').mockResolvedValue([
      { pid, command: 'piggercode claude', type: 'user-session' },
      ...(descriptorCase === 'owned_concurrent' ? [{ pid: pid + 1, command: 'piggercode claude', type: 'user-session' }] : []),
    ]);
    vi.mocked(reattach.reattachTrackedSessionsFromMarkers).mockImplementation(actualReattachmentOwner.reattachTrackedSessionsFromMarkers);
    vi.mocked(exits.createOnChildExited).mockImplementation((params) => {
      trackedSessions = params.pidToTrackedSession;
      exitHandler = actualChildExitOwner.createOnChildExited(params);
      resolveExitReady();
      return exitHandler;
    });
    sessionRegistryCapture.removeSessionMarker.mockImplementation(markers.removeSessionMarker);
    claudeEndpointRecoveryBoundaryMocks.readTerminalAttachmentInfo.mockImplementation(async (params) => {
      const attachment = await attachments.readTerminalAttachmentInfo({ ...params, happyHomeDir: fixtureHome });
      if (secondExitStarted && params.sessionId === secondSessionId) resolveSecondExitRead();
      return attachment;
    });
    claudeEndpointRecoveryBoundaryMocks.removeTerminalAttachmentInfo.mockImplementation(async (params) =>
      await attachments.removeTerminalAttachmentInfo({ ...params, happyHomeDir: fixtureHome }));
    vi.mocked(updates.updateSessionMetadataWithRetry).mockImplementation(actualMetadataUpdateOwner.updateSessionMetadataWithRetry);
    vi.mocked(fetchSessionByIdCompat).mockImplementation(async (params) => createSessionRecordFixture({
      id: params.sessionId, encryptionMode: 'plain',
      metadata: JSON.stringify(params.sessionId === secondSessionId ? secondServer.metadata : serverMetadata),
      metadataVersion: params.sessionId === secondSessionId ? secondServer.version : metadataVersion, dataEncryptionKey: null,
    }));
    // Socket.io is the server boundary; metadata decoding, update CAS, and retirement stay real.
    vi.spyOn(sockets, 'createSessionScopedSocket').mockImplementation((params) => {
      const events = new EventEmitter();
      return {
        connected: true,
        on: events.on.bind(events), off: events.off.bind(events),
        connect: () => events.emit('connect'), disconnect: () => {}, close: () => {},
        emit: (_event: string, payload: { expectedVersion: number; metadata: string }, ack: (answer: unknown) => void) => {
          if (params.sessionId === secondSessionId) {
            expect(payload.expectedVersion).toBe(secondServer.version);
            secondServer.metadata = JSON.parse(payload.metadata) as Record<string, unknown>;
            secondServer.version += 1;
          } else {
            expect(payload.expectedVersion).toBe(metadataVersion);
            serverMetadata = JSON.parse(payload.metadata) as Record<string, unknown>;
            metadataVersion += 1;
          }
          ack({ result: 'success', version: params.sessionId === secondSessionId ? secondServer.version : metadataVersion, metadata: payload.metadata });
        },
      } as unknown as ReturnType<typeof sockets.createSessionScopedSocket>;
    });
    try {
      await markers.writeSessionMarker({ pid, happySessionId: sessionId, startedBy: 'terminal',
        processCommandHash: markers.hashProcessCommand('piggercode claude'), metadata });
      await (owned ? attachments.writeTerminalAttachmentInfo : writeOlderChatBorrowedTerminalFile)({ happyHomeDir: fixtureHome, sessionId,
        attachmentId, terminal, handle: buildTerminalHostHandleFromAttachmentMetadata(terminal)! });
      if (descriptorCase === 'owned_concurrent') {
        await markers.writeSessionMarker({ pid: pid + 1, happySessionId: secondSessionId, startedBy: 'terminal',
          processCommandHash: markers.hashProcessCommand('piggercode claude'), metadata: secondServer.metadata });
        await attachments.writeTerminalAttachmentInfo({ happyHomeDir: fixtureHome, sessionId: secondSessionId,
          attachmentId: secondAttachmentId, terminal: secondTerminal,
          handle: buildTerminalHostHandleFromAttachmentMetadata(secondTerminal)! });
      }
      run = daemonStartupOwner.startDaemon();
      await exitReady;
      expect(trackedSessions?.get(pid)?.reattachedFromDiskMarker).toBe(true);
      if (!owned) await attachments.removeTerminalAttachmentInfo({ happyHomeDir: fixtureHome, sessionId, expectedAttachmentId: attachmentId });
      const replacementTerminal = { ...terminal,
        controlServiceabilityV1: { ...terminal.controlServiceabilityV1, attachmentId: 'attachment-replacement', observedAt: 2 } };
      if (descriptorCase === 'replaced' || descriptorCase === 'owned_replaced') {
        await (owned ? attachments.writeTerminalAttachmentInfo : writeOlderChatBorrowedTerminalFile)({
          happyHomeDir: fixtureHome, sessionId, attachmentId: 'attachment-replacement', terminal: replacementTerminal,
          handle: buildTerminalHostHandleFromAttachmentMetadata(replacementTerminal)! });
        serverMetadata = { ...metadata, terminal: replacementTerminal };
      }
      const replacement = await attachments.readTerminalAttachmentInfo({ happyHomeDir: fixtureHome, sessionId });
      const firstExit = exitHandler!(pid, { reason: 'process-exited', code: 0, signal: null });
      if (descriptorCase === 'owned_concurrent') {
        await probeStarted;
        secondExitStarted = true;
        const secondExit = exitHandler!(pid + 1, { reason: 'process-exited', code: 0, signal: null });
        await secondExitRead;
        // Let the descriptor-read continuation register its candidate while the first OS probe is held.
        await new Promise<void>((resolve) => setImmediate(resolve));
        releaseProbe();
        await Promise.all([firstExit, secondExit]);
        expect(secondServer.metadata).toMatchObject({ terminal: { controlServiceabilityV1: {
          attachmentId: secondAttachmentId, retired: true, state: 'unknown', reason: 'attachment_retired',
        } } });
      }
      await firstExit;
      if (descriptorCase === 'released' || descriptorCase === 'owned_dead' || descriptorCase === 'owned_concurrent') {
        expect(serverMetadata).toMatchObject({ terminal: { controlServiceabilityV1: {
          attachmentId, retired: true, state: 'unknown', reason: 'attachment_retired',
        } } });
      } else if (descriptorCase === 'owned_alive') {
        expect(serverMetadata).toMatchObject({ terminal: { controlServiceabilityV1: {
          attachmentId, state: 'recoverable_unservable',
        } } });
      } else {
        expect(serverMetadata).toEqual({ ...metadata, terminal: replacementTerminal });
      }
      if (!owned || descriptorCase === 'owned_dead' || descriptorCase === 'owned_concurrent') expect(await markers.listSessionMarkers()).toEqual([]);
      expect(await attachments.readTerminalAttachmentInfo({ happyHomeDir: fixtureHome, sessionId }))
        .toEqual(descriptorCase === 'owned_dead' || descriptorCase === 'owned_concurrent' ? null : replacement);
      expect(trackedSessions?.has(pid)).toBe(false);
      expect(hostAdapter.dispose).not.toHaveBeenCalled();
      expect(claudeEndpointRecoveryBoundaryMocks.dispose).not.toHaveBeenCalled();
    } finally {
      releaseProbe();
      if (run) { harness.requestShutdown('happier-cli'); await run; }
      Object.defineProperty(configuration, 'happyHomeDir', { value: originalHome });
      if (refreshEnvOriginal === undefined) delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      else process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      vi.mocked(reattach.reattachTrackedSessionsFromMarkers).mockReset();
      vi.mocked(reattach.reattachTrackedSessionsFromMarkers).mockResolvedValue({ orphanedDeadDaemonSessions: [], connectedServiceRestartIntents: [] });
      vi.mocked(exits.createOnChildExited).mockReset();
      vi.mocked(exits.createOnChildExited).mockImplementation(() => vi.fn());
      sessionRegistryCapture.removeSessionMarker.mockReset();
      sessionRegistryCapture.removeSessionMarker.mockResolvedValue(undefined);
      claudeEndpointRecoveryBoundaryMocks.readTerminalAttachmentInfo.mockReset();
      claudeEndpointRecoveryBoundaryMocks.readTerminalAttachmentInfo.mockResolvedValue(null);
      claudeEndpointRecoveryBoundaryMocks.removeTerminalAttachmentInfo.mockReset();
      claudeEndpointRecoveryBoundaryMocks.removeTerminalAttachmentInfo.mockResolvedValue(false);
      vi.mocked(supervision.superviseDisconnectedTerminalHostCandidate).mockReset();
      vi.mocked(supervision.superviseDisconnectedTerminalHostCandidate).mockResolvedValue({ state: 'recoverable_unservable', reason: 'control_descriptor_missing' });
      await rm(fixtureHome, { recursive: true, force: true });
    }
  });

  it('preserves an exact terminal-host exit marker and routes later Stop through disconnected-host retirement', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;
    const catalog = await import('@/backends/catalog');
    const actualCatalog = await vi.importActual<typeof import('@/backends/catalog')>('@/backends/catalog');
    const previousCatalog = vi.mocked(catalog.requireCatalogEntry).getMockImplementation();
    vi.mocked(catalog.requireCatalogEntry).mockImplementation(actualCatalog.requireCatalogEntry);

    try {
      harness.resetControlRefs();

      const onChildExitedModule = await import('./sessions/onChildExited');
      const captured = {
        shouldPreserveSessionMarkerOnExit: null as null | ((input: Readonly<{
          pid: number;
          trackedSession: unknown;
          exit: { reason: string; code: number | null; signal: string | null };
        }>) => boolean | Promise<boolean>),
        onFinalTrackedSessionExitStaged: null as null | ((input: Readonly<{
          pid: number;
          trackedSession: any;
          exit: { reason: string; code: number | null; signal: string | null };
          observedAt: number;
        }>) => Promise<void>),
      };
      vi.mocked(onChildExitedModule.createOnChildExited).mockImplementation((params: any) => {
        captured.shouldPreserveSessionMarkerOnExit = params.shouldPreserveSessionMarkerOnExit ?? null;
        captured.onFinalTrackedSessionExitStaged = params.onFinalTrackedSessionExitStaged ?? null;
        return vi.fn();
      });

      const attachmentId = 'attachment-terminal-owned' as NonNullable<
        import('@/integrations/terminalHost/_types').TerminalHostHandle['attachmentId']
      >;
      claudeEndpointRecoveryBoundaryMocks.readTerminalAttachmentInfo.mockResolvedValue({
        version: 2,
        attachmentId,
        sessionId: 'sess-terminal-owned',
        handle: {
          attachmentId,
          kind: 'zellij',
          sessionName: 'terminal-owned',
          paneId: 'terminal_1',
          socketDir: '/tmp/terminal-owned',
          attachMetadata: {
            attachStrategy: 'terminal_host',
            topology: 'shared',
            locality: 'same_machine',
            liveProbe: 'required',
          },
        },
        terminal: {
          mode: 'zellij',
          zellij: {
            sessionName: 'terminal-owned',
            paneId: 'terminal_1',
            socketDirV1: '/tmp/terminal-owned',
          },
        },
        updatedAt: 1,
      });
      stopSessionMocks.stopSession
        .mockResolvedValueOnce({ status: 'incomplete', reason: 'tracked_runner_absent' })
        .mockResolvedValueOnce({ status: 'stopped' });

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      for (let attempt = 0; attempt < 20; attempt += 1) {
        if (
          harness.getPrepareStopSession()
          && captured.shouldPreserveSessionMarkerOnExit
          && captured.onFinalTrackedSessionExitStaged
        ) break;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      const prepareStopSession = harness.getPrepareStopSession();
      const stopSession = harness.getStopSession();
      const shouldPreserveSessionMarkerOnExit = captured.shouldPreserveSessionMarkerOnExit;
      const onFinalTrackedSessionExitStaged = captured.onFinalTrackedSessionExitStaged;
      if (!prepareStopSession || !stopSession || !shouldPreserveSessionMarkerOnExit || !onFinalTrackedSessionExitStaged) {
        throw new Error('Expected daemon stop preparation and child-exit handler to be registered');
      }

      const eligible = {
        startedBy: 'daemon',
        pid: 7511,
        happySessionId: 'sess-claude-resume',
        vendorResumeId: 'claude-resume-7511',
        spawnOptions: {
          directory: '/tmp/workspace-claude',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          resume: 'claude-resume-7511',
        },
      } as const;
      const terminalOwned = {
        ...eligible,
        startedBy: 'terminal',
        pid: 7512,
        happySessionId: 'sess-terminal-owned',
        happySessionMetadataFromLocalWebhook: {
          path: '/tmp/workspace-claude',
          terminal: {
            mode: 'zellij',
            zellij: {
              sessionName: 'terminal-owned',
              paneId: 'terminal_1',
              socketDirV1: '/tmp/terminal-owned',
            },
          },
        },
        publishedTerminalControlServiceabilityAttachmentId: attachmentId,
      } as const;
      const missingResume = {
        ...eligible,
        pid: 7513,
        happySessionId: 'sess-no-resume',
        vendorResumeId: null,
        spawnOptions: {
          directory: '/tmp/workspace-claude',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        },
      } as const;

      await prepareStopSession(eligible);
      await prepareStopSession(terminalOwned);
      await prepareStopSession(missingResume);

      const exit = { reason: 'signal', code: null, signal: 'SIGTERM' };
      expect(await shouldPreserveSessionMarkerOnExit({
        pid: eligible.pid,
        trackedSession: eligible as any,
        exit,
      })).toBe(false);
      expect(await shouldPreserveSessionMarkerOnExit({
        pid: terminalOwned.pid,
        trackedSession: terminalOwned as any,
        exit,
      })).toBe(true);
      expect(await shouldPreserveSessionMarkerOnExit({
        pid: missingResume.pid,
        trackedSession: missingResume as any,
        exit,
      })).toBe(false);

      await onFinalTrackedSessionExitStaged({
        pid: terminalOwned.pid,
        trackedSession: terminalOwned,
        exit,
        observedAt: 2,
      });
      await expect(stopSession(terminalOwned.happySessionId)).resolves.toEqual({ status: 'stopped' });

      claudeEndpointRecoveryBoundaryMocks.readTerminalAttachmentInfo.mockResolvedValueOnce(null);
      await expect(onFinalTrackedSessionExitStaged({
        pid: terminalOwned.pid + 1,
        trackedSession: {
          ...terminalOwned,
          pid: terminalOwned.pid + 1,
          happySessionId: 'sess-terminal-descriptor-missing',
        },
        exit,
        observedAt: 3,
      })).rejects.toThrow('terminal_attachment_unavailable_after_runner_exit');

      const borrowedAttachmentId = 'attachment-terminal-borrowed';
      const terminalBorrowed = {
        ...terminalOwned,
        pid: 7514,
        happySessionId: 'sess-terminal-borrowed',
        happySessionMetadataFromLocalWebhook: {
          path: '/tmp/workspace-claude',
          terminal: {
            mode: 'herdr' as const,
            herdr: {
              sessionName: 'default',
              socketPath: '/tmp/herdr.sock',
              terminalId: 'terminal_borrowed',
            },
          },
        },
        publishedTerminalControlServiceabilityAttachmentId: borrowedAttachmentId,
        publishedTerminalControlServiceabilityAttachmentLifecycle: 'borrowed' as const,
      };
      expect(await shouldPreserveSessionMarkerOnExit({
        pid: terminalBorrowed.pid,
        trackedSession: terminalBorrowed,
        exit,
      })).toBe(false);
      claudeEndpointRecoveryBoundaryMocks.readTerminalAttachmentInfo.mockResolvedValueOnce(null);
      updateSessionMetadataWithRetryMock.mockClear();
      await expect(onFinalTrackedSessionExitStaged({
        pid: terminalBorrowed.pid,
        trackedSession: terminalBorrowed,
        exit,
        observedAt: 4,
      })).resolves.toBeUndefined();
      expect(updateSessionMetadataWithRetryMock).toHaveBeenCalledOnce();

      const replacementHome = await mkdtemp(join(tmpdir(), 'happier-borrowed-replacement-'));
      const attachments = await vi.importActual<typeof import('@/terminal/attachment/terminalAttachmentInfo')>(
        '@/terminal/attachment/terminalAttachmentInfo',
      );
      const { buildTerminalHostHandleFromAttachmentMetadata } = await import('@/agent/runtime/terminal/attachmentMetadata');
      try {
        const replacementTerminal = {
          mode: 'herdr' as const,
          herdr: {
            sessionName: 'default',
            socketPath: '/tmp/herdr.sock',
            terminalId: 'terminal_replacement',
            paneId: 'replacement-pane',
          },
        };
        await writeOlderChatBorrowedTerminalFile({
          happyHomeDir: replacementHome,
          sessionId: terminalBorrowed.happySessionId,
          attachmentId: 'attachment-terminal-borrowed-replacement',
          handle: buildTerminalHostHandleFromAttachmentMetadata(replacementTerminal)!,
          terminal: replacementTerminal,
        });
        const replacement = await attachments.readTerminalAttachmentInfo({
          happyHomeDir: replacementHome,
          sessionId: terminalBorrowed.happySessionId,
        });
        expect(replacement?.version).toBe(3);
        // Redirect only the filesystem boundary to this isolated fixture; retain
        // the real attachment parser, identity checks, and retirement operation.
        claudeEndpointRecoveryBoundaryMocks.readTerminalAttachmentInfo.mockImplementation(async () =>
          await attachments.readTerminalAttachmentInfo({
            happyHomeDir: replacementHome,
            sessionId: terminalBorrowed.happySessionId,
          }));
        claudeEndpointRecoveryBoundaryMocks.removeTerminalAttachmentInfo.mockImplementation(async (params) =>
          await attachments.removeTerminalAttachmentInfo({ ...params, happyHomeDir: replacementHome }));
        await onFinalTrackedSessionExitStaged({
          pid: terminalBorrowed.pid,
          trackedSession: terminalBorrowed,
          exit,
          observedAt: 5,
        });
        expect(await attachments.readTerminalAttachmentInfo({
          happyHomeDir: replacementHome,
          sessionId: terminalBorrowed.happySessionId,
        })).toEqual(replacement);
      } finally {
        await rm(replacementHome, { recursive: true, force: true });
        claudeEndpointRecoveryBoundaryMocks.removeTerminalAttachmentInfo.mockReset();
        claudeEndpointRecoveryBoundaryMocks.removeTerminalAttachmentInfo.mockResolvedValue(false);
      }

      expect(stopSessionMocks.stopSession).toHaveBeenCalledTimes(2);
      expect(stopSessionMocks.createStopSession).toHaveBeenCalledTimes(2);
      const reconstructedStopInput = stopSessionMocks.createStopSession.mock.calls[1]?.[0];
      expect(Array.from(reconstructedStopInput?.pidToTrackedSession.keys() ?? [])).toEqual([terminalOwned.pid]);
      expect(reconstructedStopInput?.expectedTerminalAttachmentId).toBe(attachmentId);
      expect(reconstructedStopInput?.requireTerminalTopologyProof).toBe(true);
      expect(sessionRegistryCapture.removeSessionMarker).toHaveBeenCalledWith(terminalOwned.pid);
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      claudeEndpointRecoveryBoundaryMocks.readTerminalAttachmentInfo.mockReset();
      claudeEndpointRecoveryBoundaryMocks.readTerminalAttachmentInfo.mockResolvedValue(null);
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
      vi.mocked(catalog.requireCatalogEntry).mockReset();
      if (previousCatalog) vi.mocked(catalog.requireCatalogEntry).mockImplementation(previousCatalog);
    }
  });

  it('waits for exact terminal-host retirement before a concurrent resume can spawn', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;
    let releaseHostRetirement!: () => void;
    const hostRetirementPending = new Promise<void>((resolve) => {
      releaseHostRetirement = resolve;
    });
    let reportRunnerRemoved!: () => void;
    const runnerRemoved = new Promise<void>((resolve) => {
      reportRunnerRemoved = resolve;
    });

    try {
      harness.resetControlRefs();
      sessionRunnerActivityBoundaryMocks.readProcessRunState.mockResolvedValue('servable');
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockImplementation(async ({ pidToTrackedSession }) => {
        pidToTrackedSession.set(7001, {
          pid: 7001,
          startedBy: 'daemon',
          happySessionId: 'sess-stop-resume-serialized',
          reattachedFromDiskMarker: true,
        } as any);
        return { orphanedDeadDaemonSessions: [], connectedServiceRestartIntents: [] };
      });

      const stopSessionModule = await import('./sessions/stopSession');
      vi.mocked(stopSessionModule.createStopSession).mockImplementation(({ pidToTrackedSession }) => {
        return vi.fn(async () => {
          pidToTrackedSession.delete(7001);
          reportRunnerRemoved();
          await hostRetirementPending;
          return { status: 'stopped' as const };
        }) as any;
      });

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      for (let attempt = 0; attempt < 20; attempt += 1) {
        if (harness.getStopSession() && harness.getSpawnSession()) break;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      const stopSession = harness.getStopSession();
      const spawnSession = harness.getSpawnSession();
      if (!stopSession || !spawnSession) {
        throw new Error('Expected daemon session lifecycle handlers to be registered');
      }

      const stopPromise = stopSession('sess-stop-resume-serialized');
      await runnerRemoved;
      let resumeSettled = false;
      const resumePromise = spawnSession({
        directory: '/tmp/workspace-stop-resume-serialized',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        existingSessionId: 'sess-stop-resume-serialized',
        existingSessionAttachPayload: { v: 2, encryptionMode: 'plain' } as any,
      }).finally(() => {
        resumeSettled = true;
      });

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(resumeSettled).toBe(false);
      expect(launchRunner).not.toHaveBeenCalled();

      releaseHostRetirement();
      await expect(stopPromise).resolves.toEqual({ status: 'stopped' });
      await expect(resumePromise).resolves.toEqual({
        type: 'success',
        sessionId: 'sess-stop-resume-serialized',
        runnerAcceptance: 'newly_accepted',
        spawnNonce: expect.any(String),
      });
      expect(launchRunner).toHaveBeenCalledTimes(1);
    } finally {
      releaseHostRetirement();
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      stopSessionMocks.createStopSession.mockImplementation(() => stopSessionMocks.stopSession);
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('spawns an existing session without re-fetching it when a pre-resolved attach payload is supplied', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    vi.mocked(waitForSessionWebhook).mockImplementationOnce((params) => completeReportedSession(params, 'sess-pre-resolved-1'));
    vi.mocked(fetchSessionByIdCompat).mockRejectedValue(new Error('fetch should not be needed when the attach payload is pre-resolved'));

    let run: Promise<void> | null = null;
    try {
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      const spawnSession = await waitForSpawnSessionRegistration();

      await expect(
        spawnSession({
          directory: '/tmp/workspace-pre-resolved',
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          existingSessionId: 'sess-pre-resolved-1',
          existingSessionAttachPayload: { v: 2, encryptionMode: 'plain' } as any,
          ...CODEX_SESSION_ON_ACCOUNT,
        }),
      ).resolves.toEqual({
        type: 'success',
        sessionId: 'sess-pre-resolved-1',
        runnerAcceptance: 'newly_accepted',
        spawnNonce: expect.any(String),
      });

      expect(fetchSessionByIdCompat).not.toHaveBeenCalled();
      expect(launchRunner).toHaveBeenCalledTimes(1);
      expect(launchRunner.mock.calls[0]?.[0]).toEqual(
        expect.arrayContaining([
          'codex',
          '--happy-starting-mode',
          'local',
          '--started-by',
          'daemon',
          '--existing-session',
          'sess-pre-resolved-1',
          '--native-terminal',
        ]),
      );

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('refreshes persisted runtime state before status reads and already-running resume requests', async () => {
    const explicitRecoveryCheckSpy = vi.spyOn(UsageLimitRecoveryScheduler.prototype, 'checkNow')
      .mockRejectedValueOnce(new Error('recovery check temporarily unavailable'));
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    sessionRunnerActivityBoundaryMocks.readProcessRunState.mockResolvedValue('servable');
    pendingMaterializationRpcMocks.callSessionRpc.mockImplementation(async (params) =>
      params.method.endsWith('wakeCapability.v1.get')
        ? { ok: true, capability: 'pending_queue_wake_v1', protocolVersion: 1, method: 'session.pendingQueue.wake.v1' }
        : { ok: true, result: 'wake_published' });
    pendingMaterializationRpcMocks.resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess_already_running',
      rawSession: {
        id: 'sess_already_running',
        active: true,
        encryptionMode: 'plain',
      },
      mode: 'plain',
      ctx: pendingMaterializationRpcMocks.ctx,
    });
    vi.mocked(fetchSessionByIdCompat).mockResolvedValue(
      createSessionRecordFixture({
        id: 'sess_already_running',
        encryptionMode: 'plain',
        metadata: JSON.stringify({
          flavor: 'codex',
          codexSessionId: 'vendor-codex-fresh',
          path: '/tmp',
          permissionMode: 'yolo',
          permissionModeUpdatedAt: 200,
          agentModeId: 'plan',
          agentModeUpdatedAt: 201,
          modelId: 'gpt-5.1',
          modelUpdatedAt: 202,
          connectedServices: {
            v: 1,
            bindingsByServiceId: {
              'openai-codex': {
                source: 'connected',
                profileId: 'fresh-profile',
                groupId: 'main',
                activeProfileId: 'fresh-profile',
              },
            },
          },
          connectedServicesUpdatedAt: 203,
        }),
        dataEncryptionKey: null,
      }),
    );

    let run: Promise<void> | null = null;
    try {
      const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
      const trackedSessionCapture: {
        current: Map<number, import('./types').TrackedSession> | null;
      } = { current: null };
      vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(({ pidToTrackedSession }) => {
        trackedSessionCapture.current = pidToTrackedSession as typeof trackedSessionCapture.current;
        return vi.fn();
      });

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      let spawnSession = harness.getSpawnSession();
      for (let attempt = 0; attempt < 20 && !spawnSession; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        spawnSession = harness.getSpawnSession();
      }
      if (!spawnSession) {
        throw new Error('Expected spawnSession to be registered');
      }
      if (!trackedSessionCapture.current) {
        throw new Error('Expected tracked session map from webhook wiring');
      }
      trackedSessionCapture.current.set(12345, {
        pid: 12345,
        startedBy: 'daemon',
        happySessionId: 'sess_already_running',
        processCommandHash: 'hash-stale-runner',
        processCommand:
          'node /tmp/happier/versions/0.2.10/package-dist/index.mjs codex --happy-starting-mode remote --started-by daemon',
        spawnOptions: {
          directory: '/tmp',
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          permissionMode: 'default',
          permissionModeUpdatedAt: 100,
          agentModeId: 'chat',
          agentModeUpdatedAt: 101,
          modelId: 'gpt-4.1',
          modelUpdatedAt: 102,
          connectedServices: { v: 1, bindingsByServiceId: {} },
          connectedServicesUpdatedAt: 103,
        },
      });

      const sessionRunnerStatusHandler = harness.getSessionRunnerStatusHandler();
      if (!sessionRunnerStatusHandler) {
        throw new Error('Expected session runner status handler to be registered');
      }
      const runtimeStatus = await sessionRunnerStatusHandler({
        sessionId: 'sess_already_running',
      });
      expect(runtimeStatus.plannedRestart.disabledReason).not.toBe('missing_resume_identity');
      expect(trackedSessionCapture.current.get(12345)?.vendorResumeId).toBe('vendor-codex-fresh');

      const result = await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        existingSessionId: 'sess_already_running',
        token: 'token-from-spawn-options',
        permissionMode: 'default',
        permissionModeUpdatedAt: 100,
        agentModeId: 'chat',
        agentModeUpdatedAt: 101,
        modelId: 'gpt-4.1',
        modelUpdatedAt: 102,
        connectedServices: { v: 1, bindingsByServiceId: {} },
        connectedServicesUpdatedAt: 103,
        initialTranscriptAfterSeq: 41,
        spawnNonce: 'adopt-ready-existing-runner',
        executionAuthorization: { provenance: 'user_request', requestId: 'message-42' },
      }, { onBeforeRunnerLaunchAccepted: vi.fn(async () => { throw new Error('must not claim adopted runner'); }) });

      expect(result).toEqual({
        type: 'success',
        sessionId: 'sess_already_running',
        runnerAcceptance: 'preexisting_or_adopted',
      });
      expect(await harness.getResolveSpawnSessionByNonce()!('adopt-ready-existing-runner'))
        .toEqual({ status: 'success', sessionId: 'sess_already_running' });
      expect(fetchSessionByIdCompat).toHaveBeenCalledWith(expect.objectContaining({
        token: 'token-daemon',
        sessionId: 'sess_already_running',
        reason: 'manual-recovery',
      }));
      expect(trackedSessionCapture.current.get(12345)?.spawnOptions).toMatchObject({
        existingSessionId: 'sess_already_running',
        permissionMode: 'yolo',
        permissionModeUpdatedAt: 200,
        agentModeId: 'plan',
        agentModeUpdatedAt: 201,
        modelId: 'gpt-5.1',
        modelUpdatedAt: 202,
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              profileId: 'fresh-profile',
              groupId: 'main',
              activeProfileId: 'fresh-profile',
            },
          },
        },
        connectedServicesUpdatedAt: 203,
      });
      expect(launchRunner).not.toHaveBeenCalled();
      expect(explicitRecoveryCheckSpy).toHaveBeenCalledExactlyOnceWith({ sessionId: 'sess_already_running' });
      expect(callSessionRpc).toHaveBeenNthCalledWith(1, {
        token: 'token-daemon',
        sessionId: 'sess_already_running',
        mode: 'plain',
        ctx: pendingMaterializationRpcMocks.ctx,
        method: 'sess_already_running:session.pendingQueue.wakeCapability.v1.get',
        request: {},
      });
      expect(callSessionRpc).toHaveBeenNthCalledWith(2, {
        token: 'token-daemon',
        sessionId: 'sess_already_running',
        mode: 'plain',
        ctx: pendingMaterializationRpcMocks.ctx,
        method: 'sess_already_running:session.pendingQueue.wakeCapability.v1.get',
        request: {},
      });
      expect(callSessionRpc).toHaveBeenCalledTimes(4);
      expect(callSessionRpc).toHaveBeenNthCalledWith(4, expect.objectContaining({
        method: 'sess_already_running:session.pendingQueue.wake.v1',
        request: { protocolVersion: 1 },
      }));

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run.catch(() => undefined);
      }
      const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
      vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(() => vi.fn());
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
      explicitRecoveryCheckSpy.mockRestore();
    }
  });

  it.each([
    ['its descriptor', false],
    ['its descriptor and the marker its runner left', true],
  ] as const)('closes the window an old Claude chat left behind, known by %s, and opens a terminal in its place', async (_known, hasMarker) => {
    const { configuration } = await import('@/configuration');
    const originalHome = configuration.happyHomeDir;
    const fixtureHome = await mkdtemp(join(tmpdir(), 'happier-old-claude-window-'));
    Object.defineProperty(configuration, 'happyHomeDir', { value: fixtureHome });
    const attachments = await vi.importActual<typeof import('@/terminal/attachment/terminalAttachmentInfo')>('@/terminal/attachment/terminalAttachmentInfo');
    const sessionId = 'sess_old_claude_chat';
    const attachmentId = 'attachment-of-the-old-chat' as BoundTerminalAttachmentInfo['attachmentId'];
    const handle = {
      attachmentId,
      kind: 'zellij' as const,
      sessionName: 'old-claude-chat',
      paneId: 'terminal_1',
      socketDir: '/tmp/old-claude-chat',
      attachMetadata: {
        attachStrategy: 'terminal_host' as const,
        topology: 'shared' as const,
        locality: 'same_machine' as const,
        liveProbe: 'required' as const,
      },
    };
    const terminal: TerminalAttachmentInfo['terminal'] = {
      mode: 'zellij',
      zellij: { sessionName: handle.sessionName, paneId: handle.paneId, socketDirV1: handle.socketDir },
    };
    const reattachModule = await import('./sessions/reattachFromMarkers');
    const hosts = await import('@/integrations/terminalHost/defaultRegistry');
    const adapters = await hosts.createDefaultTerminalHostRegistry();
    vi.spyOn(hosts, 'createDefaultTerminalHostRegistry').mockResolvedValue(adapters);
    const closeWindow = vi.spyOn(adapters.zellij!, 'dispose').mockResolvedValue(undefined);
    vi.spyOn(adapters.zellij!, 'evaluateLiveness').mockResolvedValue('alive');
    const loadSession = vi.mocked(fetchSessionByIdCompat).getMockImplementation();
    try {
      vi.mocked(fetchSessionByIdCompat).mockResolvedValue(createSessionRecordFixture({
        id: sessionId,
        encryptionMode: 'plain',
        metadata: JSON.stringify({ flavor: 'claude', claudeSessionId: 'vendor-old-claude-chat', path: '/tmp' }),
        dataEncryptionKey: null,
      }));
      vi.mocked(waitForSessionWebhook).mockImplementationOnce((params) => completeReportedSession(params, sessionId));
      await attachments.writeTerminalAttachmentInfo({ happyHomeDir: fixtureHome, sessionId, attachmentId, handle, terminal });
      claudeEndpointRecoveryBoundaryMocks.readTerminalAttachmentInfo.mockImplementation(attachments.readTerminalAttachmentInfo);
      claudeEndpointRecoveryBoundaryMocks.removeTerminalAttachmentInfo.mockImplementation(attachments.removeTerminalAttachmentInfo);
      claudeEndpointRecoveryBoundaryMocks.hasClaudeEndpointDescriptorForSession.mockResolvedValue(true);
      if (hasMarker) {
        vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockResolvedValue({
          orphanedDeadDaemonSessions: [],
          disconnectedTerminalHostCandidates: [{
            sessionId, pid: 7722, happyHomeDir: fixtureHome, attachmentId, handle, controlDescriptorStatus: 'available',
          }],
          connectedServiceRestartIntents: [],
        });
        disconnectedTerminalHostSupervisionMock.mockResolvedValue({ state: 'recoverable_unservable', reason: 'runner_absent' });
      }

      await withRunningDaemon(async (spawnSession) => {
        expect(await spawnSession({
          directory: '/tmp', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, existingSessionId: sessionId, token: 't',
        })).toMatchObject({ type: 'success', sessionId, runnerAcceptance: 'newly_accepted' });
      });

      expect(closeWindow).toHaveBeenCalledWith(handle);
      expect(claudeEndpointRecoveryBoundaryMocks.removeTerminalAttachmentInfo).toHaveBeenCalledWith(expect.objectContaining({
        sessionId, expectedAttachmentId: attachmentId,
      }));
      expect(launchRunner).toHaveBeenCalledTimes(1);
      expect(launchRunner.mock.calls[0]![0]).toEqual(expect.arrayContaining(['--native-terminal', '--resume', 'vendor-old-claude-chat']));
    } finally {
      vi.mocked(fetchSessionByIdCompat).mockImplementation(loadSession!);
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockResolvedValue({
        orphanedDeadDaemonSessions: [], connectedServiceRestartIntents: [],
      });
      disconnectedTerminalHostSupervisionMock.mockResolvedValue({ state: 'recoverable_unservable', reason: 'control_descriptor_missing' });
      claudeEndpointRecoveryBoundaryMocks.readTerminalAttachmentInfo.mockReset().mockResolvedValue(null);
      claudeEndpointRecoveryBoundaryMocks.removeTerminalAttachmentInfo.mockReset().mockResolvedValue(false);
      claudeEndpointRecoveryBoundaryMocks.hasClaudeEndpointDescriptorForSession.mockReset().mockResolvedValue(false);
      Object.defineProperty(configuration, 'happyHomeDir', { value: originalHome });
      await rm(fixtureHome, { recursive: true, force: true });
    }
  });

  it('fences explicit Resume before spawn when an exact preserved host lacks its control descriptor', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    try {
      const reattachModule = await import('./sessions/reattachFromMarkers');
      const attachmentId = 'attachment-preserved-without-control' as NonNullable<
        import('@/integrations/terminalHost/_types').TerminalHostHandle['attachmentId']
      >;
      const handle = {
        attachmentId,
        kind: 'zellij' as const,
        sessionName: 'preserved-without-control',
        paneId: 'terminal_1',
        socketDir: '/tmp/preserved-without-control',
        attachMetadata: {
          attachStrategy: 'terminal_host' as const,
          topology: 'shared' as const,
          locality: 'same_machine' as const,
          liveProbe: 'required' as const,
        },
      };
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockResolvedValue({
        orphanedDeadDaemonSessions: [],
        disconnectedTerminalHostCandidates: [{
          sessionId: 'sess_preserved_without_control',
          pid: 7711,
          happyHomeDir: '/tmp/happy',
          attachmentId,
          handle,
          controlDescriptorStatus: 'missing',
        }],
        connectedServiceRestartIntents: [],
      });
    disconnectedTerminalHostSupervisionMock.mockResolvedValue({
      state: 'recoverable_unservable',
      reason: 'control_descriptor_missing',
    });
    claudeEndpointRecoveryBoundaryMocks.readTerminalAttachmentInfo.mockReset();
    claudeEndpointRecoveryBoundaryMocks.readTerminalAttachmentInfo.mockResolvedValue(null);
    claudeEndpointRecoveryBoundaryMocks.removeTerminalAttachmentInfo.mockReset();
    claudeEndpointRecoveryBoundaryMocks.removeTerminalAttachmentInfo.mockResolvedValue(false);
    claudeEndpointRecoveryBoundaryMocks.evaluateLiveness.mockReset();
    claudeEndpointRecoveryBoundaryMocks.evaluateLiveness.mockResolvedValue('alive');

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      let spawnSession = harness.getSpawnSession();
      for (let attempt = 0; attempt < 20 && !spawnSession; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        spawnSession = harness.getSpawnSession();
      }
      if (!spawnSession) throw new Error('Expected spawnSession to be registered');

      await expect(spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        existingSessionId: 'sess_preserved_without_control',
        token: 'token-from-spawn-options',
      })).resolves.toEqual({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorMessage: expect.any(String),
      });
      expect(launchRunner).not.toHaveBeenCalled();

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockResolvedValue({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [],
      });
      disconnectedTerminalHostSupervisionMock.mockResolvedValue({
        state: 'recoverable_unservable',
        reason: 'control_descriptor_missing',
      });
      if (refreshEnvOriginal === undefined) delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      else process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('routes explicit Stop to the exact preserved host only after proving all runners absent', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    try {
      const reattachModule = await import('./sessions/reattachFromMarkers');
      const attachmentId = 'attachment-preserved-stop' as NonNullable<
        import('@/integrations/terminalHost/_types').TerminalHostHandle['attachmentId']
      >;
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockResolvedValue({
        orphanedDeadDaemonSessions: [],
        disconnectedTerminalHostCandidates: [{
          sessionId: 'sess_preserved_stop',
          pid: 7712,
          happyHomeDir: '/tmp/happy',
          attachmentId,
          handle: {
            attachmentId,
            kind: 'zellij',
            sessionName: 'preserved-stop',
            paneId: 'terminal_2',
            socketDir: '/tmp/preserved-stop',
            attachMetadata: {
              attachStrategy: 'terminal_host',
              topology: 'shared',
              locality: 'same_machine',
              liveProbe: 'required',
            },
          },
          controlDescriptorStatus: 'missing',
        }],
        connectedServiceRestartIntents: [],
      });
      stopSessionMocks.stopSession
        .mockResolvedValueOnce({ status: 'incomplete', reason: 'tracked_runner_absent' })
        .mockResolvedValueOnce({ status: 'incomplete', reason: 'tracked_runner_absent' })
        .mockResolvedValueOnce({ status: 'stopped' });
      sessionRunnerActivityBoundaryMocks.readSessionRunnerLockStatus
        .mockImplementationOnce(async ({ sessionId }) => ({
          ok: true,
          lock: { sessionId, pid: 7712, acquiredAtMs: 1 },
        }))
        .mockResolvedValue({ ok: false, reason: 'not_found' });
      sessionRunnerActivityBoundaryMocks.readProcessRunState.mockResolvedValue('servable');
      vi.mocked(callSessionRpc).mockResolvedValue({ ok: false, errorCode: 'rpc_method_unavailable' });

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      let stopSession = harness.getStopSession();
      for (let attempt = 0; attempt < 20 && !stopSession; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        stopSession = harness.getStopSession();
      }
      if (!stopSession) throw new Error('Expected stopSession to be registered');

      await expect(stopSession('sess_preserved_stop')).resolves.toEqual({
        status: 'incomplete',
        reason: 'tracked_runner_absent',
      });
      expect(stopSessionMocks.stopSession).toHaveBeenCalledTimes(1);
      expect(stopSessionMocks.createStopSession).toHaveBeenCalledTimes(1);

      await expect(stopSession('sess_preserved_stop')).resolves.toEqual({ status: 'stopped' });
      expect(stopSessionMocks.stopSession).toHaveBeenCalledTimes(3);
      expect(stopSessionMocks.createStopSession).toHaveBeenCalledTimes(2);
      const reconstructedStopInput = stopSessionMocks.createStopSession.mock.calls[1]?.[0];
      expect(Array.from(reconstructedStopInput?.pidToTrackedSession.keys() ?? [])).toEqual([7712]);
      expect(reconstructedStopInput?.provenTerminalHostKindsByPid?.get(7712)).toBe('zellij');
      expect(reconstructedStopInput?.requireTerminalTopologyProof).toBe(true);

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockResolvedValue({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [],
      });
      if (refreshEnvOriginal === undefined) delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      else process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('makes explicit Stop supersede every automatic recovery owner without letting cleanup failure block retirement', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    const usageLimitCancelSpy = vi.spyOn(UsageLimitRecoveryScheduler.prototype, 'cancel');
    const runtimeAuthCancelSpy = vi.spyOn(RuntimeAuthRecoveryScheduler.prototype, 'cancel');
    const temporaryThrottleCancelSpy = vi.spyOn(TemporaryThrottleRecoveryScheduler.prototype, 'stopRetrying');
    const sessionId = 'sess_explicit_stop_recovery';
    const recovery = {
      v: 1 as const,
      issueFingerprint: 'usage-limit:claude:turn-1:1000:2000',
      status: 'waiting' as const,
      armedAtMs: 1_000,
      resetAtMs: 2_000,
      nextCheckAtMs: 2_000,
      attemptCount: 0,
      maxAttempts: 3,
      lastProbeError: null,
      resumePromptMode: 'standard' as const,
      selectedAuth: { kind: 'native' as const },
    };
    let run: Promise<void> | null = null;

    try {
      vi.mocked(fetchSessionByIdCompat).mockResolvedValue(createSessionRecordFixture({
        id: sessionId,
        active: true,
        encryptionMode: 'plain',
        metadata: JSON.stringify({ sessionUsageLimitRecoveryV1: recovery }),
        dataEncryptionKey: null,
      }));
      updateSessionMetadataWithRetryMock.mockImplementation(async (params) => ({
        version: (params.rawSession.metadataVersion ?? 0) + 1,
        metadata: params.updater({ sessionUsageLimitRecoveryV1: recovery }),
      }));

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      let stopSession = harness.getStopSession();
      for (let attempt = 0; attempt < 20 && !stopSession; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        stopSession = harness.getStopSession();
      }
      if (!stopSession) throw new Error('Expected stopSession to be registered');

      await expect(stopSession(sessionId)).resolves.toEqual({ status: 'stopped' });

      expect(usageLimitCancelSpy).toHaveBeenCalledWith({ sessionId });
      expect(runtimeAuthCancelSpy).toHaveBeenCalledWith({ sessionId });
      expect(temporaryThrottleCancelSpy).toHaveBeenCalledWith({ sessionId });
      const persistedMetadataCandidates = updateSessionMetadataWithRetryMock.mock.calls
        .filter(([call]) => (call as { sessionId?: string }).sessionId === sessionId)
        .map(([call]) => call.updater({ sessionUsageLimitRecoveryV1: recovery }));
      expect(persistedMetadataCandidates).toEqual(expect.arrayContaining([
        expect.objectContaining({
          sessionUsageLimitRecoveryV1: expect.objectContaining({
            issueFingerprint: recovery.issueFingerprint,
            armedAtMs: recovery.armedAtMs,
            status: 'cancelled',
            nextCheckAtMs: null,
          }),
        }),
      ]));

      usageLimitCancelSpy.mockRejectedValueOnce(new Error('durable recovery store unavailable'));
      await expect(stopSession(sessionId)).resolves.toEqual({ status: 'stopped' });

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      usageLimitCancelSpy.mockRestore();
      runtimeAuthCancelSpy.mockRestore();
      temporaryThrottleCancelSpy.mockRestore();
      if (refreshEnvOriginal === undefined) delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      else process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('keeps a repeated exact Stop successful after the same daemon already completed it', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    try {
      stopSessionMocks.stopSession
        .mockResolvedValueOnce({ status: 'stopped' })
        .mockResolvedValue({ status: 'not_found' });

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      let stopSession = harness.getStopSession();
      let spawnSession = harness.getSpawnSession();
      for (let attempt = 0; attempt < 20 && (!stopSession || !spawnSession); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        stopSession = harness.getStopSession();
        spawnSession = harness.getSpawnSession();
      }
      if (!stopSession || !spawnSession) throw new Error('Expected session lifecycle handlers to be registered');

      await expect(stopSession('sess_repeated_exact_stop')).resolves.toEqual({ status: 'stopped' });
      await expect(stopSession('sess_repeated_exact_stop')).resolves.toEqual({ status: 'stopped' });
      expect(stopSessionMocks.stopSession).toHaveBeenCalledTimes(2);

      await expect(spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        existingSessionId: 'sess_repeated_exact_stop',
        existingSessionAttachPayload: { v: 2, encryptionMode: 'plain' },
      })).resolves.toMatchObject({ type: 'success' });
      await expect(stopSession('sess_repeated_exact_stop')).resolves.toEqual({ status: 'not_found' });
      expect(stopSessionMocks.stopSession).toHaveBeenCalledTimes(3);

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      if (refreshEnvOriginal === undefined) delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      else process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('allows immediate exact Resume after an exact successful Stop retires the cached preserved host on the same daemon', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    try {
      const reattachModule = await import('./sessions/reattachFromMarkers');
      const sessionId = 'sess_preserved_stop_then_resume';
      const attachmentId = 'attachment-preserved-stop-then-resume' as NonNullable<
        import('@/integrations/terminalHost/_types').TerminalHostHandle['attachmentId']
      >;
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockResolvedValue({
        orphanedDeadDaemonSessions: [],
        disconnectedTerminalHostCandidates: [{
          sessionId,
          pid: 7713,
          happyHomeDir: '/tmp/happy',
          attachmentId,
          handle: {
            attachmentId,
            kind: 'zellij',
            sessionName: 'preserved-stop-then-resume',
            paneId: 'terminal_3',
            socketDir: '/tmp/preserved-stop-then-resume',
            attachMetadata: {
              attachStrategy: 'terminal_host',
              topology: 'shared',
              locality: 'same_machine',
              liveProbe: 'required',
            },
          },
          controlDescriptorStatus: 'missing',
        }],
        connectedServiceRestartIntents: [],
      });
      let releaseStop!: () => void;
      const stopPending = new Promise<void>((resolve) => {
        releaseStop = resolve;
      });
      stopSessionMocks.createStopSession.mockImplementationOnce((input) => vi.fn(async (stoppedSessionId) => {
        await input.onExactTerminalAttachmentRetired?.({
          happyHomeDir: '/tmp/happy',
          sessionId,
          attachmentInfo: {
            version: 2,
            attachmentId,
            sessionId,
            handle: {
              attachmentId,
              kind: 'zellij',
              sessionName: 'preserved-stop-then-resume',
              paneId: 'terminal_3',
              socketDir: '/tmp/preserved-stop-then-resume',
              attachMetadata: {
                attachStrategy: 'terminal_host',
                topology: 'shared',
                locality: 'same_machine',
                liveProbe: 'required',
              },
            },
            terminal: {
              mode: 'zellij',
              zellij: {
                sessionName: 'preserved-stop-then-resume',
                paneId: 'terminal_3',
                socketDirV1: '/tmp/preserved-stop-then-resume',
              },
            },
            updatedAt: 1,
          },
        });
        await stopPending;
        await input.retireExactTerminalControlServiceability?.({
          happyHomeDir: '/tmp/happy',
          sessionId,
          attachmentInfo: {
            version: 2,
            attachmentId,
            sessionId,
            handle: {
              attachmentId,
              kind: 'zellij',
              sessionName: 'preserved-stop-then-resume',
              paneId: 'terminal_3',
              socketDir: '/tmp/preserved-stop-then-resume',
              attachMetadata: {
                attachStrategy: 'terminal_host',
                topology: 'shared',
                locality: 'same_machine',
                liveProbe: 'required',
              },
            },
            terminal: {
              mode: 'zellij',
              zellij: {
                sessionName: 'preserved-stop-then-resume',
                paneId: 'terminal_3',
                socketDirV1: '/tmp/preserved-stop-then-resume',
              },
            },
            updatedAt: 1,
          },
        });
        return await stopSessionMocks.stopSession(stoppedSessionId);
      }));
      disconnectedTerminalHostSupervisionMock.mockResolvedValue({
        state: 'recoverable_unservable',
        reason: 'attachment_changed',
      });
      vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(createSessionRecordFixture({
        id: sessionId,
        encryptionMode: 'plain',
        metadata: JSON.stringify({ flavor: 'claude', claudeSessionId: 'vendor-stop-then-resume', path: '/tmp' }),
        dataEncryptionKey: null,
      }));

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      let stopSession = harness.getStopSession();
      let spawnSession = harness.getSpawnSession();
      for (let attempt = 0; attempt < 20 && (!stopSession || !spawnSession); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        stopSession = harness.getStopSession();
        spawnSession = harness.getSpawnSession();
      }
      if (!stopSession || !spawnSession) throw new Error('Expected stopSession and spawnSession to be registered');

      for (let attempt = 0; attempt < 500; attempt += 1) {
        if (disconnectedTerminalHostSupervisionMock.mock.calls.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(disconnectedTerminalHostSupervisionMock).toHaveBeenCalledTimes(1);
      disconnectedTerminalHostSupervisionMock.mockClear();

      const stopResult = stopSession(sessionId);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const resumeResult = spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        existingSessionId: sessionId,
        token: 'token-from-spawn-options',
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(disconnectedTerminalHostSupervisionMock).not.toHaveBeenCalled();
      releaseStop();
      await expect(stopResult).resolves.toEqual({ status: 'stopped' });
      await expect(resumeResult).resolves.toMatchObject({ type: 'success' });

      expect(stopSessionMocks.stopSession).toHaveBeenCalledTimes(1);
      expect(launchRunner).toHaveBeenCalledTimes(1);
      expect(disconnectedTerminalHostSupervisionMock).not.toHaveBeenCalled();
      expect(updateSessionMetadataWithRetryMock).toHaveBeenCalledWith(expect.objectContaining({
        sessionId,
      }));
      const recoverableServiceability = {
        terminal: {
          mode: 'zellij',
          controlServiceabilityV1: {
            v: 1,
            attachmentId,
            state: 'recoverable_unservable',
            observedAt: 100,
            reason: 'control_descriptor_missing',
          },
        },
      };
      const retirementUpdate = updateSessionMetadataWithRetryMock.mock.calls
        .map(([call]) => call)
        .find((call) => {
          if (!call || typeof call !== 'object' || !('sessionId' in call) || call.sessionId !== sessionId) return false;
          const updated = call.updater(recoverableServiceability);
          const terminal = updated.terminal;
          if (!terminal || typeof terminal !== 'object' || !('controlServiceabilityV1' in terminal)) return false;
          const serviceability = terminal.controlServiceabilityV1;
          return Boolean(serviceability && typeof serviceability === 'object' && 'retired' in serviceability && serviceability.retired === true);
        });
      expect(retirementUpdate?.updater(recoverableServiceability)).toMatchObject({
        terminal: {
          mode: 'zellij',
          controlServiceabilityV1: {
            attachmentId,
            state: 'unknown',
            reason: 'attachment_retired',
            retired: true,
          },
        },
      });

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockResolvedValue({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [],
      });
      disconnectedTerminalHostSupervisionMock.mockResolvedValue({
        state: 'recoverable_unservable',
        reason: 'control_descriptor_missing',
      });
      stopSessionMocks.createStopSession.mockImplementation(() => stopSessionMocks.stopSession);
      if (refreshEnvOriginal === undefined) delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      else process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('repairs dead legacy terminal topology through the canonical Stop owner before Resume', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    try {
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockResolvedValue({
        orphanedDeadDaemonSessions: [],
        unresolvedTerminalHostSessionIds: ['sess_unresolved_terminal_topology'],
        connectedServiceRestartIntents: [],
      });
      stopSessionMocks.stopSession.mockResolvedValueOnce({ status: 'stopped' });

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      let spawnSession = harness.getSpawnSession();
      for (let attempt = 0; attempt < 20 && !spawnSession; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        spawnSession = harness.getSpawnSession();
      }
      if (!spawnSession) throw new Error('Expected spawnSession to be registered');

      await expect(spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        existingSessionId: 'sess_unresolved_terminal_topology',
        existingSessionAttachPayload: { v: 2, encryptionMode: 'plain' },
      })).resolves.toMatchObject({ type: 'success' });
      expect(stopSessionMocks.stopSession).toHaveBeenCalledWith('sess_unresolved_terminal_topology');
      expect(launchRunner).toHaveBeenCalledTimes(1);
      const respawnManager = sessionRespawnManagerCapture.instances[0];
      expect(respawnManager?.markStopRequested).toHaveBeenCalledWith(
        'sess_unresolved_terminal_topology',
        expect.objectContaining({ reason: 'daemon_stop_session' }),
      );
      expect(respawnManager?.clearStopRequested).toHaveBeenCalledWith('sess_unresolved_terminal_topology');

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockResolvedValue({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [],
      });
      if (refreshEnvOriginal === undefined) delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      else process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('keeps explicit Resume fenced when canonical Stop cannot verify legacy retirement', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    try {
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockResolvedValue({
        orphanedDeadDaemonSessions: [],
        unresolvedTerminalHostSessionIds: ['sess_unresolved_terminal_topology'],
        connectedServiceRestartIntents: [],
      });
      stopSessionMocks.stopSession.mockResolvedValueOnce({
        status: 'incomplete',
        reason: 'legacy_attachment',
      });

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      let spawnSession = harness.getSpawnSession();
      for (let attempt = 0; attempt < 20 && !spawnSession; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        spawnSession = harness.getSpawnSession();
      }
      if (!spawnSession) throw new Error('Expected spawnSession to be registered');

      await expect(spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        existingSessionId: 'sess_unresolved_terminal_topology',
        existingSessionAttachPayload: { v: 2, encryptionMode: 'plain' },
      })).resolves.toEqual({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorMessage: 'This session has preserved terminal topology that is unreadable or legacy. Repair or migrate that topology before trying Resume again.',
      });
      expect(launchRunner).not.toHaveBeenCalled();

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockResolvedValue({
        orphanedDeadDaemonSessions: [],
        connectedServiceRestartIntents: [],
      });
      stopSessionMocks.stopSession.mockResolvedValue({ status: 'stopped' });
      if (refreshEnvOriginal === undefined) delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      else process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('waits for an unresponsive predecessor to exit before spawning the explicit resume successor', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    sessionRunnerActivityBoundaryMocks.readProcessRunState
      .mockResolvedValueOnce('servable')
      .mockResolvedValue('dead');
    vi.mocked(callSessionRpc).mockRejectedValueOnce(new Error('runner control RPC unavailable'));
    pendingMaterializationRpcMocks.resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess_stale_runner',
      rawSession: {
        id: 'sess_stale_runner',
        active: true,
        encryptionMode: 'plain',
      },
      mode: 'plain',
      ctx: pendingMaterializationRpcMocks.ctx,
    });

    try {
      const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
      const trackedSessionCapture: {
        current: Map<number, {
          pid: number;
          happySessionId?: string;
          startedBy?: string;
          spawnOptions?: Record<string, unknown>;
          vendorResumeId?: string;
          stopRequestedAtMs?: number;
        }> | null;
      } = { current: null };
      vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(({ pidToTrackedSession }) => {
        trackedSessionCapture.current = pidToTrackedSession as typeof trackedSessionCapture.current;
        return vi.fn();
      });

      const { startDaemon } = await import('./startDaemon');
      const run = startDaemon();
      let spawnSession = harness.getSpawnSession();
      for (let attempt = 0; attempt < 20 && !spawnSession; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        spawnSession = harness.getSpawnSession();
      }
      if (!spawnSession) {
        const { logger } = await import('@/ui/logger');
        throw new Error(`Expected spawnSession to be registered; daemon debug=${JSON.stringify(vi.mocked(logger.debug).mock.calls.slice(-3))}`);
      }
      if (!trackedSessionCapture.current) {
        throw new Error('Expected tracked session map from webhook wiring');
      }
      trackedSessionCapture.current.set(12345, {
        pid: 12345,
        happySessionId: 'sess_stale_runner',
        startedBy: 'daemon',
        spawnOptions: {
          directory: '/tmp',
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          existingSessionId: 'sess_stale_runner',
        },
      });

      const result = await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        existingSessionId: 'sess_stale_runner',
        token: 'token-from-spawn-options',
      });

      expect(result).toMatchObject({ type: 'success' });
      expect(vi.mocked(callSessionRpc).mock.calls[0]?.[0]).toEqual(expect.objectContaining({
        method: 'sess_stale_runner:session.pendingQueue.wakeCapability.v1.get',
      }));
      // The daemon never overlaps runners: it only replaces the predecessor after process
      // inspection proves that the unresponsive runner exited.
      expect(stopSessionMocks.stopSession).not.toHaveBeenCalled();
      expect(launchRunner).toHaveBeenCalledOnce();
      expect(sessionRunnerActivityBoundaryMocks.readProcessRunState.mock.calls
        .filter(([pid]) => pid === 12345)).toHaveLength(2);

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
      vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(() => vi.fn());
      vi.mocked(callSessionRpc).mockReset();
      vi.mocked(callSessionRpc).mockResolvedValue({
        ok: true,
        didMaterialize: false,
        result: { type: 'no_pending' },
      });
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it.each([
    ['still closes', { ok: false, error: 'pending_materialization_wake_unavailable', errorCode: 'runtime_terminating' }, 'session_still_closing'],
    ['does not answer', { ok: true, unexpected: true }, 'session_state_unknown'],
  ] as const)('says why it opens no second runner while the first one %s', async (_state, answer, code) => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    const configuration: { daemonSpawnExistingSessionWaitForExitMs: number } = (await import('@/configuration')).configuration;
    const waitForExitMs = configuration.daemonSpawnExistingSessionWaitForExitMs;
    configuration.daemonSpawnExistingSessionWaitForExitMs = 5;
    sessionRunnerActivityBoundaryMocks.readProcessRunState.mockImplementation(async () => 'servable');
    vi.mocked(callSessionRpc).mockImplementation(async () => answer);
    pendingMaterializationRpcMocks.resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess_busy_predecessor',
      rawSession: { id: 'sess_busy_predecessor', active: true, encryptionMode: 'plain' },
      mode: 'plain',
      ctx: pendingMaterializationRpcMocks.ctx,
    });
    let run: Promise<void> | null = null;
    try {
      const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
      const tracked: { current: Map<number, any> | null } = { current: null };
      vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(({ pidToTrackedSession }) => {
        tracked.current = pidToTrackedSession;
        return vi.fn();
      });
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      const spawnSession = await waitForSpawnSessionRegistration();
      await vi.waitFor(() => expect(tracked.current).toBeTruthy());
      tracked.current!.set(8123, { pid: 8123, startedBy: 'daemon', happySessionId: 'sess_busy_predecessor' });

      expect(await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        existingSessionId: 'sess_busy_predecessor',
        token: 'token-from-spawn-options',
        codexBackendMode: 'appServer',
      })).toMatchObject({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorDetail: { kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.FAILURE_REASON, failureReason: { code } },
      });
      expect(launchRunner).not.toHaveBeenCalled();
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      configuration.daemonSpawnExistingSessionWaitForExitMs = waitForExitMs;
      const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
      vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(() => vi.fn());
      if (refreshEnvOriginal === undefined) delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      else process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('waits for a terminating predecessor to exit before spawning the explicit resume successor', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let predecessorTerminationObserved = false;
    sessionRunnerActivityBoundaryMocks.readProcessRunState.mockImplementation(async () => (
      predecessorTerminationObserved ? 'dead' : 'servable'
    ));
    vi.mocked(callSessionRpc).mockImplementationOnce(async () => {
      predecessorTerminationObserved = true;
      return {
        ok: false,
        error: 'pending_materialization_wake_unavailable',
        errorCode: 'runtime_terminating',
      };
    });
    pendingMaterializationRpcMocks.resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess_terminating_predecessor',
      rawSession: {
        id: 'sess_terminating_predecessor',
        active: true,
        encryptionMode: 'plain',
      },
      mode: 'plain',
      ctx: pendingMaterializationRpcMocks.ctx,
    });
    vi.mocked(waitForSessionWebhook).mockImplementationOnce((params) => completeReportedSession(params, 'sess_terminating_predecessor'));

    let run: Promise<void> | null = null;
    try {
      const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
      const trackedSessionCapture: { current: Map<number, any> | null } = { current: null };
      vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(({ pidToTrackedSession }) => {
        trackedSessionCapture.current = pidToTrackedSession;
        return vi.fn();
      });
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      let spawnSession = harness.getSpawnSession();
      for (let attempt = 0; attempt < 20 && (!spawnSession || !trackedSessionCapture.current); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        spawnSession = harness.getSpawnSession();
      }
      if (!spawnSession) throw new Error('Expected spawnSession to be registered');
      if (!trackedSessionCapture.current) throw new Error('Expected tracked session map to be registered');
      trackedSessionCapture.current.set(8123, {
        pid: 8123,
        startedBy: 'daemon',
        happySessionId: 'sess_terminating_predecessor',
      });

      const resumeResult = await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        existingSessionId: 'sess_terminating_predecessor',
        token: 'token-from-spawn-options',
      });
      expect(predecessorTerminationObserved).toBe(true);
      expect(callSessionRpc).toHaveBeenNthCalledWith(1, expect.objectContaining({
        method: 'sess_terminating_predecessor:session.pendingQueue.wakeCapability.v1.get',
      }));
      expect(resumeResult).toEqual({
        type: 'success',
        sessionId: 'sess_terminating_predecessor',
        runnerAcceptance: 'newly_accepted',
        spawnNonce: expect.any(String),
      });
      expect(callSessionRpc).toHaveBeenCalledTimes(1);

      expect(sessionRunnerActivityBoundaryMocks.readSessionRunnerLockStatus).toHaveBeenCalledOnce();
      expect(launchRunner).toHaveBeenCalledTimes(1);
      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const onHappySessionWebhookModule = await import('./sessions/onHappySessionWebhook');
      vi.mocked(onHappySessionWebhookModule.createOnHappySessionWebhook).mockImplementation(() => vi.fn());
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('repairs a missing materialization identity before resuming an existing Claude connected-service session', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    vi.mocked(resolveConnectedServiceSwitchContinuity).mockResolvedValueOnce({
      mode: 'unsupported',
      reason: 'provider_session_state_unavailable_for_resume',
    });

    const storedSession = createSessionRecordFixture({
      id: 'sess_claude_repair',
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        flavor: 'claude',
        claudeSessionId: 'vendor-claude-repair',
        path: '/tmp',
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            anthropic: {
              source: 'connected',
              selection: 'profile',
              profileId: 'profile-claude-repair',
            },
          },
        },
        connectedServicesUpdatedAt: 300,
      }),
      dataEncryptionKey: null,
    });
    vi.mocked(fetchSessionByIdCompat).mockImplementation(async ({ sessionId }) => (
      sessionId === 'sess_claude_repair'
        ? storedSession
        : createSessionRecordFixture({
            id: 'sess_plain',
            encryptionMode: 'plain',
            metadata: JSON.stringify({ flavor: 'codex', codexSessionId: 'vendor-plain-1', path: '/tmp' }),
            dataEncryptionKey: null,
          })
    ));
    vi.mocked(waitForSessionWebhook).mockImplementationOnce((params) => completeReportedSession(params, 'sess_claude_repair'));

    let run: Promise<unknown> | null = null;
    let shutdownRequested = false;
    try {
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      const spawnSession = await waitForSpawnSessionRegistration();

      const result = await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        existingSessionId: 'sess_claude_repair',
        token: 'token-from-spawn-options',
      });

      expect(resolveConnectedServiceSwitchContinuity).not.toHaveBeenCalled();
      expect(updateSessionMetadataWithRetryMock).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: 'sess_claude_repair',
      }));
      expect(resolveConnectedServiceAuthForSpawnMock).toHaveBeenCalled();
      expect(result).toEqual({
        type: 'success',
        sessionId: 'sess_claude_repair',
        runnerAcceptance: 'newly_accepted',
        spawnNonce: expect.any(String),
      });
      expect(resolveConnectedServiceAuthForSpawnMock).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: 'sess_claude_repair',
        connectedServiceMaterializationIdentityV1: expect.objectContaining({ v: 1 }),
      }));
      const authCall = (resolveConnectedServiceAuthForSpawnMock.mock.calls as unknown as ReadonlyArray<readonly [unknown]>).at(0);
      const authInput = authCall?.[0] as {
        materializationKey?: unknown;
        connectedServiceMaterializationIdentityV1?: { id?: string };
      } | undefined;
      expect(authInput?.materializationKey).toBe(authInput?.connectedServiceMaterializationIdentityV1?.id);
      expect(launchRunner).toHaveBeenCalledTimes(1);

      shutdownRequested = true;
      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (!shutdownRequested) {
        harness.requestShutdown('happier-cli');
        await run?.catch(() => {});
      }
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('gives a session on an account that has neither an identity nor a conversation yet a fresh identity, and starts it', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';

    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(
      createSessionRecordFixture({
        id: 'sess_missing_identity_no_resume',
        encryptionMode: 'plain',
        metadata: JSON.stringify({
          flavor: 'codex',
          path: '/tmp',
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
          connectedServicesUpdatedAt: 300,
        }),
        dataEncryptionKey: null,
      }),
    );

    let run: Promise<unknown> | null = null;
    let shutdownRequested = false;
    try {
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      const spawnSession = await waitForSpawnSessionRegistration({ asSent: true });

      const result = await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        existingSessionId: 'sess_missing_identity_no_resume',
        token: 'token-from-spawn-options',
      });

      expect(result).toMatchObject({ type: 'success', sessionId: 'sess_missing_identity_no_resume', runnerAcceptance: 'newly_accepted' });
      const identityId = (resolveConnectedServiceAuthForSpawnMock.mock.calls as unknown as ReadonlyArray<readonly [{
        sessionId?: string;
        connectedServiceMaterializationIdentityV1?: { id?: string };
      }]>).map(([input]) => input).find((input) => input.sessionId === 'sess_missing_identity_no_resume')?.connectedServiceMaterializationIdentityV1?.id;
      expect(identityId).toEqual(expect.any(String));
      const persisted = updateSessionMetadataWithRetryMock.mock.calls
        .map(([params]) => params as { sessionId?: string; updater: (metadata: Record<string, unknown>) => Record<string, unknown> })
        .filter((params) => params.sessionId === 'sess_missing_identity_no_resume')
        .map((params) => params.updater({}));
      expect(persisted).toContainEqual(expect.objectContaining({
        connectedServiceMaterializationIdentityV1: expect.objectContaining({ id: identityId }),
      }));
      expect(launchRunner).toHaveBeenCalledTimes(1);

      shutdownRequested = true;
      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (!shutdownRequested) {
        harness.requestShutdown('happier-cli');
        await run?.catch(() => {});
      }
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('ends a session whose account is gone, but not while it cannot read which accounts there are', async () => {
    await withRunningDaemon(async () => {
      const tellSignals = async () => await harness.getTerminalAccountSessionHandler()!({
        kind: 'signals',
        sessionId: 'sess_plain',
        runnerPid: 4321,
        agentId: 'claude',
        childEpoch: 1,
        currentSelection: { kind: 'profile', serviceId: 'anthropic', profileId: 'key-1' },
        conversationId: null,
        transcriptExists: false,
        limitHit: false,
      });

      listConnectedServiceProfilesMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
      expect(await tellSignals()).toEqual({ ok: false, errorCode: 'accounts_unreadable' });
      expect(await tellSignals()).toMatchObject({ ok: true, decision: { action: 'none' } });
      listConnectedServiceProfilesMock.mockResolvedValueOnce({ serviceId: 'anthropic', profiles: [] });
      expect(await tellSignals()).toMatchObject({ ok: true, decision: { action: 'stop_removed' } });
    });
  });

  it('keeps the account a person chose for later when the relay goes away while the switch is being prepared', async () => {
    listConnectedServiceProfilesMock.mockImplementation(async ({ serviceId }) => ({
      serviceId,
      profiles: serviceId === 'anthropic'
        ? [{ profileId: 'key-1', status: 'connected', kind: 'token' }, { profileId: 'key-2', status: 'connected', kind: 'token' }]
        : [],
    }));
    try {
      await withRunningDaemon(async () => {
        const askBroker = harness.getTerminalAccountSessionHandler()!;
        const tellChoice = async () => await askBroker({
          kind: 'signals',
          sessionId: 'sess_plain',
          runnerPid: 4321,
          agentId: 'claude',
          childEpoch: 1,
          currentSelection: { kind: 'profile', serviceId: 'anthropic', profileId: 'key-1' },
          conversationId: null,
          transcriptExists: false,
          limitHit: false,
          assignment: { v: 1, mode: 'profile', serviceId: 'anthropic', profileId: 'key-2', assignedAtMs: 100 },
        });
        const chosen = await tellChoice();
        expect(chosen).toMatchObject({ ok: true, decision: { action: 'switch', request: { toSelection: { profileId: 'key-2' } } } });
        const requestId = chosen.ok ? chosen.decision!.request!.requestId : '';
        const prepare = async () => await askBroker({
          kind: 'prepare_switch',
          sessionId: 'sess_plain',
          runnerPid: 4321,
          agentId: 'claude',
          requestId,
          conversationId: null,
          transcriptExists: false,
          cwd: '/tmp',
        });

        resolveConnectedServiceAuthForSpawnMock.mockRejectedValueOnce(new ConnectedServiceManagementDeniedError({
          serviceId: 'anthropic',
          reason: 'settings_unconfirmed',
          managingMachineId: null,
        }));
        expect(await prepare()).toEqual({ ok: false, errorCode: 'accounts_unreadable' });
        expect(await tellChoice()).toEqual(chosen);
        expect(await prepare()).toMatchObject({ ok: true, targetSelection: { profileId: 'key-2' } });
      });
    } finally {
      listConnectedServiceProfilesMock.mockImplementation(listPersonsApiKeyAccounts);
    }
  });

  it('refuses a Codex launch naming no account on a machine that cannot use a subscription account now, starting nothing on the machine login', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    const materializationsBefore = resolveConnectedServiceAuthForSpawnMock.mock.calls.length;
    listConnectedServiceProfilesMock.mockImplementation(async ({ serviceId }) => ({
      serviceId,
      profiles: serviceId === 'openai-codex' ? [{ profileId: 'work', status: 'connected', kind: 'oauth' }] : [],
    }));

    let run: Promise<unknown> | null = null;
    let shutdownRequested = false;
    try {
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const spawnSession = await waitForSpawnSessionRegistration({ asSent: true });

      // A request naming neither an account nor an assignment, as a resume, a pending activation or an automation
      // sends it, on a machine whose account refresh is off: it uses no subscription account now, so the broker refuses.
      const result = await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        token: 'token-from-spawn-options',
      });

      expect(result).toMatchObject({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: new ConnectedServiceManagementDeniedError({
          serviceId: 'openai-codex',
          reason: 'refresh_owner_unavailable',
          managingMachineId: null,
        }).message,
        errorDetail: { kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.FAILURE_REASON, failureReason: { code: 'subscription_refresh_off' } },
      });
      expect(launchRunner).not.toHaveBeenCalled();
      expect(resolveConnectedServiceAuthForSpawnMock.mock.calls.length).toBe(materializationsBefore);

      shutdownRequested = true;
      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (!shutdownRequested) {
        harness.requestShutdown('happier-cli');
        await run?.catch(() => {});
      }
      listConnectedServiceProfilesMock.mockImplementation(listPersonsApiKeyAccounts);
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('records the account it chose, with a fresh identity, on an existing session that ran on the machine login', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    const fetchSessionDefault = vi.mocked(fetchSessionByIdCompat).getMockImplementation();
    // No account and no provider conversation yet: the session ran on the machine's own CLI login.
    vi.mocked(fetchSessionByIdCompat).mockImplementation(async () => createSessionRecordFixture({
      id: 'sess_machine_login',
      encryptionMode: 'plain',
      metadata: JSON.stringify({ flavor: 'codex', path: '/tmp' }),
      dataEncryptionKey: null,
    }));
    vi.mocked(waitForSessionWebhook).mockImplementationOnce((params) => completeReportedSession(params, 'sess_machine_login'));

    let run: Promise<unknown> | null = null;
    let shutdownRequested = false;
    try {
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const spawnSession = await waitForSpawnSessionRegistration({ asSent: true });

      const result = await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        existingSessionId: 'sess_machine_login',
        token: 'token-from-spawn-options',
        terminalAccountAssignmentV1: { v: 1, mode: 'profile', serviceId: 'openai', profileId: 'key-1', assignedAtMs: 1 },
      });

      expect(result).toEqual({ type: 'success', sessionId: 'sess_machine_login', runnerAcceptance: 'newly_accepted', spawnNonce: expect.any(String) });
      const chosenAccount = {
        v: 1,
        bindingsByServiceId: { openai: { source: 'connected', selection: 'profile', profileId: 'key-1' } },
      };
      const authInput = (resolveConnectedServiceAuthForSpawnMock.mock.calls as unknown as ReadonlyArray<readonly [{
        sessionId?: string;
        connectedServicesBindingsRaw?: unknown;
        connectedServiceMaterializationIdentityV1?: { id?: string };
      }]>).map(([input]) => input).find((input) => input.sessionId === 'sess_machine_login');
      expect(authInput?.connectedServicesBindingsRaw).toEqual(chosenAccount);
      const identityId = authInput?.connectedServiceMaterializationIdentityV1?.id;
      expect(identityId).toEqual(expect.any(String));
      const persisted = updateSessionMetadataWithRetryMock.mock.calls
        .map(([params]) => params as { sessionId?: string; updater: (metadata: Record<string, unknown>) => Record<string, unknown> })
        .filter((params) => params.sessionId === 'sess_machine_login')
        .map((params) => params.updater({}));
      expect(persisted).toContainEqual(expect.objectContaining({
        connectedServices: chosenAccount,
        connectedServiceMaterializationIdentityV1: expect.objectContaining({ id: identityId }),
      }));
      expect(launchRunner).toHaveBeenCalledTimes(1);

      shutdownRequested = true;
      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (!shutdownRequested) {
        harness.requestShutdown('happier-cli');
        await run?.catch(() => {});
      }
      vi.mocked(fetchSessionByIdCompat).mockImplementation(fetchSessionDefault!);
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('starts nothing, and removes what it materialized, when the account it chose cannot be recorded on the session', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    const fetchSessionDefault = vi.mocked(fetchSessionByIdCompat).getMockImplementation();
    const persistDefault = updateSessionMetadataWithRetryMock.getMockImplementation();
    const materializeDefault = resolveConnectedServiceAuthForSpawnMock.getMockImplementation();
    // An existing session that ran on the machine's own CLI login: no account, no identity, no provider conversation.
    vi.mocked(fetchSessionByIdCompat).mockImplementation(async () => createSessionRecordFixture({
      id: 'sess_machine_login_unrecorded',
      encryptionMode: 'plain',
      metadata: JSON.stringify({ flavor: 'codex', path: '/tmp' }),
      dataEncryptionKey: null,
    }));
    // The relay refuses the write that records the chosen account and its identity on the session.
    updateSessionMetadataWithRetryMock.mockImplementation(async (params) => {
      if ((params as { sessionId?: string }).sessionId === 'sess_machine_login_unrecorded') {
        throw new Error('relay unavailable');
      }
      return await persistDefault!(params);
    });
    const removeMaterializedAccount = vi.fn();
    resolveConnectedServiceAuthForSpawnMock.mockImplementation(async () => ({
      env: { CODEX_HOME: '/tmp/codex-connected' },
      cleanupOnFailure: removeMaterializedAccount,
      cleanupOnExit: null,
    }));

    let run: Promise<unknown> | null = null;
    let shutdownRequested = false;
    try {
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const spawnSession = await waitForSpawnSessionRegistration({ asSent: true });

      const result = await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        existingSessionId: 'sess_machine_login_unrecorded',
        token: 'token-from-spawn-options',
        terminalAccountAssignmentV1: { v: 1, mode: 'profile', serviceId: 'openai', profileId: 'key-1', assignedAtMs: 1 },
      });

      expect(result).toMatchObject({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: 'connected_service_materialization_identity_missing',
      });
      if (!isConnectedServiceUxDiagnosticSpawnErrorDetail(result.errorDetail)) {
        throw new Error('expected connected-service diagnostic spawn detail');
      }
      expect(result.errorDetail.uxDiagnostic?.diagnostics?.reason).toBe('identity_repair_persist_failed');
      expect(removeMaterializedAccount).toHaveBeenCalled();
      expect(launchRunner).not.toHaveBeenCalled();

      shutdownRequested = true;
      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (!shutdownRequested) {
        harness.requestShutdown('happier-cli');
        await run?.catch(() => {});
      }
      vi.mocked(fetchSessionByIdCompat).mockImplementation(fetchSessionDefault!);
      updateSessionMetadataWithRetryMock.mockImplementation(persistDefault!);
      resolveConnectedServiceAuthForSpawnMock.mockImplementation(materializeDefault!);
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('normalizes ~/ session directories before spawning the child runner and seeding requested-directory env', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    const homeOriginal = process.env.HOME;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    process.env.HOME = '/Users/tester';

    try {
      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      const spawnSession = await waitForSpawnSessionRegistration();

      await spawnSession({
        directory: '~/Documents',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        token: 't',
      });

      expect(launchRunner).toHaveBeenCalledTimes(1);
      const firstCall = launchRunner.mock.calls[0]!;
      expect(firstCall[1].cwd).toBe('/Users/tester/Documents');
      expect(firstCall[1].env?.PIGGERCODE_SESSION_REQUESTED_DIRECTORY).toBe('/Users/tester/Documents');

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      if (homeOriginal === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = homeOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('allows macOS background-service spawns targeting Documents', async () => {
    if (!ORIGINAL_PLATFORM_DESCRIPTOR) {
      throw new Error('Expected process.platform to be configurable for this test');
    }
    Object.defineProperty(process, 'platform', { ...ORIGINAL_PLATFORM_DESCRIPTOR, value: 'darwin' });

    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    const startupSourceOriginal = process.env.PIGGERCODE_DAEMON_STARTUP_SOURCE;
    const homeOriginal = process.env.HOME;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    process.env.PIGGERCODE_DAEMON_STARTUP_SOURCE = 'background-service';
    process.env.HOME = '/Users/tester';

    try {
      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      const spawnSession = await waitForSpawnSessionRegistration();

      const result = await spawnSession({
        directory: '~/Documents/project',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        token: 't',
      });

      expect(result).toEqual({
        type: 'success',
        runnerAcceptance: 'newly_accepted',
        spawnNonce: expect.stringMatching(/^[0-9a-f-]{36}$/i),
        sessionIdStatus: 'pending',
      });
      expect(launchRunner).toHaveBeenCalledTimes(1);
      const firstCall = launchRunner.mock.calls[0]!;
      expect(firstCall[1].cwd).toBe('/Users/tester/Documents/project');

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      if (startupSourceOriginal === undefined) {
        delete process.env.PIGGERCODE_DAEMON_STARTUP_SOURCE;
      } else {
        process.env.PIGGERCODE_DAEMON_STARTUP_SOURCE = startupSourceOriginal;
      }
      if (homeOriginal === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = homeOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('waits for webhook proof instead of passing an existing session id shortcut for attach spawns', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';

    const waitForSessionWebhookMock = vi.mocked(waitForSessionWebhook);
    waitForSessionWebhookMock.mockImplementationOnce(completeReportedSession);

    try {
      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      const spawnSession = await waitForSpawnSessionRegistration();

      const result = await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        existingSessionId: 'sess_plain',
        token: 't',
      });

      expect(result).toEqual({
        type: 'success',
        sessionId: 'sess_plain',
        runnerAcceptance: 'newly_accepted',
        spawnNonce: expect.any(String),
      });
      expect(waitForSessionWebhookMock).toHaveBeenCalledTimes(1);
      const firstCall = waitForSessionWebhookMock.mock.calls[0]?.[0];
      expect(firstCall).not.toHaveProperty('resolveExistingSessionId');

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      waitForSessionWebhookMock.mockReset();
      waitForSessionWebhookMock.mockImplementation(completeReportedSession);
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('returns INVALID_REQUEST when the existing session cannot be fetched for resume', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    vi.mocked(fetchSessionByIdCompat).mockResolvedValueOnce(null);

    try {
      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      const spawnSession = await waitForSpawnSessionRegistration();

      const result = await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        existingSessionId: 'sess_missing',
        token: 't',
      });

      expect(result).toEqual({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        errorMessage: 'Existing session not found or access denied for resume.',
      });

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('returns UNEXPECTED when fetching the existing session fails before resume attach', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    vi.mocked(fetchSessionByIdCompat).mockRejectedValueOnce(new Error('fetch exploded'));

    try {
      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      const spawnSession = await waitForSpawnSessionRegistration();

      const result = await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        existingSessionId: 'sess_fetch_error',
        token: 't',
      });

      expect(result).toEqual({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorMessage: 'Failed to fetch existing session for resume.',
      });

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('returns not_authenticated when fetching the existing session fails with stale auth before resume attach', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    vi.mocked(fetchSessionByIdCompat).mockRejectedValueOnce(
      createHttpStatusError(401, 'Unauthorized (401)', 'not_authenticated'),
    );

    try {
      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      const spawnSession = await waitForSpawnSessionRegistration();

      const result = await spawnSession({
        directory: '/tmp',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        existingSessionId: 'sess_stale_auth',
        token: 't',
      });

      expect(result).toEqual({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorMessage: 'not_authenticated',
      });

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('marks control routes as shutting down once beforeShutdown quiesces quota producers', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    delete process.env.PIGGERCODE_DAEMON_STARTUP_SOURCE;
    delete process.env.PIGGERCODE_DAEMON_WAIT_FOR_AUTH;

    try {
      vi.resetModules();
      const persistence = await import('@/persistence');
      vi.mocked(persistence.readCredentials).mockResolvedValue({
        token: 'token_1',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
      });
      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      for (let attempt = 0; !harness.getBeforeShutdown() && attempt < 200; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      const beforeShutdown = harness.getBeforeShutdown();
      const isShuttingDown = harness.getIsShuttingDown();
      if (!beforeShutdown || !isShuttingDown) {
        throw new Error('Expected control server shutdown hooks to be registered');
      }

      expect(isShuttingDown()).toBe(false);
      await beforeShutdown();
      expect(isShuttingDown()).toBe(true);

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('defers shutdown completion until pending machine RPC requests settle', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    process.env.PIGGERCODE_DAEMON_DIAGNOSTIC_DISABLE_MACHINE_SYNC = 'false';
    process.env.PIGGERCODE_DAEMON_DIAGNOSTIC_DISABLE_AUTOMATION_WORKER = 'false';
    delete process.env.PIGGERCODE_DAEMON_STARTUP_SOURCE;
    delete process.env.PIGGERCODE_DAEMON_WAIT_FOR_AUTH;

    harness.apiMachine.setRPCHandlers.mockClear();
    harness.apiMachine.awaitPendingRpcRequests.mockClear();

    let resolvePendingRpc!: () => void;
    harness.apiMachine.awaitPendingRpcRequests.mockImplementationOnce(
      async () => await new Promise<void>((resolve) => {
        resolvePendingRpc = resolve;
      }),
    );

    try {
	      vi.resetModules();
	      const persistence = await import('@/persistence');
	      vi.mocked(persistence.readCredentials).mockResolvedValue({
	        token: 'token_1',
	        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
	      });
	      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      for (let attempt = 0; harness.apiMachine.setRPCHandlers.mock.calls.length === 0 && attempt < 200; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      const hasMachineSync = harness.apiMachine.setRPCHandlers.mock.calls.length > 0;

      for (let attempt = 0; !harness.getBeforeShutdown() && attempt < 200; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      const resolvedBeforeShutdown = harness.getBeforeShutdown();
      if (!resolvedBeforeShutdown) throw new Error('Expected beforeShutdown to be registered');

      if (!hasMachineSync) {
        await resolvedBeforeShutdown();
        expect(harness.apiMachine.awaitPendingRpcRequests).toHaveBeenCalledTimes(0);
        harness.requestShutdown('happier-cli');
        await run;
        return;
      }

      expect(harness.apiMachine.recoverDaemonTerminalSessionMutationJournals).toHaveBeenCalledTimes(1);

      let settled = false;
      const waitForBeforeShutdown = resolvedBeforeShutdown().then(() => {
        settled = true;
      });

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(harness.apiMachine.awaitPendingRpcRequests).toHaveBeenCalledTimes(1);
      expect(settled).toBe(false);

      resolvePendingRpc();
      await waitForBeforeShutdown;

      expect(settled).toBe(true);

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      const persistence = await import('@/persistence');
      vi.mocked(persistence.readCredentials).mockResolvedValue(null);
      harness.apiMachine.awaitPendingRpcRequests.mockReset();
      harness.apiMachine.awaitPendingRpcRequests.mockImplementation(async () => {});
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });

  it('flushes daemon server work again after pending machine RPC requests settle', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    process.env.PIGGERCODE_DAEMON_DIAGNOSTIC_DISABLE_MACHINE_SYNC = 'false';
    process.env.PIGGERCODE_DAEMON_DIAGNOSTIC_DISABLE_AUTOMATION_WORKER = 'false';
    delete process.env.PIGGERCODE_DAEMON_STARTUP_SOURCE;
    delete process.env.PIGGERCODE_DAEMON_WAIT_FOR_AUTH;

    harness.apiMachine.setRPCHandlers.mockClear();
    harness.apiMachine.awaitPendingRpcRequests.mockClear();

    let resolvePendingRpc!: () => void;
    harness.apiMachine.awaitPendingRpcRequests.mockImplementationOnce(
      async () => await new Promise<void>((resolve) => {
        resolvePendingRpc = resolve;
      }),
    );

    const serverWorkScheduler = {
      enqueue: vi.fn(async () => ({ status: 'written' as const })),
      flushAll: vi.fn(async () => ({ timedOut: false })),
      recordEvent: vi.fn(),
      getSnapshot: vi.fn(() => ({
        pendingKeyCount: 0,
        pendingPayloadBytes: 0,
        purposes: {},
        keys: {},
      })),
    };

    try {
      vi.resetModules();
      vi.doMock('./serverWork', async (importOriginal) => {
        const actual = await importOriginal<typeof import('./serverWork')>();
        return {
          ...actual,
          createDaemonServerWorkScheduler: vi.fn(() => serverWorkScheduler),
        };
      });
      const persistence = await import('@/persistence');
      vi.mocked(persistence.readCredentials).mockResolvedValue({
        token: 'token_1',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
      });
      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      for (let attempt = 0; harness.apiMachine.setRPCHandlers.mock.calls.length === 0 && attempt < 200; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      const hasMachineSync = harness.apiMachine.setRPCHandlers.mock.calls.length > 0;

      for (let attempt = 0; !harness.getBeforeShutdown() && attempt < 200; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      const resolvedBeforeShutdown = harness.getBeforeShutdown();
      if (!resolvedBeforeShutdown) throw new Error('Expected beforeShutdown to be registered');

      if (!hasMachineSync) {
        await resolvedBeforeShutdown();
        expect(serverWorkScheduler.flushAll).toHaveBeenCalledTimes(1);
        harness.requestShutdown('happier-cli');
        await run;
        return;
      }

      let settled = false;
      const waitForBeforeShutdown = resolvedBeforeShutdown().then(() => {
        settled = true;
      });

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(harness.apiMachine.awaitPendingRpcRequests).toHaveBeenCalledTimes(1);
      expect(serverWorkScheduler.flushAll).toHaveBeenCalledTimes(1);
      expect(settled).toBe(false);

      resolvePendingRpc();
      await waitForBeforeShutdown;

      expect(settled).toBe(true);
      expect(serverWorkScheduler.flushAll).toHaveBeenCalledTimes(2);

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      vi.doUnmock('./serverWork');
      const persistence = await import('@/persistence');
      vi.mocked(persistence.readCredentials).mockResolvedValue(null);
      harness.apiMachine.awaitPendingRpcRequests.mockReset();
      harness.apiMachine.awaitPendingRpcRequests.mockImplementation(async () => {});
      if (refreshEnvOriginal === undefined) {
        delete process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.PIGGERCODE_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      await restoreDaemonExitBoundary(exitSpy);
    }
  });
});
