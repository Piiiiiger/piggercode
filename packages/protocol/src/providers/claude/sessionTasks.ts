import { z } from 'zod';

export const ClaudeTaskEventSchema = z
  .object({
    type: z.string().min(1),
    task_id: z.string().min(1),
    description: z.string().trim().min(1).optional(),
    summary: z.string().trim().min(1).optional(),
    status: z.string().min(1).optional(),
    start_time: z.union([z.string(), z.number()]).optional(),
    end_time: z.union([z.string(), z.number()]).optional(),
  })
  .passthrough();
export type ClaudeTaskEvent = z.infer<typeof ClaudeTaskEventSchema>;

export const ClaudeTodoWriteTodoSchema = z
  .object({
    content: z.string().trim().min(1),
    status: z.string().min(1),
    activeForm: z.string().trim().min(1).optional(),
  })
  .passthrough();
export type ClaudeTodoWriteTodo = z.infer<typeof ClaudeTodoWriteTodoSchema>;

export const ClaudeTaskToolInputSchema = z
  .object({
    taskId: z.union([z.string(), z.number()]).optional(),
    subject: z.string().trim().min(1).optional(),
    title: z.string().trim().min(1).optional(),
    content: z.string().trim().min(1).optional(),
    description: z.string().trim().min(1).optional(),
    activeForm: z.string().trim().min(1).optional(),
    status: z.string().trim().min(1).optional(),
  })
  .passthrough();
export type ClaudeTaskToolInput = z.infer<typeof ClaudeTaskToolInputSchema>;

export const ClaudeTaskToolRecordSchema = ClaudeTaskToolInputSchema.extend({
  id: z.union([z.string(), z.number()]).optional(),
});
export type ClaudeTaskToolRecord = z.infer<typeof ClaudeTaskToolRecordSchema>;

/**
 * Neutral 7-value Claude activity status. This is the canonical vocabulary every Claude-owned
 * surface (work-state task/todo rows AND workflow run/agent snapshots) projects from, so status
 * normalization can never drift across them. Mirrors `SessionWorkflowAgentStatusV1`.
 */
export type ClaudeActivityStatusSignal =
  | 'pending'
  | 'active'
  | 'complete'
  | 'failed'
  | 'blocked'
  | 'cancelled'
  | 'unknown';

/**
 * The single source of truth for Claude task/subagent/progress status normalization.
 *
 * Accepts the full Claude activity vocabulary across task lifecycle events, Task API tool status,
 * and Dynamic Workflow `workflow_agent.state` values (`done`/`running`/`progress`/...). Do NOT add
 * a parallel status table elsewhere.
 */
export function normalizeClaudeActivityStatusSignal(status: unknown, type?: string): ClaudeActivityStatusSignal {
  const normalizedStatus = typeof status === 'string' ? status.trim().toLowerCase() : status;
  if (
    normalizedStatus === 'completed'
    || normalizedStatus === 'complete'
    || normalizedStatus === 'done'
    || normalizedStatus === 'succeeded'
    || normalizedStatus === 'success'
  ) {
    return 'complete';
  }
  if (
    normalizedStatus === 'stopped'
    || normalizedStatus === 'killed'
    || normalizedStatus === 'aborted'
    || normalizedStatus === 'interrupted'
    || normalizedStatus === 'cancelled'
    || normalizedStatus === 'canceled'
  ) return 'cancelled';
  if (normalizedStatus === 'failed' || normalizedStatus === 'error' || normalizedStatus === 'errored') return 'failed';
  if (normalizedStatus === 'blocked') return 'blocked';
  if (normalizedStatus === 'pending') return 'pending';
  if (
    normalizedStatus === 'running'
    || normalizedStatus === 'active'
    || normalizedStatus === 'in_progress'
    || normalizedStatus === 'progress'
    // The state a Dynamic Workflow agent carries from launch until its first progress tick.
    || normalizedStatus === 'start'
    || normalizedStatus === 'started'
    || type === 'task_started'
    || type === 'task_progress'
  ) {
    return 'active';
  }
  return 'unknown';
}

export function normalizeClaudeAgentSdkProviderTaskId(taskId: unknown): string | null {
  if (typeof taskId !== 'string') return null;
  const normalized = taskId.trim();
  return normalized.length > 0 ? normalized : null;
}

export function normalizeClaudeAgentSdkProviderTaskStatus(status: unknown): string | null {
  if (typeof status !== 'string') return null;
  const normalized = status.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

/**
 * The statuses with which Claude acknowledges that a subagent was *launched*.
 *
 * These are not outcomes. Claude Code launches the generic subagent tool asynchronously: the tool
 * result returns within milliseconds carrying `{ isAsync: true, status: 'async_launched', agentId,
 * outputFile }`, the agent then runs for as long as its work takes, and the real outcome arrives
 * separately as a `<task-notification>` routed by the same tool-use id.
 */
const CLAUDE_AGENT_LAUNCH_ACKNOWLEDGEMENT_STATUSES = new Set(['async_launched', 'remote_launched']);

function readClaudeToolResultRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const first = trimmed[0];
    if (first !== '{' && first !== '[') return null;
    try {
      return readClaudeToolResultRecord(JSON.parse(trimmed) as unknown);
    } catch {
      return null;
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/**
 * Does this tool result merely acknowledge that a subagent was launched?
 *
 * The ONE reader for that question, because two packages must agree on it or the roster tells two
 * stories: the CLI's workflow correlation must not terminalize an agent at launch, and the UI's
 * transcript derivation must not draw a live agent as finished. Both see the same provider fact
 * through different envelopes, so the unwrapping lives here too — the transcript normalizer
 * JSON-encodes the raw `toolUseResult` into a string, while the SDK log converter nests the same
 * object under `tool_use_result`.
 *
 * Tolerant by construction: this shape is undocumented provider internals, so anything unrecognised
 * answers `false` (the pre-existing reading) rather than throwing or reclassifying a real result.
 */
export function isClaudeAsyncAgentLaunchToolResult(value: unknown): boolean {
  const record = readClaudeToolResultRecord(value);
  if (!record) return false;

  const status = normalizeClaudeAgentSdkProviderTaskStatus(record.status);
  if (status !== null && CLAUDE_AGENT_LAUNCH_ACKNOWLEDGEMENT_STATUSES.has(status)) return true;

  return isClaudeAsyncAgentLaunchToolResult(record.tool_use_result)
    || isClaudeAsyncAgentLaunchToolResult(record.toolUseResult);
}
