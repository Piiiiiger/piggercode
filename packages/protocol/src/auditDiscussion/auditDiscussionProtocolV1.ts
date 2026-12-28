import { z } from 'zod';

import {
  AuditAgentIdSchema,
  AuditImportanceTierSchema,
  SessionAuditModeSchema,
} from './auditDiscussionSettingsV1.js';

export const AUDIT_DISCUSSION_STATUSES = [
  'running',
  'awaiting_primary',
  'awaiting_user',
  'converged',
  'incomplete',
  'aborted',
] as const;
export const AuditDiscussionStatusSchema = z.enum(AUDIT_DISCUSSION_STATUSES);
export type AuditDiscussionStatus = z.infer<typeof AuditDiscussionStatusSchema>;

export const AUDIT_POINT_SEVERITIES = ['blocker', 'major', 'minor'] as const;
export const AuditPointSeveritySchema = z.enum(AUDIT_POINT_SEVERITIES);
export type AuditPointSeverity = z.infer<typeof AuditPointSeveritySchema>;

export const AUDIT_POINT_STATUSES = ['open', 'resolved', 'disputed', 'user_decided'] as const;
export const AuditPointStatusSchema = z.enum(AUDIT_POINT_STATUSES);
export type AuditPointStatus = z.infer<typeof AuditPointStatusSchema>;

export const AUDIT_PRIMARY_ACTIONS = ['revise', 'defend', 'ask_user'] as const;
export const AuditPrimaryActionSchema = z.enum(AUDIT_PRIMARY_ACTIONS);
export type AuditPrimaryAction = z.infer<typeof AuditPrimaryActionSchema>;

export const AUDIT_USER_DECISION_KINDS = [
  'accept_primary',
  'accept_auditor',
  'custom_directive',
] as const;
export const AuditUserDecisionKindSchema = z.enum(AUDIT_USER_DECISION_KINDS);
export type AuditUserDecisionKind = z.infer<typeof AuditUserDecisionKindSchema>;

export const AUDIT_BADGE_CODES = [
  'same_provider_adversarial',
  'preset_fallback_to_auto',
  'cross_provider_fallback',
  'quota_unknown',
] as const;
export const AuditBadgeCodeSchema = z.enum(AUDIT_BADGE_CODES);
export type AuditBadgeCode = z.infer<typeof AuditBadgeCodeSchema>;

export const AUDIT_WAIT_MAX_TIMEOUT_SECONDS = 45 as const;
export const AUDIT_COMMITTED_MUTATIONS_MAX = 64 as const;
export const AUDIT_RECENT_ARCHIVED_MAX = 5 as const;

export const SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY = 'auditDiscussionModeV1' as const;
export const SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY = 'auditDiscussionSummaryV1' as const;

export const AuditEvidenceRefV1Schema = z
  .object({
    path: z.string().trim().min(1).max(1024),
    lineStart: z.number().int().min(1),
    lineEnd: z.number().int().min(1),
  })
  .passthrough()
  .superRefine((value, ctx) => {
    if (value.lineEnd < value.lineStart) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['lineEnd'],
        message: 'lineEnd must be greater than or equal to lineStart',
      });
    }
  });
export type AuditEvidenceRefV1 = z.infer<typeof AuditEvidenceRefV1Schema>;

export const AuditBriefV1Schema = z
  .object({
    kind: z.enum(['proposal', 'diff']),
    /** The topic the user reads in the app. `goal` and `summary` are written for the auditor. CLI <= 0.3.86 sent none. */
    title: z.string().trim().min(1).max(500).optional(),
    goal: z.string().trim().min(1).max(8_000),
    ownerPaths: z.array(z.string().trim().min(1).max(1024)).max(100).default([]),
    summary: z.string().trim().min(1).max(32_000),
    risksOrAssumptions: z.array(z.string().trim().min(1).max(4_000)).max(50).default([]),
  })
  .passthrough();
export type AuditBriefV1 = z.infer<typeof AuditBriefV1Schema>;

