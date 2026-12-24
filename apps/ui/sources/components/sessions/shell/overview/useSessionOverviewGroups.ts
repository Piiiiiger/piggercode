import React from 'react';

import { useSessionListRuntimeNowMs } from '@/hooks/session/sessionListRuntimeClock';
import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';
import { storage } from '@/sync/domains/state/storage';
import { selectSessionListRowStateSnapshot } from '@/sync/store/sessionListRowStateSnapshot';

import type { SessionListRowStateSnapshot, SessionListRowStoreState } from '../row/sessionListRowModelTypes';
import { SESSION_OVERVIEW_GROUPS, type SessionOverviewGroup } from './sessionOverviewGroupIds';
import {
    orderSessionOverviewKeys,
    rankSessionOverviewCandidate,
    sessionOverviewKey,
    toSessionOverviewRow,
    type SessionOverviewRank,
    type SessionOverviewRankOptions,
} from './sessionOverviewGroups';

type SessionRow = Extract<SessionListViewItem, { type: 'session' }>;
export type SessionOverviewRows = Readonly<Record<SessionOverviewGroup, ReadonlyArray<SessionRow>>>;

const NO_ROWS: SessionOverviewRows = { needsYou: [], working: [], recent: [] };

/** A session's last rank, with what it was computed from: the rank holds while none of them changed. */
type RankedCandidate = Readonly<{
    row: SessionRow;
    snapshot: SessionListRowStateSnapshot;
    nowMs: number;
    options: SessionOverviewRankOptions;
    rank: SessionOverviewRank;
}>;

function sameSnapshot(a: SessionListRowStateSnapshot, b: SessionListRowStateSnapshot): boolean {
    return a.session === b.session && a.renderable === b.renderable && a.messages === b.messages && a.pending === b.pending;
}

function sameRank(a: SessionOverviewRank, b: SessionOverviewRank): boolean {
    return a.group === b.group && a.priority === b.priority && a.at === b.at;
}

/**
 * The rows of the groups above the folder tree, out of `rows` (every session the list holds), placed by what their
 * rows show: each session's row store snapshot, the same the row reads, with the rows' settings. A store change
 * ranks again only the sessions whose row inputs changed, and the groups re-render only when what they show, or
 * its order, changes. While the list is not the one in use (behind an open session on a phone, under a modal)
 * they keep what they showed.
 */
export function useSessionOverviewGroups(
    rows: ReadonlyArray<SessionRow>,
    params: SessionOverviewRankOptions & Readonly<{ enabled: boolean }>,
): SessionOverviewRows {
    const { attentionStandingPolicy, backgroundWorkAttentionMode, enabled } = params;
    const options = React.useMemo<SessionOverviewRankOptions>(
        () => ({ attentionStandingPolicy, backgroundWorkAttentionMode }),
        [attentionStandingPolicy, backgroundWorkAttentionMode],
    );
    const runtimeNowMs = useSessionListRuntimeNowMs(enabled);
    const shownKeysRef = React.useRef('');
    // The last ranking: each session's rank and the keys they ordered to, read again when nothing changed.
    const rankedRef = React.useRef<Readonly<{ candidates: ReadonlyMap<string, RankedCandidate>; keys: string }>>({
        candidates: new Map(),
        keys: '',
    });
    const selectKeys = React.useCallback((state: SessionListRowStoreState): string => {
        if (!enabled) return shownKeysRef.current;
        if (rows.length === 0) return '';
        const previous = rankedRef.current.candidates;
        const next = new Map<string, RankedCandidate>();
        let changed = previous.size !== rows.length;
        for (const row of rows) {
            const key = sessionOverviewKey(row);
            const snapshot = selectSessionListRowStateSnapshot(state, { sessionId: row.session.id, serverId: row.serverId });
            const last = previous.get(key);
            if (
                last
                && last.row === row
                && last.nowMs === runtimeNowMs
                && last.options === options
                && sameSnapshot(last.snapshot, snapshot)
            ) {
                next.set(key, last);
                continue;
            }
            const rank = rankSessionOverviewCandidate({ key, row, state: snapshot }, runtimeNowMs, options);
            changed = changed || !last || !sameRank(last.rank, rank);
            next.set(key, { row, snapshot, nowMs: runtimeNowMs, options, rank });
        }
        const keys = changed
            ? writeKeys(orderSessionOverviewKeys(Array.from(next.values(), (entry) => entry.rank)))
            : rankedRef.current.keys;
        rankedRef.current = { candidates: next, keys };
        return keys;
    }, [enabled, options, rows, runtimeNowMs]);
    const keys = storage(selectKeys);
    shownKeysRef.current = keys;
    return React.useMemo(() => {
        if (!keys) return NO_ROWS;
        const byKey = new Map(rows.map((row) => [sessionOverviewKey(row), row] as const));
        const shown: Record<SessionOverviewGroup, SessionRow[]> = { needsYou: [], working: [], recent: [] };
        keys.split('\n').forEach((line, index) => {
            const group = SESSION_OVERVIEW_GROUPS[index]!;
            for (const key of line.split('\t')) {
                const row = byKey.get(key);
                if (row) shown[group].push(toSessionOverviewRow(row, group));
            }
        });
        return shown;
    }, [keys, rows]);
}

/** One string for what the groups show, a line per group, so the store subscription compares by value. */
function writeKeys(keys: ReturnType<typeof orderSessionOverviewKeys>): string {
    return SESSION_OVERVIEW_GROUPS.map((group) => keys[group].join('\t')).join('\n');
}
