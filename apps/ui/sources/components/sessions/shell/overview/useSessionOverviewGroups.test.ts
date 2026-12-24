import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';

import { createSessionMessagesFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';

import { MINUTE, overviewTestRow, overviewTestSession } from './sessionOverview.testkit';
import { useSessionOverviewGroups, type SessionOverviewRows } from './useSessionOverviewGroups';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(async () => {
    await standardCleanup();
    storage.setState({ sessionListRenderables: {}, sessionMessages: {} } as never);
});

const ids = (rows: SessionOverviewRows) => ({
    needsYou: rows.needsYou.map((row) => row.session.id),
    working: rows.working.map((row) => row.session.id),
    recent: rows.recent.map((row) => row.session.id),
});

describe('useSessionOverviewGroups', () => {
    it('moves a session to the running ones as soon as it starts working, without the list being rebuilt', async () => {
        const now = Date.now();
        const quiet = overviewTestSession('quiet', now, { meaningfulActivityAt: now - 2 * MINUTE });
        const later = overviewTestSession('later', now, { meaningfulActivityAt: now - 90 * MINUTE });
        // The list's rows were built before `later` started its turn and are not rebuilt.
        const rows = [overviewTestRow(quiet), overviewTestRow(later)];
        storage.setState({ sessionListRenderables: { quiet, later } } as never);

        const hook = await renderHook(() => useSessionOverviewGroups(rows, { enabled: true }));
        expect(ids(hook.getCurrent())).toEqual({ needsYou: [], working: [], recent: ['quiet', 'later'] });

        await act(async () => {
            storage.setState({
                sessionListRenderables: {
                    quiet,
                    later: { ...later, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: Date.now() },
                },
            } as never);
        });

        expect(ids(hook.getCurrent())).toEqual({ needsYou: [], working: ['later'], recent: ['quiet'] });
        // Each is shown as a flat row of its group, wherever its folder is.
        expect(hook.getCurrent().recent[0]).toMatchObject({ groupKey: 'recent', groupKind: 'overview', folderDepth: 0, session: quiet });
        expect(hook.getCurrent().working[0]).toMatchObject({ groupKey: 'overview:working', groupKind: 'overview' });
    });

    it('takes a failure the user has not seen as waiting for them, also when they had the session open before', async () => {
        const now = Date.now();
        const failed = overviewTestSession('failed', now, {
            seq: 6,
            lastViewedSessionSeq: 4,
            meaningfulActivityAt: now - MINUTE,
            latestTurnStatus: 'failed',
            latestTurnStatusObservedAt: now - MINUTE,
            lastRuntimeIssue: { kind: 'provider_error', message: 'boom' } as never,
        });
        storage.setState({
            sessionListRenderables: { failed },
            // What was loaded while it was open ends where they left.
            sessionMessages: {
                failed: createSessionMessagesFixture({
                    renderableAggregate: { messageCount: 1, latestUnreadAffectingMessageSeq: 4 } as never,
                }),
            },
        } as never);

        const hook = await renderHook(() => useSessionOverviewGroups([overviewTestRow(failed)], { enabled: true }));
        expect(ids(hook.getCurrent())).toEqual({ needsYou: ['failed'], working: [], recent: [] });
    });

    it('follows a change of what the user asked to keep', async () => {
        const now = Date.now();
        const quiet = overviewTestSession('quiet', now, { meaningfulActivityAt: now - 2 * MINUTE });
        const rows = [overviewTestRow(quiet)];
        storage.setState({ sessionListRenderables: { quiet } } as never);
        const kept = { defaultStanding: false, overridesBySessionKey: { 'server-1:quiet': true } };

        const hook = await renderHook(
            (props: { kept: boolean }) => useSessionOverviewGroups(rows, { enabled: true, attentionStandingPolicy: props.kept ? kept : undefined }),
            { initialProps: { kept: false } },
        );
        expect(ids(hook.getCurrent()).recent).toEqual(['quiet']);

        await hook.rerender({ kept: true });
        expect(ids(hook.getCurrent())).toEqual({ needsYou: ['quiet'], working: [], recent: [] });
    });

    it('keeps what it showed while the list is not the one in use', async () => {
        const now = Date.now();
        const quiet = overviewTestSession('quiet', now, { meaningfulActivityAt: now - 2 * MINUTE });
        const rows = [overviewTestRow(quiet)];
        storage.setState({ sessionListRenderables: { quiet } } as never);
        const hook = await renderHook(
            (props: { enabled: boolean }) => useSessionOverviewGroups(rows, { enabled: props.enabled }),
            { initialProps: { enabled: true } },
        );

        await hook.rerender({ enabled: false });
        await act(async () => {
            storage.setState({
                sessionListRenderables: { quiet: { ...quiet, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: Date.now() } },
            } as never);
        });
        expect(ids(hook.getCurrent()).recent).toEqual(['quiet']);

        await hook.rerender({ enabled: true });
        expect(ids(hook.getCurrent()).working).toEqual(['quiet']);
    });
});