export const AuditParticipantRecordV1Schema = z
  .object({
    slotId: z.string().trim().min(1).max(64),
    requestedAgentId: AuditAgentIdSchema,
    effectiveAgentId: AuditAgentIdSchema,
    effectiveModelId: z.string().nullable().default(null),
    effectiveReasoningEffort: z.string().nullable().optional(),
    accountId: z.string().nullable().optional(),
    sameProviderAdversarial: z.boolean().default(false),
    badges: z.array(AuditBadgeCodeSchema).default([]),
    fallbackReason: z.string().nullable().optional(),
    /** What this auditor concluded in its round, in its own words. Absent when its answer could not be read, and from CLI <= 0.3.86. */
    conclusion: z.string().trim().min(1).optional(),
  })
  .passthrough();
export type AuditParticipantRecordV1 = z.infer<typeof AuditParticipantRecordV1Schema>;

export const AuditPrimaryReplyEntryV1Schema = z
  .object({
    round: z.number().int().min(1),
    action: AuditPrimaryActionSchema,
    deltaSummary: z.string().min(1).max(16_000).optional(),
    rationale: z.string().min(1).max(16_000).optional(),
    evidenceRefs: z.array(AuditEvidenceRefV1Schema).max(30).optional(),
    question: z.string().min(1).max(4_000).optional(),
    options: z.array(z.string().min(1).max(1_000)).min(2).max(6).optional(),
    atMs: z.number().finite(),
  })
  .passthrough();
export type AuditPrimaryReplyEntryV1 = z.infer<typeof AuditPrimaryReplyEntryV1Schema>;

export const AuditPrimaryReplyItemInputV1Schema = z
  .object({
    pointId: z.string().trim().min(1).max(64),
    action: AuditPrimaryActionSchema,
    deltaSummary: z.string().trim().min(1).max(16_000).optional(),
    rationale: z.string().trim().min(1).max(16_000).optional(),
    evidenceRefs: z.array(AuditEvidenceRefV1Schema).max(30).optional(),
    question: z.string().trim().min(1).max(4_000).optional(),
    options: z.array(z.string().trim().min(1).max(1_000)).min(2).max(6).optional(),
  })
  .passthrough()
  .superRefine((value, ctx) => {
    if (value.action === 'revise' && (!value.deltaSummary || value.deltaSummary.trim().length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['deltaSummary'],
        message: 'revise requires a non-empty deltaSummary',
      });
    }
    if (value.action === 'defend') {
      if (!value.rationale || value.rationale.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rationale'],
          message: 'defend requires a non-empty rationale',
        });
      }
      if (!value.evidenceRefs || value.evidenceRefs.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['evidenceRefs'],
          message: 'defend requires at least one workspace evidenceRef',
        });
      }
    }
    if (value.action === 'ask_user') {
      if (!value.question || value.question.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['question'],
          message: 'ask_user requires a non-empty question',
        });
      }
      if (!value.options || value.options.length < 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['options'],
          message: 'ask_user requires at least two options',
        });
      }
    }
  });
export type AuditPrimaryReplyItemInputV1 = z.infer<typeof AuditPrimaryReplyItemInputV1Schema>;

export const AuditAuditorVerdictEntryV1Schema = z
  .object({
    round: z.number().int().min(1),
    slotId: z.string().trim().min(1).max(64),
    agentId: AuditAgentIdSchema,
    verdict: z.enum(['accept', 'contest']),
    rationale: z.string().trim().min(1).max(16_000),
    evidenceRefs: z.array(AuditEvidenceRefV1Schema).max(30).default([]),
    deletionTestNote: z.string().max(4_000).optional(),
    atMs: z.number().finite(),
  })
  .passthrough();
export type AuditAuditorVerdictEntryV1 = z.infer<typeof AuditAuditorVerdictEntryV1Schema>;

