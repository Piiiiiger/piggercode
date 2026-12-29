import { z } from 'zod';

/**
 * The status of a background task in a stored `background_task.v1` system record.
 *
 * A persistence contract: a release that does not know a status refuses the whole record, so the
 * list is closed and its order, from admission to outcome, is pinned by a test.
 */
export const AGENT_ACTIVITY_STATUSES_V1 = [
  /** Admitted but not started (a workflow agent still pending, a run accepted but not dispatched). */
  'queued',
  /** Backend booting. An observed cold ACP handshake can take minutes, so this is not `running`. */
  'starting',
  /** Producing work. */
  'running',
  /** Blocked on the human. The only status that escalates. */
  'waiting',
  /** Blocked on a sibling or dependency, not on a person. */
  'blocked',
  'succeeded',
  'failed',
  /** Distinct recovery (raise the budget) from `failed` (read the error). */
  'timedOut',
  /** User- or system-stopped. Never painted as danger. */
  'cancelled',
  /** The source is genuinely ambiguous. Never a fallback for an unmapped known value. */
  'unknown',
] as const;

export const AgentActivityStatusV1Schema = z.enum(AGENT_ACTIVITY_STATUSES_V1);
export type AgentActivityStatusV1 = z.infer<typeof AgentActivityStatusV1Schema>;
