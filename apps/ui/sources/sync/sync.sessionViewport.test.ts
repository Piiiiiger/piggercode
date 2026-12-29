import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture } from '@/dev/testkit';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web' },
        AppState: {
            currentState: 'active',
            addEventListener: vi.fn(() => ({ remove: vi.fn() })),
        },
    });
});

vi.mock('@/sync/api/session/apiSocket', () => ({
    apiSocket: {
        onMessage: vi.fn(),
        onError: vi.fn(),
        onReconnected: vi.fn(),
        onStatusChange: vi.fn(() => () => {}),
        onConnectionStateChange: vi.fn(() => () => {}),
        connect: vi.fn(),
        disconnect: vi.fn(),
        initialize: vi.fn(),
        request: vi.fn(async () => new Response('ok', { status: 200 })),
    },
}));

vi.mock('@/log', () => ({
    log: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

describe('sync session viewport', () => {
    type SyncWithHydrationPrioritySelector = Readonly<{
        getPrioritizedSessionHydrationIds: () => string[];
    }>;

    function buildSessionListItem(id: string): SessionListViewItem {
        return {
            type: 'session',
            session: buildSessionListRenderableFromSession(createSessionFixture({ id })),
        };
    }

    beforeEach(() => {
        vi.resetModules();
    });

    it('leaves eager session-list hydration rows out of prioritized hydration ids', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const { sync } = await import('./sync');

        storage.setState((state) => ({
            ...state,
            sessionListViewData: [
                buildSessionListItem('s_eager_1'),
                buildSessionListItem('s_eager_2'),
                buildSessionListItem('s_eager_3'),
            ],
        }));

        const ids = (sync as unknown as SyncWithHydrationPrioritySelector).getPrioritizedSessionHydrationIds();

        expect(ids).toEqual([]);
    });

    it('hydrates deferred hidden session state on reveal and clears the marker', async () => {
        const { sync } = await import('./sync');
        const invalidateCoalesced = vi.fn();
        const hydrateVisibleSession = vi.fn(async () => true);
        const sessionId = 'session-state-reveal';
        type DeferredStateHydrationHarness = {
            markSessionStateHydrationDeferred: (sessionId: string) => void;
            messagesSync: Map<string, { invalidateCoalesced: () => void }>;
            ensureSessionVisibleForMessageRoute: (
                sessionId: string,
                options?: Readonly<{ forceRefresh?: boolean }>,
            ) => Promise<boolean>;
        };
        const harness = sync as unknown as DeferredStateHydrationHarness;

        harness.messagesSync = new Map([[sessionId, { invalidateCoalesced }]]);
        harness.ensureSessionVisibleForMessageRoute = hydrateVisibleSession;
        harness.markSessionStateHydrationDeferred(sessionId);

        sync.onSessionVisible(sessionId);
        sync.onSessionVisible(sessionId);

        expect(hydrateVisibleSession).toHaveBeenCalledTimes(1);
        expect(hydrateVisibleSession).toHaveBeenCalledWith(sessionId, { forceRefresh: true });
        expect(invalidateCoalesced).toHaveBeenCalledTimes(2);
    });

    it('limits historical viewport sessions used for session-list hydration priority', async () => {
        const { sync } = await import('./sync');
        const dateNow = vi.spyOn(Date, 'now');
        const harness = sync as unknown as {
            syncTuning: { sessionViewportHydrationPriorityMaxRows: number };
            getPrioritizedSessionHydrationIds: () => string[];
        };
        harness.syncTuning = {
            ...harness.syncTuning,
            sessionViewportHydrationPriorityMaxRows: 3,
        };

        ['session-1', 'session-2', 'session-3', 'session-4', 'session-5'].forEach((sessionId, index) => {
            dateNow.mockReturnValue(1_000 + index);
            sync.onSessionVisible(sessionId);
        });

        expect(harness.getPrioritizedSessionHydrationIds()).toEqual(['session-5', 'session-4', 'session-3']);

        dateNow.mockRestore();
    });

    it('includes the actively viewed session in hydration priority before viewport tracking exists', async () => {
        const { sync } = await import('./sync');
        const { clearActiveViewingSessionId, setActiveViewingSessionId } = await import(
            '@/sync/domains/session/activeViewingSession'
        );

        setActiveViewingSessionId('session-active', 1);
        try {
            const priorityIds = (
                sync as unknown as { getPrioritizedSessionHydrationIds: () => string[] }
            ).getPrioritizedSessionHydrationIds();

            expect(priorityIds[0]).toBe('session-active');
        } finally {
            clearActiveViewingSessionId('session-active', 1);
        }
    });

    it('includes route-visible session surfaces in hydration priority before read lifecycle mounts', async () => {
        const { sync } = await import('./sync');
        const { clearActiveViewingSessionsForServerScopeReset, markSessionHidden, markSessionVisible } = await import(
            '@/sync/domains/session/activeViewingSession'
        );

        clearActiveViewingSessionsForServerScopeReset();
        markSessionVisible('session-route-visible', 'server-a');
        try {
            const priorityIds = (
                sync as unknown as { getPrioritizedSessionHydrationIds: () => string[] }
            ).getPrioritizedSessionHydrationIds();

            expect(priorityIds[0]).toBe('session-route-visible');
        } finally {
            markSessionHidden('session-route-visible', 'server-a');
        }
    });

    it('clears active viewing hydration priority when server-scoped runtime state resets', async () => {
        const { sync } = await import('./sync');
        const { getActiveViewingSessionId, setActiveViewingSessionId } = await import(
            '@/sync/domains/session/activeViewingSession'
        );

        setActiveViewingSessionId('session-active', 1);
        expect(getActiveViewingSessionId()).toBe('session-active');

        sync.disconnectServer();

        const priorityIds = (
            sync as unknown as { getPrioritizedSessionHydrationIds: () => string[] }
        ).getPrioritizedSessionHydrationIds();

        expect(getActiveViewingSessionId()).toBeNull();
        expect(priorityIds).not.toContain('session-active');
    });
});
