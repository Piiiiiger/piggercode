import { z } from 'zod';

import {
  ConnectedServiceBindingsV1Schema,
  ConnectedServiceIdSchema,
  ConnectedServiceProfileIdSchema,
} from '../connect/connectedServiceBindings.js';

export const TerminalAccountSwitchReasonSchema = z.enum(['exhausted', 'low', 'removed', 'manual', 'priority']);
export type TerminalAccountSwitchReason = z.infer<typeof TerminalAccountSwitchReasonSchema>;

/**
 * User-chosen account assignment for a Codex or Claude conversation (`terminalAccountAssignmentV1` on session
 * metadata): automatic selection among the account's PiggerCode logins, or one of them. Concrete
 * `metadata.connectedServices` holds the active materialized profile.
 *
 * Sessions never run on the server's own CLI login (the owner's decision, 2026-12-14). Apps before that offered it
 * as `mode: 'native'`, and stored sessions and new-session drafts may still hold it: it is read as automatic
 * selection, keeping its time, so every reader (spawn, runner, daemon, app) sees the same thing.
 */
export const TerminalAccountAssignmentV1Schema = z.discriminatedUnion('mode', [
  z.object({
    v: z.literal(1),
    mode: z.literal('auto'),
    assignedAtMs: z.number().int().nonnegative(),
  }),
  z.object({
    v: z.literal(1),
    mode: z.literal('native'),
    assignedAtMs: z.number().int().nonnegative(),
  }),
  z.object({
    v: z.literal(1),
    mode: z.literal('profile'),
    serviceId: ConnectedServiceIdSchema,
    profileId: ConnectedServiceProfileIdSchema,
    assignedAtMs: z.number().int().nonnegative(),
  }),
]).transform((assignment) => (
  assignment.mode === 'native'
    ? { v: 1 as const, mode: 'auto' as const, assignedAtMs: assignment.assignedAtMs }
    : assignment
));
export type TerminalAccountAssignmentV1 = z.output<typeof TerminalAccountAssignmentV1Schema>;

export const TerminalRuntimeAccountSelectionV1Schema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('native') }),
  z.object({
    kind: z.literal('profile'),
    serviceId: ConnectedServiceIdSchema,
    profileId: ConnectedServiceProfileIdSchema,
  }),
]);
export type TerminalRuntimeAccountSelectionV1 = z.infer<typeof TerminalRuntimeAccountSelectionV1Schema>;

/**
 * Banner & switch progress state for native-terminal Codex and Claude sessions (`terminalAccountSwitchV1` on session metadata).
 */
export const TerminalAccountSwitchStateV1Schema = z.object({
  v: z.literal(1),
  state: z.enum(['none', 'waiting', 'needs_confirmation', 'switched', 'all_exhausted', 'failed']),
  serviceId: ConnectedServiceIdSchema.optional(),
  fromAccountId: z.string().trim().min(1).optional(),
  toAccountId: z.string().trim().min(1).optional(),
  reason: TerminalAccountSwitchReasonSchema.optional(),
  waitingFor: z.enum(['idle', 'input', 'draft', 'conversation', 'unknown_input', 'limit_dialog']).optional(),
  earliestResetAtMs: z.number().int().nonnegative().nullable().optional(),
  requestId: z.string().trim().min(1).optional(),
  failure: z.enum(['target_start_failed', 'source_start_failed', 'no_usable_account']).optional(),
  handledAssignedAtMs: z.number().int().nonnegative().optional(),
  updatedAtMs: z.number().int().nonnegative(),
});
export type TerminalAccountSwitchStateV1 = z.infer<typeof TerminalAccountSwitchStateV1Schema>;

/** Session RPC (app to runner): assign an account (`profile`) or return to automatic selection (`auto`). */
export const TERMINAL_ACCOUNT_ASSIGN_RPC_METHOD = 'terminal.accountSwitch.assign';

export const TerminalAccountAssignRequestV1Schema = z.object({
  assignment: TerminalAccountAssignmentV1Schema,
});
export type TerminalAccountAssignRequestV1 = z.infer<typeof TerminalAccountAssignRequestV1Schema>;

export const TerminalAccountAssignResponseV1Schema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), reason: z.enum(['invalid_request', 'stale_assignment', 'not_supported']) }),
]);
export type TerminalAccountAssignResponseV1 = z.infer<typeof TerminalAccountAssignResponseV1Schema>;

/** Session RPC (app to runner): confirm a pending switch waiting on background activity (D9). */
export const TERMINAL_ACCOUNT_SWITCH_CONFIRM_RPC_METHOD = 'terminal.accountSwitch.confirm';

export const TerminalAccountSwitchConfirmRequestV1Schema = z.object({
  requestId: z.string().trim().min(1),
});
export type TerminalAccountSwitchConfirmRequestV1 = z.infer<typeof TerminalAccountSwitchConfirmRequestV1Schema>;

export const TerminalAccountSwitchConfirmResponseV1Schema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), reason: z.enum(['no_request', 'stale_request', 'not_supported']) }),
]);
export type TerminalAccountSwitchConfirmResponseV1 = z.infer<typeof TerminalAccountSwitchConfirmResponseV1Schema>;