export const AuditUserPointDecisionV1Schema = z
  .object({
    pointId: z.string().trim().min(1).max(64),
    decision: AuditUserDecisionKindSchema,
    customDirective: z.string().trim().min(1).max(8_000).optional(),
    decidedAtMs: z.number().finite(),
  })
  .passthrough()
  .superRefine((value, ctx) => {
    if (
      value.decision === 'custom_directive'
      && (!value.customDirective || value.customDirective.trim().length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['customDirective'],
        message: 'custom_directive requires non-empty customDirective text',
      });
    }
  });
export type AuditUserPointDecisionV1 = z.infer<typeof AuditUserPointDecisionV1Schema>;

export const AuditDiscussionPointV1Schema = z
  .object({
    pointId: z.string().trim().min(1).max(64),
    createdRound: z.number().int().min(1),
    raisedBySlotId: z.string().trim().min(1).max(64),
    raisedByAgentId: AuditAgentIdSchema,
    severity: AuditPointSeveritySchema,
    title: z.string().trim().min(1).max(500),
    claim: z.string().trim().min(1).max(16_000),
    evidenceRefs: z.array(AuditEvidenceRefV1Schema).max(30).default([]),
    anchoredDeltaSummary: z.string().max(4_000).nullable().optional(),
    status: AuditPointStatusSchema,
    primaryReplies: z.array(AuditPrimaryReplyEntryV1Schema).default([]),
    auditorVerdicts: z.array(AuditAuditorVerdictEntryV1Schema).default([]),
    userDecision: AuditUserPointDecisionV1Schema.nullable().default(null),
  })
  .passthrough();
export type AuditDiscussionPointV1 = z.infer<typeof AuditDiscussionPointV1Schema>;

/** Opens the note of a round that ended with its session, not with an auditor's failure. Released ledgers contain it. */
export const AUDIT_ROUND_INTERRUPTED_NOTE = 'Session reopened after interrupted';

export const AuditRoundRecordV1Schema = z
  .object({
    round: z.number().int().min(1),
    startedAtMs: z.number().finite(),
    completedAtMs: z.number().finite().nullable(),
    deltaSummary: z.string().nullable().default(null),
    participants: z.array(AuditParticipantRecordV1Schema).default([]),
    noMaterialIssues: z.boolean().default(false),
    failureNotes: z.array(z.string()).default([]),
  })
  .passthrough();
export type AuditRoundRecordV1 = z.infer<typeof AuditRoundRecordV1Schema>;

export const AuditReserveAuthorizationV1Schema = z
  .object({
    round: z.number().int().min(1),
    accountId: z.string().trim().min(1).max(200),
    agentId: AuditAgentIdSchema,
    lowestRemainingPercent: z.number().finite(),
  })
  .passthrough();
export type AuditReserveAuthorizationV1 = z.infer<typeof AuditReserveAuthorizationV1Schema>;

export const AuditPendingUserActionV1Schema = z
  .object({
    reason: z.enum(['disagreement', 'reserve_guard']),
    openPointIds: z.array(z.string()).default([]),
    reserveAuthorization: AuditReserveAuthorizationV1Schema.optional(),
  })
  .passthrough();
export type AuditPendingUserActionV1 = z.infer<typeof AuditPendingUserActionV1Schema>;

export const AuditCommittedMutationV1Schema = z
  .object({
    idempotencyKey: z.string().trim().min(1).max(200),
    op: z.enum(['start', 'reply', 'ack', 'decide']),
    resultingRevision: z.number().int().min(0),
    responseSnapshot: z.record(z.string(), z.unknown()),
    atMs: z.number().finite(),
  })
  .passthrough();
export type AuditCommittedMutationV1 = z.infer<typeof AuditCommittedMutationV1Schema>;

