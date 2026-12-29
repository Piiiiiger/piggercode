import '@/dev/testkit/setup/configuredRelay';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { standardCleanup } from '@/dev/testkit';
import { scopedSessionLocalStateKey } from '@/sync/domains/state/sessionLocalStateKeys';
import type { ManagedEndpointSupervisor } from '@piggercode/connection-supervisor';

type EndpointSupervisorLookup = typeof import('@/sync/runtime/connectivity/endpointSupervisorPool').getEndpointSupervisorForServer;
type EndpointSupervisorAcquire = typeof import('@/sync/runtime/connectivity/endpointSupervisorPool').acquireEndpointSupervisor;

const appStateAddListener = vi.hoisted(() => vi.fn(() => ({ remove: vi.fn() })));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
                                            Platform: {
                                                OS: 'web',
                                            },
                                            AppState: {
                                                addEventListener: appStateAddListener as any,
                                            },
                                        }
    );
});

const getEndpointSupervisorForServerMock = vi.hoisted(() => vi.fn<EndpointSupervisorLookup>(() => null));
const acquireEndpointSupervisorMock = vi.hoisted(() => vi.fn<EndpointSupervisorAcquire>());
vi.mock('@/sync/runtime/connectivity/endpointSupervisorPool', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/runtime/connectivity/endpointSupervisorPool')>();
    return {
        ...actual,
        getEndpointSupervisorForServer: (...args: Parameters<typeof actual.getEndpointSupervisorForServer>) =>
            getEndpointSupervisorForServerMock(...args),
        acquireEndpointSupervisor: (...args: Parameters<typeof actual.acquireEndpointSupervisor>) =>
            acquireEndpointSupervisorMock(...args),
    };
});

const runtimeFetchWithServerReachabilityMock = vi.hoisted(() => vi.fn());

// System-boundary mock: scoped retry behavior is exercised through the real Sync scheduler and
// credential resolver; only the final HTTP transport is replaced so both target servers are deterministic.
vi.mock('@/sync/runtime/connectivity/serverReachabilityRuntimeFetch', () => ({
    runtimeFetchWithServerReachability: runtimeFetchWithServerReachabilityMock,
}));

