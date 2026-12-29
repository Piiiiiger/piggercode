import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import {
    clearActiveViewingSessionsForServerScopeReset,
    getActiveViewingSessionId,
    isSessionVisible,
} from '@/sync/domains/session/activeViewingSession';
import { resetSessionManualUnreadHoldsForTests } from '@/sync/domains/session/readState/sessionManualUnreadHold';

import { useSessionViewedLifecycle } from './useSessionViewedLifecycle';

const apiMocks = vi.hoisted(() => ({ setSessionAttentionStanding: vi.fn() }));
// The HTTP adapter is the system boundary; the lifecycle, mutation owner, and store stay real.
vi.mock('@/sync/api/session/sessionOrganizationApi', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/api/session/sessionOrganizationApi')>(),
    setSessionAttentionStanding: apiMocks.setSessionAttentionStanding,
}));

type ScopedViewedLifecycleInput = Parameters<typeof useSessionViewedLifecycle>[0] & Readonly<{
    serverId?: string | null;
}>;

vi.mock('@react-navigation/native', () => ({
    useFocusEffect: (effect: () => void | (() => void)) => {
        React.useEffect(() => {
            const cleanup = effect();
            return () => {
                cleanup?.();
            };
        }, [effect]);
    },
}));

describe('useSessionViewedLifecycle', () => {
    beforeEach(() => {
        resetSessionManualUnreadHoldsForTests();
        clearActiveViewingSessionsForServerScopeReset();
        apiMocks.setSessionAttentionStanding.mockReset();
    });

    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
        clearActiveViewingSessionsForServerScopeReset();
    });

    it('tracks focused viewing activation without owning surface visibility', async () => {
        const hook = await renderHook((input: ScopedViewedLifecycleInput) => {
            useSessionViewedLifecycle(input);
            return null;
        }, {
            initialProps: {
                sessionId: 'shared-session',
                serverId: 'server-a',
                surfaceFocused: true,
                visibleReadSeq: null,
            } satisfies ScopedViewedLifecycleInput,
        });

        expect(getActiveViewingSessionId()).toBe('shared-session');
        expect(isSessionVisible('shared-session', 'server-a')).toBe(false);

        await hook.unmount();

        expect(getActiveViewingSessionId()).toBeNull();
        expect(isSessionVisible('shared-session', 'server-a')).toBe(false);
    });

    it('marks the session viewed up to its new seq when the seq advances while it is focused', async () => {
        vi.useFakeTimers();
        const { sync } = await import('@/sync/sync');
        const markSessionViewed = vi.spyOn(sync, 'markSessionViewed').mockResolvedValue(undefined);
        try {
            const hook = await renderHook((input: ScopedViewedLifecycleInput) => {
                useSessionViewedLifecycle(input);
                return null;
            }, {
                initialProps: {
                    sessionId: 'terminal-session',
                    serverId: 'server-a',
                    surfaceFocused: true,
                    visibleReadSeq: 83,
                } satisfies ScopedViewedLifecycleInput,
            });
            await vi.advanceTimersByTimeAsync(1_000);
            markSessionViewed.mockClear();

            // The turn finished while the session is open: its seq moves to the ready event's.
            await hook.rerender({
                sessionId: 'terminal-session',
                serverId: 'server-a',
                surfaceFocused: true,
                visibleReadSeq: 84,
            });
            await vi.advanceTimersByTimeAsync(300);

            expect(markSessionViewed).toHaveBeenCalledWith('terminal-session', { sessionSeq: 84 });
            await hook.unmount();
        } finally {
            vi.useRealTimers();
        }
    });

});