export const AuditDiscussionLedgerV1Schema = z
  .object({
    v: z.literal(1),
    sessionId: z.string().trim().min(1),
    primaryAgentId: AuditAgentIdSchema,
    discussionId: z.string().trim().min(1),
    revision: z.number().int().min(1),
    tier: AuditImportanceTierSchema,
    round: z.number().int().min(1),
    maxRounds: z.number().int().min(1),
    status: AuditDiscussionStatusSchema,
    brief: AuditBriefV1Schema,
    participants: z.array(AuditParticipantRecordV1Schema).default([]),
    roundsHistory: z.array(AuditRoundRecordV1Schema).default([]),
    points: z.array(AuditDiscussionPointV1Schema).default([]),
    pendingUserAction: AuditPendingUserActionV1Schema.nullable().default(null),
    approvedReserveKeys: z.array(z.string()).default([]),
    finalDirective: z.string().nullable().default(null),
    directiveRevision: z.number().int().min(1).nullable().default(null),
    ackedDirectiveRevision: z.number().int().min(1).nullable().default(null),
    committedMutations: z.array(AuditCommittedMutationV1Schema).default([]),
    createdAtMs: z.number().finite(),
    updatedAtMs: z.number().finite(),
  })
  .passthrough();
export type AuditDiscussionLedgerV1 = z.infer<typeof AuditDiscussionLedgerV1Schema>;

/** One auditor slot: the last conclusion given in it with its round, or `round: null` and who held it last. */
export type AuditSlotConclusionV1 = Readonly<{ participant: AuditParticipantRecordV1; round: number | null }>;

/**
 * Every auditor slot with its last conclusion. Another agent may hold a slot in the next round, so a conclusion comes
 * with the participant recorded in its own round, never with the slot's present holder.
 */
export function collectAuditSlotConclusions(
  ledger: Pick<AuditDiscussionLedgerV1, 'participants' | 'roundsHistory'>,
): AuditSlotConclusionV1[] {
  const bySlot = new Map<string, AuditSlotConclusionV1>();
  for (const participant of ledger.participants) bySlot.set(participant.slotId, { participant, round: null });
  for (const { round, participants } of ledger.roundsHistory) {
    for (const participant of participants) {
      if (participant.conclusion) bySlot.set(participant.slotId, { participant, round });
    }
  }
  return Array.from(bySlot.values());
}

/**
 * Disagreements left for the user: unresolved blocker/major points whose latest primary reply is `defend`, with no
 * auditor `contest` after it. A revision (adopted), an unanswered point, or a defence contested again before the
 * primary could answer (an interrupted discussion) is unfinished work, not a disagreement.
 */
export function collectDisputedActionablePointIds(points: readonly AuditDiscussionPointV1[]): string[] {
  return points
    .filter((p) => {
      if (p.severity !== 'blocker' && p.severity !== 'major') return false;
      if (p.status !== 'open' && p.status !== 'disputed') return false;
      const lastReply = p.primaryReplies[p.primaryReplies.length - 1];
      if (lastReply?.action !== 'defend') return false;
      return !p.auditorVerdicts.some((v) => v.verdict === 'contest' && v.round > lastReply.round);
    })
    .map((p) => p.pointId);
}

export type AuditUserQuestionV1 = Readonly<{
  pointId: string;
  question: string;
  options: readonly string[];
}>;

/** What the primary put to the user, except where CLI <= 0.3.67 already recorded the user's decision. */
export function collectQuestionsForUser(points: readonly AuditDiscussionPointV1[]): AuditUserQuestionV1[] {
  const questions: AuditUserQuestionV1[] = [];
  for (const point of points) {
    if (point.status === 'user_decided') continue;
    const lastReply = point.primaryReplies[point.primaryReplies.length - 1];
    if (
      lastReply?.action === 'ask_user'
      && typeof lastReply.question === 'string'
      && lastReply.question.trim().length > 0
      && Array.isArray(lastReply.options)
      && lastReply.options.length >= 2
    ) {
      questions.push({
        pointId: point.pointId,
        question: lastReply.question,
        options: lastReply.options,
      });
    }
  }
  return questions;
}

export const AuditSessionStateFileV1Schema = z
  .object({
    v: z.literal(1),
    sessionId: z.string().trim().min(1),
    mode: SessionAuditModeSchema.default('off'),
    updatedAtMs: z.number().finite(),
    current: AuditDiscussionLedgerV1Schema.nullable().default(null),
    recentArchived: z.array(AuditDiscussionLedgerV1Schema).max(AUDIT_RECENT_ARCHIVED_MAX).default([]),
  })
  .passthrough();
