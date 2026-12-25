/**
 * Whether a typed Claude `task_started` proves work that runs in the background, and so keeps the
 * turn open.
 *
 * It is a DENYLIST: the SDK's type names drift (`subagent`, `local_agent`, `local_workflow`, ...),
 * and an allowlist silently stops counting real work the moment a new name appears. A denylist
 * fails the other way: an unrecognised name counts as live detached work, which is the honest
 * default for a task the provider has told us started.
 */
export type ClaudeProviderTaskAdmission = 'admit' | 'known-only';

/**
 * An agent-flavoured type alone cannot distinguish a foreground invocation from background work.
 * Missing/false background evidence therefore stays known-only, relying on a proved async launch
 * or resume. Native local_agent frames with is_backgrounded=true admit directly.
 * `local_workflow` is deliberately absent: its typed start already proves detached work.
 */
const FOREGROUND_OR_BACKGROUND_TASK_TYPES: ReadonlySet<string> = new Set([
  'agent',
  'local_agent',
  'remote_agent',
  'subagent',
]);

/** Provider bookkeeping that is not activity at all. */
const BOOKKEEPING_TASK_TYPES: ReadonlySet<string> = new Set([
  'plan',
  'dream',
]);

function normalizeTaskType(taskType: string | null | undefined): string | null {
  if (typeof taskType !== 'string') return null;
  const trimmed = taskType.trim().toLowerCase();
  return trimmed === '' ? null : trimmed;
}

/** `null` (no `task_type` on the payload) stays `known-only`: nothing says that the work is detached. */
export function resolveClaudeProviderTaskAdmission(
  taskType: string | null | undefined,
  isBackgrounded?: boolean,
): ClaudeProviderTaskAdmission {
  const normalized = normalizeTaskType(taskType);
  if (normalized === null) return 'known-only';
  // Current native SDK frames explicitly distinguish background local agents from foreground ones.
  if (normalized === 'local_agent' && isBackgrounded === true) return 'admit';
  if (FOREGROUND_OR_BACKGROUND_TASK_TYPES.has(normalized)) return 'known-only';
  if (BOOKKEEPING_TASK_TYPES.has(normalized)) return 'known-only';
  return 'admit';
}
