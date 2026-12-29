import type {
  AcpConfigOptionOverridesV1,
  BackendTargetRefV1,
  ConnectedServiceBindingsV1,
  SessionMcpSelectionV1,
} from '@piggercode/protocol';
import { randomUUID } from 'node:crypto';
import { createPendingFirstInput } from '@/daemon/spawn/pendingFirstInput';

import { resolveDaemonSpawnSessionByNonce, spawnDaemonSession } from '@/daemon/controlClient';
import { DEFAULT_SESSION_WEBHOOK_TIMEOUT_MS } from '@/daemon/spawn/waitForSessionWebhook';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { readRpcRequestDisposition } from '@/session/transport/rpc/rpcRequestDisposition';
import { RPC_METHODS } from '@piggercode/protocol/rpc';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError } from '@piggercode/protocol/rpcErrors';
import type { Credentials } from '@/persistence';
import { SPAWN_SESSION_ERROR_CODES } from '@/rpc/handlers/registerSessionHandlers';
import { SpawnDaemonSessionRequestSchema, type SpawnDaemonSessionRequest } from '@/rpc/handlers/spawnSessionOptionsContract';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { summarizeSessionRecord, type SessionSummary } from '@/cli/output/session/sessionSummary';
import { delay } from '@/utils/time';
import { abandonSpawnedSessionBestEffort, awaitSpawnedSessionId, readSpawnSessionNonceResolution, type SpawnSessionNonceResolver } from './awaitSpawnedSessionId';
import { requestSessionStop } from './requestSessionStop';
import { requireTerminalSessionMachine } from './spawn/requireTerminalSessionMachine';
import { archiveSessionByIdBestEffort } from './setSessionArchivedState';

/**
 * In-process spawn transport for an ingress that already runs inside the
 * daemon.
 *
 * Explicit machine targets use account-scoped machine RPC. Untargeted local
 * creation uses the daemon control client. An ingress inside that same daemon
 * holds the in-process `spawnSession` handler, so routing it back through HTTP
 * would be a self-call. It injects its handler here instead.
 *
 * The successor tree carries the same seam under the same name; keep the shapes
 * aligned so the trees converge.
 */
export type DirectSpawnedSessionTransport = Readonly<{
  spawn: (request: SpawnDaemonSessionRequest) => Promise<unknown>;
  resolveSpawnSessionByNonce?: SpawnSessionNonceResolver;
}>;

export type CreateSpawnedSessionParams = Readonly<{
  credentials: Credentials;
  directory: string;
  machineId?: string;
  backendTarget: BackendTargetRefV1;
  modelId?: string;
  modelUpdatedAt?: number;
  permissionMode?: string;
  permissionModeUpdatedAt?: number;
  agentModeId?: string;
  agentModeUpdatedAt?: number;
  sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
  title?: string;
  tag?: string;
  initialMessage?: string;
  profileId?: string;
  environmentVariables?: Record<string, string>;
  connectedServices?: ConnectedServiceBindingsV1;
  connectedServicesUpdatedAt?: number;
  mcpSelection?: SessionMcpSelectionV1;
  transcriptStorage?: 'persisted' | 'direct';
  terminal?: SpawnDaemonSessionRequest['terminal'];
  windowsRemoteSessionLaunchMode?: SpawnDaemonSessionRequest['windowsRemoteSessionLaunchMode'];
  windowsRemoteSessionConsole?: SpawnDaemonSessionRequest['windowsRemoteSessionConsole'];
  windowsTerminalWindowName?: string;
  codexBackendMode?: SpawnDaemonSessionRequest['codexBackendMode'];
  agentRuntimeDescriptorV1?: SpawnDaemonSessionRequest['agentRuntimeDescriptorV1'];
  approvedNewDirectoryCreation?: boolean;
  /** Stable caller-owned identity for one launch attempt. */
  spawnNonce?: string;
  /** Caller-owned pending first-input custody; preserved exactly when supplied. */
  pendingFirstInput?: SpawnDaemonSessionRequest['pendingFirstInput'];
  resume?: string;
  experimentalCodexAcp?: boolean;
  /** Resolve an already-submitted launch attempt without sending another spawn. */
  resumeOnly?: boolean;
  /** In-daemon transport for an ingress that must not self-call over HTTP. */
  directTransport?: DirectSpawnedSessionTransport;
  /** Tracked-operation cooperative cancellation; never kills a spawned process. */
  signal?: AbortSignal;
}>;

