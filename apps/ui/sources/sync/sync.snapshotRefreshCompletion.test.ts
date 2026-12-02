import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createServerFetchWithReachabilityProbe } from '@/dev/testkit/mocks/serverFetch';
import type { Encryption } from '@/sync/encryption/encryption';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

// The transport stays disconnected; HTTP, snapshot orchestration, queues and stores run normally.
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
        request: vi.fn(async (path: string, init?: RequestInit) => fetch(new URL(path, 'http://localhost:53288'), init)),
    },
}));

type SnapshotRuntime = {
    credentials: AuthCredentials | null;
    encryption: Encryption;
    serverID: string;
    changesCursor: string | null;
    disconnectServer: () => void;
};

describe('snapshot refresh completion', () => {
    let runtime: SnapshotRuntime;

    beforeEach(async () => {
        vi.resetModules();
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        upsertAndActivateServer({ serverUrl: 'http://localhost:53288', scope: 'tab' });
        const { sync } = await import('./sync');
        const { storage } = await import('./domains/state/storage');
        const { Encryption } = await import('@/sync/encryption/encryption');
        const { clearActiveViewingSessionsForServerScopeReset } = await import('@/sync/domains/session/activeViewingSession');
        clearActiveViewingSessionsForServerScopeReset();
        runtime = sync as unknown as SnapshotRuntime;
        runtime.credentials = { token: 'hdr.eyJzdWIiOiJ0ZXN0LWFjY291bnQifQ.sig' } as unknown as AuthCredentials;
        runtime.encryption = Encryption.createWithoutKeyMaterial();
        runtime.serverID = 'test-account';
        runtime.changesCursor = null;
        storage.setState({ profile: { ...storage.getState().profile, id: 'test-account' } });
    });

    afterEach(() => {
        runtime?.disconnectServer();
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it.each([false, true])('reconciles an omitted older session on pull-to-refresh when hasNext is %s', async (hasNext) => {
        const { sync } = await import('./sync');
        const { storage } = await import('./domains/state/storage');
        const row = (id: string, time: number) => ({
            id,
            seq: 1,
            createdAt: time,
            updatedAt: time,
            meaningfulActivityAt: time,
            active: false,
            activeAt: time,
            archivedAt: null,
            encryptionMode: 'plain',
            metadata: JSON.stringify({ path: '/workspace', host: 'test', name: id }),
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
        });
        const older = row('older-session', 100);
        const newer = row('newer-session', 200);
        let snapshot = {
            sessions: [newer, older],
            hasNext: false,
            nextCursor: null as string | null,
            includedActive: true,
        };
        vi.stubGlobal('fetch', vi.fn(createServerFetchWithReachabilityProbe(async (input) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.pathname === '/v2/session-organization') {
                return Response.json({
                    snapshot: {
                        schemaVersion: 1,
                        version: 1,
                        pins: [],
                        folders: [],
                        folderAssignments: [],
                        tags: [],
                        tagAssignments: [],
                        orderEntries: [],
                        labels: [],
                    },
                });
            }
            if (url.pathname === '/v2/sessions') return Response.json(snapshot);
            throw new Error(`Unexpected request: ${url.pathname}`);
        })));

        await sync.refreshSessions({ awaitSessionListHydration: true });
        expect(storage.getState().sessionListRenderables[older.id]).toBeDefined();

        // A complete ordinary list excludes the remotely archived row. A partial list
        // can also omit an older row that still exists on a subsequent page.
        snapshot = { ...snapshot, sessions: [newer], hasNext, nextCursor: hasNext ? 'next-page' : null };
        await sync.refreshSessions();

        expect(Object.keys(storage.getState().sessionListRenderables).sort()).toEqual(
            hasNext ? [newer.id, older.id] : [newer.id],
        );
    });
});
