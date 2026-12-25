import { realpath, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { logger } from '@/ui/logger';
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers';
import { readBugReportLogTail } from '@/diagnostics/bugReportMachineDiagnostics';
import { collectBugReportMachineDiagnosticsSnapshotForBugReport } from '@/diagnostics/bugReportMachineDiagnosticsRecipe';

import {
  SPAWN_SESSION_ERROR_CODES,
  type SpawnSessionOptions,
  type SpawnSessionResult,
} from '@/rpc/handlers/registerSessionHandlers';
import { resolveCanonicalCodexBackendMode } from '@/rpc/handlers/codexBackendMode';
import { RPC_METHODS } from '@piggercode/protocol/rpc';
import { RpcError } from '@piggercode/protocol/rpcErrors';
import {
  AcpConfigOptionOverridesV1Schema,
  AgentRuntimeDescriptorV1Schema,
  AgyAccountAssignmentV1Schema,
  BackendTargetRefSchema,
  PendingFirstInputV1Schema,
  RestartAllSessionRunnersRequestV1Schema,
  RestartSessionRunnerRequestV1Schema,
  SessionConnectedServiceAuthSwitchRpcParamsSchema,
  SessionAuditModeSchema,
  SessionForkRpcParamsSchema,
  SessionMcpSelectionV1Schema,
  SessionRunnerStatusGetRequestV1Schema,
  TerminalAccountAssignmentV1Schema,
  getActionSpec,
  type ConnectedServiceBindingsV1,
  type SessionForkRpcResult,
  type SessionHandoffStartRequest,
} from '@piggercode/protocol';
import { isPermissionMode } from '@/api/types';
import { CATALOG_AGENT_IDS } from '@/backends/types';
import type { CatalogAgentId } from '@/backends/types';
import { readCredentials } from '@/persistence';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { tryDecryptSessionMetadata } from '@/session/transport/encryption/sessionEncryptionContext';
import { resolveForkCutoffSeqInclusive } from '@/session/fork/resolveForkCutoffSeqInclusive';
import { createConnectedServiceForkLaunchContext } from '@/session/fork/connectedServiceForkLaunchContext';
import { resolveForkInheritedOverridesFromMetadata } from '@/session/fork/resolveForkInheritedOverridesFromMetadata';
import type { SessionHandoffLocalMetadataSource } from '@/session/handoff/metadata/runtimeLocalSessionHandoffMetadata';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { archiveSessionByIdBestEffort } from '@/session/services/setSessionArchivedState';
import { listExecutionRunMarkers } from '@/daemon/executionRunRegistry';
import { listProcessSnapshot } from '@/daemon/processSnapshotCache';
import {
  StopSessionResultSchema,
  type StopSessionResult,
} from '@/daemon/sessions/stopSessionContract';
import type { DaemonExecutionRunEntry, DaemonExecutionRunProcessInfo } from '@piggercode/protocol';

import type { RpcHandlerManager } from '../rpc/RpcHandlerManager';
import type { MemoryWorkerHandle } from '@/daemon/memory/memoryWorker';
import { registerMachineMemoryRpcHandlers } from './rpcHandlers.memory';
import { registerMachineTerminalRpcHandlers } from './rpcHandlers.terminal';
import { registerMachineMcpServersRpcHandlers } from './rpcHandlers.mcpServers';
import { registerMachineDirectSessionsRpcHandlers } from './rpcHandlers.directSessions';
import {
  registerMachineAgyAccountUsageRpcHandlers,
  type RegisterMachineAgyAccountUsageRpcHandlersDeps,
} from './rpcHandlers.agyAccountUsage';
import {
  registerMachineConnectedServiceQuotaRpcHandlers,
  type RegisterMachineConnectedServiceQuotaRpcHandlersDeps,
} from './rpcHandlers.connectedServiceQuotas';
import {
  registerMachineSessionHandoffRpcHandlers,
  type SessionHandoffDirectPeerTransferHandle,
} from './rpcHandlers.sessionHandoff';
import { registerMachinePromptAssetsRpcHandlers } from './rpcHandlers.promptAssets';
import {
  registerMachinePromptAssetTransferRpcHandlers,
  type MachinePromptAssetTransferRpcRegistration,
} from './rpcHandlers.promptAssetTransfers';
import { registerMachinePromptRegistriesRpcHandlers } from './rpcHandlers.promptRegistries';
import {
  registerMachinePromptRegistryTransferRpcHandlers,
  type MachinePromptRegistryTransferRpcRegistration,
} from './rpcHandlers.promptRegistryTransfers';
import { registerMachineSessionGoalRpcHandlers } from './rpcHandlers.sessionGoals';
import { registerMachineServerWorkRpcHandlers } from './rpcHandlers.serverWork';
import type { DaemonServerWorkScheduler } from '@/daemon/serverWork';
import type {
  CancelConnectedServiceRuntimeAuthRecovery,
  CancelInactiveSessionUsageLimitRecoveryCheck,
  NotifyConnectedServiceRuntimeAuthFailure,
  ResumeInactiveSessionWhenUsageLimitReady,
  RetryTemporaryThrottleNow,
  ReadTemporaryThrottleRecovery,
  CancelTemporaryThrottleRecovery,
  ScheduleInactiveSessionUsageLimitRecoveryCheck,
} from '@/session/actions/createCliActionDeps';
import { registerPetRpcHandlers } from '@/pets/rpc/registerPetRpcHandlers';
import { configuration } from '@/configuration';
import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { resolveFilesystemPolicyDefaultDirectory } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { isAcpForkEligibleForProvider } from '@/agent/acp/acpForkEligibility';
import type {
  AccountPetCreateRequestV1,
  AccountPetCreateResponseV1,
  ActionOperationSnapshotV1,
  DirectSessionTranscriptDeltaEphemeral,
  MachineTransferReceiveEnvelope,
  MachineTransferSendEnvelope,
  TransferEndpointCandidate,
} from '@piggercode/protocol';
import { inferAgentIdFromSessionMetadata, resolveVendorResumeIdFromSessionMetadata } from '@piggercode/agents';
import { getAcpForkContinuationHandler } from '@/backends/catalog';
import {
  isProviderNativeForkFailedBeforeDispatchError,
  isProviderNativeForkIndeterminateError,
} from '@/backends/forking/providerNativeForkHandler';
import { dispatchProviderNativeFork } from '@/session/fork/providerNativeForkDispatch';
import { abandonSpawnedSessionBestEffort, awaitSpawnedSessionId, normalizeDaemonSpawnSessionEnvelope, type AwaitSpawnedSessionIdResult } from '@/session/services/awaitSpawnedSessionId';
import { SOURCE_CONTEXT_UNSUPPORTED_MESSAGE } from '@/session/services/spawn/sourceContextUnsupported';
import { createPromptAssetAdapterRegistry } from '@/promptAssets/createPromptAssetAdapterRegistry';
import { createPromptRegistryAdapterRegistry } from '@/promptRegistries/createPromptRegistryAdapterRegistry';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';
import { createActionOperationRunner } from '@/daemon/actionOperations/actionOperationRunner';
import { createTrackedSessionHandoffStart } from '@/daemon/actionOperations/trackedSessionHandoffStart';
import { normalizeSpawnNonce } from '@/daemon/spawn/daemonSpawnAttemptRegistry';
import { registerActionOperationRpcHandlers } from '@/daemon/actionOperations/actionOperationRpcHandlers';
import {
  projectCoreActionOperationDomainRef,
} from '@/daemon/actionOperations/coreActionOperationProjection';
import { createSessionHandoffCoordinator } from '@/session/handoff/orchestration/sessionHandoffCoordinator';
import { bindSessionHandoffTarget } from '@/session/handoff/orchestration/sessionHandoffTargetBinding';
import { readSessionHandoffServerFeatures } from '@/session/handoff/orchestration/sessionHandoffServerFeatures';
import { buildTrackedSessionHandoffMachineCall } from '@/session/handoff/trackedSessionHandoffMachineCall';
import { callMachineRpc } from '@/session/transport/rpc/machineRpc';
import {
  normalizeSpawnSessionDirectory,
  SpawnSessionExecutionAuthorizationSchema,
} from '@/rpc/handlers/spawnSessionOptionsContract';
import {
  getDaemonSessionRunnerStatus,
  requestDaemonSessionConnectedServiceAuthSwitch,
  restartAllDaemonSessionRunners,
  requestDaemonSessionRunnerRestart,
} from '@/daemon/controlClient';

import { isAuthenticationError } from '@/api/client/httpStatusError';
import {
  registerMachineConnectedServiceLoginUseRpcHandler,
  type DescribeConnectedServiceLoginUse,
} from './rpcHandlers.connectedServiceLoginUse';

// Fork requests are idempotent per caller-supplied requestId: a transport-level
// retry (machine RPC ack timeout) joins the fork already running instead of
// committing a second provider-side fork.
//
// Only the IN-FLIGHT work is held here. A retry that arrives after the first
// attempt finished has the same attempt id, thus the same spawn nonce, for which
// the daemon answers with the session of the first attempt while that one runs.
const inFlightSessionForks = new Map<string, Promise<SessionForkRpcResult>>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveEstablishedForkLineageCutoff(params: Readonly<{
  metadata: Readonly<Record<string, unknown>>;
  parentSessionId: string;
  requestId: string;
  fallbackCutoffSeqInclusive: number;
}>): number {
  const forkV1 = params.metadata.forkV1;
  const cutoff = isRecord(forkV1) ? forkV1.parentCutoffSeqInclusive : null;
  if (
    !isRecord(forkV1)
    || forkV1.v !== 1
    || forkV1.parentSessionId !== params.parentSessionId
    || forkV1.requestId !== params.requestId
    || typeof cutoff !== 'number'
    || !Number.isInteger(cutoff)
    || cutoff < 0
  ) {
    return params.fallbackCutoffSeqInclusive;
  }

  // requestId is a durable logical-attempt identity. Retrying a latest fork
  // may observe a newer parent head, but must not alter the child lineage that
  // this same request already established.
  return cutoff;
}


function parseSessionConnectedServiceAuthSwitchRpcParams(raw: unknown): Readonly<{
  sessionId: string;
  agentId: string;
  bindings: ConnectedServiceBindingsV1;
  rematerializeServiceId?: string;
  expectedGroupGenerationByServiceId?: Readonly<Record<string, number>>;
}> | null {
  const parsed = SessionConnectedServiceAuthSwitchRpcParamsSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

type MachineStopSessionHandlerResult = StopSessionResult | boolean;

function normalizeMachineStopSessionResult(result: MachineStopSessionHandlerResult): StopSessionResult {
  if (typeof result === 'boolean') {
    // Compatibility for older in-process registrars: boolean success proves only
    // request acceptance. Current daemon registrations return the strict result.
    return result ? { status: 'requested' } : { status: 'not_found' };
  }
  return StopSessionResultSchema.parse(result);
}

export type MachineRpcHandlers = {
  spawnSession: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>;
  spawnSessionForHandoff?: (
    options: SpawnSessionOptions,
    hooks: import('@/rpc/handlers/registerSessionHandlers').SpawnSessionRunnerAcceptanceHooks,
  ) => Promise<SpawnSessionResult>;
  resolveSpawnSessionByNonce?: (spawnNonce: string) => Promise<
    import('@piggercode/protocol').SpawnSessionNonceResolution
  >;
  abandonSpawnSessionByNonce?: (spawnNonce: string) => Promise<
    | { status: 'completed'; sessionId: string }
    | { status: 'pending' | 'not_found' | 'unsupported' | 'failed' }
  >;
  stopSession: (sessionId: string) => Promise<MachineStopSessionHandlerResult>;
  isSessionActive?: (sessionId: string) => Promise<boolean>;
  loadLocalSessionMetadata?: (sessionId: string) => Promise<SessionHandoffLocalMetadataSource | null>;
  resolveExistingStateEnvironment?: NonNullable<Parameters<typeof registerMachineSessionHandoffRpcHandlers>[0]['resolveExistingStateEnvironment']>;
  requestShutdown: () => void;
  memory?: MemoryWorkerHandle;
  daemonServerWorkScheduler?: Pick<DaemonServerWorkScheduler, 'getSnapshot'>;
  machineTransferChannel?: Readonly<{
    onEnvelope: (listener: (payload: MachineTransferReceiveEnvelope) => void) => () => void;
    sendEnvelope: (payload: MachineTransferSendEnvelope) => void;
  }>;
  directPeerTransfer?: SessionHandoffDirectPeerTransferHandle;
};

export type MachineRpcHandlerDeps = Readonly<{
  /** The token of the daemon's own authenticated connection; the session trash binds its authority to this account, not to whatever is on disk now. */
  connectedAccountToken?: string;
  /** Whether deleting a connected login now could lose its latest token (answered by the managing machine). */
  describeConnectedServiceLoginUse?: DescribeConnectedServiceLoginUse;
  promptAssetsHomedir?: () => string;
  promptAssetsHappierHomeDir?: () => string;
  machineRpcWorkingDirectory?: string;
  filesystemAccessPolicy?: FilesystemAccessPolicy;
  emitDirectSessionTranscriptUpdate?: (payload: DirectSessionTranscriptDeltaEphemeral) => void;
  emitActionOperationRevision?: (snapshot: ActionOperationSnapshotV1) => void;
  createAccountPet?: (request: AccountPetCreateRequestV1) => Promise<AccountPetCreateResponseV1>;
  resumeInactiveSessionWhenUsageLimitReady?: ResumeInactiveSessionWhenUsageLimitReady;
  refreshConnectedServiceQuota?: RegisterMachineConnectedServiceQuotaRpcHandlersDeps['refreshConnectedServiceQuota'];
  readAgyAccountUsage?: RegisterMachineAgyAccountUsageRpcHandlersDeps['readAgyAccountUsage'];
  refreshAgyAccountUsage?: RegisterMachineAgyAccountUsageRpcHandlersDeps['refreshAgyAccountUsage'];
  setAgyAccountPriority?: RegisterMachineAgyAccountUsageRpcHandlersDeps['setAgyAccountPriority'];
  isMachineEndToEndEncrypted?: RegisterMachineAgyAccountUsageRpcHandlersDeps['isMachineEndToEndEncrypted'];
  agyAccountLogins?: RegisterMachineAgyAccountUsageRpcHandlersDeps['agyAccountLogins'];
  canAddAgyLogins?: RegisterMachineAgyAccountUsageRpcHandlersDeps['canAddAgyLogins'];
  checkRuntimeAuthUsageLimitRecovery?: (input: Readonly<{ sessionId: string; attemptId: string; resumePromptMode?: 'standard' | 'off' | 'custom' }>) => Promise<unknown>;
  scheduleInactiveSessionUsageLimitRecoveryCheck?: ScheduleInactiveSessionUsageLimitRecoveryCheck;
  cancelInactiveSessionUsageLimitRecoveryCheck?: CancelInactiveSessionUsageLimitRecoveryCheck;
  cancelConnectedServiceRuntimeAuthRecovery?: CancelConnectedServiceRuntimeAuthRecovery;
  notifyConnectedServiceRuntimeAuthFailure?: NotifyConnectedServiceRuntimeAuthFailure;
  retryTemporaryThrottleNow?: RetryTemporaryThrottleNow;
  readTemporaryThrottleRecovery?: ReadTemporaryThrottleRecovery;
  cancelTemporaryThrottleRecovery?: CancelTemporaryThrottleRecovery;
  getActionOperationScope?: () => Promise<Readonly<{ accountId: string; machineId: string }>>;
}>;

export type MachineRpcLifecycleRegistration = Readonly<{
  promptAssetTransfers: MachinePromptAssetTransferRpcRegistration;
  promptRegistryTransfers: MachinePromptRegistryTransferRpcRegistration;
  dispose: () => Promise<void>;
}>;

async function fetchForkChildSessionOrThrow(params: Readonly<{
  token: string;
  sessionId: string;
  attempts?: number;
  delayMs?: number;
  signal?: AbortSignal;
}>): Promise<NonNullable<Awaited<ReturnType<typeof fetchSessionByIdCompat>>>> {
  const attempts = typeof params.attempts === 'number' && params.attempts >= 1 ? Math.floor(params.attempts) : 6;
  const delayMs = typeof params.delayMs === 'number' && params.delayMs >= 0 ? Math.floor(params.delayMs) : 250;
  let lastError: unknown = null;

  for (let index = 0; index < attempts; index += 1) {
    throwIfTrackedActionAborted(params.signal);
    try {
      const raw = await fetchSessionByIdCompat({ token: params.token, sessionId: params.sessionId });
      throwIfTrackedActionAborted(params.signal);
      if (raw) return raw;
      lastError = new Error('Session fetch returned empty response');
    } catch (error) {
      if (isAuthenticationError(error)) throw error;
      lastError = error;
    }
    if (index < attempts - 1 && delayMs > 0) {
      await waitForTrackedActionDelay(delayMs, params.signal);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`Failed to load forked child session ${params.sessionId}`);
}

function throwIfTrackedActionAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error('Action operation cancelled');
  error.name = 'AbortError';
  throw error;
}

function isTrackedActionAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

async function waitForTrackedActionDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
    return;
  }
  throwIfTrackedActionAborted(signal);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      const error = new Error('Action operation cancelled');
      error.name = 'AbortError';
      reject(error);
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function cleanupForkChildBestEffort(stopSession: (sessionId: string) => Promise<boolean>, sessionId: string): Promise<void> {
  try {
    await stopSession(sessionId);
  } catch {
    // Best-effort only: the important part is surfacing the original fork failure.
  }
}

async function archiveSessionBestEffort(token: string, sessionId: string): Promise<void> {
  await archiveSessionByIdBestEffort({ token, sessionId });
}

async function toCanonicalPath(path: string): Promise<string | null> {
  const normalized = String(path ?? '').trim();
  if (!normalized) return null;
  try {
    return await realpath(normalized);
  } catch {
    return null;
  }
}

function isKnownAgentId(value: string): value is CatalogAgentId {
  return (CATALOG_AGENT_IDS as readonly string[]).includes(value);
}

function isPathInside(targetPath: string, allowedDir: string): boolean {
  const rel = relative(allowedDir, targetPath);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

export function registerMachineRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerManager;
  handlers: MachineRpcHandlers;
  deps?: MachineRpcHandlerDeps;
}>): MachineRpcLifecycleRegistration {
  const { rpcHandlerManager, handlers } = params;
  const { spawnSession, stopSession, requestShutdown, resolveSpawnSessionByNonce, abandonSpawnSessionByNonce } = handlers;
  const stopSessionConfirmed = async (sessionId: string): Promise<boolean> => (
    normalizeMachineStopSessionResult(await stopSession(sessionId)).status === 'stopped'
  );
  const memoryWorker = handlers.memory ?? null;
  const accessPolicy = params.deps?.filesystemAccessPolicy;
  const machineRpcWorkingDirectory = params.deps?.machineRpcWorkingDirectory;
  const effectiveMachineRpcWorkingDirectory =
    machineRpcWorkingDirectory && accessPolicy
      ? resolveFilesystemPolicyDefaultDirectory({
        defaultDirectory: machineRpcWorkingDirectory,
        accessPolicy,
      })
      : machineRpcWorkingDirectory;
  let actionOperationRuntime: Readonly<{
    runner: ReturnType<typeof createActionOperationRunner>;
    getScope: NonNullable<MachineRpcHandlerDeps['getActionOperationScope']>;
  }> | null = null;

  if (params.deps?.getActionOperationScope) {
    const actionOperationStore = createActionOperationStore({
      onRevision: params.deps.emitActionOperationRevision,
    });
    const actionOperationRunner = createActionOperationRunner({ store: actionOperationStore });
    registerActionOperationRpcHandlers({
      rpcHandlerManager,
      store: actionOperationStore,
      runner: actionOperationRunner,
      getScope: params.deps.getActionOperationScope,
    });
    actionOperationRuntime = {
      runner: actionOperationRunner,
      getScope: params.deps.getActionOperationScope,
    };
  }

  rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_SWITCH, async (raw: unknown) => {
    const parsed = parseSessionConnectedServiceAuthSwitchRpcParams(raw);
    if (!parsed) {
      return { ok: false, errorCode: 'unsupported_service' };
    }
    return await requestDaemonSessionConnectedServiceAuthSwitch(parsed);
  });

  rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART, async (raw: unknown) => {
    const parsed = RestartSessionRunnerRequestV1Schema.safeParse(raw);
    if (!parsed.success) {
      throw new Error('Invalid daemon session runner restart request');
    }
    return await requestDaemonSessionRunnerRestart(parsed.data);
  });

  rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART_ALL, async (raw: unknown) => {
    const parsed = RestartAllSessionRunnersRequestV1Schema.safeParse(raw);
    if (!parsed.success) {
      throw new Error('Invalid daemon session runner restart-all request');
    }
    return await restartAllDaemonSessionRunners(parsed.data);
  });

  rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_RUNNER_STATUS_GET, async (raw: unknown) => {
    const parsed = SessionRunnerStatusGetRequestV1Schema.safeParse(raw);
    if (!parsed.success) {
      throw new Error('Invalid daemon session runner status request');
    }
    return await getDaemonSessionRunnerStatus(parsed.data);
  });

  // Both public spawn RPCs delegate to this single nonce/custody owner. Their
  // response projections intentionally differ below for released-client compatibility.
  type PreparedSpawnRequest = Readonly<{
    options: SpawnSessionOptions;
    pendingFirstInputRequested: boolean;
  }>;
  type SpawnExecutionAdapter = (
    request: PreparedSpawnRequest,
    execute: () => Promise<SpawnSessionResult>,
  ) => Promise<SpawnSessionResult | AwaitSpawnedSessionIdResult>;
  const handleSpawnHappySession = async (params: any, adaptExecution?: SpawnExecutionAdapter): Promise<SpawnSessionResult | AwaitSpawnedSessionIdResult> => {
    const {
      directory,
      spawnNonce,
      pendingFirstInput,
      sessionId,
      machineId,
      approvedNewDirectoryCreation,
      backendTarget,
      environmentVariables,
      profileId,
      terminal,
      resume,
      connectedServices,
      connectedServicesUpdatedAt,
      terminalAccountAssignmentV1,
      agyAccountAssignmentV1,
      transcriptStorage,
      attachMetadataIdentityPolicy,
      permissionMode,
      permissionModeUpdatedAt,
      agentModeId,
      agentModeUpdatedAt,
      modelId,
      modelUpdatedAt,
      accountSettingsVersionHint,
      initialTranscriptAfterSeq,
      executionAuthorization,
      sessionConfigOptionOverrides,
      auditDiscussionMode,
      windowsRemoteSessionLaunchMode,
      windowsRemoteSessionConsole,
      experimentalCodexAcp,
      codexBackendMode,
      agentRuntimeDescriptorV1,
      mcpSelection,
      sourceContext,
      requestOrigin,
    } = params || {};

    if (sourceContext !== undefined && sourceContext !== null) {
      return {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        errorMessage: SOURCE_CONTEXT_UNSUPPORTED_MESSAGE,
      };
    }

    const normalizedModelId = typeof modelId === 'string' && modelId.trim().length > 0 ? modelId : undefined;
    const normalizedPermissionMode =
      typeof permissionMode === 'string' && isPermissionMode(permissionMode) ? permissionMode : undefined;
    const normalizedPermissionModeUpdatedAt =
      normalizedPermissionMode && typeof permissionModeUpdatedAt === 'number' ? permissionModeUpdatedAt : undefined;
    const normalizedAgentModeId =
      typeof agentModeId === 'string' && agentModeId.trim().length > 0 ? agentModeId : undefined;
    const normalizedAgentModeUpdatedAt =
      normalizedAgentModeId && typeof agentModeUpdatedAt === 'number' ? agentModeUpdatedAt : undefined;
    const normalizedAccountSettingsVersionHint =
      typeof accountSettingsVersionHint === 'number'
      && Number.isInteger(accountSettingsVersionHint)
      && accountSettingsVersionHint >= 0
        ? accountSettingsVersionHint
        : undefined;
    const normalizedInitialTranscriptAfterSeq =
      typeof initialTranscriptAfterSeq === 'number'
      && Number.isInteger(initialTranscriptAfterSeq)
      && initialTranscriptAfterSeq >= 0
        ? initialTranscriptAfterSeq
        : undefined;
    const normalizedExecutionAuthorization = (() => {
      if (executionAuthorization === undefined) return undefined;
      const parsed = SpawnSessionExecutionAuthorizationSchema.safeParse(executionAuthorization);
      return parsed.success ? parsed.data : undefined;
    })();
    // The account the person chose for the session (fixed, or automatic); without it the session would treat a
    // fixed account as automatic and could move off it.
    const normalizedTerminalAccountAssignment = (() => {
      if (terminalAccountAssignmentV1 === undefined || terminalAccountAssignmentV1 === null) return undefined;
      const parsed = TerminalAccountAssignmentV1Schema.safeParse(terminalAccountAssignmentV1);
      return parsed.success ? parsed.data : undefined;
    })();
    const normalizedAgyAccountAssignment = (() => {
      if (agyAccountAssignmentV1 === undefined || agyAccountAssignmentV1 === null) return undefined;
      const parsed = AgyAccountAssignmentV1Schema.safeParse(agyAccountAssignmentV1);
      return parsed.success ? parsed.data : undefined;
    })();
    const normalizedEnvironmentVariables = environmentVariables && typeof environmentVariables === 'object'
      ? environmentVariables as Record<string, string>
      : undefined;
    const normalizedResume = typeof resume === 'string' ? resume : undefined;
    const normalizedPendingFirstInput = (() => {
      const parsed = PendingFirstInputV1Schema.safeParse(pendingFirstInput);
      return parsed.success ? parsed.data : undefined;
    })();
    const normalizedSpawnNonce = typeof spawnNonce === 'string' && normalizeSpawnNonce(spawnNonce) ? spawnNonce : undefined;
    const normalizedTranscriptStorage =
      transcriptStorage === 'persisted' || transcriptStorage === 'direct' ? transcriptStorage : undefined;
    const normalizedAttachMetadataIdentityPolicy =
      attachMetadataIdentityPolicy === 'preserve_current_identity'
      || attachMetadataIdentityPolicy === 'replace_with_runtime_identity'
        ? attachMetadataIdentityPolicy
        : undefined;
    const normalizedBackendTarget = (() => {
      const parsed = BackendTargetRefSchema.safeParse(backendTarget);
      if (!parsed.success) return undefined;
      const agentId = parsed.data.agentId.trim();
      if (!isKnownAgentId(agentId)) {
        return null;
      }
      return {
        kind: 'builtInAgent' as const,
        agentId,
      };
    })();
    if (normalizedBackendTarget === null) {
      return {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        errorMessage: 'Unknown backend target',
      };
    }
    const normalizedMcpSelection = (() => {
      if (mcpSelection === undefined) return undefined;
      const parsed = SessionMcpSelectionV1Schema.safeParse(mcpSelection);
      return parsed.success ? parsed.data : undefined;
    })();
    const normalizedSessionConfigOptionOverrides = (() => {
      if (sessionConfigOptionOverrides === undefined) return undefined;
      const parsed = AcpConfigOptionOverridesV1Schema.safeParse(sessionConfigOptionOverrides);
      return parsed.success ? parsed.data : undefined;
    })();
    const normalizedAgentRuntimeDescriptorV1 = (() => {
      if (agentRuntimeDescriptorV1 === undefined) return undefined;
      const parsed = AgentRuntimeDescriptorV1Schema.safeParse(agentRuntimeDescriptorV1);
      return parsed.success ? parsed.data : undefined;
    })();
    const normalizedCodexBackendMode = resolveCanonicalCodexBackendMode({
      codexBackendMode,
      experimentalCodexAcp,
      agentRuntimeDescriptorV1: normalizedAgentRuntimeDescriptorV1,
    });
    const envKeys = normalizedEnvironmentVariables ? Object.keys(normalizedEnvironmentVariables) : [];
    const maxEnvKeysToLog = 20;
    const envKeySample = envKeys.slice(0, maxEnvKeysToLog);
    const resolvedDirectory = typeof directory === 'string' ? normalizeSpawnSessionDirectory(directory, process.env) : directory;

    // Attribution telemetry (WAVE-E-F01): a live incident showed spawn/resume daemon activity fire
    // on merely OPENING an inactive session route, with no obvious caller. Emit ONE info line per
    // spawn/resume request carrying the caller-source fields already on the RPC (requestType, ids,
    // spawnNonce, terminal, backendTarget) plus an OPTIONAL `requestOrigin` string a UI/MCP caller
    // may thread. Source metadata only — never secrets/env values.
    const normalizedRequestOrigin =
      typeof requestOrigin === 'string' && requestOrigin.trim().length > 0 ? requestOrigin.trim() : undefined;
    logger.info('[API MACHINE] spawn/resume request received', {
      requestType: params?.type === 'resume-session' ? 'resume-session' : 'spawn',
      sessionId,
      machineId,
      spawnNonce: normalizedSpawnNonce,
      terminal,
      backendTarget: normalizedBackendTarget,
      hasResume: normalizedResume !== undefined,
      requestOrigin: normalizedRequestOrigin,
    });

    logger.debug('[API MACHINE] Spawning session', {
      directory: resolvedDirectory,
      sessionId,
      machineId,
      backendTarget: normalizedBackendTarget,
      approvedNewDirectoryCreation,
      profileId,
      terminal,
      permissionMode: normalizedPermissionMode,
      permissionModeUpdatedAt: normalizedPermissionModeUpdatedAt,
      accountSettingsVersionHint: normalizedAccountSettingsVersionHint,
      agentModeId: normalizedAgentModeId,
      agentModeUpdatedAt: normalizedAgentModeUpdatedAt,
      modelId: normalizedModelId,
      modelUpdatedAt: typeof modelUpdatedAt === 'number' ? modelUpdatedAt : undefined,
      sessionConfigOptionOverrides: normalizedSessionConfigOptionOverrides,
      environmentVariableCount: envKeys.length,
      environmentVariableKeySample: envKeySample,
      environmentVariableKeysTruncated: envKeys.length > maxEnvKeysToLog,
      hasMcpSelection: normalizedMcpSelection !== undefined,
      mcpSelectionForceIncludeCount: normalizedMcpSelection?.forceIncludeServerIds.length ?? 0,
      mcpSelectionForceExcludeCount: normalizedMcpSelection?.forceExcludeServerIds.length ?? 0,
      hasResume: normalizedResume !== undefined,
      hasInitialTranscriptAfterSeq: normalizedInitialTranscriptAfterSeq !== undefined,
      codexBackendMode: normalizedCodexBackendMode,
    });

    const buildBaseSpawnOptions = (spawnDirectory: string): SpawnSessionOptions => ({
      directory: spawnDirectory,
      spawnNonce: normalizedSpawnNonce,
      pendingFirstInput: normalizedPendingFirstInput,
      machineId,
      backendTarget: normalizedBackendTarget,
      environmentVariables: normalizedEnvironmentVariables,
      profileId,
      terminal,
      resume: normalizedResume,
      connectedServices,
      connectedServicesUpdatedAt,
      ...(normalizedTerminalAccountAssignment ? { terminalAccountAssignmentV1: normalizedTerminalAccountAssignment } : {}),
      ...(normalizedAgyAccountAssignment ? { agyAccountAssignmentV1: normalizedAgyAccountAssignment } : {}),
      transcriptStorage: normalizedTranscriptStorage,
      attachMetadataIdentityPolicy: normalizedAttachMetadataIdentityPolicy,
      permissionMode: normalizedPermissionMode,
      permissionModeUpdatedAt: normalizedPermissionModeUpdatedAt,
      accountSettingsVersionHint: normalizedAccountSettingsVersionHint,
      initialTranscriptAfterSeq: normalizedInitialTranscriptAfterSeq,
      executionAuthorization: normalizedExecutionAuthorization,
      agentModeId: normalizedAgentModeId,
      agentModeUpdatedAt: normalizedAgentModeUpdatedAt,
      modelId: normalizedModelId,
      modelUpdatedAt: typeof modelUpdatedAt === 'number' ? modelUpdatedAt : undefined,
      sessionConfigOptionOverrides: normalizedSessionConfigOptionOverrides,
      ...(SessionAuditModeSchema.safeParse(auditDiscussionMode).success
        ? { auditDiscussionMode }
        : {}),
      windowsRemoteSessionLaunchMode,
      windowsRemoteSessionConsole,
      mcpSelection: normalizedMcpSelection,
      ...(normalizedAgentRuntimeDescriptorV1 ? { agentRuntimeDescriptorV1: normalizedAgentRuntimeDescriptorV1 } : {}),
      ...(normalizedCodexBackendMode ? { codexBackendMode: normalizedCodexBackendMode } : {}),
    });

    // Admission receives exactly the options produced by this canonical
    // normalizer. Private request identity is never part of a public snapshot.
    const executePrepared = (options: SpawnSessionOptions, execute: () => Promise<SpawnSessionResult>) => (
      adaptExecution
        ? adaptExecution({
          options,
          pendingFirstInputRequested: params?.type !== 'resume-session' && pendingFirstInput !== undefined,
        }, execute)
        : execute()
    );

    // Handle resume-session type for inactive session resumption
    if (params?.type === 'resume-session') {
      const { sessionId: existingSessionId } = params;
      logger.debug(`[API MACHINE] Resuming inactive session ${existingSessionId}`);

      if (!resolvedDirectory) {
        return {
          type: 'error',
          errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
          errorMessage: 'Directory is required',
        };
      }
      if (!existingSessionId) {
        return {
          type: 'error',
          errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
          errorMessage: 'Session ID is required for resume',
        };
      }

      const options: SpawnSessionOptions = {
        ...buildBaseSpawnOptions(resolvedDirectory),
        existingSessionId,
        approvedNewDirectoryCreation: true,
      };
      // Resume reuses the existing session id, but its caller still needs the
      // accepted identity before releasing pending custody.
      return await executePrepared(options, () => spawnSession(options));
    }

    if (!resolvedDirectory) {
      return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST, errorMessage: 'Directory is required' };
    }

    const options: SpawnSessionOptions = {
      ...buildBaseSpawnOptions(resolvedDirectory),
      sessionId,
      approvedNewDirectoryCreation,
    };
    return await executePrepared(options, async () => {
      const rawResult = await spawnSession(options);
      const result = normalizeDaemonSpawnSessionEnvelope(rawResult) ?? rawResult;

      switch (result.type) {
        case 'success':
          if (result.sessionId) {
            logger.debug(`[API MACHINE] Spawned session ${result.sessionId}`);
          } else {
            logger.debug('[API MACHINE] Spawn accepted; session identity pending', {
              spawnNonce: result.spawnNonce,
            });
          }
          return {
            ...result,
            ...(pendingFirstInput !== undefined
              ? {
                  pendingFirstInputAccepted:
                    normalizedPendingFirstInput !== undefined
                    && result.runnerAcceptance !== 'preexisting_or_adopted',
                }
              : {}),
          };

        case 'requestToApproveDirectoryCreation':
          logger.debug(`[API MACHINE] Requesting directory creation approval for: ${result.directory}`);
          return { type: 'requestToApproveDirectoryCreation', directory: result.directory };

        case 'error':
          return result;
      }
    });
  };

  const handleTrackedSpawnHappySession = async (raw: unknown) => handleSpawnHappySession(raw, async (prepared, execute) => {
    const requestId = normalizeSpawnNonce(prepared.options.spawnNonce);
    if (!actionOperationRuntime || !requestId) return await execute();
    const scope = await actionOperationRuntime.getScope();
    const started = actionOperationRuntime.runner.startHistorical<SpawnSessionResult | AwaitSpawnedSessionIdResult>({
      request: {
        actionId: 'session.spawn_new',
        // Native admission treats nonce padding as one identity. Keep that
        // equivalence private while forwarding the original accepted bytes.
        input: { ...prepared, options: { ...prepared.options, spawnNonce: requestId } },
        requestId, scope: {},
      },
      scope,
      title: getActionSpec('session.spawn_new').title,
      cancellation: abandonSpawnSessionByNonce ? 'supported' : 'unsupported',
      domainRef: { kind: 'spawnAttempt', id: requestId },
      execute: async ({ signal, acknowledge, update }) => {
        update({ progress: { kind: 'phase', phase: 'creating', label: 'Creating session' } });
        const initial = await execute();
        acknowledge(initial);
        if (initial.type !== 'success' || initial.sessionId) return initial;
        try {
          const settled = await awaitSpawnedSessionId({ result: initial, resolveSpawnSessionByNonce, signal });
          if (settled.type === 'success') {
            update({ progress: { kind: 'phase', phase: 'custody_confirmed', label: 'Session custody confirmed' } });
          }
          return settled;
        } catch (error) {
          if (!signal.aborted || !isTrackedActionAbort(error) || !abandonSpawnSessionByNonce) throw error;
          const cancellation = await abandonSpawnSessionByNonce(requestId);
          if (cancellation.status === 'completed') throw error;
          throw new Error('Spawn cancellation was not acknowledged');
        }
      },
      projectResult: (result) => {
        if (result.type === 'success' && result.sessionId) return { ok: true, result };
        if (result.type === 'error') return { ok: false, errorCode: result.errorCode, error: result.errorMessage };
        return { ok: false, errorCode: 'spawn_custody_unresolved', error: 'Spawn custody did not resolve to a session' };
      },
    });
    if (started.kind === 'conflict') {
      return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST, errorMessage: 'Conflicting spawn request for this nonce' };
    }
    return await started.receipt;
  });

  rpcHandlerManager.registerHandler(
    RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE,
    handleTrackedSpawnHappySession,
  );
  rpcHandlerManager.registerHandler(RPC_METHODS.SPAWN_HAPPY_SESSION, async (params: any) => {
    const result = await handleTrackedSpawnHappySession(params);
    if (result.type !== 'success' || result.sessionId) {
      return result;
    }
    const settled = await awaitSpawnedSessionId({
      result,
      resolveSpawnSessionByNonce,
    });
    if (settled.type === 'success') {
      logger.debug(`[API MACHINE] Spawned session ${settled.sessionId}`);
      return { type: 'success' as const, sessionId: settled.sessionId };
    }
    return settled;
  });

  rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE, async (params: unknown) => {
    const spawnNonce = normalizeSpawnNonce(params && typeof params === 'object' ? (params as { spawnNonce?: unknown }).spawnNonce : undefined);
    if (!spawnNonce) {
      return { status: 'not_found' as const };
    }
    if (!handlers.resolveSpawnSessionByNonce) {
      return { status: 'unsupported' as const };
    }
    try {
      return await handlers.resolveSpawnSessionByNonce(spawnNonce);
    } catch {
      return { status: 'unsupported' as const };
    }
  });

  registerMachineConnectedServiceLoginUseRpcHandler({
    rpcHandlerManager,
    ...(params.deps?.describeConnectedServiceLoginUse ? { describeLoginUse: params.deps.describeConnectedServiceLoginUse } : {}),
  });

  rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SPAWN_SESSION_ABANDON, async (params: unknown) => {
    const spawnNonce = normalizeSpawnNonce(params && typeof params === 'object' ? (params as { spawnNonce?: unknown }).spawnNonce : undefined);
    if (!spawnNonce) return { status: 'not_found' as const };
    if (!handlers.abandonSpawnSessionByNonce) return { status: 'unsupported' as const };
    try {
      return await handlers.abandonSpawnSessionByNonce(spawnNonce);
    } catch {
      return { status: 'failed' as const };
    }
  });

  if (memoryWorker) {
    registerMachineMemoryRpcHandlers({
      rpcHandlerManager,
      memoryWorker,
    });
  }
  if (handlers.daemonServerWorkScheduler) {
    registerMachineServerWorkRpcHandlers({
      rpcHandlerManager,
      daemonServerWorkScheduler: handlers.daemonServerWorkScheduler,
    });
  }

  registerMachineTerminalRpcHandlers({
    rpcHandlerManager,
    deps: {
      ...(effectiveMachineRpcWorkingDirectory ? { workingDirectory: effectiveMachineRpcWorkingDirectory } : {}),
      ...(accessPolicy ? { accessPolicy } : {}),
    },
  });
  registerMachineMcpServersRpcHandlers({ rpcHandlerManager });
  const promptAssetAdapterRegistry = createPromptAssetAdapterRegistry({
    homedir: params.deps?.promptAssetsHomedir,
    happierHomeDir: params.deps?.promptAssetsHappierHomeDir,
  });
  const promptRegistryAdapterRegistry = createPromptRegistryAdapterRegistry();
  registerMachinePromptAssetsRpcHandlers({
    rpcHandlerManager,
    adapterRegistry: promptAssetAdapterRegistry,
  });
  const promptAssetTransfers = registerMachinePromptAssetTransferRpcHandlers({
    rpcHandlerManager,
    adapterRegistry: promptAssetAdapterRegistry,
  });
  registerMachinePromptRegistriesRpcHandlers({
    rpcHandlerManager,
    registry: promptRegistryAdapterRegistry,
    assetRegistry: promptAssetAdapterRegistry,
    deps: {
      homedir: params.deps?.promptAssetsHomedir,
      happierHomeDir: params.deps?.promptAssetsHappierHomeDir,
    },
  });
  const promptRegistryTransfers = registerMachinePromptRegistryTransferRpcHandlers({
    rpcHandlerManager,
    registry: promptRegistryAdapterRegistry,
  });
  registerMachineDirectSessionsRpcHandlers({
    rpcHandlerManager,
    spawnSession,
    stopSession: stopSessionConfirmed,
    ...(params.deps?.connectedAccountToken ? { connectedAccountToken: params.deps.connectedAccountToken } : {}),
    emitDirectSessionTranscriptUpdate: params.deps?.emitDirectSessionTranscriptUpdate,
    ...(actionOperationRuntime ? { actionOperations: actionOperationRuntime } : {}),
  });
  registerMachineConnectedServiceQuotaRpcHandlers({
    rpcHandlerManager,
    deps: {
      ...(params.deps?.refreshConnectedServiceQuota
        ? { refreshConnectedServiceQuota: params.deps.refreshConnectedServiceQuota }
        : {}),
    },
  });
  registerMachineAgyAccountUsageRpcHandlers({
    rpcHandlerManager,
    deps: params.deps ?? {},
  });
  registerMachineSessionGoalRpcHandlers({
    rpcHandlerManager,
    deps: {
      checkRuntimeAuthUsageLimitRecovery: params.deps?.checkRuntimeAuthUsageLimitRecovery,
      ...(params.deps?.resumeInactiveSessionWhenUsageLimitReady
        ? { resumeInactiveSessionWhenUsageLimitReady: params.deps.resumeInactiveSessionWhenUsageLimitReady }
        : {}),
      ...(params.deps?.scheduleInactiveSessionUsageLimitRecoveryCheck
        ? { scheduleInactiveSessionUsageLimitRecoveryCheck: params.deps.scheduleInactiveSessionUsageLimitRecoveryCheck }
        : {}),
      ...(params.deps?.cancelInactiveSessionUsageLimitRecoveryCheck
        ? { cancelInactiveSessionUsageLimitRecoveryCheck: params.deps.cancelInactiveSessionUsageLimitRecoveryCheck }
        : {}),
      ...(params.deps?.cancelConnectedServiceRuntimeAuthRecovery
        ? { cancelConnectedServiceRuntimeAuthRecovery: params.deps.cancelConnectedServiceRuntimeAuthRecovery }
        : {}),
      ...(params.deps?.notifyConnectedServiceRuntimeAuthFailure
        ? { notifyConnectedServiceRuntimeAuthFailure: params.deps.notifyConnectedServiceRuntimeAuthFailure }
        : {}),
      ...(params.deps?.retryTemporaryThrottleNow
        ? { retryTemporaryThrottleNow: params.deps.retryTemporaryThrottleNow }
        : {}),
      readTemporaryThrottleRecovery: params.deps?.readTemporaryThrottleRecovery,
      cancelTemporaryThrottleRecovery: params.deps?.cancelTemporaryThrottleRecovery,
    },
  });
  registerPetRpcHandlers({
    rpcHandlerManager,
    createAccountPet: params.deps?.createAccountPet,
  });
  registerMachineSessionHandoffRpcHandlers({
    rpcHandlerManager,
    probeHandoffCapability: async (machineId) => {
      const scope = await actionOperationRuntime?.getScope();
      if (scope?.machineId === machineId) {
        return await rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V2_GET, {});
      }
      const credentials = await readCredentials();
      if (!credentials) throw new RpcError('Authentication is required', 'not_authenticated');
      return await callMachineRpc(buildTrackedSessionHandoffMachineCall({
        credentials, machineId, method: RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V2_GET, request: {},
      }));
    },
    ...(actionOperationRuntime ? {
      wrapStartHandler: (startUntracked) => createTrackedSessionHandoffStart({
        runner: actionOperationRuntime.runner,
        getScope: actionOperationRuntime.getScope,
        startUntracked: async (request, options) => await startUntracked(request, options),
        coordinate: async (request, context, startSource) => {
          const scope = await actionOperationRuntime.getScope();
          if (request.sourceMachineId !== scope.machineId) {
            return {
              ok: false,
              errorCode: 'machine_mismatch',
              error: 'Session handoff source does not match this daemon',
            };
          }
          const credentials = await readCredentials().catch(() => null);
          if (!credentials) {
            return { ok: false, errorCode: 'not_authenticated', error: 'Authentication is required' };
          }
          const rawSession = await fetchSessionByIdCompat({
            token: credentials.token,
            sessionId: request.sessionId,
          }).catch(() => null);
          const sourceMetadata = rawSession
            ? tryDecryptSessionMetadata({ credentials, rawSession }) as Record<string, unknown> | null
            : null;
          const connectedServices = sourceMetadata
            && Object.prototype.hasOwnProperty.call(sourceMetadata, 'connectedServices')
            ? sourceMetadata.connectedServices
            : undefined;
          const targetRpc = async (method: string, payload: unknown): Promise<unknown> => await callMachineRpc(buildTrackedSessionHandoffMachineCall({
            credentials,
            machineId: request.targetMachineId,
            method,
            request: payload,
          }));
          const coordinator = createSessionHandoffCoordinator({
            assertExistingStateSupported: async () => {
              const { resolveExistingSessionHandoffEligibilityThroughCatalog } = await import('@/backends/catalog');
              const eligibility = resolveExistingSessionHandoffEligibilityThroughCatalog(sourceMetadata);
              if (!eligibility.eligible) {
                throw Object.assign(new Error(`Existing-state handoff is unsupported: ${eligibility.reasonCode}`), { errorCode: 'existing_state_unsupported' });
              }
            },
            readServerFeatures: async (signal) => await readSessionHandoffServerFeatures({
              token: credentials.token,
              ...(signal ? { signal } : {}),
            }),
            directPeerAvailable: Boolean(handlers.directPeerTransfer),
            preferredTransportStrategies: request.preferredTransportStrategies,
            transportStrategy: request.negotiatedTransportStrategy,
            probeTargetCapability: async () => await targetRpc(RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V2_GET, {}),
            probeSourceCapability: async () => await rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V2_GET, {}),
            startSource,
            prepareTarget: async (payload) => await targetRpc(RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V2, payload),
            getTargetPrepareResult: async (payload) => await targetRpc(
              RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESULT_GET_V2,
              payload,
            ),
            getTargetStatus: async (payload) => await targetRpc(RPC_METHODS.DAEMON_SESSION_HANDOFF_STATUS_GET, payload),
            resumeTarget: async (payload) => await targetRpc(RPC_METHODS.DAEMON_SESSION_HANDOFF_TARGET_RESUME_V2, payload),
            confirmTarget: async (payload) => await targetRpc(RPC_METHODS.DAEMON_SESSION_HANDOFF_TARGET_CONFIRM_V2, payload),
            bindTarget: async (input) => await bindSessionHandoffTarget({ credentials, ...input }),
            commitTarget: async (payload) => await targetRpc(RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT_V2, payload),
            cleanupSource: async (payload) => await rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT, payload),
            abortTarget: async (payload) => await targetRpc(RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V2, payload),
            abortSource: async (payload) => await rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT, payload),
            wait: async (signal) => await waitForTrackedActionDelay(250, signal),
          });
          const admitted = await coordinator.admit({
            sessionId: request.sessionId,
            sourceMachineId: request.sourceMachineId,
            targetMachineId: request.targetMachineId,
            ...(request.targetPath ? { targetPath: request.targetPath } : {}),
            sessionStorageMode: request.sessionStorageMode,
            ...(request.stateTransfer ? { stateTransfer: request.stateTransfer } : {}),
            ...(request.targetSessionStorageMode ? { targetSessionStorageMode: request.targetSessionStorageMode } : {}),
            ...(request.workspaceTransfer ? { workspaceTransfer: request.workspaceTransfer } : {}),
            ...(connectedServices !== undefined ? { connectedServices } : {}),
          });
          return await admitted.execute(context);
        },
      }),
    } : {}),
    ...(handlers.spawnSessionForHandoff ? { spawnSessionForHandoff: handlers.spawnSessionForHandoff } : {}),
    stopSessionForHandoff: async (sessionId) => {
      const isActive = await handlers.isSessionActive?.(sessionId) ?? false;
      if (!isActive) {
        return 'already_inactive';
      }
      return await stopSessionConfirmed(sessionId) ? 'stopped' : 'failed';
    },
    ...(handlers.loadLocalSessionMetadata ? { loadLocalSessionMetadata: handlers.loadLocalSessionMetadata } : {}),
    ...(handlers.resolveExistingStateEnvironment ? { resolveExistingStateEnvironment: handlers.resolveExistingStateEnvironment } : {}),
    ...(handlers.machineTransferChannel ? { machineTransferChannel: handlers.machineTransferChannel } : {}),
    ...(handlers.directPeerTransfer ? { directPeerTransfer: handlers.directPeerTransfer } : {}),
  });

  const executeSessionForkRpcUntracked = async (raw: unknown, signal?: AbortSignal): Promise<SessionForkRpcResult> => {
    throwIfTrackedActionAborted(signal);
    const parsed = SessionForkRpcParamsSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        errorMessage: 'Invalid params',
      };
    }

    const { parentSessionId, forkPoint } = parsed.data;
    const requestedStrategy = typeof parsed.data.strategy === 'string' ? parsed.data.strategy : 'auto';

    if (forkPoint.type === 'seq') {
      const seq = typeof forkPoint.upToSeqInclusive === 'number' && Number.isFinite(forkPoint.upToSeqInclusive)
        ? Math.trunc(forkPoint.upToSeqInclusive)
        : NaN;
      if (!Number.isFinite(seq) || seq <= 0) {
        return {
          ok: false,
          errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
          errorMessage: 'Cannot fork from an uncommitted message (missing seq).',
        };
      }
    }

    const forkRequestId = readNonBlankOpaqueIdentifier(parsed.data.requestId) ?? '';
    const executeSessionFork = async (): Promise<SessionForkRpcResult> => {

    throwIfTrackedActionAborted(signal);

    const credentials = await readCredentials().catch(() => null);
    if (!credentials) {
      return {
        ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        errorMessage: 'Not authenticated',
      };
    }

    let parentSession: Awaited<ReturnType<typeof fetchSessionByIdCompat>> | null = null;
    try {
      parentSession = await fetchSessionByIdCompat({ token: credentials.token, sessionId: parentSessionId });
      throwIfTrackedActionAborted(signal);
    } catch (error) {
      if (isTrackedActionAbort(error)) throw error;
      if (isAuthenticationError(error)) throw error;
      return {
        ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
        errorMessage: error instanceof Error ? error.message : 'Failed to load parent session',
      };
    }
    if (!parentSession) {
      return {
        ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        errorMessage: 'Session not found',
      };
    }

    const parentMetadata = tryDecryptSessionMetadata({
      credentials,
      rawSession: parentSession,
    });
    if (!parentMetadata) {
      return {
        ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        errorMessage: 'Unable to decrypt session metadata',
      };
    }

    const directory = typeof parentMetadata.path === 'string' && parentMetadata.path.trim().length > 0
      ? parentMetadata.path.trim()
      : '';
    if (!directory) {
      return {
        ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        errorMessage: 'Session metadata missing path',
      };
    }
    const normalizedDirectory = normalizeSpawnSessionDirectory(directory, process.env);

    const unknownAgentId = '__unknown__' as CatalogAgentId;
    const agentRaw = inferAgentIdFromSessionMetadata(parentMetadata, unknownAgentId);
    if (agentRaw === unknownAgentId || !isKnownAgentId(agentRaw)) {
      return {
        ok: false,
        errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
        errorMessage: 'Session metadata missing agent flavor',
      };
    }

    const inheritedForkOverrides = resolveForkInheritedOverridesFromMetadata(parentMetadata, agentRaw);
    const connectedServiceForkLaunchContext = createConnectedServiceForkLaunchContext({
      agentId: agentRaw,
      inherited: inheritedForkOverrides,
    });
    const inheritedForkSpawnOverrides = {
      ...inheritedForkOverrides.spawn,
      ...connectedServiceForkLaunchContext.spawn,
    } satisfies Partial<SpawnSessionOptions>;
    const inheritedForkMetadataOverrides = {
      ...inheritedForkOverrides.metadata,
      ...connectedServiceForkLaunchContext.metadata,
    };

    const targetSeqInclusive = forkPoint.type === 'seq'
      ? forkPoint.upToSeqInclusive
      : (typeof (parentSession as any)?.seq === 'number' && Number.isFinite((parentSession as any).seq) ? Math.max(0, Math.floor((parentSession as any).seq)) : 0);

    // Branch-and-edit semantics: when the fork target is a user message, the child session should
    // start from the state *before* that user message, while restoring the message as an editable draft.
    // Providers with native fork support still need the original user-message seq
    // to resolve vendor message ids correctly.
    const cutoffSeqInclusive = forkPoint.type === 'seq'
      ? (() => {
        // Default to inclusive cutoff; adjust to exclusive for user messages when detectable.
        return targetSeqInclusive;
      })()
      : targetSeqInclusive;

    const resolvedCutoff = forkPoint.type === 'seq'
      ? await resolveForkCutoffSeqInclusive({
        credentials,
        parentSessionId,
        parentRawSession: parentSession,
        targetSeqInclusive,
      }).catch((error) => {
        if (isAuthenticationError(error)) throw error;
        return null;
      })
      : null;

    const effectiveCutoffSeqInclusive =
      forkPoint.type === 'seq' && resolvedCutoff
        ? resolvedCutoff.cutoffSeqInclusive
        : cutoffSeqInclusive;

    // Spawn request coalescing dedupes identical spawn fingerprints within a short window. Forking must
    // be able to create multiple sessions quickly (e.g. multi-level fork chains), so provide a
    // fork-specific nonce to guarantee unique spawn keys without leaking extra env vars to the child.
    // The nonce is also per-strategy: spawnSession is idempotent by nonce, so a later strategy reusing
    // an earlier strategy's nonce would ack that earlier spawn instead of spawning its own child.
    //
    // With a caller attempt id this identity is DURABLE — the same request yields
    // the same value in a later process — so it is what both the spawn nonce and
    // the creation tag are built from. The cutoff is deliberately left out of it:
    // a `latest` retry can resolve a different head, and that must still be the
    // same attempt rather than a second child. Callers with no attempt identity
    // keep the content-plus-uuid form, which is per-attempt by construction.
    const forkAttemptIdentity = forkRequestId
      ? `fork:${parentSessionId}:${forkRequestId}`
      : `fork:${parentSessionId}:${effectiveCutoffSeqInclusive}:${randomUUID()}`;
    const baseSpawnNonce = forkAttemptIdentity;

    // Compensation for an ACCEPTED (pending) fork spawn whose resolution failed:
    // the child process may still register a session later; clean it up in the
    // background instead of leaving an orphan.
    const abandonAcceptedForkSpawnBestEffort = (input: Readonly<{
      spawnResult: SpawnSessionResult;
      reason: string;
    }>): void => {
      if (!resolveSpawnSessionByNonce) return;
      const normalized = normalizeDaemonSpawnSessionEnvelope(input.spawnResult) ?? input.spawnResult;
      if (normalized.type !== 'success' || normalized.sessionId) return;
      const spawnNonce = normalizeSpawnNonce(normalized.spawnNonce);
      if (!spawnNonce) return;
      abandonSpawnedSessionBestEffort({
        spawnNonce,
        reason: input.reason,
        resolveSpawnSessionByNonce,
        stopSession: stopSessionConfirmed,
        archiveSession: (sessionId) => archiveSessionBestEffort(credentials.token, sessionId),
      });
    };

    // `native` is the generic user intent the fork strategy modal sends. It
    // enables exactly the native attempts `auto` enables, in the same order.
    const genericNativeIntent = requestedStrategy === 'auto' || requestedStrategy === 'native';

    const shouldAttemptProviderNative =
      (genericNativeIntent || requestedStrategy === 'provider_native');

    if (shouldAttemptProviderNative) {
      try {
        const nativeFork = await dispatchProviderNativeFork({
          credentials,
          agentId: agentRaw,
          parentSessionId,
          parentRawSession: parentSession,
          parentMetadata,
          directory: normalizedDirectory,
          forkPoint: forkPoint.type === 'seq'
            ? { type: 'seq', upToSeqInclusive: targetSeqInclusive }
            : { type: 'latest' },
          targetSeqInclusive,
          ...(signal ? { signal } : {}),
        });
        throwIfTrackedActionAborted(signal);

        if (nativeFork) {
          const result = await spawnSession({
            directory: normalizedDirectory,
            backendTarget: { kind: 'builtInAgent', agentId: agentRaw },
            approvedNewDirectoryCreation: true,
            spawnNonce: `${baseSpawnNonce}:native`,
            ...nativeFork.spawn,
            ...inheritedForkSpawnOverrides,
          } satisfies SpawnSessionOptions);
          throwIfTrackedActionAborted(signal);

          // The provider-native fork already created a new vendor thread. Falling through to
          // another strategy here would orphan that thread (and any spawned child) — surface spawn
          // failures instead, for every requested strategy including 'auto'.
          const resolvedSpawn = await awaitSpawnedSessionId({
            result,
            ...(resolveSpawnSessionByNonce ? { resolveSpawnSessionByNonce } : {}),
            // A provider-native fork has already mutated provider state. Keep
            // its child under daemon lifecycle custody until terminal nonce
            // evidence arrives; a generic 90-second deadline must not abandon it.
            timeoutMs: null,
            ...(signal ? { signal } : {}),
          });
          if (resolvedSpawn.type !== 'success') {
            abandonAcceptedForkSpawnBestEffort({
              spawnResult: result,
              reason: `provider_native fork resolution failed: ${resolvedSpawn.errorCode}`,
            });
            return {
              ok: false,
              errorCode: resolvedSpawn.errorCode,
              errorMessage: resolvedSpawn.errorMessage,
            };
          }

          {
            const childSessionId = resolvedSpawn.sessionId;
            if (childSessionId === parentSessionId) {
              return { ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'Fork spawn returned parent session id' };
            }
            try {
              const childRaw = await fetchForkChildSessionOrThrow({
                token: credentials.token,
                sessionId: childSessionId,
                ...(signal ? { signal } : {}),
              });
              await updateSessionMetadataWithRetry({
                token: credentials.token,
                credentials,
                sessionId: childSessionId,
                rawSession: childRaw,
                updater: (metadata) => ({
                  ...metadata,
                  ...inheritedForkMetadataOverrides,
                  ...nativeFork.metadata,
                  ...connectedServiceForkLaunchContext.metadata,
                  forkV1: {
                    v: 1,
                    parentSessionId,
                    parentCutoffSeqInclusive: forkRequestId
                      ? resolveEstablishedForkLineageCutoff({
                        metadata,
                        parentSessionId,
                        requestId: forkRequestId,
                        fallbackCutoffSeqInclusive: effectiveCutoffSeqInclusive,
                      })
                      : effectiveCutoffSeqInclusive,
                    createdAtMs: Date.now(),
                    strategy: 'provider_native',
                    ...(forkRequestId ? { requestId: forkRequestId } : {}),
                    providerHint: nativeFork.providerHint,
                  },
                }),
                maxAttempts: 6,
              });
            } catch (error) {
              if (isTrackedActionAbort(error)) throw error;
              if (isAuthenticationError(error)) throw error;
              await cleanupForkChildBestEffort(stopSessionConfirmed, childSessionId);
              await archiveSessionBestEffort(credentials.token, childSessionId);
              return {
                ok: false,
                errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                errorMessage: error instanceof Error ? error.message : 'Failed to load forked child session metadata',
              };
            }
            return { ok: true, childSessionId };
          }
        }
      } catch (error) {
        if (isTrackedActionAbort(error)) throw error;
        if (isAuthenticationError(error)) throw error;
        if (isProviderNativeForkIndeterminateError(error)) {
          return {
            ok: false,
            errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            errorMessage: error.message,
          };
        }
        if (isProviderNativeForkFailedBeforeDispatchError(error)) {
          return {
            ok: false,
            errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
            errorMessage: error.message,
          };
        }
        // `null` is the provider-native handler's only unsupported outcome.
        // A thrown error is a failed attempt and must never silently fall
        // through to another effectful fork strategy.
        return {
          ok: false,
          errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
          errorMessage: error instanceof Error ? error.message : 'Provider-native fork failed',
        };
      }
    }

    const shouldAttemptAcpForkLatest =
      (genericNativeIntent || requestedStrategy === 'acp_fork_latest') &&
      (forkPoint.type === 'latest') &&
      isAcpForkEligibleForProvider({ providerId: agentRaw, metadata: parentMetadata });

    if (shouldAttemptAcpForkLatest) {
      // Best-effort ACP fork: only applies when the parent session can be resumed as an ACP session.
      let acpForkCommitted = false;
      try {
        const vendorSessionIdRaw = resolveVendorResumeIdFromSessionMetadata(agentRaw as any, parentMetadata) ?? '';

        if (vendorSessionIdRaw) {
          const { createCatalogAcpBackend } = await import('@/agent/acp/createCatalogAcpBackend');
          const created = await createCatalogAcpBackend(agentRaw as any, {
            cwd: normalizedDirectory,
            mcpServers: {},
            permissionHandler: {
              handleToolCall: async () => ({ decision: 'denied' as const }),
            },
          } as any);

          try {
            if (typeof created.backend.loadSession === 'function' && typeof (created.backend as any).forkSession === 'function') {
              await created.backend.loadSession(vendorSessionIdRaw as any);
              throwIfTrackedActionAborted(signal);
              const forked = await (created.backend as any).forkSession({
                sessionId: vendorSessionIdRaw,
              });
              throwIfTrackedActionAborted(signal);
              const forkedSessionId = typeof forked?.sessionId === 'string' ? String(forked.sessionId).trim() : '';
              if (forkedSessionId) {
                acpForkCommitted = true;
                const acpForkContinuation = await getAcpForkContinuationHandler(agentRaw);
                const continuationShape = acpForkContinuation
                  ? await acpForkContinuation({
                    agentId: agentRaw,
                    parentMetadata,
                    vendorSessionId: forkedSessionId,
                  })
                  : null;

                const result = await spawnSession({
                  directory: normalizedDirectory,
                  backendTarget: { kind: 'builtInAgent', agentId: agentRaw },
                  approvedNewDirectoryCreation: true,
                  spawnNonce: `${baseSpawnNonce}:acp`,
                  resume: forkedSessionId,
                  ...(continuationShape?.spawn ?? {}),
                  ...inheritedForkSpawnOverrides,
                } satisfies SpawnSessionOptions);
                throwIfTrackedActionAborted(signal);

                // The ACP fork already created a forked vendor session. Resolve pending
                // accept-then-async spawns by nonce and surface failures for every requested
                // strategy including 'auto'.
                const resolvedSpawn = await awaitSpawnedSessionId({
                  result,
                  ...(resolveSpawnSessionByNonce ? { resolveSpawnSessionByNonce } : {}),
                  // ACP session/fork has the same provider-owned completion
                  // custody as provider-native fork above.
                  timeoutMs: null,
                  ...(signal ? { signal } : {}),
                });
                if (resolvedSpawn.type !== 'success') {
                  abandonAcceptedForkSpawnBestEffort({
                    spawnResult: result,
                    reason: `acp_fork_latest fork resolution failed: ${resolvedSpawn.errorCode}`,
                  });
                  return {
                    ok: false,
                    errorCode: resolvedSpawn.errorCode,
                    errorMessage: resolvedSpawn.errorMessage,
                  };
                }

                {
                  const childSessionId = resolvedSpawn.sessionId;
                  if (childSessionId === parentSessionId) {
                    return { ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'Fork spawn returned parent session id' };
                  }
                  try {
                    const childRaw = await fetchForkChildSessionOrThrow({
                      token: credentials.token,
                      sessionId: childSessionId,
                      ...(signal ? { signal } : {}),
                    });
                    await updateSessionMetadataWithRetry({
                      token: credentials.token,
                      credentials,
                      sessionId: childSessionId,
                      rawSession: childRaw,
                      updater: (metadata) => ({
                        ...metadata,
                        ...inheritedForkMetadataOverrides,
                        ...(continuationShape?.metadata ?? {}),
                        ...connectedServiceForkLaunchContext.metadata,
                        forkV1: {
                          v: 1,
                          parentSessionId,
                          parentCutoffSeqInclusive: forkRequestId
                            ? resolveEstablishedForkLineageCutoff({
                              metadata,
                              parentSessionId,
                              requestId: forkRequestId,
                              fallbackCutoffSeqInclusive: effectiveCutoffSeqInclusive,
                            })
                            : effectiveCutoffSeqInclusive,
                          createdAtMs: Date.now(),
                          strategy: 'acp_fork_latest',
                          ...(forkRequestId ? { requestId: forkRequestId } : {}),
                          providerHint: continuationShape?.providerHint ?? {
                            providerId: agentRaw,
                            vendorSessionId: forkedSessionId,
                          },
                        },
                      }),
                        maxAttempts: 6,
                      });
                  } catch (error) {
                    if (isTrackedActionAbort(error)) throw error;
                    if (isAuthenticationError(error)) throw error;
                    await cleanupForkChildBestEffort(stopSessionConfirmed, childSessionId);
                    await archiveSessionBestEffort(credentials.token, childSessionId);
                    return {
                      ok: false,
                      errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                      errorMessage: error instanceof Error ? error.message : 'Failed to load forked child session metadata',
                    };
                  }
                  return { ok: true, childSessionId };
                }
              }
            }
          } finally {
            await created.backend.dispose().catch(() => {});
          }
        }
      } catch (error) {
        if (isTrackedActionAbort(error)) throw error;
        if (isAuthenticationError(error)) throw error;
        // Once the ACP fork committed a forked vendor session, its failure is
        // surfaced: a session that forked is not one without a fork of its own.
        if (requestedStrategy === 'acp_fork_latest' || acpForkCommitted) {
          return {
            ok: false,
            errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            errorMessage: error instanceof Error ? error.message : 'ACP fork failed',
          };
        }
      }
    }

    return {
      ok: false,
      errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
      errorMessage: 'This session cannot be forked: its agent has no fork of its own for the conversation.',
    };
    };

    if (!forkRequestId) {
      return await executeSessionFork();
    }
    const forkRequestKey = `${parsed.data.parentSessionId}:${forkRequestId}`;
    const running = inFlightSessionForks.get(forkRequestKey);
    if (running) return await running;

    const forkPromise = executeSessionFork();
    inFlightSessionForks.set(forkRequestKey, forkPromise);
    try {
      return await forkPromise;
    } finally {
      if (inFlightSessionForks.get(forkRequestKey) === forkPromise) {
        inFlightSessionForks.delete(forkRequestKey);
      }
    }
  };
  rpcHandlerManager.registerHandler(RPC_METHODS.SESSION_FORK, async (raw: unknown) => {
    const parsed = SessionForkRpcParamsSchema.safeParse(raw);
    const requestId = parsed.success ? readNonBlankOpaqueIdentifier(parsed.data.requestId) : null;
    if (!actionOperationRuntime || !parsed.success || !requestId) {
      return await executeSessionForkRpcUntracked(raw);
    }
    const scope = await actionOperationRuntime.getScope();
    return await actionOperationRuntime.runner.executeHistorical<SessionForkRpcResult>({
      request: {
        actionId: 'session.fork',
        input: parsed.data,
        requestId,
        scope: { sessionId: parsed.data.parentSessionId },
      },
      scope,
      title: getActionSpec('session.fork').title,
      cancellation: 'supported',
      scopeSessionId: parsed.data.parentSessionId,
      domainRef: projectCoreActionOperationDomainRef('session.fork', requestId, parsed.data),
      execute: async ({ signal }) => await executeSessionForkRpcUntracked(parsed.data, signal),
      projectResult: (result) => result.ok
        ? { ok: true, result }
        : { ok: false, errorCode: result.errorCode, error: result.errorMessage },
    });
  });

  rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST, async () => {
    const markers = await listExecutionRunMarkers();

    let processIndex = new Map<number, DaemonExecutionRunProcessInfo>();
    try {
      const processes = await listProcessSnapshot();
	      processIndex = new Map(
	        processes.map((proc) => [
	          proc.pid,
	          {
	            pid: proc.pid,
	            name: typeof proc.name === 'string' ? proc.name : undefined,
	            cpu: typeof (proc as any).cpu === 'number' ? (proc as any).cpu : undefined,
	            memory: typeof (proc as any).memory === 'number' ? (proc as any).memory : undefined,
	          },
	        ]),
	      );
    } catch {
      // best-effort; omit process stats if ps-list fails
    }

    const runs: DaemonExecutionRunEntry[] = markers.map((marker) => {
      const process = processIndex.get(marker.pid);
      return process ? { ...marker, process } : marker;
    });

    return { runs };
  });

  // Register stop session handler
  rpcHandlerManager.registerHandler(RPC_METHODS.STOP_SESSION, async (params: any) => {
    const { sessionId } = params || {};

    if (!sessionId) {
      throw new Error('Session ID is required');
    }

    const result = normalizeMachineStopSessionResult(await stopSession(sessionId));
    logger.debug(`[API MACHINE] Stop session ${sessionId}: ${result.status}`);
    return result;
  });

  // Register stop daemon handler
  rpcHandlerManager.registerHandler(RPC_METHODS.STOP_DAEMON, () => {
    logger.debug('[API MACHINE] Received stop-daemon RPC request');

    // Trigger shutdown callback after a delay
    setTimeout(() => {
      logger.debug('[API MACHINE] Initiating daemon shutdown from RPC');
      requestShutdown();
    }, 100);

    return { message: 'Daemon stop request acknowledged, starting shutdown sequence...' };
  });

  rpcHandlerManager.registerHandler(RPC_METHODS.SESSION_LOG_TAIL, async (params: any) => {
    const maxBytes = typeof params?.maxBytes === 'number' && Number.isFinite(params.maxBytes)
      ? Math.min(Math.max(Math.floor(params.maxBytes), 1024), 1_000_000)
      : 200_000;
    const path = typeof params?.path === 'string' && params.path.trim().length > 0 ? params.path.trim() : '';
    if (!path) {
      return {
        success: false,
        error: 'Session log path is required',
      };
    }
    if (!path.toLowerCase().endsWith('.log')) {
      return {
        success: false,
        error: 'Session log path must point to a .log file',
      };
    }

    const canonicalRequestedPath = await toCanonicalPath(path);
    if (!canonicalRequestedPath) {
      return {
        success: false,
        error: 'Session log path is unavailable on this machine',
      };
    }

    const canonicalHappyHomeDir = await toCanonicalPath(resolve(configuration.happyHomeDir));
    if (!canonicalHappyHomeDir) {
      return {
        success: false,
        error: 'Happy home directory is unavailable for log validation',
      };
    }

    const allowedRoots = [
      resolve(canonicalHappyHomeDir, 'logs'),
      resolve(canonicalHappyHomeDir, 'stacks'),
    ];
    if (!allowedRoots.some((dir) => isPathInside(canonicalRequestedPath, dir))) {
      return {
        success: false,
        error: 'Requested log path is outside allowed PiggerCode directories',
      };
    }

    try {
      const fileStat = await stat(canonicalRequestedPath);
      const tail = await readBugReportLogTail(canonicalRequestedPath, maxBytes);
      return {
        success: true,
        path: canonicalRequestedPath,
        tail,
        truncated: fileStat.size > maxBytes,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  rpcHandlerManager.registerHandler(RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS, async () => {
    return await collectBugReportMachineDiagnosticsSnapshotForBugReport();
  });

  rpcHandlerManager.registerHandler(RPC_METHODS.BUGREPORT_GET_LOG_TAIL, async (params: any) => {
    const maxBytes = typeof params?.maxBytes === 'number' && Number.isFinite(params.maxBytes)
      ? Math.min(Math.max(Math.floor(params.maxBytes), 1024), 1_000_000)
      : 200_000;
    const path = typeof params?.path === 'string' && params.path.trim().length > 0 ? params.path.trim() : '';
    const diagnostics = await collectBugReportMachineDiagnosticsSnapshotForBugReport();
    const allowedPaths = new Set<string>();
    if (diagnostics.daemonState?.daemonLogPath) {
      allowedPaths.add(diagnostics.daemonState.daemonLogPath.trim());
    }
    for (const entry of diagnostics.daemonLogs) {
      if (typeof entry.path === 'string' && entry.path.trim().length > 0) {
        allowedPaths.add(entry.path.trim());
      }
    }
    for (const entry of diagnostics.stackContext?.logCandidates ?? []) {
      if (typeof entry === 'string' && entry.trim().length > 0) {
        allowedPaths.add(entry.trim());
      }
    }

    const canonicalAllowedPaths = new Set<string>();
    for (const candidatePath of allowedPaths) {
      const canonicalPath = await toCanonicalPath(candidatePath);
      if (canonicalPath) {
        canonicalAllowedPaths.add(canonicalPath);
      }
    }

    let canonicalRequestedPath: string | null = null;
    if (path) {
      canonicalRequestedPath = await toCanonicalPath(path);
      if (!canonicalRequestedPath || !canonicalAllowedPaths.has(canonicalRequestedPath)) {
        return {
          ok: false,
          error: 'Requested log path is not allowed for bug report diagnostics',
        };
      }
    }

    const fallbackPath = Array.from(canonicalAllowedPaths)[0] ?? null;
    const targetPath = canonicalRequestedPath ?? fallbackPath;
    if (!targetPath) {
      return {
        ok: false,
        error: 'No daemon log path available',
      };
    }

    try {
      const tail = await readBugReportLogTail(targetPath, maxBytes);
      return {
        ok: true,
        path: targetPath,
        tail,
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  rpcHandlerManager.registerHandler(RPC_METHODS.BUGREPORT_UPLOAD_ARTIFACT, async (params: any) => {
    // Upload is intentionally delegated to UI/service clients via pre-signed URLs.
    // Keep the RPC for capability negotiation and future transport optimizations.
    return {
      ok: false,
      error: 'Daemon-side upload is not enabled; upload via report service pre-signed URL from UI.',
      uploadUrl: typeof params?.uploadUrl === 'string' ? params.uploadUrl : null,
    };
  });

  return {
    promptAssetTransfers,
    promptRegistryTransfers,
    dispose: async () => {
      await Promise.all([
        promptAssetTransfers.dispose(),
        promptRegistryTransfers.dispose(),
      ]);
    },
  };
}