const DEFAULT_SPAWNED_SESSION_FETCH_TIMEOUT_MS = 10_000;
const DEFAULT_SPAWNED_SESSION_FETCH_POLL_INTERVAL_MS = 200;
const SPAWN_TRANSIENT_ERROR_MARKERS = [
  'Request failed: /spawn-session, The socket connection was closed unexpectedly',
] as const;

function resolvePositiveIntFromEnv(key: string, fallback: number): number {
  const raw = String(process.env[key] ?? '').trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

async function waitForSpawnedSessionVisibility(params: Readonly<{
  token: string;
  sessionId: string;
  timeoutMs: number;
  pollIntervalMs: number;
  signal?: AbortSignal;
}>): Promise<Awaited<ReturnType<typeof fetchSessionById>> | null> {
  const deadlineMs = Date.now() + params.timeoutMs;
  let attempt = 0;
  while (true) {
    throwIfActionOperationAborted(params.signal);
    attempt += 1;
    const session = await fetchSessionById({ token: params.token, sessionId: params.sessionId });
    throwIfActionOperationAborted(params.signal);
    if (session) return session;
    if (Date.now() >= deadlineMs) return null;
    // Avoid tight loops when callers set absurdly low env overrides.
    await waitForDelayOrAbort(Math.max(25, params.pollIntervalMs), params.signal);
  }
}

function throwIfActionOperationAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error('Action operation cancelled');
  error.name = 'AbortError';
  throw error;
}

async function waitForDelayOrAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return await delay(ms);
  throwIfActionOperationAborted(signal);
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      const error = new Error('Action operation cancelled');
      error.name = 'AbortError';
      reject(error);
    };
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    signal.addEventListener('abort', onAbort, { once: true });
    void delay(ms).then(
      () => { cleanup(); resolve(); },
      (error: unknown) => { cleanup(); reject(error); },
    );
  });
}

function isTransientSpawnFailure(spawnResponse: unknown): boolean {
  if (!spawnResponse || typeof spawnResponse !== 'object') return false;
  if (
    (spawnResponse as { status?: unknown }).status === 'pending' &&
    (spawnResponse as { errorCode?: unknown }).errorCode === SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT
  ) {
    return true;
  }
  const message = typeof (spawnResponse as { error?: unknown }).error === 'string'
    ? (spawnResponse as { error: string }).error
    : '';
  if (!message) return false;
  return SPAWN_TRANSIENT_ERROR_MARKERS.some((marker) => message.includes(marker));
}

function readSpawnResponseRecord(spawnResponse: unknown): Readonly<Record<string, unknown>> | null {
  return spawnResponse !== null && typeof spawnResponse === 'object' && !Array.isArray(spawnResponse)
    ? spawnResponse as Readonly<Record<string, unknown>>
    : null;
}

function createCodedError(message: string, code: string, details?: unknown): Error {
  const error = new Error(message);
  (error as { code?: string }).code = code;
  if (details !== undefined) {
    (error as { details?: unknown }).details = details;
  }
  return error;
}

function readNonBlankString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** Non-blank check that preserves the producer's exact bytes (messages, codes). */
function readNonBlankExactString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function isAcceptedPendingSpawn(spawnResponse: unknown): boolean {
  if (!spawnResponse || typeof spawnResponse !== 'object') return false;
  if ((spawnResponse as { success?: unknown }).success !== true) return false;
  return (spawnResponse as { status?: unknown }).status === 'pending'
    || (spawnResponse as { sessionIdStatus?: unknown }).sessionIdStatus === 'pending';
}

