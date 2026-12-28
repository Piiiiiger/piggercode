import { describe, expect, it } from 'vitest';

import {
  AUDIT_RESERVE_FLOOR_PERCENT,
  AUDIT_WAIT_MAX_TIMEOUT_SECONDS,
  AuditDiscussionLedgerV1Schema,
  AuditDiscussionSettingsV1Schema,
  AuditReplyInputV1Schema,
  AuditStartInputV1Schema,
  AuditWaitInputV1Schema,
  DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
  SESSION_RPC_METHODS,
  SessionAuditModeSchema,
  buildAcpConfigOptionOverridesV1,
  coerceAuditDiscussionSettingsV1,
  collectAuditSlotConclusions,
  collectDisputedActionablePointIds,
  collectQuestionsForUser,
  isSessionAuditEnabled,
  type AuditDiscussionPointV1,
  type AuditParticipantRecordV1,
  type AuditPrimaryReplyEntryV1,
} from '../index.js';

function participant(slotId: string, agentId: 'claude' | 'codex' | 'agy', conclusion?: string): AuditParticipantRecordV1 {
  return {
    slotId,
    requestedAgentId: agentId,
    effectiveAgentId: agentId,
    effectiveModelId: null,
    sameProviderAdversarial: false,
    badges: [],
    ...(conclusion ? { conclusion } : {}),
  };
}

function roundRecord(round: number, participants: AuditParticipantRecordV1[]) {
  return { round, startedAtMs: round, completedAtMs: round, deltaSummary: null, participants, noMaterialIssues: false, failureNotes: [] };
}

function discussedPoint(
  pointId: string,
  status: AuditDiscussionPointV1['status'],
  lastReply: AuditPrimaryReplyEntryV1,
  overrides: Partial<AuditDiscussionPointV1> = {},
): AuditDiscussionPointV1 {
  return {
    pointId,
    createdRound: 1,
    raisedBySlotId: 'auditor-1',
    raisedByAgentId: 'codex',
    severity: 'major',
    title: pointId,
    claim: pointId,
    evidenceRefs: [],
    status,
    primaryReplies: [lastReply],
    auditorVerdicts: [],
    userDecision: null,
    ...overrides,
  };
}

