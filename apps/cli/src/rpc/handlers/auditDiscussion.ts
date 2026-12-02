import {
  SESSION_RPC_METHODS,
  SessionAuditAbortRequestV1Schema,
  SessionAuditDecideRequestV1Schema,
  SessionAuditGetRequestV1Schema,
  SessionAuditSetModeRequestV1Schema,
} from '@piggercode/protocol';
import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import type { AuditDiscussionService } from '@/agent/auditDiscussion/AuditDiscussionService';

export function registerSessionAuditRpcHandlers(
  rpcHandlerManager: RpcHandlerRegistrar,
  service: AuditDiscussionService,
): void {
  rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.SESSION_AUDIT_SET_MODE, async (raw: unknown) => {
    const parsed = SessionAuditSetModeRequestV1Schema.safeParse(raw ?? {});
    if (!parsed.success) {
      return {
        ok: false,
        error: parsed.error.issues[0]?.message ?? 'Invalid session.audit.setMode request',
      };
    }
    const updated = await service.setMode(parsed.data.mode);
    return {
      ok: true,
      mode: updated.mode,
      summary: updated.summary,
    };
  });

  rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.SESSION_AUDIT_GET, async (raw: unknown) => {
    const parsed = SessionAuditGetRequestV1Schema.safeParse(raw ?? {});
    if (!parsed.success) {
      return {
        ok: false,
        error: parsed.error.issues[0]?.message ?? 'Invalid session.audit.get request',
      };
    }
    const snap = service.status({ discussionId: parsed.data.discussionId });
    return {
      ok: true,
      mode: service.getMode(),
      summary: service.getSummary(),
      ledger: snap.ledger ?? null,
    };
  });

  rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.SESSION_AUDIT_DECIDE, async (raw: unknown) => {
    const parsed = SessionAuditDecideRequestV1Schema.safeParse(raw ?? {});
    if (!parsed.success) {
      return {
        ok: false,
        error: parsed.error.issues[0]?.message ?? 'Invalid session.audit.decide request',
      };
    }
    const decided = await service.decide(parsed.data);
    return {
      ok: decided.status !== 'conflict_stale_revision' && decided.status !== 'invalid_state' && decided.status !== 'not_found' && decided.status !== 'invalid_decision',
      ...decided,
    };
  });

  rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.SESSION_AUDIT_ABORT, async (raw: unknown) => {
    const parsed = SessionAuditAbortRequestV1Schema.safeParse(raw ?? {});
    if (!parsed.success) {
      return {
        ok: false,
        error: parsed.error.issues[0]?.message ?? 'Invalid session.audit.abort request',
      };
    }
    const aborted = await service.abort(parsed.data);
    return {
      ok: true,
      ...aborted,
    };
  });
}
