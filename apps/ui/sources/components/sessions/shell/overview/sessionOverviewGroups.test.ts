import { describe, expect, it } from 'vitest';

import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { SessionAttentionStandingPolicy } from '@/sync/domains/session/organization/attentionStanding';

import { MINUTE, overviewTestRow, overviewTestSession } from './sessionOverview.testkit';
import { groupSessionOverviewCandidates, type SessionOverviewRankOptions } from './sessionOverviewGroups';

const NOW = 1_800_000_000_000;
type Fields = Partial<SessionListRenderableSession>;

/** A session the groups may show, as the list holds it, with the store showing its row the same session. */
const candidate = (key: string, fields: Fields = {}) => {
    const renderable = overviewTestSession(key, NOW, fields);
    return { key: `server-1:${key}`, row: overviewTestRow(renderable), state: { renderable } };
};
const group = (candidates: ReadonlyArray<ReturnType<typeof candidate>>, options: SessionOverviewRankOptions = {}) => {
    const keys = groupSessionOverviewCandidates(candidates, NOW, options);
    const names = (list: ReadonlyArray<string>) => list.map((key) => key.replace('server-1:', ''));
    return { needsYou: names(keys.needsYou), working: names(keys.working), recent: names(keys.recent) };
};

const activeAt = (minutesAgo: number): Fields => ({ meaningfulActivityAt: NOW - minutesAgo * MINUTE });
const running = (minutes: number): Fields => ({ latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: NOW - minutes * MINUTE });
const stopped: Fields = { active: false, presence: NOW - 60 * MINUTE, activeAt: NOW - 60 * MINUTE };
/** A turn that finished; `seen` when the user opened the session after it. */
const finished = (minutesAgo: number, seen: boolean): Fields => ({
    ...activeAt(minutesAgo),
    seq: 4,
    latestReadyEventSeq: 4,
    lastViewedSessionSeq: seen ? 4 : 1,
});
const failed = (minutesAgo: number, viewedSeq: number | undefined): Fields => ({
    ...activeAt(minutesAgo),
    seq: 6,
    latestTurnStatus: 'failed',
    latestTurnStatusObservedAt: NOW - minutesAgo * MINUTE,
    lastRuntimeIssue: { kind: 'provider_error', message: 'boom' } as never,
    lastViewedSessionSeq: viewedSeq,
});
const keep = (keys: Readonly<Record<string, boolean | { standing: boolean; remindAt?: number }>>, defaultStanding = false): SessionAttentionStandingPolicy => ({
    defaultStanding,
    overridesBySessionKey: Object.fromEntries(Object.entries(keys).map(([key, value]) => [
        `server-1:${key}`,
        typeof value === 'boolean' ? value : { ...value, updatedAt: NOW },
    ])),
});

