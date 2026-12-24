import {
    SESSION_LIST_ATTENTION_REASON_PRIORITY,
    type SessionListAttentionPromotionReason,
} from '@/sync/domains/session/listing/attentionPromotion/sessionListAttentionPromotionTypes';
import {
    normalizeSessionListBackgroundWorkAttentionMode,
    type SessionListBackgroundWorkAttentionMode,
} from '@/sync/domains/session/listing/sessionListBackgroundWorkAttention';
import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';
import {
    resolveSessionAttentionStandingSource,
    type SessionAttentionStandingPolicy,
} from '@/sync/domains/session/organization/attentionStanding';
import { getSessionStatus, resolveRunningTurnStartedAt } from '@/utils/sessions/sessionUtils';

import {
    resolveSessionListRowAttention,
    resolveSessionListRowMeaningfulActivityAt,
    resolveSessionListRowSession,
} from '../row/buildSessionListRowModel';
import {
    resolveSessionRowAttentionState,
    resolveSessionRowSignalIndicator,
    type SessionRowAttentionIndicator,
} from '../row/resolveSessionRowPresentation';
import type { SessionListRowStateSnapshot } from '../row/sessionListRowModelTypes';
import { sessionTagKey } from '../sessionTagUtils';
import { SESSION_OVERVIEW_GROUP_KEYS, type SessionOverviewGroup } from './sessionOverviewGroupIds';

type SessionRow = Extract<SessionListViewItem, { type: 'session' }>;

/** How many sessions 「最近」 shows (the owner chose five, 2026-11-14). */
export const RECENT_SESSIONS_LIMIT = 5;

/** A session the groups may show, by its list key (`<serverId>:<sessionId>`, or the id alone). */
export type SessionOverviewCandidate = Readonly<{
    key: string;
    /** The session's list item: its snapshot and its placement. */
    row: SessionRow;
    /** What the session's row reads from the store (live session, messages, pending), so it is grouped as it shows. */
    state?: Partial<SessionListRowStateSnapshot>;
}>;

export type SessionOverviewRankOptions = Readonly<{
    /** The rows' setting for background work (whether it shows as working or unread). */
    backgroundWorkAttentionMode?: SessionListBackgroundWorkAttentionMode;
    /** What the user asked to keep among the sessions waiting for them, and when to be reminded of one. */
    attentionStandingPolicy?: SessionAttentionStandingPolicy;
}>;

/** A session's place: its group, and where it stands in it (`priority` first, then `at` in the group's direction). */
export type SessionOverviewRank = Readonly<{
    key: string;
    group: SessionOverviewGroup;
    priority: number;
    at: number;
}>;

export type SessionOverviewKeys = Readonly<Record<SessionOverviewGroup, ReadonlyArray<string>>>;

export function sessionOverviewKey(row: SessionRow): string {
    const serverId = typeof row.serverId === 'string' ? row.serverId.trim() : '';
    return serverId ? sessionTagKey(serverId, row.session.id) : row.session.id;
}

/** The marks that say a session has something for the user, by the reason that ranks it among the others. */
const REASON_BY_INDICATOR: Partial<Record<SessionRowAttentionIndicator, SessionListAttentionPromotionReason>> = {
    action: 'action_required',
    permission: 'permission_required',
    failed: 'failed',
    ready: 'ready',
    unread: 'unread',
};

/**
 * Which group a session is in, and where, from the mark its row shows (so the group and the row agree) and from
 * what the user asked to keep:
 * - its row shows it at work: `working`;
 * - its row has something for the user, or they asked to keep it here, or its reminder is due: `needsYou`. A
 *   failure stops counting once they have opened the session: nothing else would ever end it;
 * - anything else (looked at, stopped, messages queued for it): `recent`.
 */