vi.mock('@/log', () => ({
    log: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { Encryption } from '@/sync/encryption/encryption';
import { storage } from './domains/state/storage';
import type { Session } from './domains/state/storageTypes';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import {
    loadPendingOutboxForSession,
    savePendingOutboxMessage,
} from '@/sync/domains/state/pendingOutboxPersistence';
import {
    fetchAndApplyPendingMessagesV2,
    replayPersistedPendingOutboxForSession,
} from '@/sync/engine/pending/pendingQueueV2';
import { resolveSessionRequestForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createSessionRequestWithServerScope';
import {
    setActiveServerId,
    upsertServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { buildServerFeaturesResponse } from '@/hooks/server/serverFeaturesTestUtils';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { setRuntimeFetch } from '@/sync/http/client';

const initialStorageState = storage.getState();

function createSession(params: { sessionId: string; metadata?: Session['metadata'] }): Session {
    const now = Date.now();
    return {
        id: params.sessionId,
        seq: 0,
        createdAt: now,
        updatedAt: now,
        active: true,
        activeAt: now,
        metadata: params.metadata ?? null,
        metadataVersion: 0,
        agentState: null,
        // Mark as ready to avoid the 10s wait-for-ready timeout.
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        optimisticThinkingAt: null,
    };
}

function tokenForSub(sub: string): string {
    const payload = globalThis.btoa(JSON.stringify({ sub }))
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replaceAll('=', '');
    return `e30.${payload}.signature`;
}

function pendingOutboxFixture(params: Readonly<{
    sessionId: string;
    localId: string;
    text: string;
    operation?: 'enqueue' | 'cancel';
}>) {
    const rawRecord = {
        role: 'user' as const,
        content: { type: 'text' as const, text: params.text },
        meta: {},
    };
    return {
        sessionId: params.sessionId,
        localId: params.localId,
        createdAt: 111,
        text: params.text,
        rawRecord,
        operation: params.operation,
        request: {
            v: 1 as const,
            body: JSON.stringify({
                localId: params.localId,
                content: { t: 'plain', v: rawRecord },
                messageRole: 'user',
            }),
        },
    };
}

async function flushPendingOutboxRetryMicrotasks(): Promise<void> {
    for (let index = 0; index < 100; index += 1) {
        await Promise.resolve();
        // fake-indexeddb commits transactions on the host's immediate queue, not the Promise
        // queue. Alternate both queues so the retry can read, mutate, and commit durably.
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}

function usePendingSchedulerFakeTimers(): void {
    // Fake only the retry scheduler's clock. IndexedDB's test implementation commits through
    // setImmediate; faking that system-boundary queue can strand an open transaction forever.
    vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
}

function createReadyEndpointSupervisor(): ManagedEndpointSupervisor {
    const readState = (): ReturnType<ManagedEndpointSupervisor['getState']> => ({
        phase: 'online',
        reason: 'initial_connect',
        attempt: 1,
        nextRetryAt: null,
        lastConnectedAt: Date.now(),
        lastDisconnectedAt: null,
        lastErrorMessage: null,
        lastProbe: { status: 'ready' },
    });

    return {
        start: async () => {},
        stop: async () => {},
        invalidate: vi.fn(),
        reportFailure: vi.fn(),
        getState: readState,
        subscribe: (listener) => {
            listener(readState());
            return vi.fn();
        },
    };
}

describe('sync pending messages and turn state', () => {
    it('releases the pending retry slot when the storage boundary stays unavailable', async () => {
        usePendingSchedulerFakeTimers();
        try {
            const sessionId = 'pending-storage-failure';
            const localId = 'pending-storage-failure-local';
            const profile = upsertServerProfile({ serverUrl: 'https://pending-storage-failure.example.test', name: 'Storage failure' });
            const outboxScope = { serverId: profile.id, accountId: 'account-storage-failure' };
            storage.getState().applySessions([{ ...createSession({ sessionId }), encryptionMode: 'plain' }]);
            vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({
                token: tokenForSub(outboxScope.accountId),
                secret: Buffer.from(new Uint8Array(32).fill(1)).toString('base64url'),
            });
            runtimeFetchWithServerReachabilityMock.mockResolvedValue(new Response(null, { status: 200 }));
            const { MMKV } = await import('react-native-mmkv');
            const key = scopedSessionLocalStateKey('session-pending-outbox-v1', outboxScope);
            let failedReads = 0;
            const originalGetString = MMKV.prototype.getString;
            vi.spyOn(MMKV.prototype, 'getString').mockImplementation(function (this: InstanceType<typeof MMKV>, readKey: string) {
                if (readKey === key) {
                    failedReads += 1;
                    throw new Error('Storage unavailable');
                }
                return originalGetString.call(this, readKey);
            });
            const { sync } = await import('./sync');
            const retries = (sync as unknown as { pendingOutboxOperationRetryTimers: Map<string, unknown> }).pendingOutboxOperationRetryTimers;
            sync.schedulePendingOutboxOperationRetry({ sessionId, localId, outboxScope });
            expect(retries.size).toBe(1);
            await vi.advanceTimersByTimeAsync(1_000);
            await flushPendingOutboxRetryMicrotasks();
            expect(failedReads).toBeGreaterThan(0);
            expect(retries.size).toBe(0);
            sync.schedulePendingOutboxOperationRetry({ sessionId, localId, outboxScope });
            expect(retries.size).toBe(1);
            await vi.advanceTimersByTimeAsync(1_000);
            await flushPendingOutboxRetryMicrotasks();
            expect(retries.size).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });
    beforeEach(() => {
        resetServerFeaturesClientForTests();
        setRuntimeFetch(async () => Response.json(buildServerFeaturesResponse()));
        storage.setState(initialStorageState, true);
        const activeScope = {
            serverId: getActiveServerSnapshot().serverId,
            accountId: 'sync-test-account',
        } as const;
        storage.getState().activateProfileScope(activeScope);
        appStateAddListener.mockClear();
        getEndpointSupervisorForServerMock.mockReset();
        getEndpointSupervisorForServerMock.mockReturnValue(null);
        acquireEndpointSupervisorMock.mockReset();
        acquireEndpointSupervisorMock.mockResolvedValue({
            supervisor: createReadyEndpointSupervisor(),
            release: vi.fn(async () => {}),
        });
        runtimeFetchWithServerReachabilityMock.mockReset();
        runtimeFetchWithServerReachabilityMock.mockImplementation(async (request: { url?: string }) =>
            Response.json(request.url?.endsWith('/v1/features')
                ? buildServerFeaturesResponse()
                : { requestedAction: { v: 1, kind: 'enqueue' } }),
        );
    });

    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
    });

    it('reconciles a server-delivering row when its committed twin arrives without pending-changed', async () => {
        const sessionId = 's_server_pending_commit_without_receipt';
        const localId = 'delivered-local-id';
        storage.getState().applySessions([{
            ...createSession({ sessionId }),
            encryptionMode: 'plain',
        }]);
        storage.getState().upsertPendingMessage(sessionId, {
            id: localId,
            localId,
            createdAt: 1_000,
            updatedAt: 1_100,
            source: 'server_pending',
            deliveryStatus: 'accepted',
            pendingDeliveryStatus: 'server_delivering',
            text: 'already delivered',
            rawRecord: {
                role: 'user',
                content: { type: 'text', text: 'already delivered' },
                meta: {},
            },
        });
        const requestSpy = vi.spyOn(apiSocket, 'request').mockResolvedValue(
            Response.json({ pending: [] }),
        );
        const { sync } = await import('./sync');

        (sync as any).applyMessages(sessionId, [{
            id: 'committed-message-id',
            seq: 1,
            localId,
            createdAt: 1_200,
            isSidechain: false,
            role: 'user',
            content: { type: 'text', text: 'already delivered' },
        }]);

        await vi.waitFor(() => {
            expect(requestSpy).toHaveBeenCalledWith(
                `/v2/sessions/${sessionId}/pending?includeDiscarded=1`,
                { method: 'GET', cache: 'no-store' },
            );
            expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([]);
        });
    });

    it('reconciles a mounted server-delivering row when the settlement repeats an unchanged committed twin', async () => {
        const sessionId = 's_server_pending_repeated_commit_without_receipt';
        const localId = 'repeated-delivered-local-id';
        const committed = {
            id: 'already-committed-message-id',
            seq: 1,
            localId,
            createdAt: 1_200,
            isSidechain: false,
            role: 'user',
            content: { type: 'text', text: 'already delivered' },
        } as const;
        storage.getState().applySessions([{
            ...createSession({ sessionId }),
            encryptionMode: 'plain',
        }]);
        storage.getState().applyMessages(sessionId, [committed]);
        storage.getState().upsertPendingMessage(sessionId, {
            id: localId,
            localId,
            createdAt: 1_000,
            updatedAt: 1_100,
            source: 'server_pending',
            deliveryStatus: 'accepted',
            pendingDeliveryStatus: 'server_delivering',
            text: 'already delivered',
            rawRecord: {
                role: 'user',
                content: { type: 'text', text: 'already delivered' },
                meta: {},
            },
        });
        const pendingMessages = () => storage.getState().sessionPending[sessionId]?.messages ?? [];
        expect(pendingMessages().map((message) => message.localId)).toEqual([localId]);

        const requestSpy = vi.spyOn(apiSocket, 'request').mockResolvedValue(
            Response.json({ pending: [] }),
        );
        const { sync } = await import('./sync');

        await act(async () => {
            (sync as any).applyMessages(sessionId, [committed]);
            await vi.waitFor(() => {
                expect(requestSpy).toHaveBeenCalledWith(
                    `/v2/sessions/${sessionId}/pending?includeDiscarded=1`,
                    { method: 'GET', cache: 'no-store' },
                );
            });
        });

        expect(pendingMessages()).toEqual([]);
    });

    it('replays identical scoped enqueue identities independently through the real Sync scheduler', async () => {
        usePendingSchedulerFakeTimers();
        try {
            const sessionId = 'same-session';
            const localId = 'same-local';
            const serverAUrl = 'https://pending-a.example.test';
            const serverBUrl = 'https://pending-b.example.test';
            const profileA = upsertServerProfile({ serverUrl: serverAUrl, name: 'Pending A' });
            const profileB = upsertServerProfile({ serverUrl: serverBUrl, name: 'Pending B' });
            const scopeA = { serverId: profileA.id, accountId: 'account-a' } as const;
            const scopeB = { serverId: profileB.id, accountId: 'account-b' } as const;
            storage.getState().applySessions([{ ...createSession({ sessionId }), encryptionMode: 'plain' }]);
            (await savePendingOutboxMessage(pendingOutboxFixture({ sessionId, localId, text: 'scope A' }), scopeA));
            (await savePendingOutboxMessage(pendingOutboxFixture({ sessionId, localId, text: 'scope B' }), scopeB));

            runtimeFetchWithServerReachabilityMock.mockImplementation(async (request: { url?: string; init?: RequestInit }) => {
                if (request.url?.endsWith('/v1/features')) {
                    return Response.json(buildServerFeaturesResponse());
                }
                const body = JSON.parse(String(request.init?.body)) as { localId: string };
                return Response.json({
                    terminal: true,
                    requestedAction: { v: 1, kind: 'enqueue' },
                    message: { id: `message-${body.localId}`, seq: 1, localId: body.localId },
                });
            });

            vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async (serverUrl) => ({
                token: tokenForSub(serverUrl === serverAUrl ? 'account-a' : 'account-b'),
                secret: Buffer.from(new Uint8Array(32).fill(serverUrl === serverAUrl ? 1 : 2)).toString('base64url'),
            }));
            const { sync } = await import('./sync');
            await expect(resolveSessionRequestForServerAccountScope({
                scope: scopeA,
                activeRequest: apiSocket.request,
            })).resolves.toEqual(expect.any(Function));
            await expect(resolveSessionRequestForServerAccountScope({
                scope: scopeB,
                activeRequest: apiSocket.request,
            })).resolves.toEqual(expect.any(Function));
            // Replay A, then B, matching the order produced by a reload followed by a server switch.
            for (const replayLocalId of (await replayPersistedPendingOutboxForSession(sessionId, scopeA))) {
                (sync as any).schedulePendingOutboxOperationRetry({ sessionId, localId: replayLocalId, outboxScope: scopeA });
            }
            for (const replayLocalId of (await replayPersistedPendingOutboxForSession(sessionId, scopeB))) {
                (sync as any).schedulePendingOutboxOperationRetry({ sessionId, localId: replayLocalId, outboxScope: scopeB });
            }

            await vi.advanceTimersByTimeAsync(1_000);
            await flushPendingOutboxRetryMicrotasks();

            const posts = runtimeFetchWithServerReachabilityMock.mock.calls
                .map(([request]) => request as { serverUrl: string; init?: RequestInit })
                .filter((request) => request.init?.method === 'POST');
            expect(posts).toHaveLength(2);
            expect(posts.map((request) => request.serverUrl).sort()).toEqual([serverAUrl, serverBUrl].sort());
            expect(posts.map((request) => String(request.init?.body)).sort()).toEqual([
                pendingOutboxFixture({ sessionId, localId, text: 'scope A' }).request.body,
                pendingOutboxFixture({ sessionId, localId, text: 'scope B' }).request.body,
            ].sort());
            expect((await loadPendingOutboxForSession(sessionId, scopeA))).toEqual([]);
            expect((await loadPendingOutboxForSession(sessionId, scopeB))).toEqual([]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('replays identical scoped cancellations independently through the real Sync scheduler', async () => {
        usePendingSchedulerFakeTimers();
        try {
            const sessionId = 'same-cancel-session';
            const localId = 'same-cancel-local';
            const serverAUrl = 'https://cancel-a.example.test';
            const serverBUrl = 'https://cancel-b.example.test';
            const profileA = upsertServerProfile({ serverUrl: serverAUrl, name: 'Cancel A' });
            const profileB = upsertServerProfile({ serverUrl: serverBUrl, name: 'Cancel B' });
            const scopeA = { serverId: profileA.id, accountId: 'cancel-account-a' } as const;
            const scopeB = { serverId: profileB.id, accountId: 'cancel-account-b' } as const;
            storage.getState().applySessions([{ ...createSession({ sessionId }), encryptionMode: 'plain' }]);
            (await savePendingOutboxMessage(pendingOutboxFixture({ sessionId, localId, text: 'cancel A', operation: 'cancel' }), scopeA));
            (await savePendingOutboxMessage(pendingOutboxFixture({ sessionId, localId, text: 'cancel B', operation: 'cancel' }), scopeB));

            vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async (serverUrl) => ({
                token: tokenForSub(serverUrl === serverAUrl ? 'cancel-account-a' : 'cancel-account-b'),
                secret: Buffer.from(new Uint8Array(32).fill(serverUrl === serverAUrl ? 3 : 4)).toString('base64url'),
            }));
            const { sync } = await import('./sync');
            await expect(resolveSessionRequestForServerAccountScope({
                scope: scopeA,
                activeRequest: apiSocket.request,
            })).resolves.toEqual(expect.any(Function));
            await expect(resolveSessionRequestForServerAccountScope({
                scope: scopeB,
                activeRequest: apiSocket.request,
            })).resolves.toEqual(expect.any(Function));
            // Replay A, then B, matching the order produced by a reload followed by a server switch.
            for (const replayLocalId of (await replayPersistedPendingOutboxForSession(sessionId, scopeA))) {
                (sync as any).schedulePendingOutboxOperationRetry({ sessionId, localId: replayLocalId, outboxScope: scopeA });
            }
            for (const replayLocalId of (await replayPersistedPendingOutboxForSession(sessionId, scopeB))) {
                (sync as any).schedulePendingOutboxOperationRetry({ sessionId, localId: replayLocalId, outboxScope: scopeB });
            }

            await vi.advanceTimersByTimeAsync(1_000);
            await flushPendingOutboxRetryMicrotasks();

            const deletes = runtimeFetchWithServerReachabilityMock.mock.calls
                .map(([request]) => request as { serverUrl: string; url: string; init?: RequestInit })
                .filter((request) => request.init?.method === 'DELETE');
            expect(deletes).toHaveLength(2);
            expect(deletes.map((request) => request.serverUrl).sort()).toEqual([serverAUrl, serverBUrl].sort());
            expect(deletes.every((request) => request.url.endsWith(`/v2/sessions/${sessionId}/pending/${localId}`))).toBe(true);
            expect((await loadPendingOutboxForSession(sessionId, scopeA))).toEqual([]);
            expect((await loadPendingOutboxForSession(sessionId, scopeB))).toEqual([]);
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        ['enqueue', 'stale_profile'],
        ['cancel', 'stale_profile'],
        ['enqueue', 'cleared_profile'],
        ['cancel', 'cleared_profile'],
    ] as const)(
        'does not let a held scope-A refresh replace the current scope-B durable %s projection during %s transition',
        async (operation, transition) => {
            const sessionId = `held-refresh-${operation}-session`;
            const localId = `held-refresh-${operation}-local`;
            const profileA = upsertServerProfile({ serverUrl: `https://held-${operation}-a.example.test`, name: 'Held A' });
            const profileB = upsertServerProfile({ serverUrl: `https://held-${operation}-b.example.test`, name: 'Held B' });
            const scopeA = { serverId: profileA.id, accountId: `held-${operation}-account-a` } as const;
            const scopeB = { serverId: profileB.id, accountId: `held-${operation}-account-b` } as const;
            storage.getState().applySessions([{ ...createSession({ sessionId }), encryptionMode: 'plain' }]);

            setActiveServerId(profileA.id, { scope: 'tab' });
            storage.getState().activateProfileScope(scopeA);

            let markRefreshStarted!: () => void;
            const refreshStarted = new Promise<void>((resolve) => { markRefreshStarted = resolve; });
            let releaseRefresh!: () => void;
            const refreshGate = new Promise<void>((resolve) => { releaseRefresh = resolve; });
            const request = async () => {
                markRefreshStarted();
                await refreshGate;
                const rawRecord = {
                    role: 'user' as const,
                    content: { type: 'text' as const, text: 'scope A server row' },
                    meta: {},
                };
                return new Response(JSON.stringify({
                    pending: [{
                        localId,
                        content: { t: 'plain', v: rawRecord },
                        status: 'queued',
                        position: 0,
                        createdAt: 100,
                        updatedAt: 100,
                    }],
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            };

            const encryption = await Encryption.create(new Uint8Array(32).fill(5));
            const heldScopeARefresh = fetchAndApplyPendingMessagesV2({
                sessionId,
                encryption,
                request,
                outboxScope: scopeA,
            });
            await refreshStarted;

            setActiveServerId(profileB.id, { scope: 'tab' });
            if (transition === 'cleared_profile') {
                storage.getState().clearProfileScope();
            }
            (await savePendingOutboxMessage(pendingOutboxFixture({
                sessionId,
                localId,
                text: 'scope B durable row',
                operation,
            }), scopeB));
            expect((await replayPersistedPendingOutboxForSession(sessionId, scopeB))).toEqual([localId]);
            expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
                expect.objectContaining({
                    localId,
                    text: 'scope B durable row',
                    pendingOutboxScope: scopeB,
                    pendingOutboxOperation: operation,
                }),
            ]);

            releaseRefresh();
            await heldScopeARefresh;

            expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
                expect.objectContaining({
                    localId,
                    text: 'scope B durable row',
                    pendingOutboxScope: scopeB,
                    pendingOutboxOperation: operation,
                }),
            ]);
            expect((await loadPendingOutboxForSession(sessionId, scopeB))).toEqual([
                expect.objectContaining({ localId, operation }),
            ]);
        },
    );

    it('clears optimistic thinking when a turn is aborted even if session.thinking is already false', async () => {
        const sessionId = 's_turn_aborted';
        storage.getState().applySessions([createSession({ sessionId })]);
        storage.getState().markSessionOptimisticThinking(sessionId);
        expect(storage.getState().sessions[sessionId].optimisticThinkingAt ?? null).not.toBeNull();

        const { sync } = await import('./sync');
        await (sync as any).applySessionThinkingFromTaskLifecycle(sessionId, {
            type: 'turn_aborted',
            id: 'task-abort-1',
            createdAt: Date.now(),
        });

        expect(storage.getState().sessions[sessionId].thinking).toBe(false);
        expect(storage.getState().sessions[sessionId].optimisticThinkingAt ?? null).toBeNull();
    });

    it.each(['turn_failed', 'turn_cancelled'] as const)(
        'clears optimistic thinking when catch-up observes terminal %s lifecycle events',
        async (eventType) => {
            const sessionId = `s_${eventType}`;
            storage.getState().applySessions([createSession({ sessionId })]);
            storage.getState().markSessionOptimisticThinking(sessionId);
            expect(storage.getState().sessions[sessionId].optimisticThinkingAt ?? null).not.toBeNull();

            const { sync } = await import('./sync');
            await (sync as any).applySessionThinkingFromTaskLifecycle(sessionId, {
                type: eventType,
                id: `task-${eventType}`,
                createdAt: Date.now(),
            });

            expect(storage.getState().sessions[sessionId].thinking).toBe(false);
            expect(storage.getState().sessions[sessionId].optimisticThinkingAt ?? null).toBeNull();
        },
    );

    it('marks running approved tools unavailable when a turn is aborted', async () => {
        const sessionId = 's_turn_aborted_tools';
        const now = Date.now();

        storage.getState().applySessions([{
            ...createSession({ sessionId }),
            agentState: {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'sleep 5' },
                        createdAt: now - 5_000,
                        completedAt: now - 4_000,
                        status: 'approved',
                    },
                },
            },
        } as any]);

        storage.getState().applyMessagesLoaded(sessionId);
        storage.getState().applyMessages(sessionId, [{
            id: 'm-tool-call',
            localId: null,
            createdAt: now - 3_000,
            role: 'agent',
            isSidechain: false,
            content: [{
                type: 'tool-call',
                id: 'tool-1',
                name: 'Bash',
                input: { command: 'sleep 5' },
                description: null,
                uuid: 'tool-uuid-1',
                parentUUID: null,
            }],
        } as any]);

        const beforeAbortSessionMessages = storage.getState().sessionMessages[sessionId];
        const beforeAbortIds = beforeAbortSessionMessages?.messageIdsOldestFirst ?? [];
        const beforeAbortMessages = beforeAbortIds.map((id) => beforeAbortSessionMessages.messagesById[id]).filter(Boolean);
        const beforeAbort = beforeAbortMessages.find(
            (message) => message.kind === 'tool-call' && message.tool.permission?.id === 'tool-1'
        );
        if (!beforeAbort || beforeAbort.kind !== 'tool-call') {
            throw new Error('Expected tool-call message before abort');
        }
        expect(beforeAbort.tool.state).toBe('running');

        const { sync } = await import('./sync');
        await (sync as any).applySessionThinkingFromTaskLifecycle(sessionId, {
            type: 'turn_aborted',
            id: 'tool-1',
            createdAt: Date.now(),
        });

        const afterAbortSessionMessages = storage.getState().sessionMessages[sessionId];
        const afterAbortIds = afterAbortSessionMessages?.messageIdsOldestFirst ?? [];
        const afterAbortMessages = afterAbortIds.map((id) => afterAbortSessionMessages.messagesById[id]).filter(Boolean);
        const afterAbort = afterAbortMessages.find(
            (message) => message.kind === 'tool-call' && message.tool.permission?.id === 'tool-1'
        );
        if (!afterAbort || afterAbort.kind !== 'tool-call') {
            throw new Error('Expected tool-call message after abort');
        }
        expect(afterAbort.tool.state).toBe('unavailable');
        expect(afterAbort.tool.permission?.status).toBe('approved');
        expect(afterAbort.tool.result).toBeUndefined();
        expect(afterAbort.tool.completedAt).toBeGreaterThanOrEqual(now);
    });

    it.each(['turn_failed', 'turn_cancelled'] as const)(
        'marks running tools unavailable when catch-up observes terminal %s lifecycle events',
        async (eventType) => {
            const sessionId = `s_${eventType}_tools`;
            const now = Date.now();

            storage.getState().applySessions([createSession({ sessionId })]);
            storage.getState().applyMessagesLoaded(sessionId);
            storage.getState().applyMessages(sessionId, [{
                id: `m-tool-call-${eventType}`,
                localId: null,
                createdAt: now - 3_000,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id: `tool-${eventType}`,
                    name: 'Bash',
                    input: { command: 'sleep 5' },
                    description: null,
                    uuid: `tool-uuid-${eventType}`,
                    parentUUID: null,
                }],
            } as any]);

            const { sync } = await import('./sync');
            await (sync as any).applySessionThinkingFromTaskLifecycle(sessionId, {
                type: eventType,
                id: `tool-${eventType}`,
                createdAt: now,
            });

            const sessionMessages = storage.getState().sessionMessages[sessionId];
            const messages = (sessionMessages?.messageIdsOldestFirst ?? [])
                .map((id) => sessionMessages?.messagesById[id])
                .filter(Boolean);
            const toolMessage = messages.find((message) => message.kind === 'tool-call');
            if (!toolMessage || toolMessage.kind !== 'tool-call') {
                throw new Error(`Expected tool-call message after ${eventType}`);
            }
            expect(toolMessage.tool.state).toBe('unavailable');
            expect(toolMessage.tool.completedAt).toBe(now);
        },
    );

    it('does not force running state from fetched task_started lifecycle events', async () => {
        const sessionId = 's_task_started_fetch';
        storage.getState().applySessions([
            {
                ...createSession({ sessionId }),
                latestTurnStatus: 'completed',
            },
        ]);

        const { sync } = await import('./sync');
        await (sync as any).applySessionThinkingFromTaskLifecycle(sessionId, {
            type: 'task_started',
            id: 'task-start-1',
            createdAt: Date.now(),
        });

        expect(storage.getState().sessions[sessionId].thinking).toBe(false);
        expect(storage.getState().sessions[sessionId].latestTurnStatus).toBe('completed');
    });

});
