import type {
  SessionAuditAbortRequestV1,
  SessionAuditDecideRequestV1,
  SessionAuditGetRequestV1,
  SessionAuditGetResponseV1,
  SessionAuditMode,
  SessionAuditSetModeResponseV1,
} from '@piggercode/protocol';
import { RPC_ERROR_CODES, SESSION_RPC_METHODS } from '@piggercode/protocol/rpc';

import { canUseSessionRpc } from '@/sync/ops/sessionMachineTarget';
import { resolvePreferredServerIdForSessionId } from '@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId';
import { sessionRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc';

export type SessionAuditRpcErrorResult = Readonly<{
  ok: false;
  error: string;
  errorCode?: string;
}>;

export type SessionAuditSetModeResult = SessionAuditSetModeResponseV1 | SessionAuditRpcErrorResult;
export type SessionAuditGetResult = SessionAuditGetResponseV1 | SessionAuditRpcErrorResult;
export type SessionAuditMutationResult =
  | (Record<string, unknown> & Readonly<{ ok: true; status: string }>)
  | SessionAuditRpcErrorResult;

function createUnavailableResult(): SessionAuditRpcErrorResult {
  return {
    ok: false,
    error: 'Session RPC unavailable for inactive session',
    errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
  };
}

function normalizeRpcError(raw: unknown): SessionAuditRpcErrorResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (record.ok === false || typeof record.error === 'string') {
    return {
      ok: false,
      error: typeof record.error === 'string' ? record.error : 'Session audit RPC failed',
      ...(typeof record.errorCode === 'string' ? { errorCode: record.errorCode } : {}),
    };
  }
  return null;
}

export async function sessionAuditSetMode(
  sessionId: string,
  params: Readonly<{ mode: SessionAuditMode }>,
  opts?: Readonly<{ serverId?: string | null }>,
): Promise<SessionAuditSetModeResult> {
  if (!canUseSessionRpc(sessionId)) return createUnavailableResult();
  const serverId = opts?.serverId ?? resolvePreferredServerIdForSessionId(sessionId);
  try {
    const res = await sessionRpcWithServerScope<SessionAuditSetModeResponseV1, { mode: SessionAuditMode }>({
      sessionId,
      serverId,
      method: SESSION_RPC_METHODS.SESSION_AUDIT_SET_MODE,
      payload: { mode: params.mode },
    });
    return normalizeRpcError(res) ?? res;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function sessionAuditGet(
  sessionId: string,
  request: SessionAuditGetRequestV1 = {},
  opts?: Readonly<{ serverId?: string | null }>,
): Promise<SessionAuditGetResult> {
  if (!canUseSessionRpc(sessionId)) return createUnavailableResult();
  const serverId = opts?.serverId ?? resolvePreferredServerIdForSessionId(sessionId);
  try {
    const res = await sessionRpcWithServerScope<SessionAuditGetResponseV1, SessionAuditGetRequestV1>({
      sessionId,
      serverId,
      method: SESSION_RPC_METHODS.SESSION_AUDIT_GET,
      payload: request,
    });
    return normalizeRpcError(res) ?? res;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function sessionAuditDecide(
  sessionId: string,
  request: SessionAuditDecideRequestV1,
  opts?: Readonly<{ serverId?: string | null }>,
): Promise<SessionAuditMutationResult> {
  if (!canUseSessionRpc(sessionId)) return createUnavailableResult();
  const serverId = opts?.serverId ?? resolvePreferredServerIdForSessionId(sessionId);
  try {
    const res = await sessionRpcWithServerScope<
      Record<string, unknown> & { ok: true; status: string },
      SessionAuditDecideRequestV1
    >({
      sessionId,
      serverId,
      method: SESSION_RPC_METHODS.SESSION_AUDIT_DECIDE,
      payload: request,
    });
    return normalizeRpcError(res) ?? res;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function sessionAuditAbort(
  sessionId: string,
  request: SessionAuditAbortRequestV1 = {},
  opts?: Readonly<{ serverId?: string | null }>,
): Promise<SessionAuditMutationResult> {
  if (!canUseSessionRpc(sessionId)) return createUnavailableResult();
  const serverId = opts?.serverId ?? resolvePreferredServerIdForSessionId(sessionId);
  try {
    const res = await sessionRpcWithServerScope<
      Record<string, unknown> & { ok: true; status: string },
      SessionAuditAbortRequestV1
    >({
      sessionId,
      serverId,
      method: SESSION_RPC_METHODS.SESSION_AUDIT_ABORT,
      payload: request,
    });
    return normalizeRpcError(res) ?? res;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