export const TerminalAccountSwitchRequestV1Schema = z.object({
  requestId: z.string().trim().min(1),
  toSelection: TerminalRuntimeAccountSelectionV1Schema,
  reason: TerminalAccountSwitchReasonSchema,
});
export type TerminalAccountSwitchRequestV1 = z.infer<typeof TerminalAccountSwitchRequestV1Schema>;

export const TerminalAccountDecisionV1Schema = z.object({
  action: z.enum(['none', 'switch', 'all_exhausted', 'recovered', 'stop_removed']),
  request: TerminalAccountSwitchRequestV1Schema.optional(),
  earliestResetAtMs: z.number().int().nonnegative().nullable().optional(),
  continuationPrompt: z.string().min(1).optional(),
  handledAssignedAtMs: z.number().int().nonnegative().optional(),
});
export type TerminalAccountDecisionV1 = z.infer<typeof TerminalAccountDecisionV1Schema>;

export const TerminalAccountSessionRequestV1Schema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('signals'),
    sessionId: z.string().trim().min(1),
    runnerPid: z.number().int().positive(),
    agentId: z.enum(['codex', 'claude']),
    childEpoch: z.number().int().positive(),
    currentSelection: TerminalRuntimeAccountSelectionV1Schema,
    conversationId: z.string().trim().min(1).nullable(),
    transcriptExists: z.boolean(),
    limitHit: z.boolean(),
    assignment: TerminalAccountAssignmentV1Schema.optional(),
    handledAssignedAtMs: z.number().int().nonnegative().optional(),
  }),
  z.object({
    kind: z.literal('prepare_switch'),
    sessionId: z.string().trim().min(1),
    runnerPid: z.number().int().positive(),
    agentId: z.enum(['codex', 'claude']),
    requestId: z.string().trim().min(1),
    toSelection: TerminalRuntimeAccountSelectionV1Schema.optional(),
    isRollback: z.boolean().optional(),
    conversationId: z.string().trim().min(1).nullable(),
    transcriptExists: z.boolean(),
    cwd: z.string().trim().min(1),
  }),
  z.object({
    kind: z.literal('commit_switch'),
    sessionId: z.string().trim().min(1),
    runnerPid: z.number().int().positive(),
    requestId: z.string().trim().min(1),
  }),
  z.object({
    kind: z.literal('abort_switch'),
    sessionId: z.string().trim().min(1),
    runnerPid: z.number().int().positive(),
    requestId: z.string().trim().min(1),
  }),
  z.object({
    kind: z.literal('result'),
    sessionId: z.string().trim().min(1),
    runnerPid: z.number().int().positive(),
    requestId: z.string().trim().min(1),
    outcome: z.enum(['switched', 'target_failed', 'source_failed', 'abandoned']),
  }),
  z.object({
    kind: z.literal('ended'),
    sessionId: z.string().trim().min(1),
    runnerPid: z.number().int().positive(),
  }),
]);
export type TerminalAccountSessionRequestV1 = z.infer<typeof TerminalAccountSessionRequestV1Schema>;

export const TerminalAccountSessionResponseV1Schema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    decision: TerminalAccountDecisionV1Schema.optional(),
    preparedEnv: z.record(z.string(), z.string()).optional(),
    targetSelection: TerminalRuntimeAccountSelectionV1Schema.optional(),
    recoverySelection: TerminalRuntimeAccountSelectionV1Schema.nullable().optional(),
    sourceRemoved: z.boolean().optional(),
    handledAssignedAtMs: z.number().int().nonnegative().optional(),
  }),
  z.object({
    ok: z.literal(false),
    errorCode: z.string().trim().min(1),
    handledAssignedAtMs: z.number().int().nonnegative().optional(),
  }),
]);
export type TerminalAccountSessionResponseV1 = z.infer<typeof TerminalAccountSessionResponseV1Schema>;

/**
 * A Codex or Claude launch the daemon does not start itself (an execution run, or the agent typed in a terminal)
 * asks the daemon which PiggerCode account it runs on, when nothing chose one: the daemon's terminal account
 * broker decides, as for the sessions it starts.
 */
export const TerminalAccountLaunchRequestV1Schema = z.object({
  agentId: z.enum(['codex', 'claude']),
  /** One per launch; the daemon counts the launch against the chosen account for a while. */
  launchKey: z.string().trim().min(1),
  assignment: TerminalAccountAssignmentV1Schema.optional(),
});
export type TerminalAccountLaunchRequestV1 = z.infer<typeof TerminalAccountLaunchRequestV1Schema>;

export const TerminalAccountLaunchResponseV1Schema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), bindings: ConnectedServiceBindingsV1Schema }),
  /** No account can run it now; `errorMessage` says why, for the person starting it. */
  z.object({ ok: z.literal(false), errorCode: z.string().trim().min(1), errorMessage: z.string().trim().min(1) }),
]);
export type TerminalAccountLaunchResponseV1 = z.infer<typeof TerminalAccountLaunchResponseV1Schema>;
