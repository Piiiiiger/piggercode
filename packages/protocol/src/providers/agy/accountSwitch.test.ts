import { describe, expect, it } from 'vitest';

import { AgyAccountLoginRequestV1Schema, AgyAccountLoginResponseV1Schema } from './accountLogin';
import {
  AgyAccountAssignRequestV1Schema,
  AgyAccountAssignmentV1Schema,
  AgyAccountDecisionV1Schema,
  AgyAccountSessionRequestV1Schema,
  AgyAccountSessionResponseV1Schema,
  AgyAccountSwitchConfirmResponseV1Schema,
  AgyAccountSwitchStateV1Schema,
  AgyLaunchAccountResponseV1Schema,
} from './accountSwitch';
import {
  TerminalAccountAssignmentV1Schema,
  TerminalAccountSessionRequestV1Schema,
  TerminalAccountSwitchStateV1Schema,
} from '../terminalAccountSwitch';
import {
  AgyAccountUsageReportV1Schema,
  AgyAccountUsageV1Schema,
  resolveAgyModelGroup,
  resolveAgyRelevantMeterIds,
} from './accountUsage';

describe('AgyAccountSwitchStateV1Schema', () => {
  it('reads every state the app shows, and ignores fields a newer CLI adds', () => {
    const parsed = AgyAccountSwitchStateV1Schema.parse({
      v: 1,
      state: 'all_exhausted',
      fromAccountId: 'default',
      earliestResetAtMs: null,
      sudoUnavailable: true,
      updatedAtMs: 5,
      somethingNew: 'x',
    });
    expect(parsed).toEqual({
      v: 1,
      state: 'all_exhausted',
      fromAccountId: 'default',
      earliestResetAtMs: null,
      sudoUnavailable: true,
      updatedAtMs: 5,
    });
  });

  it('rejects a state or a version it does not know', () => {
    expect(AgyAccountSwitchStateV1Schema.safeParse({ v: 1, state: 'later', updatedAtMs: 1 }).success).toBe(false);
    expect(AgyAccountSwitchStateV1Schema.safeParse({ v: 2, state: 'none', updatedAtMs: 1 }).success).toBe(false);
  });

  it('answers the confirm RPC with ok or one of the three refusals', () => {
    expect(AgyAccountSwitchConfirmResponseV1Schema.safeParse({ ok: true }).success).toBe(true);
    expect(AgyAccountSwitchConfirmResponseV1Schema.safeParse({ ok: false, reason: 'stale_request' }).success).toBe(true);
    expect(AgyAccountSwitchConfirmResponseV1Schema.safeParse({ ok: false, reason: 'whatever' }).success).toBe(false);
  });
});

describe('agy session decisions and reports', () => {
  it('reads a decision with a switch request and tolerates unknown fields', () => {
    const decision = AgyAccountDecisionV1Schema.parse({
      action: 'switch',
      request: { requestId: 'r1', toAccountId: 'b', toAccountHomeDir: '/x/b', reason: 'exhausted', extra: 1 },
      future: true,
    });
    expect(decision.request?.toAccountId).toBe('b');

    const priorityDecision = AgyAccountDecisionV1Schema.parse({
      action: 'switch',
      request: { requestId: 'r2', toAccountId: 'a', toAccountHomeDir: '/x/a', reason: 'priority' },
    });
    expect(priorityDecision.request?.reason).toBe('priority');
    expect(
      AgyAccountSwitchStateV1Schema.parse({
        v: 1,
        state: 'waiting',
        fromAccountId: 'b',
        toAccountId: 'a',
        reason: 'priority',
        waitingFor: 'idle',
        updatedAtMs: 9,
      }),
    ).toMatchObject({ reason: 'priority', waitingFor: 'idle' });
  });

  it('needs a kind on what a runner sends', () => {
    expect(AgyAccountSessionRequestV1Schema.safeParse({ runnerKey: 'k' }).success).toBe(false);
    expect(AgyAccountSessionRequestV1Schema.safeParse({ kind: 'ended', runnerKey: 'k' }).success).toBe(true);
  });

  it('keeps accepting a usage report from a CLI that names no login, and accepts optional login entry tags', () => {
    const report = { email: null, planTier: null, observedAtMs: 1, meters: [{ meterId: 'gemini-5h', remainingFraction: 0.5, resetAtMs: null }] };
    expect(AgyAccountUsageReportV1Schema.parse(report).accountId).toBeUndefined();
    expect(AgyAccountUsageReportV1Schema.parse({ ...report, accountId: 'b', accountEntry: '2049:10', runnerKey: 'k', childEpoch: 2 }))
      .toMatchObject({ childEpoch: 2, accountEntry: '2049:10' });
    expect(AgyLaunchAccountResponseV1Schema.parse({
      ok: true,
      accountId: 'b',
      accountHomeDir: '/x/b',
      accountEntry: '2049:10',
      unavailable: [],
    })).toMatchObject({ accountEntry: '2049:10' });
    expect(AgyAccountSessionResponseV1Schema.parse({ ok: true, sourceRemoved: true }))
      .toEqual({ ok: true, sourceRemoved: true });
  });
});

