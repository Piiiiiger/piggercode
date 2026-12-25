import { isClaudeAsyncAgentLaunchToolResult, normalizeClaudeActivityStatusSignal, type ClaudeActivityStatusSignal } from '@piggercode/protocol';

import { parseClaudeTaskNotificationXml } from './claudeTaskNotificationXml';
import { RawJSONLinesSchema, type RawJSONLines } from '../types';

/** A child agent that Claude started, woke again, or gave up because the user had stopped it. */
type ClaudeChildAgentEnvelope = Readonly<{
  subtype: 'async-launch' | 'agent-resume' | 'agent-stopped';
  taskId: string;
}>;

export type ClaudeTaskLifecycleEnvelope =
  | (ClaudeChildAgentEnvelope & Readonly<{ sourceSessionId?: string }>)
  | Readonly<{
    subtype: 'task_notification';
    taskId: string | null;
    toolUseId: string | null;
    status: ClaudeActivityStatusSignal;
    summary?: string;
    result?: string;
    sourceSessionId?: string;
  }>;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readToolResultBlock(row: Record<string, unknown>): Record<string, unknown> | null {
  const content = record(row.message)?.content;
  return Array.isArray(content) ? content.map(record).find(block => block?.type === 'tool_result') ?? null : null;
}

function isErrorResponse(response: Record<string, unknown>): boolean {
  return response.success === false || response.is_error === true || response.isError === true || response.error != null;
}

/** What a tool's own response says about a child agent. */
function readChildAgentResponse(row: Record<string, unknown>): ClaudeChildAgentEnvelope | null {
  const response = record(row.toolUseResult ?? row.tool_use_result);
  if (!response) return null;
  const toolResult = readToolResultBlock(row);
  // Claude 2.1.296 explicitly reports a user-stopped child in a failed SendMessage
  // response, without a later task notification. Read native response metadata only;
  // ordinary text or an arbitrary failed delivery cannot prove cancellation.
  const stoppedTaskId = response.success === false && text(toolResult?.tool_use_id)
    ? /^Agent (\S+) was stopped by the user and won't be resumed\./.exec(text(response.message) ?? '')?.[1]
    : undefined;
  if (stoppedTaskId) return { subtype: 'agent-stopped', taskId: stoppedTaskId };
  const resumedAgentId = text(response.resumedAgentId ?? response.resumed_agent_id);
  if (resumedAgentId && !isErrorResponse(response)
    && !['failed', 'error', 'denied', 'rejected'].includes(text(response.status)?.toLowerCase() ?? '')) {
    // Claude returns this field only for detached asynchronous resumes, even for a formerly foreground child.
    return { subtype: 'agent-resume', taskId: resumedAgentId };
  }
  if (!isClaudeAsyncAgentLaunchToolResult(response) || toolResult?.is_error === true || isErrorResponse(response)) return null;
  const launchedId = text(response.agentId ?? response.agent_id ?? response.taskId ?? response.task_id);
  return launchedId ? { subtype: 'async-launch', taskId: launchedId } : null;
}

/** Native task envelopes share one identity/status reader across the live stream and stored transcripts. */
export function readClaudeTaskLifecycleEnvelope(value: unknown): ClaudeTaskLifecycleEnvelope | null {
  const row = record(value);
  if (!row) return null;
  // Native queue-operation records omit origin/mode and also log ordinary queued prompts.
  if (row.type === 'queue-operation') return null;
  const attachment = row.type === 'attachment' ? record(row.attachment) : null;
  const origin = record(row.origin) ?? (attachment?.type === 'queued_command' ? record(attachment.origin) : null);
  const sourceSessionId = text(row.session_id ?? row.sessionId);
  const source = sourceSessionId ? { sourceSessionId } : {};
  if (row.type === 'system' && row.subtype === 'task_notification') {
    const taskId = text(row.task_id);
    if (!taskId) return null;
    const summary = text(row.summary);
    return { subtype: 'task_notification', taskId, toolUseId: text(row.tool_use_id),
      status: normalizeClaudeActivityStatusSignal(row.status, 'task_notification'),
      ...(summary ? { summary } : {}), ...source };
  }
  const childAgent = row.type === 'user' ? readChildAgentResponse(row) : null;
  if (childAgent) return { ...childAgent, ...source };
  // SubagentHandback delivers a report before execution necessarily settles (Claude 2.1.291).
  if (origin?.kind === 'peer' && origin.handback === true) return null;
  // Lifecycle decisions require native delivery provenance; presentation can still inspect copied XML.
  const nativeNotification = origin?.kind === 'task-notification'
    || (attachment?.type === 'queued_command' && attachment.commandMode === 'task-notification');
  if (!nativeNotification) return null;
  const xml = parseClaudeTaskNotificationXml(value);
  const notificationOrigin = origin?.kind === 'task-notification' ? origin : null;
  if (!xml && !notificationOrigin) return null;
  const summary = text(notificationOrigin?.summary) ?? xml?.summary;
  const result = text(notificationOrigin?.result) ?? xml?.result;
  return {
    subtype: 'task_notification',
    taskId: text(notificationOrigin?.taskId ?? notificationOrigin?.task_id) ?? xml?.taskId ?? null,
    toolUseId: text(notificationOrigin?.toolUseId ?? notificationOrigin?.tool_use_id) ?? xml?.toolUseId ?? null,
    status: normalizeClaudeActivityStatusSignal(notificationOrigin?.status ?? xml?.status, 'task_notification'),
    ...(summary ? { summary } : {}),
    ...(result ? { result } : {}),
    ...source,
  };
}

/** Project an authenticated settled notification onto its original conversation tool call. */
export function projectClaudeTaskNotificationToolResult(value: unknown): RawJSONLines | null {
  const row = record(value);
  const notification = readClaudeTaskLifecycleEnvelope(value);
  if (!row || row.isSidechain === true || notification?.subtype !== 'task_notification'
    || !['complete', 'failed', 'cancelled'].includes(notification.status)) return null;
  const toolUseId = notification.toolUseId;
  if (!toolUseId || !text(row.uuid)) return null;
  const result = notification.result ?? notification.summary ?? notification.status;
  // Released scanner rows already contain the findings, but do not carry origin.result.
  // Preserve only the result for this authenticated tool identity when reprojecting it.
  const content = record(row.message)?.content;
  const existingResult = Array.isArray(content) ? content.map(record).find(block =>
    block?.type === 'tool_result' && text(block.tool_use_id) === toolUseId) : null;
  const nativeOrigin = record(row.origin) ?? record(record(row.attachment)?.origin);
  const { attachment: _attachment, rendered: _rendered, isMeta: _isMeta,
    toolUseResult: _toolUseResult, tool_use_result: _toolUseResultSnake, ...base } = row;
  const projected = RawJSONLinesSchema.safeParse({
    ...base,
    type: 'user',
    origin: { ...nativeOrigin, kind: 'task-notification', taskId: notification.taskId,
      toolUseId, status: notification.status === 'complete' ? 'completed' : notification.status === 'cancelled' ? 'stopped' : 'failed', result },
    ...(notification.status === 'complete' ? {} : { toolUseResult: { status: notification.status, result } }),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId,
      content: existingResult?.content ?? [{ type: 'text', text: result }], is_error: notification.status !== 'complete' }] },
  });
  return projected.success ? projected.data : null;
}