export async function createSpawnedSession(
  params: CreateSpawnedSessionParams,
): Promise<Readonly<{ created: true; sessionId: string; session: SessionSummary }>> {
  throwIfActionOperationAborted(params.signal);
  const callerOwnedSpawnNonce = typeof params.spawnNonce === 'string' && params.spawnNonce.trim().length > 0
    ? params.spawnNonce.trim()
    : null;
  const spawnNonce = callerOwnedSpawnNonce ?? randomUUID();
  const exactMachineId = params.machineId?.trim();
  if (params.machineId !== undefined && !exactMachineId) {
    throw createCodedError('Machine id is required', SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST);
  }
  const callSpawnRpc = async (request: SpawnDaemonSessionRequest): Promise<unknown> => {
    const call = (method: string) => callExactMachineRpc({
      credentials: params.credentials,
      machineId: exactMachineId!,
      method,
      request,
      timeoutMs: DEFAULT_SESSION_WEBHOOK_TIMEOUT_MS,
    });
    try {
      try {
        return await call(RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE);
      } catch (error) {
        // Released older daemons may carry only the original method. Retry
        // only this capability refusal, against the SAME selected machine.
        if (!isRpcMethodNotAvailableError(error) && !isRpcMethodNotFoundError(error)) throw error;
        return await call(RPC_METHODS.SPAWN_HAPPY_SESSION);
      }
    } catch (error) {
      if (isRpcMethodNotAvailableError(error) || isRpcMethodNotFoundError(error)) {
        throw createCodedError('The selected machine is unavailable for session creation', SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE);
      }
      // A relay forwarding failure can be a plain Error after dispatch too.
      // Preserve attempt identity whenever transport cannot prove non-delivery.
      if (error && typeof error === 'object' && readRpcRequestDisposition(error) === 'outcomeUnknown') {
        (error as { details?: unknown }).details = { spawnNonce };
      }
      throw error;
    }
  };
  const dispatchSpawnRequest: (request: SpawnDaemonSessionRequest) => Promise<unknown> = params.directTransport
    ? params.directTransport.spawn
    : exactMachineId ? callSpawnRpc : spawnDaemonSession;
  const resolveSpawnSessionByNonce = params.directTransport?.resolveSpawnSessionByNonce
    ?? (exactMachineId && !params.directTransport
      ? async (nonce: string, timeoutMs?: number) => {
        try {
          return readSpawnSessionNonceResolution(await callExactMachineRpc({
            credentials: params.credentials,
            machineId: exactMachineId,
            method: RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE,
            request: { spawnNonce: nonce },
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          }));
        } catch (error) {
          if (isRpcMethodNotAvailableError(error) || isRpcMethodNotFoundError(error)) return { status: 'unsupported' as const };
          throw error;
        }
      }
      : resolveDaemonSpawnSessionByNonce);
  const spawnRequestInput = {
    directory: params.directory,
    spawnNonce,
    ...(exactMachineId ? { machineId: exactMachineId } : {}),
    // Every session is its agent's terminal. A service from before that was so opens one only when told to.
    nativeTerminal: true,
    // Has the service look for newer account settings before the start, as it does for the app; 0 when none were read here.
    accountSettingsVersionHint: getActiveAccountSettingsSnapshot()?.settingsVersion ?? 0,
    backendTarget: params.backendTarget,
    ...(params.permissionMode ? { permissionMode: params.permissionMode } : {}),
    ...(typeof params.permissionModeUpdatedAt === 'number' && Number.isFinite(params.permissionModeUpdatedAt)
      ? { permissionModeUpdatedAt: params.permissionModeUpdatedAt }
      : {}),
    ...(params.agentModeId ? { agentModeId: params.agentModeId } : {}),
    ...(typeof params.agentModeUpdatedAt === 'number' && Number.isFinite(params.agentModeUpdatedAt)
      ? { agentModeUpdatedAt: params.agentModeUpdatedAt }
      : {}),
    ...(params.modelId
      ? {
          modelId: params.modelId,
          modelUpdatedAt: typeof params.modelUpdatedAt === 'number' && Number.isFinite(params.modelUpdatedAt)
            ? params.modelUpdatedAt
            : Date.now(),
        }
      : {}),
    ...(params.sessionConfigOptionOverrides ? { sessionConfigOptionOverrides: params.sessionConfigOptionOverrides } : {}),
    ...(params.pendingFirstInput
      ? { pendingFirstInput: params.pendingFirstInput }
      : typeof params.initialMessage === 'string' && params.initialMessage.trim().length > 0
        ? { pendingFirstInput: createPendingFirstInput({ text: params.initialMessage, spawnNonce }) }
        : {}),
    ...(params.profileId ? { profileId: params.profileId } : {}),
    ...(params.environmentVariables ? { environmentVariables: params.environmentVariables } : {}),
    ...(params.connectedServices ? { connectedServices: params.connectedServices } : {}),
    ...(typeof params.connectedServicesUpdatedAt === 'number' && Number.isFinite(params.connectedServicesUpdatedAt)
      ? { connectedServicesUpdatedAt: params.connectedServicesUpdatedAt }
      : {}),
    ...(params.mcpSelection ? { mcpSelection: params.mcpSelection } : {}),
    ...(params.transcriptStorage ? { transcriptStorage: params.transcriptStorage } : {}),
    ...(params.terminal ? { terminal: params.terminal } : {}),
    ...(params.windowsRemoteSessionLaunchMode ? { windowsRemoteSessionLaunchMode: params.windowsRemoteSessionLaunchMode } : {}),
    ...(params.windowsRemoteSessionConsole ? { windowsRemoteSessionConsole: params.windowsRemoteSessionConsole } : {}),
    ...(params.windowsTerminalWindowName ? { windowsTerminalWindowName: params.windowsTerminalWindowName } : {}),
    ...(params.codexBackendMode ? { codexBackendMode: params.codexBackendMode } : {}),
    ...(params.agentRuntimeDescriptorV1 ? { agentRuntimeDescriptorV1: params.agentRuntimeDescriptorV1 } : {}),
    ...(params.resume ? { resume: params.resume } : {}),
    ...(typeof params.experimentalCodexAcp === 'boolean'
      ? { experimentalCodexAcp: params.experimentalCodexAcp }
      : {}),
    ...(typeof params.approvedNewDirectoryCreation === 'boolean'
      ? { approvedNewDirectoryCreation: params.approvedNewDirectoryCreation }
      : {}),
  };

  if (!params.directTransport && params.resumeOnly !== true) {
    await requireTerminalSessionMachine({ credentials: params.credentials, machineId: exactMachineId ?? null });
    throwIfActionOperationAborted(params.signal);
  }

  const spawnRequest = SpawnDaemonSessionRequestSchema.parse(spawnRequestInput);
  const spawnResponse: unknown = params.resumeOnly === true
    ? { success: true as const, status: 'pending' as const, sessionIdStatus: 'pending' as const, spawnNonce }
    : await dispatchSpawnRequest(spawnRequest);
  throwIfActionOperationAborted(params.signal);
  const spawnResponseRecord = readSpawnResponseRecord(spawnResponse);
  const acceptedWithoutSessionId = isAcceptedPendingSpawn(spawnResponse) || isTransientSpawnFailure(spawnResponse)
    || (spawnResponseRecord?.type === 'success' && !readNonBlankString(spawnResponseRecord.sessionId));
  const hasDirectSessionId = (spawnResponseRecord?.success === true || spawnResponseRecord?.type === 'success')
    && typeof spawnResponseRecord.sessionId === 'string'
    && spawnResponseRecord.sessionId.trim().length > 0;
  if (!acceptedWithoutSessionId && !hasDirectSessionId) {
    const error = new Error(
      readNonBlankExactString(spawnResponseRecord?.errorMessage)
        ?? readNonBlankExactString(spawnResponseRecord?.error) ?? 'Failed to spawn session',
    );
    (error as { code?: string }).code =
      spawnResponseRecord?.requiresUserApproval === true || spawnResponseRecord?.type === 'requestToApproveDirectoryCreation'
        ? 'conflict'
        : readNonBlankExactString(spawnResponseRecord?.errorCode) ?? 'unknown_error';
    (error as { details?: unknown }).details = spawnResponse ?? null;
    throw error;
  }
  const settledSpawn = await awaitSpawnedSessionId({
    result: acceptedWithoutSessionId
      ? {
          type: 'success',
          sessionIdStatus: 'pending',
          // A start that was already under way answers for a request that joined it.
          spawnNonce: readNonBlankString(spawnResponseRecord?.spawnNonce) ?? spawnNonce,
        }
      : spawnResponse,
    resolveSpawnSessionByNonce: resolveSpawnSessionByNonce,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  if (settledSpawn.type === 'error') {
    if (
      acceptedWithoutSessionId
      && !callerOwnedSpawnNonce
      && params.resumeOnly !== true
      && settledSpawn.errorCode !== SPAWN_SESSION_ERROR_CODES.UNEXPECTED
    ) {
      abandonSpawnedSessionBestEffort({
        spawnNonce,
        reason: settledSpawn.errorMessage,
        resolveSpawnSessionByNonce: resolveSpawnSessionByNonce,
        stopSession: async (sessionId) => {
          const stopped = await requestSessionStop({
            credentials: params.credentials,
            idOrPrefix: sessionId,
          });
          return stopped.ok && stopped.stopped;
        },
        archiveSession: async (sessionId) => {
          await archiveSessionByIdBestEffort({ token: params.credentials.token, sessionId });
        },
      });
    }
    const error = new Error(
      settledSpawn.errorMessage
      || readNonBlankExactString(spawnResponseRecord?.error)
      || 'Failed to spawn session',
    );
    (error as { code?: string }).code = settledSpawn.errorCode;
    (error as { details?: unknown }).details = {
      spawnResponse: spawnResponse ?? null,
      // Names a start that may still open: not one whose process has ended.
      ...(acceptedWithoutSessionId && settledSpawn.errorCode !== SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK
        ? { spawnNonce }
        : {}),
    };
    throw error;
  }
  const sessionId = settledSpawn.sessionId;

  const fetchTimeoutMs = resolvePositiveIntFromEnv('PIGGERCODE_SESSION_SPAWN_FETCH_TIMEOUT_MS', DEFAULT_SPAWNED_SESSION_FETCH_TIMEOUT_MS);
  const pollIntervalMs = resolvePositiveIntFromEnv('PIGGERCODE_SESSION_SPAWN_FETCH_POLL_INTERVAL_MS', DEFAULT_SPAWNED_SESSION_FETCH_POLL_INTERVAL_MS);
  let rawSession = await waitForSpawnedSessionVisibility({
    token: params.credentials.token,
    sessionId,
    timeoutMs: fetchTimeoutMs,
    pollIntervalMs,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  if (!rawSession) {
    const error = new Error(`Timed out waiting for spawned session ${sessionId} to appear on the server`);
    (error as { code?: string }).code = 'timeout';
    (error as { details?: unknown }).details = { sessionId, timeoutMs: fetchTimeoutMs };
    throw error;
  }

  const normalizedTitle = typeof params.title === 'string' ? params.title.trim() : '';
  const normalizedTag = typeof params.tag === 'string' ? params.tag.trim() : '';
  if (normalizedTitle || normalizedTag) {
    await updateSessionMetadataWithRetry({
      token: params.credentials.token,
      credentials: params.credentials,
      sessionId,
      rawSession,
      updater: (metadata) => ({
        ...metadata,
        ...(normalizedTag ? { tag: normalizedTag } : {}),
        ...(normalizedTitle
          ? {
              summary: {
                text: normalizedTitle,
                updatedAt: Date.now(),
              },
            }
          : {}),
      }),
    });

    rawSession = await waitForSpawnedSessionVisibility({
      token: params.credentials.token,
      sessionId,
      timeoutMs: fetchTimeoutMs,
      pollIntervalMs,
      ...(params.signal ? { signal: params.signal } : {}),
    });
    if (!rawSession) {
      const error = new Error(`Timed out waiting for spawned session ${sessionId} after metadata update`);
      (error as { code?: string }).code = 'timeout';
      (error as { details?: unknown }).details = { sessionId, timeoutMs: fetchTimeoutMs, stage: 'metadata_update' };
      throw error;
    }
  }

  return {
    created: true,
    sessionId,
    session: summarizeSessionRecord({ credentials: params.credentials, session: rawSession }),
  };
}
