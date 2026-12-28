import { describe, expect, it } from 'vitest';
import {
    AuditDiscussionLedgerV1Schema,
    projectSessionAuditDiscussionSummaryV1,
    type AuditDiscussionLedgerV1,
    type AuditDiscussionPointV1,
} from '@piggercode/protocol';

import { describeAuditReview, groupAuditPoints, listAuditExchange } from './sessionAuditPresentation';

type Reply = AuditDiscussionPointV1['primaryReplies'][number];

const defended = (round: number): Reply => ({ round, action: 'defend', rationale: 'It is handled.', atMs: round });
const revised = (round: number): Reply => ({ round, action: 'revise', deltaSummary: 'Added the guard.', atMs: round });
const asked = (round: number): Reply => ({ round, action: 'ask_user', question: 'Which one?', options: ['A', 'B'], atMs: round });
const verdict = (round: number, kind: 'accept' | 'contest', agentId: 'claude' | 'codex' = 'codex') => ({
    round, slotId: `slot-${agentId}`, agentId, verdict: kind, rationale: `${agentId} ${kind}`, evidenceRefs: [], atMs: round,
});

function point(pointId: string, overrides: Partial<AuditDiscussionPointV1> = {}): AuditDiscussionPointV1 {
    return {
        pointId,
        createdRound: 1,
        raisedBySlotId: 'slot-codex',
        raisedByAgentId: 'codex',
        severity: 'major',
        title: pointId,
        claim: `${pointId} is missing.`,
        evidenceRefs: [],
        status: 'resolved',
        primaryReplies: [revised(1)],
        auditorVerdicts: [verdict(2, 'accept')],
        userDecision: null,
        ...overrides,
    };
}

function ledger(
    status: AuditDiscussionLedgerV1['status'],
    points: AuditDiscussionPointV1[] = [],
    rounds: ReadonlyArray<readonly string[]> = [[]],
): AuditDiscussionLedgerV1 {
    return AuditDiscussionLedgerV1Schema.parse({
        v: 1,
        sessionId: 's',
        primaryAgentId: 'claude',
        discussionId: 'd',
        revision: 1,
        tier: 'high',
        round: rounds.length,
        maxRounds: 3,
        status,
        brief: { kind: 'proposal', goal: 'goal', summary: 'summary' },
        roundsHistory: rounds.map((failureNotes, index) => ({ round: index + 1, startedAtMs: 1, completedAtMs: 2, failureNotes })),
        points,
        createdAtMs: 1,
        updatedAtMs: 2,
    });
}

const standingOf = (value: AuditDiscussionLedgerV1, sessionRunning = true) => (
    describeAuditReview({ ledger: value, summary: null, sessionRunning })?.standing
);

describe('what a model review is at', () => {
    it('hands to the user what the models did not settle, whether the review ended agreed or not', () => {
        expect(standingOf(ledger('converged', [point('P1')]))).toBe('agreed');

        expect(describeAuditReview({
            ledger: ledger('converged', [point('P1'), point('P2', { primaryReplies: [asked(1)] })]), summary: null, sessionRunning: true,
        })).toMatchObject({ standing: 'forUser', disputedCount: 0, questionCount: 1 });

        expect(describeAuditReview({
            ledger: ledger('incomplete', [point('P1', { status: 'disputed', primaryReplies: [defended(2)], auditorVerdicts: [verdict(2, 'contest')] })], [[], []]),
            summary: null,
            sessionRunning: true,
        })).toMatchObject({ standing: 'forUser', disputedCount: 1, questionCount: 0 });
    });

    it('tells an auditor that gave no answer from a review that was cut off', () => {
        const unreadable = 'claude: Auditor response did not contain valid JSON';
        const reopened = 'Session reopened after interrupted running discussion';
        const open = point('P1', { status: 'open', primaryReplies: [], auditorVerdicts: [] });

        expect(standingOf(ledger('incomplete', [], [[unreadable]]))).toBe('unavailable');
        expect(standingOf(ledger('incomplete', [], [[reopened]]))).toBe('interrupted');
        // One of two auditors failed in the last round; the other one answered, and the session ended before the reply.
        expect(standingOf(ledger('incomplete', [open], [[unreadable]]))).toBe('interrupted');
        // The second round got no answer at all, though the first one did.
        expect(standingOf(ledger('incomplete', [point('P1', { status: 'open', auditorVerdicts: [] })], [[], [unreadable]]))).toBe('unavailable');
    });

    it('does not call a review running that lost its session', () => {
        expect(standingOf(ledger('running'))).toBe('reviewing');
        expect(standingOf(ledger('awaiting_primary'))).toBe('responding');
        expect(standingOf(ledger('running'), false)).toBe('unfinished');

        const summary = projectSessionAuditDiscussionSummaryV1({ mode: 'on', ledger: ledger('running') });
        expect(describeAuditReview({ ledger: null, summary, sessionRunning: false })?.standing).toBe('unfinished');
        expect(describeAuditReview({ ledger: null, summary: { ...summary, status: null }, sessionRunning: true })).toBeNull();
    });

    it('does not guess how a review ended while its record cannot be read', () => {
        const standingWithoutRecord = (value: AuditDiscussionLedgerV1) => describeAuditReview({
            ledger: null, summary: projectSessionAuditDiscussionSummaryV1({ mode: 'on', ledger: value }), sessionRunning: false,
        })?.standing;

        expect(standingWithoutRecord(ledger('converged', [point('P1', { primaryReplies: [asked(1)] })]))).toBe('ended');
        expect(standingWithoutRecord(ledger('incomplete'))).toBe('ended');
        expect(standingWithoutRecord(ledger('aborted'))).toBe('cancelled');
    });
});

