import { describe, expect, it } from 'vitest';

import {
  AUDIT_RESERVE_FLOOR_PERCENT,
  AUDIT_WAIT_MAX_TIMEOUT_SECONDS,
  AuditDiscussionLedgerV1Schema,
  AuditDiscussionSettingsV1Schema,
  AuditReplyInputV1Schema,
  AuditWaitInputV1Schema,
  DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
  SESSION_RPC_METHODS,
  buildAcpConfigOptionOverridesV1,
  coerceAuditDiscussionSettingsV1,
} from '../index.js';

describe('auditDiscussion protocol contracts', () => {
  it('exposes canonical session audit RPC methods and reserve floor constant', () => {
    expect(AUDIT_RESERVE_FLOOR_PERCENT).toBe(15);
    expect(AUDIT_WAIT_MAX_TIMEOUT_SECONDS).toBe(45);
    expect(SESSION_RPC_METHODS.SESSION_AUDIT_SET_MODE).toBe('session.audit.setMode');
    expect(SESSION_RPC_METHODS.SESSION_AUDIT_GET).toBe('session.audit.get');
    expect(SESSION_RPC_METHODS.SESSION_AUDIT_DECIDE).toBe('session.audit.decide');
    expect(SESSION_RPC_METHODS.SESSION_AUDIT_ABORT).toBe('session.audit.abort');
  });

  it('validates 3x2 provider tier presets, allowing reasoning_effort on claude/codex while rejecting it on agy', () => {
    expect(AuditDiscussionSettingsV1Schema.parse(DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1)).toEqual(
      DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
    );

    const validCustom = {
      v: 1 as const,
      presetsByTier: {
        standard: {
          claude: {
            mode: 'custom' as const,
            modelId: 'claude-sonnet-4-6',
            sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
              updatedAt: 100,
              overrides: {
                reasoning_effort: { updatedAt: 100, value: 'medium' },
              },
            }),
          },
          codex: {
            mode: 'custom' as const,
            modelId: 'gpt-5.4',
            sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
              updatedAt: 100,
              overrides: {
                reasoning_effort: { updatedAt: 100, value: 'high' },
              },
            }),
          },
          agy: {
            mode: 'custom' as const,
            modelId: 'gemini-4-carbon-low',
          },
        },
        high: DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1.presetsByTier.high,
      },
    };
    expect(AuditDiscussionSettingsV1Schema.safeParse(validCustom).success).toBe(true);

    const invalidAgyEffort = {
      ...validCustom,
      presetsByTier: {
        ...validCustom.presetsByTier,
        standard: {
          ...validCustom.presetsByTier.standard,
          agy: {
            mode: 'custom' as const,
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
    expect(AuditDiscussionSettingsV1Schema.safeParse(invalidAgyEffort).success).toBe(false);

    const coerced = coerceAuditDiscussionSettingsV1(invalidAgyEffort);
    expect(coerced.presetsByTier.standard.agy.modelId).toBe('gemini-4-carbon-high');
    expect(coerced.presetsByTier.standard.agy.sessionConfigOptionOverrides).toBeUndefined();

    const customMissingModel = {
      ...DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
      presetsByTier: {
        ...DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1.presetsByTier,
        high: {
          ...DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1.presetsByTier.high,
          codex: {
            mode: 'custom' as const,
          },
        },
      },
    };
    expect(AuditDiscussionSettingsV1Schema.safeParse(customMissingModel).success).toBe(false);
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
});
