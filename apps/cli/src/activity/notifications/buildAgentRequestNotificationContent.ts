import type { AgentRequestKind } from '../../agent/permissions/requestKind';
import type { NotificationTexts } from './notificationTexts';

function firstString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function buildAgentRequestNotificationContent(params: Readonly<{
  kind: AgentRequestKind;
  sessionId: string;
  sessionTitle?: string | null;
  agentDisplayName?: string | null;
  requestId: string;
  toolName: string;
  toolDetails?: string | null;
  texts: NotificationTexts;
}>): Readonly<{ title: string; body: string; data: Record<string, unknown> }> {
  const type = params.kind === 'user_action' ? 'user_action_request' : 'permission_request';
  const title = firstString(params.sessionTitle) ?? firstString(params.sessionId) ?? params.texts.defaultSessionTitle;
  const agentDisplayName = firstString(params.agentDisplayName) ?? params.texts.defaultAgent;
  const toolName = firstString(params.toolName) ?? params.texts.defaultTool;
  const details = typeof params.toolDetails === 'string' && params.toolDetails.trim() ? params.toolDetails.trim() : null;
  const request = params.kind === 'user_action'
    ? params.texts.userActionRequest(agentDisplayName, toolName)
    : params.texts.permissionRequest(agentDisplayName, toolName);
  const body = details ? `${request}\n${details}` : request;

  return {
    title,
    body,
    data: {
      sessionId: params.sessionId,
      requestId: params.requestId,
      tool: params.toolName,
      type,
      kind: params.kind,
    },
  };
}
