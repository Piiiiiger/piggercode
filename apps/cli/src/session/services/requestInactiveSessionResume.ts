import {
  SPAWN_SESSION_ERROR_CODES,
} from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError } from '@piggercode/protocol/rpcErrors';

import { buildInactiveSessionResumeSpawnOptions } from '@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';
import { DEFAULT_SESSION_WEBHOOK_TIMEOUT_MS } from '@/daemon/spawn/waitForSessionWebhook';
import type { Credentials } from '@/persistence';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { callMachineRpc } from '@/session/transport/rpc/machineRpc';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { awaitSpawnedSessionId, readSpawnSessionNonceResolution } from './awaitSpawnedSessionId';
import { requireTerminalSessionMachine } from './spawn/requireTerminalSessionMachine';

/**
 * `unsupported` is a statement about CAPABILITY — this Session cannot be resumed
 * this way, or the machine's daemon does not carry the operation at all — and it
 * shapes the recovery a caller offers. A machine that ACCEPTED the request and
 * then failed at it is a different fact, and collapsing the two reported a
 * transient `ENOTEMPTY` from the machine's own resume work as a permanent
 * incapability. `resume_failed` is that attempt failing; retrying it is sound.
 */
export type InactiveSessionResumeResult =
  | Readonly<{ ok: true }>
  | Readonly<{
      ok: false;
      code: 'session_archived' | 'unsupported' | 'resume_failed' | 'timeout';
      message: string;
    }>;

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function buildMachineResumeRequest(
  options: NonNullable<ReturnType<typeof buildInactiveSessionResumeSpawnOptions>>,
  spawnNonce: string,
) {
  return {
    type: 'resume-session' as const,
    sessionId: options.existingSessionId,
    directory: options.directory,
    // Every session is its agent's terminal. A service from before that was so opens one only when told to.
    nativeTerminal: true,
    // Has the service look for newer account settings before the start, as it does for the app; 0 when none were read here.
    accountSettingsVersionHint: getActiveAccountSettingsSnapshot()?.settingsVersion ?? 0,
    backendTarget: options.backendTarget,
    spawnNonce,
    ...(options.resume ? { resume: options.resume } : {}),
    ...(options.agentRuntimeDescriptorV1 ? { agentRuntimeDescriptorV1: options.agentRuntimeDescriptorV1 } : {}),
    ...(options.connectedServices ? { connectedServices: options.connectedServices } : {}),
    ...(typeof options.connectedServicesUpdatedAt === 'number'
      ? { connectedServicesUpdatedAt: options.connectedServicesUpdatedAt }
      : {}),
    ...(options.transcriptStorage ? { transcriptStorage: options.transcriptStorage } : {}),
    ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
    ...(typeof options.permissionModeUpdatedAt === 'number'
      ? { permissionModeUpdatedAt: options.permissionModeUpdatedAt }
      : {}),
    ...(options.agentModeId ? { agentModeId: options.agentModeId } : {}),
    ...(typeof options.agentModeUpdatedAt === 'number' ? { agentModeUpdatedAt: options.agentModeUpdatedAt } : {}),
    ...(options.modelId ? { modelId: options.modelId } : {}),
    ...(typeof options.modelUpdatedAt === 'number' ? { modelUpdatedAt: options.modelUpdatedAt } : {}),
    ...(typeof options.initialTranscriptAfterSeq === 'number'
      ? { initialTranscriptAfterSeq: options.initialTranscriptAfterSeq }
      : {}),
    ...(options.executionAuthorization ? { executionAuthorization: options.executionAuthorization } : {}),
  };
}

/**
 * The only thrown failures that are a capability statement are a daemon that does
 * not carry the spawn method at all and one too old to open a terminal. A timeout is
 * its own outcome; everything else is transport or machine work that failed after the
 * request went out.
 */
function resolveThrownResumeFailureCode(
  error: unknown,
  code: unknown,
): 'unsupported' | 'resume_failed' | 'timeout' {
  if (code === 'MACHINE_RPC_TIMEOUT') return 'timeout';
  if (code === SPAWN_SESSION_ERROR_CODES.DAEMON_UPGRADE_REQUIRED) return 'unsupported';
  if (isRpcMethodNotAvailableError(error) || isRpcMethodNotFoundError(error)) return 'unsupported';
  return 'resume_failed';
}