export type AuditSessionStateFileV1 = z.infer<typeof AuditSessionStateFileV1Schema>;

export const SessionAuditDiscussionModeV1Schema = z
  .object({
    v: z.literal(1),
    mode: SessionAuditModeSchema,
    updatedAt: z.number().finite(),
  })
  .passthrough();
export type SessionAuditDiscussionModeV1 = z.infer<typeof SessionAuditDiscussionModeV1Schema>;

export const SessionAuditDiscussionSummaryV1Schema = z
  .object({
    v: z.literal(1),
    mode: SessionAuditModeSchema,
    discussionId: z.string().nullable(),
    ledgerRevision: z.number().int().min(0),
    status: AuditDiscussionStatusSchema.nullable(),
    tier: AuditImportanceTierSchema.nullable(),
    round: z.number().int().min(0),
    maxRounds: z.number().int().min(0),
    openPointsCount: z.number().int().min(0),
    pendingUserDecisionCount: z.number().int().min(0),
    pendingUserReason: z.enum(['disagreement', 'reserve_guard']).nullable(),
    hasUnackedDirective: z.boolean(),
    badges: z.array(AuditBadgeCodeSchema).default([]),
    updatedAt: z.number().finite(),
  })
  .passthrough();
export type SessionAuditDiscussionSummaryV1 = z.infer<typeof SessionAuditDiscussionSummaryV1Schema>;

export function projectSessionAuditDiscussionSummaryV1(params: Readonly<{
  mode: z.infer<typeof SessionAuditModeSchema>;
  ledger: AuditDiscussionLedgerV1 | null;
  nowMs?: number;
}>): SessionAuditDiscussionSummaryV1 {
  const { mode, ledger } = params;
  const updatedAt = params.nowMs ?? ledger?.updatedAtMs ?? Date.now();
  if (!ledger) {
    return {
      v: 1,
      mode,
      discussionId: null,
      ledgerRevision: 0,
      status: null,
      tier: null,
      round: 0,
      maxRounds: 0,
      openPointsCount: 0,
      pendingUserDecisionCount: 0,
      pendingUserReason: null,
      hasUnackedDirective: false,
      badges: [],
      updatedAt,
    };
  }

  const openPointsCount = ledger.points.filter(
    (p) => (p.severity === 'blocker' || p.severity === 'major') && (p.status === 'open' || p.status === 'disputed'),
  ).length;

  const pendingUserReason = ledger.status === 'awaiting_user' ? ledger.pendingUserAction?.reason ?? null : null;
  const pendingUserDecisionCount =
    ledger.status !== 'awaiting_user'
      ? 0
      : pendingUserReason === 'reserve_guard'
        ? 1
        : Math.max(1, ledger.pendingUserAction?.openPointIds.length ?? openPointsCount);

  const hasUnackedDirective =
    ledger.directiveRevision !== null && ledger.ackedDirectiveRevision !== ledger.directiveRevision;

  const badgeSet = new Set<AuditBadgeCode>();
  for (const participant of ledger.participants) {
    for (const badge of participant.badges) {
      badgeSet.add(badge);
    }
  }

  return {
    v: 1,
    mode,
    discussionId: ledger.discussionId,
    ledgerRevision: ledger.revision,
    status: ledger.status,
    tier: ledger.tier,
    round: ledger.round,
    maxRounds: ledger.maxRounds,
    openPointsCount,
    pendingUserDecisionCount,
    pendingUserReason,
    hasUnackedDirective,
    badges: Array.from(badgeSet),
    updatedAt,
  };
}

