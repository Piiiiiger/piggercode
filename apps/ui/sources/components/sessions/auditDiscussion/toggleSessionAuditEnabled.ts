import { RPC_ERROR_CODES, type SessionAuditMode } from '@piggercode/protocol';

import { reconnectTerminalSessionForAuditMode } from '@/components/sessions/nativeTerminal/openSessionAsTerminal';
import { Modal } from '@/modal';
import { storage } from '@/sync/domains/state/storage';
import { sessionAuditSetMode } from '@/sync/ops/sessionAuditDiscussion';
import { t } from '@/text';
import { describeFailure } from '@/utils/errors/describeFailure';

function isLegacyRunnerMissingAuditRpc(result: Readonly<{ error: string; errorCode?: string }>): boolean {
  if (result.errorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) return true;
  return /method not available|not registered|unsupported/iu.test(result.error);
}

/**
 * Toggles Audit Discussion ON (`mode: 'on'`) or OFF (`mode: 'off'`) for a session.
 * If the running session's CLI runner predates Audit Discussion (`METHOD_NOT_AVAILABLE`),
 * seamlessly stops the legacy runner and reopens the same conversation on the upgraded CLI.
 */
export async function toggleSessionAuditEnabled(params: Readonly<{
  sessionId: string;
  enabled: boolean;
  serverId?: string | null;
}>): Promise<boolean> {
  const nextMode: SessionAuditMode = params.enabled ? 'on' : 'off';
  const res = await sessionAuditSetMode(
    params.sessionId,
    { mode: nextMode },
    { serverId: params.serverId },
  );
  if (res.ok) return true;

  const session = storage.getState().sessions[params.sessionId];
  if (session?.active === true && isLegacyRunnerMissingAuditRpc(res)) {
    return reconnectTerminalSessionForAuditMode({
      sessionId: params.sessionId,
      serverId: params.serverId ?? null,
      auditDiscussionMode: nextMode,
    });
  }

  Modal.alert(t('common.error'), describeFailure(t('auditDiscussion.errors.toggleFailed'), res));
  return false;
}