describe('groupSessionOverviewCandidates', () => {
    it('sorts sessions by what their rows tell the user: something for them, at work, or just used last', () => {
        expect(group([
            candidate('seen', finished(3, true)),
            candidate('to-review', finished(20, false)),
            candidate('working', { ...activeAt(200), ...running(12) }),
            candidate('asks', { ...activeAt(250), ...running(30), hasPendingPermissionRequests: true }),
            candidate('stopped', { ...activeAt(5), ...stopped }),
        ])).toEqual({
            needsYou: ['asks', 'to-review'],
            working: ['working'],
            recent: ['seen', 'stopped'],
        });
    });

    it('puts what blocks a turn first, then failures, finished turns and unread ones, the newest of a kind first', () => {
        expect(group([
            candidate('review-old', finished(90, false)),
            candidate('review-new', finished(2, false)),
            candidate('failed', failed(300, 1)),
            candidate('permission', { ...running(1), hasPendingPermissionRequests: true }),
            candidate('question', { ...running(500), hasPendingUserActionRequests: true }),
        ]).needsYou).toEqual(['question', 'permission', 'failed', 'review-new', 'review-old']);
    });

    it('lists running sessions with the longest turn first', () => {
        expect(group([
            candidate('started-last', running(1)),
            candidate('started-first', running(40)),
            candidate('started-second', running(13)),
        ]).working).toEqual(['started-first', 'started-second', 'started-last']);
    });

    it('orders every group by its own rule, however the list holds the sessions among each other', () => {
        const sessions = [
            candidate('asks', { ...activeAt(2), ...running(3), hasPendingPermissionRequests: true }),
            candidate('to-review', finished(9, false)),
            candidate('run-short', { ...activeAt(4), ...running(4) }),
            candidate('seen-new', finished(10, true)),
            candidate('seen-mid', finished(11, true)),
            candidate('run-mid', { ...activeAt(6), ...running(6) }),
            candidate('run-long', { ...activeAt(7), ...running(7) }),
            candidate('seen-old', finished(12, true)),
        ];
        for (let shift = 0; shift < sessions.length; shift += 1) {
            const held = [...sessions.slice(shift), ...sessions.slice(0, shift)];
            for (const list of [held, [...held].reverse()]) {
                expect(group(list)).toEqual({
                    needsYou: ['asks', 'to-review'],
                    working: ['run-long', 'run-mid', 'run-short'],
                    recent: ['seen-new', 'seen-mid', 'seen-old'],
                });
            }
        }
    });

    it('shows five recent sessions at most, newest first, and every one of the other two groups', () => {
        const many = (name: string, fields: (index: number) => Fields) =>
            Array.from({ length: 7 }, (_, index) => candidate(`${name}-${index}`, fields(index)));
        const groups = group([
            ...many('seen', (index) => finished(index + 1, true)),
            ...many('review', (index) => finished(index + 1, false)),
            ...many('running', (index) => running(index + 1)),
        ]);

        expect(groups.recent).toEqual(['seen-0', 'seen-1', 'seen-2', 'seen-3', 'seen-4']);
        expect(groups.needsYou).toHaveLength(7);
        expect(groups.working).toHaveLength(7);
    });

    it('lets a failure go once the user has opened the session, and keeps one whose reading is unknown', () => {
        expect(group([
            candidate('failed-new', failed(10, 3)),
            candidate('failed-seen', failed(20, 6)),
            candidate('failed-never-opened', failed(30, undefined)),
        ])).toMatchObject({ needsYou: ['failed-new', 'failed-never-opened'], recent: ['failed-seen'] });
    });

    it('keeps what the user asked to keep, whatever its own state, but not what only the account default keeps', () => {
        const sessions = [
            candidate('quiet', finished(10, true)),
            candidate('failed-seen', failed(20, 6)),
            candidate('let-go', finished(30, true)),
            candidate('busy', running(5)),
            candidate('other', finished(40, true)),
        ];
        const standing = { quiet: true, 'failed-seen': true, 'let-go': false, busy: true };

        for (const defaultStanding of [false, true]) {
            expect(group(sessions, { attentionStandingPolicy: keep(standing, defaultStanding) })).toEqual({
                needsYou: ['quiet', 'failed-seen'],
                working: ['busy'],
                recent: ['let-go', 'other'],
            });
        }
    });

    it('keeps a session after everything that has something of its own to say', () => {
        expect(group([
            candidate('kept', finished(1, true)),
            candidate('to-review', finished(500, false)),
        ], { attentionStandingPolicy: keep({ kept: true }) }).needsYou).toEqual(['to-review', 'kept']);
    });

    it('brings a session back when its reminder is due, not before', () => {
        const session = [candidate('later', finished(10, true))];
        const remindAt = (at: number) => ({ attentionStandingPolicy: keep({ later: { standing: false, remindAt: at } }) });

        expect(group(session, remindAt(NOW + MINUTE))).toMatchObject({ needsYou: [], recent: ['later'] });
        expect(group(session, remindAt(NOW - MINUTE))).toMatchObject({ needsYou: ['later'], recent: [] });
    });

    it('counts work left in the background as running, as its row does', () => {
        const background: Fields = {
            ...finished(10, true),
            latestTurnStatus: 'completed',
            runtimeActivityState: 'active',
            runtimeActivityActiveCount: 1,
            runtimeActivityObservedAt: NOW,
        } as Fields;

        expect(group([candidate('background', background)]).working).toEqual(['background']);
    });

    it('no longer counts a turn as running once its runner is gone', () => {
        const gone: Fields = {
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: NOW - 10 * MINUTE,
            activeAt: NOW - 10 * MINUTE,
            presence: NOW - 10 * MINUTE,
        };

        expect(group([candidate('gone', { ...activeAt(200), ...gone })])).toMatchObject({ working: [], recent: ['gone'] });
    });

    it('keeps a session where it was while it is being archived', () => {
        expect(group([
            candidate('reviewed', { ...finished(10, true), archiving: true }),
            candidate('to-review', { ...finished(10, false), archiving: true }),
        ])).toEqual({ needsYou: ['to-review'], working: [], recent: ['reviewed'] });
    });

    it('reads unread messages from the row\'s loaded transcript, like the row', () => {
        // A chat session whose runner is gone with its turn never closed: only its loaded messages tell that a
        // reply after the last ready event is unread.
        const replied = overviewTestSession('replied', NOW, {
            ...activeAt(90),
            ...stopped,
            seq: 5,
            latestReadyEventSeq: 4,
            lastViewedSessionSeq: 4,
            latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: NOW - 120 * MINUTE,
        });
        const messages = { renderableAggregate: { messageCount: 3, latestUnreadAffectingMessageSeq: 5 } } as never;

        expect(groupSessionOverviewCandidates([
            { key: 'replied', row: overviewTestRow(replied), state: { renderable: replied, messages } },
        ], NOW).needsYou).toEqual(['replied']);
    });
});