describe('agy model groups', () => {
  it('puts a session without a model, and every Gemini model, in the Gemini group', () => {
    expect(resolveAgyModelGroup(null)).toBe('gemini');
    expect(resolveAgyModelGroup('default')).toBe('gemini');
    expect(resolveAgyModelGroup('gemini-4-neon-high')).toBe('gemini');
    expect(resolveAgyModelGroup('gemini-4-orchestrator')).toBe('gemini');
  });

  it('puts Claude and GPT-OSS models in the third-party group', () => {
    expect(resolveAgyModelGroup('claude-opus-4-5')).toBe('third_party');
    expect(resolveAgyModelGroup('gpt-oss-120b')).toBe('third_party');
  });

  it('counts the Argon weekly limit only for an Argon model', () => {
    expect(resolveAgyRelevantMeterIds('gemini-4-neon-high')).toEqual(['gemini-5h', 'gemini-weekly']);
    expect(resolveAgyRelevantMeterIds('gemini-4-argon')).toEqual(['gemini-5h', 'gemini-weekly', 'gemini-argon-wtu-weekly']);
    expect(resolveAgyRelevantMeterIds('claude-sonnet-5-5')).toEqual(['3p-5h', '3p-weekly']);
  });
});

describe('agy account priority contracts', () => {
  it('accepts optional integer priorities on usage entries and set_priority login requests', () => {
    const base = { accountId: 'a', email: null, planTier: null, observedAtMs: null, meters: [] };
    expect(AgyAccountUsageV1Schema.parse(base).priority).toBeUndefined();
    expect(AgyAccountUsageV1Schema.parse({ ...base, priority: 10 }).priority).toBe(10);
    expect(AgyAccountUsageV1Schema.parse({ ...base, priority: -0 }).priority).toBe(0);
    expect(AgyAccountUsageV1Schema.safeParse({ ...base, priority: 1.5 }).success).toBe(false);

    expect(AgyAccountLoginRequestV1Schema.parse({ action: 'set_priority', accountId: 'a', priority: -2 }))
      .toEqual({ action: 'set_priority', accountId: 'a', priority: -2 });
    expect(AgyAccountLoginRequestV1Schema.parse({ action: 'set_priority', accountId: 'a', priority: 100_000 }))
      .toEqual({ action: 'set_priority', accountId: 'a', priority: 100_000 });
    expect(AgyAccountLoginRequestV1Schema.safeParse({ action: 'set_priority', accountId: 'a', priority: Number.MAX_SAFE_INTEGER + 1 }).success)
      .toBe(false);
    expect(AgyAccountLoginResponseV1Schema.safeParse({ ok: true, action: 'set_priority' }).success).toBe(true);
  });

  it('validates per-session agy and terminal account assignments while rejecting unsafe ids', () => {
    expect(AgyAccountAssignmentV1Schema.parse({ v: 1, mode: 'auto', assignedAtMs: 100 }))
      .toEqual({ v: 1, mode: 'auto', assignedAtMs: 100 });
    expect(AgyAccountAssignRequestV1Schema.parse({
      assignment: { v: 1, mode: 'account', accountId: 'b', assignedAtMs: 200 },
    })).toEqual({
      assignment: { v: 1, mode: 'account', accountId: 'b', assignedAtMs: 200 },
    });
    expect(AgyAccountAssignmentV1Schema.safeParse({
      v: 1,
      mode: 'account',
      accountId: 'user@example.com',
      assignedAtMs: 200,
    }).success).toBe(false);
    expect(AgyAccountAssignmentV1Schema.safeParse({
      v: 1,
      mode: 'account',
      accountId: '../escape',
      assignedAtMs: 200,
    }).success).toBe(false);

    expect(TerminalAccountAssignmentV1Schema.parse({ v: 1, mode: 'auto', assignedAtMs: 1 }))
      .toEqual({ v: 1, mode: 'auto', assignedAtMs: 1 });
    expect(TerminalAccountAssignmentV1Schema.parse({ v: 1, mode: 'native', assignedAtMs: 2 }))
      .toEqual({ v: 1, mode: 'native', assignedAtMs: 2 });
    expect(TerminalAccountAssignmentV1Schema.parse({
      v: 1,
      mode: 'profile',
      serviceId: 'openai-codex',
      profileId: 'a',
      assignedAtMs: 3,
    })).toEqual({
      v: 1,
      mode: 'profile',
      serviceId: 'openai-codex',
      profileId: 'a',
      assignedAtMs: 3,
    });
    expect(TerminalAccountSwitchStateV1Schema.parse({
      v: 1,
      state: 'waiting',
      reason: 'manual',
      waitingFor: 'limit_dialog',
      toAccountId: 'b',
      handledAssignedAtMs: 3,
      updatedAtMs: 10,
    })).toMatchObject({ reason: 'manual', waitingFor: 'limit_dialog', handledAssignedAtMs: 3 });
    expect(TerminalAccountSessionRequestV1Schema.safeParse({
      kind: 'signals',
      sessionId: 's1',
      runnerPid: 123,
      agentId: 'codex',
      childEpoch: 1,
      currentSelection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'a' },
      conversationId: null,
      transcriptExists: false,
      limitHit: false,
      handledAssignedAtMs: 0,
    }).success).toBe(true);
  });
});