describe('auditDiscussion protocol contracts', () => {
  it('exposes canonical session audit RPC methods, on/off session mode, and agent-classified start tier', () => {
    expect(AUDIT_RESERVE_FLOOR_PERCENT).toBe(15);
    expect(AUDIT_WAIT_MAX_TIMEOUT_SECONDS).toBe(45);
    expect(SESSION_RPC_METHODS.SESSION_AUDIT_SET_MODE).toBe('session.audit.setMode');
    expect(SESSION_RPC_METHODS.SESSION_AUDIT_GET).toBe('session.audit.get');
    expect(SESSION_RPC_METHODS.SESSION_AUDIT_ABORT).toBe('session.audit.abort');

    expect(SessionAuditModeSchema.parse('on')).toBe('on');
    expect(SessionAuditModeSchema.parse('off')).toBe('off');
    // Backward compatibility with persisted 0.3.77/0.3.78 session modes
    expect(SessionAuditModeSchema.parse('standard')).toBe('standard');
    expect(SessionAuditModeSchema.parse('high')).toBe('high');
    expect(isSessionAuditEnabled('off')).toBe(false);
    expect(isSessionAuditEnabled('on')).toBe(true);
    expect(isSessionAuditEnabled('standard')).toBe(true);
    expect(isSessionAuditEnabled('high')).toBe(true);

    const parsedStart = AuditStartInputV1Schema.parse({
      requestId: 'req-1',
      tier: 'high',
      brief: {
        kind: 'proposal',
        goal: 'Refactor session protocol',
        ownerPaths: ['packages/protocol/src/rpc.ts'],
        summary: 'Add tier routing',
        risksOrAssumptions: [],
      },
    });
    expect(parsedStart.tier).toBe('high');
  });

  it('validates tier-based auditor slots (standard 1 slot, high up to 2 slots), defaultEnabled, and agy effort restrictions', () => {
    expect(AuditDiscussionSettingsV1Schema.parse(DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1)).toEqual(
      DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
    );
    expect(DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1.defaultEnabled).toBe(false);
    expect(DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1.slotsByTier.standard.slot1.targetMode).toBe('auto');
    expect(DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1.slotsByTier.high.slot1.targetMode).toBe('auto');
    expect(DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1.slotsByTier.high.slot2.targetMode).toBe('auto');

    const validSlotSettings = {
      ...DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
      defaultEnabled: true,
      slotsByTier: {
        standard: {
          slot1: {
            targetMode: 'provider' as const,
            agentId: 'codex' as const,
            modelMode: 'custom' as const,
            modelId: 'gpt-5.4',
            sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
              updatedAt: 100,
              overrides: {
                reasoning_effort: { updatedAt: 100, value: 'medium' },
              },
            }),
          },
        },
        high: {
          slot1: {
            targetMode: 'provider' as const,
            agentId: 'claude' as const,
            modelMode: 'custom' as const,
            modelId: 'claude-opus-4-6',
            sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
              updatedAt: 100,
              overrides: {
                reasoning_effort: { updatedAt: 100, value: 'high' },
              },
            }),
          },
          slot2: {
            targetMode: 'off' as const,
            modelMode: 'auto' as const,
          },
        },
      },
    };
    expect(AuditDiscussionSettingsV1Schema.safeParse(validSlotSettings).success).toBe(true);

    // Slot 1 cannot be turned 'off' (disabling audit is owned by the session ON/OFF switch)
    const invalidOffSlot1 = {
      ...validSlotSettings,
      slotsByTier: {
        ...validSlotSettings.slotsByTier,
        standard: {
          slot1: { targetMode: 'off' as const, modelMode: 'auto' as const },
        },
      },
    };
    expect(AuditDiscussionSettingsV1Schema.safeParse(invalidOffSlot1).success).toBe(false);

    // Antigravity (agy) embeds effort in modelId and rejects reasoning_effort overrides in slots
    const invalidAgySlotEffort = {
      ...validSlotSettings,
      slotsByTier: {
        ...validSlotSettings.slotsByTier,
        standard: {
          slot1: {
            targetMode: 'provider' as const,
            agentId: 'agy' as const,
            modelMode: 'custom' as const,
            modelId: 'gemini-4-carbon-high',
            sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
              updatedAt: 100,
              overrides: {
                reasoning_effort: { updatedAt: 100, value: 'high' },
              },
            }),
          },
        },
      },
    };
    expect(AuditDiscussionSettingsV1Schema.safeParse(invalidAgySlotEffort).success).toBe(false);

    const coerced = coerceAuditDiscussionSettingsV1({
      ...invalidAgySlotEffort,
      slotsByTier: {
        ...invalidAgySlotEffort.slotsByTier,
        high: {
          slot1: {
            targetMode: 'provider',
            agentId: 'codex',
            modelMode: 'auto',
            sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
              updatedAt: 100,
              overrides: {
                reasoning_effort: { updatedAt: 100, value: 'xhigh' },
              },
            }),
          },
          slot2: {
            targetMode: 'provider',
            agentId: 'agy',
            modelMode: 'auto',
            sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
              updatedAt: 100,
              overrides: {
                reasoning_effort: { updatedAt: 100, value: 'high' },
              },
            }),
          },
        },
      },
    });
    expect(coerced.defaultEnabled).toBe(true);
    expect(coerced.slotsByTier.standard.slot1.agentId).toBe('agy');
    expect(coerced.slotsByTier.standard.slot1.modelId).toBe('gemini-4-carbon-high');
    expect(coerced.slotsByTier.standard.slot1.sessionConfigOptionOverrides).toBeUndefined();
    expect(coerced.slotsByTier.high.slot1).toMatchObject({
      targetMode: 'provider',
      agentId: 'codex',
      modelMode: 'auto',
    });
    expect(
      coerced.slotsByTier.high.slot1.sessionConfigOptionOverrides?.overrides.reasoning_effort?.value,
    ).toBe('xhigh');
    expect(coerced.slotsByTier.high.slot2.sessionConfigOptionOverrides).toBeUndefined();
  });

  it('enforces action-specific fields on audit_reply and <=45s bound on audit_wait', () => {
    expect(
      AuditWaitInputV1Schema.safeParse({
        discussionId: 'disc-1',
        afterRevision: 1,
        timeoutSeconds: 45,
      }).success,
    ).toBe(true);

    expect(
      AuditWaitInputV1Schema.safeParse({
        discussionId: 'disc-1',
        afterRevision: 1,
        timeoutSeconds: 46,
      }).success,
    ).toBe(false);

    expect(
      AuditReplyInputV1Schema.safeParse({
        discussionId: 'disc-1',
        replyId: 'rep-1',
        expectedRevision: 2,
        deltaSummary: 'Defending owner choice',
        items: [
          {
            pointId: 'P1',
            action: 'defend',
            rationale: 'Canonical owner already enforces this check',
            evidenceRefs: [],
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      AuditReplyInputV1Schema.safeParse({
        discussionId: 'disc-1',
        replyId: 'rep-1',
        expectedRevision: 2,
        deltaSummary: 'Defending owner choice',
        items: [
          {
            pointId: 'P1',
            action: 'defend',
            rationale: 'Canonical owner already enforces this check',
            evidenceRefs: [{ path: 'packages/protocol/src/rpc.ts', lineStart: 10, lineEnd: 20 }],
          },
        ],
      }).success,
    ).toBe(true);

    const parsedLedger = AuditDiscussionLedgerV1Schema.safeParse({
      v: 1,
      sessionId: 'sess-1',
      primaryAgentId: 'agy',
      discussionId: 'disc-1',
      revision: 3,
      tier: 'high',
      round: 2,
      maxRounds: 3,
      status: 'awaiting_user',
      brief: {
        kind: 'proposal',
        goal: 'Add audit discussion coordinator',
        ownerPaths: ['apps/cli/src/agent/auditDiscussion/AuditDiscussionService.ts'],
        summary: 'Bounded per-round execution runs with persistent ledger.',
        risksOrAssumptions: ['MCP timeout ceiling'],
      },
      participants: [],
      roundsHistory: [],
      points: [],
      pendingUserAction: {
        reason: 'reserve_guard',
        openPointIds: [],
        reserveAuthorization: {
          round: 2,
          accountId: 'acct-agy-1',
          agentId: 'agy',
          lowestRemainingPercent: 12,
        },
      },
      approvedReserveKeys: [],
      finalDirective: null,
      directiveRevision: null,
      ackedDirectiveRevision: null,
      committedMutations: [],
      createdAtMs: 1_000,
      updatedAtMs: 2_000,
    });
    expect(parsedLedger.success).toBe(true);
  });

  it('takes a topic for the user beside the brief, and still reads a brief without one', () => {
    const brief = { kind: 'proposal', goal: 'Everything the auditor has to know …', summary: 'The plan' };

    const withoutTopic = AuditStartInputV1Schema.parse({ requestId: 'start-1', brief });
    expect(withoutTopic.brief.title).toBeUndefined();

    const withTopic = AuditStartInputV1Schema.parse({ requestId: 'start-2', brief: { ...brief, title: '  Fix the token fence ' } });
    expect(withTopic.brief.title).toBe('Fix the token fence');
  });

  it('gives every auditor slot its last conclusion together with the agent that wrote it', () => {
    const conclusions = collectAuditSlotConclusions({
      // The merged list names who held a slot last: claude took the first slot over, and its answer could not be read.
      participants: [participant('auditor-1', 'claude'), participant('auditor-2', 'agy'), participant('auditor-3', 'codex')],
      roundsHistory: [
        roundRecord(1, [participant('auditor-1', 'codex', 'One issue.'), participant('auditor-2', 'agy', 'Two issues.')]),
        roundRecord(2, [participant('auditor-1', 'claude'), participant('auditor-2', 'agy', 'Both are fixed.'), participant('auditor-3', 'codex')]),
      ],
    });

    expect(conclusions.map(({ participant: { slotId, effectiveAgentId, conclusion }, round }) => ({ slotId, effectiveAgentId, conclusion, round }))).toEqual([
      { slotId: 'auditor-1', effectiveAgentId: 'codex', conclusion: 'One issue.', round: 1 },
      { slotId: 'auditor-2', effectiveAgentId: 'agy', conclusion: 'Both are fixed.', round: 2 },
      { slotId: 'auditor-3', effectiveAgentId: 'codex', conclusion: undefined, round: null },
    ]);
  });

  it('leaves to the user what the models did not settle, and nothing the user has already decided', () => {
    const question = { round: 1, action: 'ask_user' as const, question: 'Which one?', options: ['A', 'B'], atMs: 1 };
    const defence = { round: 2, action: 'defend' as const, rationale: 'It is handled.', atMs: 1 };
    const points = [
      discussedPoint('P1', 'resolved', question),
      // Decided in the panel of CLI 0.3.67; the question stays its last reply.
      discussedPoint('P2', 'user_decided', question, {
        userDecision: { pointId: 'P2', decision: 'accept_primary', decidedAtMs: 2 },
      }),
      discussedPoint('P3', 'disputed', defence),
      discussedPoint('P4', 'resolved', defence),
    ];

    expect(collectQuestionsForUser(points)).toEqual([{ pointId: 'P1', question: 'Which one?', options: ['A', 'B'] }]);
    expect(collectDisputedActionablePointIds(points)).toEqual(['P3']);
  });
});