describe('the points of a model review', () => {
    it('puts the user’s decisions first, then what is open, and keeps suggestions apart', () => {
        const settled = groupAuditPoints(ledger('incomplete', [
            point('adopted'),
            point('kept', { primaryReplies: [defended(1)] }),
            point('unanswered', { status: 'open', primaryReplies: [], auditorVerdicts: [] }),
            point('hint', { severity: 'minor', primaryReplies: [], auditorVerdicts: [] }),
            point('question', { primaryReplies: [asked(1)], auditorVerdicts: [] }),
            point('disputed', { status: 'disputed', primaryReplies: [defended(2)], auditorVerdicts: [verdict(2, 'contest')] }),
            point('decided', {
                status: 'user_decided',
                primaryReplies: [asked(1)],
                userDecision: { pointId: 'decided', decision: 'accept_primary', decidedAtMs: 3 },
            }),
        ], [[], []]), true);

        expect(settled.issues.map(({ point: { pointId }, outcome }) => [pointId, outcome])).toEqual([
            ['question', 'question'],
            ['disputed', 'notAgreed'],
            ['unanswered', 'unfinished'],
            ['adopted', 'adopted'],
            ['kept', 'noChange'],
            ['decided', 'decided'],
        ]);
        expect(settled.suggestions.map(({ pointId }) => pointId)).toEqual(['hint']);
    });

    it('says who a point waits for while the review goes on', () => {
        const outcomesOf = (value: AuditDiscussionLedgerV1, sessionRunning = true) => (
            groupAuditPoints(value, sessionRunning).issues.map(({ outcome }) => outcome)
        );
        const unanswered = point('P1', { status: 'open', primaryReplies: [], auditorVerdicts: [] });
        const contested = point('P2', { status: 'disputed', primaryReplies: [defended(1)], auditorVerdicts: [verdict(2, 'contest')] });
        const defence = point('P3', { status: 'open', primaryReplies: [defended(1)], auditorVerdicts: [] });

        expect(outcomesOf(ledger('awaiting_primary', [unanswered, contested], [[], []]))).toEqual(['awaitingReply', 'awaitingReply']);
        expect(outcomesOf(ledger('running', [defence], [[], []]))).toEqual(['checking']);
        expect(outcomesOf(ledger('running', [defence], [[], []]), false)).toEqual(['unfinished']);
    });

    it('leaves no question to the user once the review was cancelled or lost its session', () => {
        const question = point('P1', { primaryReplies: [asked(1)], auditorVerdicts: [] });
        const outcomeOf = (value: AuditDiscussionLedgerV1, sessionRunning = true) => groupAuditPoints(value, sessionRunning).issues[0]?.outcome;

        expect(outcomeOf(ledger('running', [question], [[], []]))).toBe('question');
        expect(outcomeOf(ledger('running', [question], [[], []]), false)).toBe('unfinished');
        expect(outcomeOf(ledger('aborted', [question], [[], []]))).toBe('unfinished');
        // A review that has settled hands its questions over, also after its session.
        expect(outcomeOf(ledger('converged', [question]), false)).toBe('question');
    });

    it('lists an exchange in the order it was held, with every speaker', () => {
        const exchange = listAuditExchange(point('P1', {
            primaryReplies: [defended(1), revised(2)],
            auditorVerdicts: [verdict(2, 'accept', 'claude'), verdict(2, 'contest')],
        }), 'agy');

        expect(exchange.map(({ round, agentId, act, text }) => [round, agentId, act, text])).toEqual([
            [1, 'codex', 'raise', 'P1 is missing.'],
            [1, 'agy', 'decline', 'It is handled.'],
            [2, 'claude', 'accept', 'claude accept'],
            [2, 'codex', 'contest', 'codex contest'],
            [2, 'agy', 'adopt', 'Added the guard.'],
        ]);

        const [, question, decision] = listAuditExchange(point('P2', {
            status: 'user_decided',
            primaryReplies: [asked(1)],
            auditorVerdicts: [],
            userDecision: { pointId: 'P2', decision: 'custom_directive', customDirective: 'Take both.', decidedAtMs: 3 },
        }), 'claude');
        expect(question).toMatchObject({ agentId: 'claude', act: 'ask', text: 'Which one?', options: ['A', 'B'] });
        expect(decision).toMatchObject({ agentId: null, act: 'decide', text: 'Take both.' });

        expect(listAuditExchange(point('P3', { severity: 'minor', primaryReplies: [], auditorVerdicts: [] }), 'claude'))
            .toEqual([expect.objectContaining({ agentId: 'codex', act: 'suggest', text: 'P3 is missing.' })]);
    });
});