export function rankSessionOverviewCandidate(
    candidate: SessionOverviewCandidate,
    nowMs: number,
    options: SessionOverviewRankOptions = {},
): SessionOverviewRank {
    const session = resolveSessionListRowSession(candidate.state?.renderable, candidate.row.session);
    const sessionState = getSessionStatus(session, nowMs).state;
    const attention = resolveSessionListRowAttention({
        session,
        state: candidate.state,
        sessionState,
        backgroundWorkAttentionMode: normalizeSessionListBackgroundWorkAttentionMode(options.backgroundWorkAttentionMode),
        workingPlacementReason: candidate.row.workingPlacementReason,
    });
    const indicator = resolveSessionRowSignalIndicator({
        // An archive in flight shows as work on the row, which leaves the list from where it was.
        attentionState: attention.presentsArchiving
            ? resolveSessionRowAttentionState(attention.listAttentionState)
            : attention.rowAttentionState,
        backgroundActive: sessionState === 'background_active',
    });
    const lastActiveAt = resolveSessionListRowMeaningfulActivityAt(candidate.state ?? {}, session) ?? 0;
    if (indicator === 'working') {
        return { key: candidate.key, group: 'working', priority: 0, at: resolveRunningTurnStartedAt(session) ?? lastActiveAt };
    }

    const kept = options.attentionStandingPolicy !== undefined
        && resolveSessionAttentionStandingSource(options.attentionStandingPolicy, candidate.key, nowMs) === 'override';
    const reason = (attention.presentsSeenFailure ? undefined : REASON_BY_INDICATOR[indicator])
        ?? (kept ? 'standing' : undefined);
    return reason
        ? { key: candidate.key, group: 'needsYou', priority: SESSION_LIST_ATTENTION_REASON_PRIORITY[reason], at: lastActiveAt }
        : { key: candidate.key, group: 'recent', priority: 0, at: lastActiveAt };
}

/** The order inside one group. */
function compareRanks(a: SessionOverviewRank, b: SessionOverviewRank): number {
    return (a.priority - b.priority)
        // Running sessions: the longest turn first, so a new one joins at the end. The others: newest first.
        || (a.group === 'working' ? a.at - b.at : b.at - a.at)
        || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

/** The keys each group shows, in order: every session waiting for the user or at work, and the five used last. */
export function orderSessionOverviewKeys(ranks: ReadonlyArray<SessionOverviewRank>): SessionOverviewKeys {
    const keysOf = (group: SessionOverviewGroup) => (
        ranks.filter((rank) => rank.group === group).sort(compareRanks).map((rank) => rank.key)
    );
    return {
        needsYou: keysOf('needsYou'),
        working: keysOf('working'),
        recent: keysOf('recent').slice(0, RECENT_SESSIONS_LIMIT),
    };
}

/** `rankSessionOverviewCandidate`, then `orderSessionOverviewKeys`. */
export function groupSessionOverviewCandidates(
    candidates: ReadonlyArray<SessionOverviewCandidate>,
    nowMs: number,
    options: SessionOverviewRankOptions = {},
): SessionOverviewKeys {
    return orderSessionOverviewKeys(candidates.map((candidate) => rankSessionOverviewCandidate(candidate, nowMs, options)));
}

// A group's row keeps its object while its session row is the same, so a new order re-renders nothing.
const overviewRows = new WeakMap<SessionRow, Partial<Record<SessionOverviewGroup, SessionRow>>>();

/** A session row as a group shows it: a flat leaf of the group, whatever folder it sits in. */
export function toSessionOverviewRow(row: SessionRow, group: SessionOverviewGroup): SessionRow {
    const cached = overviewRows.get(row);
    const placed = cached?.[group] ?? {
        ...row,
        groupKey: SESSION_OVERVIEW_GROUP_KEYS[group],
        groupKind: 'overview' as const,
        treeKey: undefined,
        folderDepth: 0,
    };
    if (!cached?.[group]) overviewRows.set(row, { ...cached, [group]: placed });
    return placed;
}
