import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web' },
        AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
    });
});

vi.mock('@/log', () => ({
    log: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const requestMock = vi.hoisted(() => vi.fn());
vi.mock('@/sync/api/session/apiSocket', () => ({
    apiSocket: {
        request: requestMock,
        emitWithAck: vi.fn(),
        send: vi.fn(),
        onMessage: vi.fn(),
        onStatusChange: vi.fn(),
        onReconnected: vi.fn(),
        disconnect: vi.fn(),
        initialize: vi.fn(),
    },
}));

import { storage } from './domains/state/storage';
import type { Session } from './domains/state/storageTypes';

type SyncGapFillDeferralTestAccess = {
    encryption: {
        getSessionEncryption: (sessionId: string) => null;
    };
    activeServerSessionIds: Set<string>;
    hasFetchedSessionsSnapshotForActiveServer: boolean;
    sessionMessagesBeforeSeqByKey: Map<string, number>;
    sessionMessagesHasMoreOlderByKey: Map<string, boolean>;
    getOrCreateMessagesSync: (sessionId: string) => { awaitQueue: (opts?: { timeoutMs?: number }) => Promise<void> };
};

const initialStorageState = storage.getState();

const SESSION_ID = 's1';

function createSession(sessionId: string): Session {
    const now = Date.now();
    return {
        id: sessionId,
        seq: 0,
        encryptionMode: 'plain',
        createdAt: now,
        updatedAt: now,
        active: true,
        activeAt: now,
        metadata: null,
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        optimisticThinkingAt: null,
    };
}

function emptyMessagesResponse(): Response {
    return new Response(
        JSON.stringify({ messages: [], hasMore: false, nextBeforeSeq: null }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
}

/** Requests issued by the background messages catch-up (`fetchMessages`), excluding older paging. */
function catchUpRequestPaths(): string[] {
    return requestMock.mock.calls
        .map((call) => String(call[0]))
        .filter((path) => path.includes('/messages?') && !path.includes('beforeSeq='));
}

async function seedPagedSession(): Promise<SyncGapFillDeferralTestAccess> {
    const { sync } = await import('./sync');
    const syncForTest = sync as unknown as SyncGapFillDeferralTestAccess;
    sync.disconnectServer();

    storage.getState().applySessions([createSession(SESSION_ID)]);

    syncForTest.encryption = {
        getSessionEncryption: () => null,
    };
    syncForTest.activeServerSessionIds = new Set<string>([SESSION_ID]);
    syncForTest.hasFetchedSessionsSnapshotForActiveServer = true;
    syncForTest.sessionMessagesBeforeSeqByKey.set(`${SESSION_ID}:main`, 9);
    syncForTest.sessionMessagesHasMoreOlderByKey.set(`${SESSION_ID}:main`, true);
    return syncForTest;
}

describe('sync gap-fill deferral during user older pagination', () => {
    beforeEach(() => {
        storage.setState(initialStorageState, true);
        requestMock.mockReset();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('fetches immediately when no older load is in flight', async () => {
        await seedPagedSession();
        const { sync } = await import('./sync');
        requestMock.mockImplementation(() => Promise.resolve(emptyMessagesResponse()));

        await sync.refreshSessionMessages(SESSION_ID);

        expect(catchUpRequestPaths()).toHaveLength(1);
    });

});