/** Reopens a stopped session, which the caller has found inactive, with the conversation it holds, and waits until it is up. */
export async function requestInactiveSessionResume(params: Readonly<{
  credentials: Credentials;
  sessionId: string;
  localId: string;
  rawSession: RawSessionRecord;
  metadata: Record<string, unknown>;
  /** The machine that has the session today, when the caller knows it; else the one the session names. */
  machineId?: string;
  timeoutMs?: number;
}>): Promise<InactiveSessionResumeResult> {
  const archivedAt = (params.rawSession as { archivedAt?: unknown }).archivedAt;
  if (archivedAt !== null && archivedAt !== undefined) {
    return {
      ok: false,
      code: 'session_archived',
      message: 'Archived sessions must be unarchived before resume',
    };
  }
  const rawSessionId = readNonEmptyString(params.rawSession.id);
  if (!rawSessionId || rawSessionId !== params.sessionId) {
    return {
      ok: false,
      code: 'unsupported',
      message: 'The relay answered for another session.',
    };
  }
  const rawMachineId = readNonEmptyString(params.rawSession.machineId);
  const metadataMachineId = readNonEmptyString(params.metadata.machineId);
  if (rawMachineId && metadataMachineId && rawMachineId !== metadataMachineId) {
    return {
      ok: false,
      code: 'unsupported',
      message: 'The session names two different machines, so it cannot be reopened.',
    };
  }
  const machineId = params.machineId ?? rawMachineId ?? metadataMachineId;
  if (!machineId) {
    return {
      ok: false,
      code: 'unsupported',
      message: 'The session does not say which machine it is on, so it cannot be reopened.',
    };
  }

  const options = buildInactiveSessionResumeSpawnOptions({
    sessionId: params.sessionId,
    rawSession: params.rawSession,
    metadata: params.metadata,
    executionAuthorization: {
      provenance: 'user_request',
      requestId: params.localId,
    },
    ...(typeof params.rawSession.seq === 'number' ? { initialTranscriptAfterSeq: params.rawSession.seq } : {}),
  });
  if (!options?.backendTarget) {
    return {
      ok: false,
      code: 'unsupported',
      message: 'The session does not say which agent it ran, or in which folder, so it cannot be reopened.',
    };
  }

  const startedAtMs = Date.now();
  const timeoutMs = typeof params.timeoutMs === 'number'
    && Number.isFinite(params.timeoutMs)
    && params.timeoutMs > 0
    ? params.timeoutMs
    : DEFAULT_SESSION_WEBHOOK_TIMEOUT_MS;

  try {
    await requireTerminalSessionMachine({ credentials: params.credentials, machineId });
    const response = await callMachineRpc({
      credentials: params.credentials,
      machineId,
      method: RPC_METHODS.SPAWN_HAPPY_SESSION,
      request: buildMachineResumeRequest(options, `inactive-session.resume:${params.sessionId}:${params.localId}`),
      timeoutMs,
    });
    const responseSessionId = response && typeof response === 'object'
      ? readNonEmptyString((response as { sessionId?: unknown }).sessionId)
      : null;
    if (
      !response
      || typeof response !== 'object'
      || (response as { type?: unknown }).type !== 'success'
    ) {
      // The machine received the request and answered that it did not start the
      // Session. Whatever it names — a filesystem error, a busy resource, a
      // spawn that died — is this attempt failing, never a capability this
      // Session lacks.
      const message = response && typeof response === 'object' && typeof (response as { errorMessage?: unknown }).errorMessage === 'string'
        ? (response as { errorMessage: string }).errorMessage
        : 'The machine did not reopen the session.';
      return { ok: false, code: 'resume_failed', message };
    }
    if (responseSessionId !== params.sessionId) {
      return {
        ok: false,
        code: 'unsupported',
        message: 'The machine answered for another session.',
      };
    }
    // The start to wait for is the one the machine names: this request may have joined one that was already under way.
    // It names none for a session that is running.
    const startNonce = readNonEmptyString((response as { spawnNonce?: unknown }).spawnNonce);
    if (!startNonce) return { ok: true };

    const remainingTimeoutMs = Math.max(0, timeoutMs - (Date.now() - startedAtMs));
    if (remainingTimeoutMs === 0) {
      return {
        ok: false,
        code: 'timeout',
        message: 'The session was not up in time. It may still open.',
      };
    }
    const ready = await awaitSpawnedSessionId({
      result: {
        type: 'success',
        sessionIdStatus: 'pending',
        spawnNonce: startNonce,
      },
      resolveSpawnSessionByNonce: async (nonce, remainingTimeoutMs) => readSpawnSessionNonceResolution(
        await callMachineRpc({
          credentials: params.credentials,
          machineId,
          method: RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE,
          request: { spawnNonce: nonce },
          timeoutMs: remainingTimeoutMs,
        }),
      ),
      timeoutMs: remainingTimeoutMs,
    });
    if (ready.type !== 'success' || ready.sessionId !== params.sessionId) {
      return {
        ok: false,
        code: ready.type === 'error' && ready.errorCode === SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT
          ? 'timeout'
          // Readiness is resolved only after the machine accepted the spawn, so
          // anything short of it is the started attempt failing.
          : 'resume_failed',
        message: ready.type === 'error'
          ? ready.errorMessage
          : 'The machine answered for another session.',
      };
    }
    return { ok: true };
  } catch (error) {
    const errorCode = error && typeof error === 'object' ? (error as { code?: unknown }).code : null;
    const message = error instanceof Error ? error.message : 'The session could not be reopened.';
    return {
      ok: false,
      code: resolveThrownResumeFailureCode(error, errorCode),
      message,
    };
  }
}