export function readSessionAuditDiscussionSummaryFromMetadata(
  metadata: Record<string, unknown> | null | undefined,
): SessionAuditDiscussionSummaryV1 | null {
  if (!metadata) return null;
  const rawSummary = metadata[SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY];
  const parsedSummary = SessionAuditDiscussionSummaryV1Schema.safeParse(rawSummary);
  if (parsedSummary.success) return parsedSummary.data;

  const rawMode = metadata[SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY];
  const parsedMode = SessionAuditDiscussionModeV1Schema.safeParse(rawMode);
  if (parsedMode.success) {
    return projectSessionAuditDiscussionSummaryV1({
      mode: parsedMode.data.mode,
      ledger: null,
      nowMs: parsedMode.data.updatedAt,
    });
  }
  return null;
}

// --- MCP / Local Coordinator Tool Inputs ---

export const AuditStartInputV1Schema = z
  .object({
    requestId: z.string().trim().min(1).max(200),
    tier: AuditImportanceTierSchema.optional(),
    brief: AuditBriefV1Schema,
  })
  .passthrough();
export type AuditStartInputV1 = z.infer<typeof AuditStartInputV1Schema>;

export const AuditReplyInputV1Schema = z
  .object({
    discussionId: z.string().trim().min(1).max(200),
    replyId: z.string().trim().min(1).max(200),
    expectedRevision: z.number().int().min(1),
    deltaSummary: z.string().trim().min(1).max(32_000),
    items: z.array(AuditPrimaryReplyItemInputV1Schema).min(1).max(100),
  })
  .passthrough();
export type AuditReplyInputV1 = z.infer<typeof AuditReplyInputV1Schema>;

export const AuditWaitInputV1Schema = z
  .object({
    discussionId: z.string().trim().min(1).max(200),
    afterRevision: z.number().int().min(0),
    timeoutSeconds: z.number().min(1).max(AUDIT_WAIT_MAX_TIMEOUT_SECONDS).optional(),
  })
  .passthrough();
export type AuditWaitInputV1 = z.infer<typeof AuditWaitInputV1Schema>;

export const AuditStatusInputV1Schema = z
  .object({
    discussionId: z.string().trim().min(1).max(200).optional(),
  })
  .passthrough();
export type AuditStatusInputV1 = z.infer<typeof AuditStatusInputV1Schema>;

export const AuditAckInputV1Schema = z
  .object({
    discussionId: z.string().trim().min(1).max(200),
    ackId: z.string().trim().min(1).max(200),
    directiveRevision: z.number().int().min(1),
  })
  .passthrough();
export type AuditAckInputV1 = z.infer<typeof AuditAckInputV1Schema>;

// --- Session RPC Inputs & Outputs ---

export const SessionAuditSetModeRequestV1Schema = z
  .object({
    mode: SessionAuditModeSchema,
  })
  .passthrough();
export type SessionAuditSetModeRequestV1 = z.infer<typeof SessionAuditSetModeRequestV1Schema>;

export const SessionAuditSetModeResponseV1Schema = z
  .object({
    ok: z.literal(true),
    mode: SessionAuditModeSchema,
    summary: SessionAuditDiscussionSummaryV1Schema,
  })
  .passthrough();
export type SessionAuditSetModeResponseV1 = z.infer<typeof SessionAuditSetModeResponseV1Schema>;

export const SessionAuditGetRequestV1Schema = z
  .object({
    discussionId: z.string().trim().min(1).max(200).optional(),
  })
  .passthrough();
export type SessionAuditGetRequestV1 = z.infer<typeof SessionAuditGetRequestV1Schema>;

export const SessionAuditGetResponseV1Schema = z
  .object({
    ok: z.literal(true),
    mode: SessionAuditModeSchema,
    summary: SessionAuditDiscussionSummaryV1Schema,
    ledger: AuditDiscussionLedgerV1Schema.nullable(),
  })
  .passthrough();
export type SessionAuditGetResponseV1 = z.infer<typeof SessionAuditGetResponseV1Schema>;

export const SessionAuditAbortRequestV1Schema = z
  .object({
    discussionId: z.string().trim().min(1).max(200).optional(),
    reason: z.string().trim().max(1_000).optional(),
  })
  .passthrough();
export type SessionAuditAbortRequestV1 = z.infer<typeof SessionAuditAbortRequestV1Schema>;
