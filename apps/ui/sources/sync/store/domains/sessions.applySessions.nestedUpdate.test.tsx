import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { useLocalActivityBadgeSnapshot } from '@/activity/badges/useLocalActivityBadgeSnapshot';
import { useSession, useSessionListViewData } from '@/sync/domains/state/storage';
import { storage } from '@/sync/domains/state/storageStore';
import type { Session } from '@/sync/domains/state/storageTypes';

const SESSION_ID = 's_apply_nested';

function createSession(overrides: Partial<Session> = {}): Session {
    return {
        id: SESSION_ID,
        seq: 1,
        encryptionMode: 'plain',
        createdAt: 1_000,
        updatedAt: 1_000,
        active: true,
        activeAt: 1_000,
        thinking: true,
        thinkingAt: 1_000,
        presence: 'online',
        latestTurnStatus: 'in_progress',
        latestTurnStatusObservedAt: 1_000,
        accessLevel: 'edit',
        canApprovePermissions: true,
        metadataVersion: 1,
        agentStateVersion: 1,
        metadata: { path: '/tmp/repo', host: 'localhost', machineId: 'm1' },
        agentState: {},
        ...overrides,
    } as Session;
}

afterEach(() => {
    standardCleanup();
});

describe('applySessions nested React updates', () => {
    it('does not exceed React nested update depth on repeated socket heartbeats', async () => {
        const previousState = storage.getState();
        try {
            const observedAt = Date.now();
            storage.getState().applySessions([createSession({
                updatedAt: observedAt,
                activeAt: observedAt,
                thinkingAt: observedAt,
                latestTurnStatusObservedAt: observedAt,
            })]);

            const hook = await renderHook(() => {
                useLocalActivityBadgeSnapshot({
                    badgesEnabled: true,
                    friendRequestCount: 0,
                    hasNonNumericInboxAttention: false,
                    sessionOptions: {
                        showUnread: true,
                        showPendingPermissionRequests: true,
                        showPendingUserActionRequests: true,
                    },
                });
                useSessionListViewData();
                return useSession(SESSION_ID)?.activeAt;
            }, {
                flushOptions: { cycles: 1, turns: 4 },
            });

            await act(async () => {
                for (let index = 0; index < 60; index += 1) {
                    const activeAt = observedAt + index;
                    storage.getState().applySessions([createSession({
                        updatedAt: activeAt,
                        activeAt,
                        thinkingAt: activeAt,
                        latestTurnStatusObservedAt: activeAt,
                    })]);
                }
            });

            expect(hook.getCurrent()).toBe(observedAt + 59);
            await hook.unmount();
        } finally {
            storage.setState(previousState, true);
        }
    });
});
