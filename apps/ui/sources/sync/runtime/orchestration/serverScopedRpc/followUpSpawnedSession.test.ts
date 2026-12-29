import { beforeEach, describe, expect, it, vi } from 'vitest';

const getServerFeaturesSnapshotMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/api/capabilities/serverFeaturesClient', () => ({
    getServerFeaturesSnapshot: getServerFeaturesSnapshotMock,
}));

import type { Session } from '@/sync/domains/state/storageTypes';
import {
    requireSpawnedSessionVisibleForRoute,
} from './followUpSpawnedSession';

describe('followUpSpawnedSessionWithServerScope', () => {
    beforeEach(() => {
        getServerFeaturesSnapshotMock.mockReset();
        getServerFeaturesSnapshotMock.mockResolvedValue({
            status: 'ready',
            features: {
                capabilities: {
                    compatibility: {
                        pendingInput: { currentPendingInputProtocolVersion: 1 },
                    },
                },
                features: {
                    sharing: {
                        pendingQueueV2: { enabled: true },
                        pendingDeliveryState: { enabled: true },
                    },
                },
            },
        });
    });

    it('waits through bounded post-spawn propagation before requiring route visibility', async () => {
        vi.useFakeTimers();
        try {
            let stored: Session | null = null;
            const hydrated = {
                id: 'spawned',
                encryptionMode: 'plain',
            } as Session;
            const ensureSessionVisibleForMessageRoute = vi.fn(async () => {
                if (ensureSessionVisibleForMessageRoute.mock.calls.length === 2) {
                    stored = hydrated;
                }
            });

            const visibility = requireSpawnedSessionVisibleForRoute({
                sessionId: 'spawned',
                serverId: 'server-a',
                getStoredSession: () => stored,
                ensureSessionVisibleForMessageRoute,
            });
            await vi.advanceTimersByTimeAsync(250);

            await expect(visibility).resolves.toBe(hydrated);
            expect(ensureSessionVisibleForMessageRoute).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });

});
