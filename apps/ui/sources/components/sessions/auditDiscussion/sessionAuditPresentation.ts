import {
    AUDIT_ROUND_INTERRUPTED_NOTE,
    collectDisputedActionablePointIds,
    collectQuestionsForUser,
    type AuditAgentId,
    type AuditDiscussionLedgerV1,
    type AuditDiscussionPointV1,
    type SessionAuditDiscussionSummaryV1,
} from '@piggercode/protocol';

export type AuditReviewStanding =
    | 'reviewing'
    | 'responding'
    | 'awaitingUser'
    | 'forUser'
    | 'agreed'
    /** Over, while the record that tells how is out of reach. */
    | 'ended'
    | 'unavailable'
    | 'interrupted'
    /** It stopped halfway, and what is known here does not tell why. */
    | 'unfinished'
    | 'cancelled';

export type AuditReviewState = Readonly<{
    standing: AuditReviewStanding;
    round: number;
    maxRounds: number;
    disputedCount: number;
    questionCount: number;
}>;

/** A title is one plain line, so the marks a model puts around code in it are left out. */
export function readAuditTitle(title: string): string {
    return title.replace(/`/g, '');
}

/** Whether the last round went without a single answer, or the session ended before the review did. */
function findWhyUnfinished(ledger: AuditDiscussionLedgerV1): 'unavailable' | 'interrupted' {
    const last = ledger.roundsHistory[ledger.roundsHistory.length - 1];
    if (!last) return 'interrupted';
    const answered = ledger.points.some((point) => (
        point.createdRound === last.round || point.auditorVerdicts.some(({ round }) => round === last.round)
    ));
    const failed = last.failureNotes.some((note) => !note.startsWith(AUDIT_ROUND_INTERRUPTED_NOTE));
    return failed && !answered ? 'unavailable' : 'interrupted';
}

function resolveStanding(params: Readonly<{
    status: AuditDiscussionLedgerV1['status'];
    ledger: AuditDiscussionLedgerV1 | null;
    sessionRunning: boolean;
    isForUser: boolean;
}>): AuditReviewStanding {
    const { status, ledger, sessionRunning, isForUser } = params;
    switch (status) {
        case 'converged':
        case 'incomplete':
            if (!ledger) return 'ended';
            if (isForUser) return 'forUser';
            return status === 'converged' ? 'agreed' : findWhyUnfinished(ledger);
        case 'aborted':
            return 'cancelled';
    }
    // The session's own process holds the review, so without the session none goes on, whatever was written last.
    if (!sessionRunning) return 'unfinished';
    if (status === 'awaiting_user') return 'awaitingUser';
    return status === 'awaiting_primary' ? 'responding' : 'reviewing';
}

/** What a review is at, from its record, or from the session's light summary while the record cannot be read. */
export function describeAuditReview(params: Readonly<{
    ledger: AuditDiscussionLedgerV1 | null;
    summary: SessionAuditDiscussionSummaryV1 | null;
    sessionRunning: boolean;
}>): AuditReviewState | null {
    const { ledger, summary, sessionRunning } = params;
    const status = ledger?.status ?? summary?.status ?? null;
    if (!status) return null;
    const disputedCount = ledger ? collectDisputedActionablePointIds(ledger.points).length : 0;
    const questionCount = ledger ? collectQuestionsForUser(ledger.points).length : 0;
    return {
        standing: resolveStanding({ status, ledger, sessionRunning, isForUser: disputedCount + questionCount > 0 }),
        round: ledger?.round ?? summary?.round ?? 1,
        maxRounds: ledger?.maxRounds ?? summary?.maxRounds ?? 1,
        disputedCount,
        questionCount,
    };
}

export type AuditPointOutcome =
    | 'question'
    | 'notAgreed'
    | 'awaitingReply'
    | 'checking'
    | 'unfinished'
    | 'adopted'
    | 'noChange'
    | 'decided';

export type AuditIssue = Readonly<{ point: AuditDiscussionPointV1; outcome: AuditPointOutcome }>;

const OUTCOME_ORDER: Record<AuditPointOutcome, number> = {
    question: 0,
    notAgreed: 0,
    awaitingReply: 1,
    checking: 1,
    unfinished: 1,
    adopted: 2,
    noChange: 2,
    decided: 2,
};

function resolveOutcome(
    point: AuditDiscussionPointV1,
    context: Readonly<{ status: AuditDiscussionLedgerV1['status']; sessionRunning: boolean; disputed: boolean; question: boolean }>,
): AuditPointOutcome {
    if (point.status === 'user_decided') return 'decided';
    const settled = context.status === 'converged' || context.status === 'incomplete';
    const goesOn = !settled && context.status !== 'aborted' && context.sessionRunning;
    // A question reaches the user when the review settles, so one that stopped before that asks nothing.
    if (context.question) return settled || goesOn ? 'question' : 'unfinished';
    if (point.status === 'resolved') {
        return point.primaryReplies[point.primaryReplies.length - 1]?.action === 'defend' ? 'noChange' : 'adopted';
    }
    if (goesOn) {
        if (context.status === 'awaiting_primary') return 'awaitingReply';
        return context.status === 'running' ? 'checking' : 'notAgreed';
    }
    return settled && context.disputed ? 'notAgreed' : 'unfinished';
}

/**
 * The points in reading order: what the user has to decide, what is still open, then what is settled. Minor points are
 * suggestions; nobody has to answer them, so they have no outcome.
 */
export function groupAuditPoints(
    ledger: AuditDiscussionLedgerV1,
    sessionRunning: boolean,
): Readonly<{ issues: readonly AuditIssue[]; suggestions: readonly AuditDiscussionPointV1[] }> {
    const disputed = new Set(collectDisputedActionablePointIds(ledger.points));
    const questions = new Set(collectQuestionsForUser(ledger.points).map(({ pointId }) => pointId));
    const issues = ledger.points
        .filter(({ severity }) => severity !== 'minor')
        .map((point) => ({
            point,
            outcome: resolveOutcome(point, {
                status: ledger.status,
                sessionRunning,
                disputed: disputed.has(point.pointId),
                question: questions.has(point.pointId),
            }),
        }))
        .sort((a, b) => OUTCOME_ORDER[a.outcome] - OUTCOME_ORDER[b.outcome]);
    return { issues, suggestions: ledger.points.filter(({ severity }) => severity === 'minor') };
}

export type AuditExchangeEntry = Readonly<{
    key: string;
    round: number;
    /** Who spoke; null is the user. */
    agentId: AuditAgentId | null;
    act: 'raise' | 'suggest' | 'accept' | 'contest' | 'adopt' | 'decline' | 'ask' | 'decide';
    text: string | null;
    options?: readonly string[];
    decision?: 'accept_primary' | 'accept_auditor' | 'custom_directive';
}>;

const REPLY_ACT = { revise: 'adopt', defend: 'decline', ask_user: 'ask' } as const;

/** What was said about a point, in order: a round's auditors speak before the main model answers them. */
export function listAuditExchange(point: AuditDiscussionPointV1, primaryAgentId: AuditAgentId): readonly AuditExchangeEntry[] {
    const spoken = [
        ...point.auditorVerdicts.map((verdict, index) => ({
            order: verdict.round * 2,
            entry: {
                key: `verdict-${index}`,
                round: verdict.round,
                agentId: verdict.agentId,
                act: verdict.verdict,
                text: verdict.rationale,
            } satisfies AuditExchangeEntry,
        })),
        ...point.primaryReplies.map((reply, index) => ({
            order: reply.round * 2 + 1,
            entry: {
                key: `reply-${index}`,
                round: reply.round,
                agentId: primaryAgentId,
                act: REPLY_ACT[reply.action],
                text: (reply.action === 'ask_user' ? reply.question : reply.deltaSummary ?? reply.rationale) ?? null,
                ...(reply.action === 'ask_user' && reply.options ? { options: reply.options } : {}),
            } satisfies AuditExchangeEntry,
        })),
    ].sort((a, b) => a.order - b.order).map(({ entry }) => entry);
    const decision = point.userDecision;
    return [
        {
            key: 'raised',
            round: point.createdRound,
            agentId: point.raisedByAgentId,
            act: point.severity === 'minor' ? 'suggest' : 'raise',
            text: point.claim,
        },
        ...spoken,
        ...(decision ? [{
            key: 'decision',
            round: spoken[spoken.length - 1]?.round ?? point.createdRound,
            agentId: null,
            act: 'decide',
            text: decision.customDirective ?? null,
            decision: decision.decision,
        } satisfies AuditExchangeEntry] : []),
    ];
}
