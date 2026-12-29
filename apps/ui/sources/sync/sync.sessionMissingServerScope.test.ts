import { matchServerFetchUrl } from '@/dev/testkit/mocks/serverFetch';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
                                            Platform: {
                                                OS: 'web',
                                            },
                                            AppState: {
                                                addEventListener: vi.fn(() => ({ remove: vi.fn() })) as any,
                                            },
                                        }
    );
});

vi.mock('@/log', () => ({
    log: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const requestMock = vi.hoisted(() => vi.fn());
const runtimeFetchMock = vi.hoisted(() => vi.fn());
const getCredentialsForServerUrlMock = vi.hoisted(() => vi.fn());
const createEncryptionFromAuthCredentialsMock = vi.hoisted(() => vi.fn());
const machineDirectSessionTranscriptPageMock = vi.hoisted(() => vi.fn());
const machineDirectSessionTranscriptReadAfterMock = vi.hoisted(() => vi.fn());
const resolvePreferredServerIdForSessionIdMock = vi.hoisted(() => vi.fn());
const sessionRpcWithPreferredSessionScopeMock = vi.hoisted(() => vi.fn());
const emitSessionMetadataUpdateWithServerScopeMock = vi.hoisted(() => vi.fn());
const notifyActivityReadyMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/ops/machineDirectSessions', () => ({
    machineDirectSessionTranscriptPage: machineDirectSessionTranscriptPageMock,
    machineDirectSessionTranscriptReadAfter: machineDirectSessionTranscriptReadAfterMock,
}));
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
vi.mock('@/utils/system/runtimeFetch', () => ({
    runtimeFetch: runtimeFetchMock,
}));
vi.mock('@/auth/storage/tokenStorage', () => ({
    TokenStorage: {
        getCredentialsForServerUrl: getCredentialsForServerUrlMock,
    },
}));
vi.mock('@/auth/encryption/createEncryptionFromAuthCredentials', () => ({
    createEncryptionFromAuthCredentials: createEncryptionFromAuthCredentialsMock,
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId', () => ({
    resolvePreferredServerIdForSessionId: (sessionId: string) => resolvePreferredServerIdForSessionIdMock(sessionId),
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/sessionRpcWithPreferredSessionScope', () => ({
    sessionRpcWithPreferredSessionScope: (params: unknown) => sessionRpcWithPreferredSessionScopeMock(params),
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/emitSessionMetadataUpdateWithServerScope', () => ({
    emitSessionMetadataUpdateWithServerScope: (params: unknown) => emitSessionMetadataUpdateWithServerScopeMock(params),
}));
vi.mock('@/activity/notifications/runtime/activityLocalNotificationBus', () => ({
    notifyActivityReady: (...args: unknown[]) => notifyActivityReadyMock(...args),
}));

import { storage } from './domains/state/storage';
import { setActiveServerId, upsertServerProfile } from './domains/server/serverProfiles';
import { saveAccountSettings, savePendingAccountSettings } from './domains/state/accountSettingsPersistence';
import { createAccountSettingsScope } from './domains/settings/scope/accountSettingsScope';
import { settingsDefaults } from './domains/settings/settings';
import { encodeBase64 } from '@/encryption/base64';
import { encodeUTF8 } from '@/encryption/text';
import type { Session } from './domains/state/storageTypes';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { markSessionHidden, markSessionVisible } from './domains/session/activeViewingSession';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

const initialStorageState = storage.getState();

type SyncMetadataPatchTestAccess = {
    credentials: { token: string; secret: string } | null;
    encryption: {
        decryptEncryptionKey: (encryptedKey: string | null | undefined) => Promise<null>;
        initializeSessions: () => Promise<void>;
        getSessionEncryption: (sessionId: string) => null;
    };
};

function createSession(sessionId: string): Session {
    const now = Date.now();
    return {
        id: sessionId,
        seq: 0,
        createdAt: now,
        updatedAt: now,
        active: true,
        activeAt: now,
        metadata: null,
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        optimisticThinkingAt: null,
    };
}

function createDirectSession(sessionId: string): Session & { metadata: NonNullable<Session['metadata']> } {
    const now = Date.now();
    return {
        ...createSession(sessionId),
        createdAt: now,
        updatedAt: now,
        metadata: {
            path: '',
            host: '',
            machineId: 'machine-1',
            directSessionV1: {
                v: 1,
                providerId: 'codex',
                machineId: 'machine-1',
                remoteSessionId: 'vendor-session-1',
                source: { kind: 'codexHome', home: 'user' },
            },
        },
    };
}

function expectHeaderValue(headers: HeadersInit | undefined, key: string, value: string) {
    expect(new Headers(headers).get(key)).toBe(value);
}

function findRuntimeFetchCall(url: string) {
    const call = runtimeFetchMock.mock.calls.find(([input]) => matchServerFetchUrl(url).asymmetricMatch(input));
    expect(call, `expected runtimeFetch to be called with ${url}`).toBeTruthy();
    return call;
}

function buildTokenWithSub(sub: string): string {
    const payload = encodeBase64(encodeUTF8(JSON.stringify({ sub })), 'base64');
    return `hdr.${payload}.sig`;
}

describe('sync.fetchMessages server-scoped known-session checks', () => {
    beforeEach(() => {
        resetServerFeaturesClientForTests();
        storage.setState(initialStorageState, true);
        requestMock.mockReset();
        runtimeFetchMock.mockReset();
        getCredentialsForServerUrlMock.mockReset();
        createEncryptionFromAuthCredentialsMock.mockReset();
        machineDirectSessionTranscriptPageMock.mockReset();
        machineDirectSessionTranscriptReadAfterMock.mockReset();
        resolvePreferredServerIdForSessionIdMock.mockReset();
        sessionRpcWithPreferredSessionScopeMock.mockReset();
        emitSessionMetadataUpdateWithServerScopeMock.mockReset();
        notifyActivityReadyMock.mockReset();
        resolvePreferredServerIdForSessionIdMock.mockReturnValue(undefined);
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('does not publish an empty loaded transcript while the route owner is unresolved', async () => {
        const sessionId = 'route_owner_race';
        const { sync } = await import('./sync');
        const syncInternals = sync as unknown as {
            hasFetchedSessionsSnapshotForActiveServer: boolean;
            activeServerSessionIds: Set<string>;
            deferredMessagesFetchSessionIds: Set<string>;
        };
        syncInternals.hasFetchedSessionsSnapshotForActiveServer = true;
        syncInternals.activeServerSessionIds = new Set<string>();
        syncInternals.deferredMessagesFetchSessionIds = new Set<string>();

        await expect((sync as any).fetchMessages(sessionId)).resolves.toBeUndefined();
        expect(storage.getState().sessionMessages[sessionId]?.isLoaded).not.toBe(true);
        expect(syncInternals.deferredMessagesFetchSessionIds.has(sessionId)).toBe(true);
    });

    it('keeps storage-present sessions absent from the active-server snapshot on the normal fetch path', async () => {
        // The active-server list snapshot is partial (archived sessions and rows beyond the
        // snapshot page are absent). A storage-present session resolved to the active server
        // must stay on the normal fetch path (retry semantics, same as its snapshot-listed
        // siblings) instead of being classified as missing, and must never be deleted locally.
        const sessionId = 'off_snapshot_session_id';
        storage.getState().applySessions([createSession(sessionId)]);

        const { sync } = await import('./sync');
        (sync as any).encryption = {
            getSessionEncryption: () => null,
        };
        (sync as any).activeServerSessionIds = new Set<string>();
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;

        await expect((sync as any).fetchMessages(sessionId)).rejects.toThrow(
            `Session encryption not ready for ${sessionId}`,
        );
        expect(storage.getState().sessions[sessionId]).not.toBeUndefined();
    });

    it('keeps retry semantics before first session snapshot for the active server', async () => {
        const sessionId = 'before_snapshot_session';
        storage.getState().applySessions([createSession(sessionId)]);

        const { sync } = await import('./sync');
        (sync as any).encryption = {
            getSessionEncryption: () => null,
        };
        (sync as any).activeServerSessionIds = new Set<string>();
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = false;

        await expect((sync as any).fetchMessages(sessionId)).rejects.toThrow(
            `Session encryption not ready for ${sessionId}`,
        );
    });

    it('keeps retry semantics for active-server sessions with missing encryption', async () => {
        const sessionId = 'known_active_session';
        storage.getState().applySessions([createSession(sessionId)]);

        const { sync } = await import('./sync');
        (sync as any).encryption = {
            getSessionEncryption: () => null,
        };
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);

        await expect((sync as any).fetchMessages(sessionId)).rejects.toThrow(
            `Session encryption not ready for ${sessionId}`,
        );
    });

    it('fetches plaintext session messages without requiring session encryption', async () => {
        const sessionId = 'plain_active_session';
        storage.getState().applySessions([{ ...createSession(sessionId), encryptionMode: 'plain' } as Session]);
        requestMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    messages: [
                        {
                            id: 'plain-message-1',
                            seq: 1,
                            localId: null,
                            sidechainId: null,
                            content: {
                                t: 'plain',
                                v: { role: 'user', content: { type: 'text', text: 'hello plain sync' } },
                            },
                            createdAt: 1_001,
                            updatedAt: 1_001,
                        },
                    ],
                    hasMore: false,
                    nextBeforeSeq: null,
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );
        const getSessionEncryption = vi.fn(() => null);

        const { sync } = await import('./sync');
        (sync as any).encryption = {
            getSessionEncryption,
        };
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;

        await expect((sync as any).fetchMessages(sessionId)).resolves.toBeUndefined();

        expect(getSessionEncryption).not.toHaveBeenCalled();
        const messagesById = storage.getState().sessionMessages[sessionId]?.messagesById ?? {};
        expect(Object.values(messagesById).some((message) => message.kind === 'user-text' && message.text === 'hello plain sync')).toBe(true);
    });

    it('treats sessions applied after the initial snapshot as known on the active server', async () => {
        const sessionId = 'new_after_snapshot';
        const { sync } = await import('./sync');
        (sync as any).encryption = {
            getSessionEncryption: () => null,
        };
        // Snapshot already fetched, but the set does not yet include this newly applied session.
        (sync as any).activeServerSessionIds = new Set<string>();
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;
        (sync as any).applySessions([createSession(sessionId)]);

        await expect((sync as any).fetchMessages(sessionId)).rejects.toThrow(
            `Session encryption not ready for ${sessionId}`,
        );
    });

    it('loads direct session transcripts from provider-backed paging without requiring session encryption', async () => {
        const sessionId = 'direct_session_id';
        resolvePreferredServerIdForSessionIdMock.mockReturnValue('server-owned');
        storage.getState().applySessions([createDirectSession(sessionId)]);
        machineDirectSessionTranscriptPageMock.mockResolvedValueOnce({
            ok: true,
            items: [
                {
                    id: 'direct-msg-1',
                    createdAtMs: 1,
                    raw: { role: 'user', content: { type: 'text', text: 'hello direct' } },
                },
            ],
            nextCursor: 'older-cursor-1',
            hasMore: true,
        });
        machineDirectSessionTranscriptReadAfterMock.mockResolvedValueOnce({
            ok: true,
            items: [],
            nextCursor: 'tail-cursor-1',
            truncated: false,
        });

        const { sync } = await import('./sync');
        (sync as any).encryption = {
            getSessionEncryption: () => null,
        };
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;

        await expect((sync as any).fetchMessages(sessionId)).resolves.toBeUndefined();

        expect(machineDirectSessionTranscriptPageMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            providerId: 'codex',
            remoteSessionId: 'vendor-session-1',
            direction: 'older',
        }), { serverId: 'server-owned' });
        expect(machineDirectSessionTranscriptReadAfterMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            remoteSessionId: 'vendor-session-1',
            cursor: 'tail',
        }), { serverId: 'server-owned' });
        expect(storage.getState().sessionMessages[sessionId]?.isLoaded).toBe(true);
        const messagesById = storage.getState().sessionMessages[sessionId]?.messagesById ?? {};
        expect(Object.values(messagesById).some((message) => message.kind === 'user-text' && message.text === 'hello direct')).toBe(true);
    });

    it('fetches persisted session messages through the preferred owner server when the owner is not active', async () => {
        const sessionId = 'persisted_session_remote_messages';
        const activeServer = upsertServerProfile({ serverUrl: 'https://active.example', name: 'Active' });
        const ownerServer = upsertServerProfile({ serverUrl: 'https://owner.example', name: 'Owner' });
        setActiveServerId(activeServer.id, { scope: 'device' });
        resolvePreferredServerIdForSessionIdMock.mockReturnValue(ownerServer.id);

        storage.getState().applySessions([createSession(sessionId)]);

        const ownerToken = buildTokenWithSub('owner-account');
        getCredentialsForServerUrlMock.mockResolvedValue({ token: ownerToken, secret: 'owner-secret' });
        createEncryptionFromAuthCredentialsMock.mockResolvedValue({});
        runtimeFetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    messages: [
                        {
                            id: 'm1',
                            seq: 1,
                            localId: null,
                            sidechainId: null,
                            content: { t: 'encrypted', c: 'ciphertext-1' },
                            createdAt: 1_001,
                            updatedAt: 1_001,
                        },
                    ],
                    hasMore: false,
                    nextBeforeSeq: null,
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        const { sync } = await import('./sync');
        (sync as any).encryption = {
            getSessionEncryption: () => ({
                decryptMessages: async () => [
                    {
                        id: 'm1',
                        seq: 1,
                        localId: null,
                        createdAt: 1_001,
                        content: {
                            role: 'user',
                            content: { type: 'text', text: 'hello scoped' },
                        },
                    },
                ],
            }),
        };
        (sync as any).activeServerSessionIds = new Set<string>();
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;

        await expect((sync as any).fetchMessages(sessionId)).resolves.toBeUndefined();

        expect(requestMock).not.toHaveBeenCalled();
        const ownerMessagesCall = runtimeFetchMock.mock.calls.find(([url]) => (
            typeof url === 'string'
            && url.startsWith(`https://owner.example/v1/sessions/${sessionId}/messages?`)
            && new URL(url).searchParams.get('scope') === 'main'
        ));
        expect(ownerMessagesCall?.[1]).toEqual(expect.objectContaining({ method: 'GET' }));
        expectHeaderValue(ownerMessagesCall?.[1]?.headers, 'Authorization', `Bearer ${ownerToken}`);
        const messagesById = storage.getState().sessionMessages[sessionId]?.messagesById ?? {};
        expect(Object.values(messagesById).some((message) => message.kind === 'user-text' && message.text === 'hello scoped')).toBe(true);
    });

    it('fetches pending messages through the preferred owner server when the owner is not active', async () => {
        const sessionId = 'persisted_session_remote_pending_fetch';
        const activeServer = upsertServerProfile({ serverUrl: 'https://active.example', name: 'Active' });
        const ownerServer = upsertServerProfile({ serverUrl: 'https://owner.example', name: 'Owner' });
        setActiveServerId(activeServer.id, { scope: 'device' });
        resolvePreferredServerIdForSessionIdMock.mockReturnValue(ownerServer.id);

        storage.getState().applySessions([{
            ...createSession(sessionId),
            encryptionMode: 'plain',
        } as Session]);

        const ownerToken = buildTokenWithSub('owner-account');
        getCredentialsForServerUrlMock.mockResolvedValue({ token: ownerToken, secret: 'owner-secret' });
        createEncryptionFromAuthCredentialsMock.mockResolvedValue({});
        runtimeFetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    pending: [
                        {
                            localId: 'pending-1',
                            content: {
                                t: 'plain',
                                v: {
                                    role: 'user',
                                    content: { type: 'text', text: 'queued remotely' },
                                },
                            },
                            status: 'queued',
                            position: 0,
                            createdAt: 100,
                            updatedAt: 100,
                            discardedAt: null,
                            discardedReason: null,
                            authorAccountId: null,
                        },
                    ],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );

        const { sync } = await import('./sync');

        await expect((sync as any).fetchPendingMessages(sessionId)).resolves.toBeUndefined();

        expect(requestMock).not.toHaveBeenCalled();
        expect(runtimeFetchMock).toHaveBeenCalledWith(
            matchServerFetchUrl(`https://owner.example/v2/sessions/${sessionId}/pending?includeDiscarded=1`),
            expect.objectContaining({
                method: 'GET',
            }),
        );
        const ownerPendingCall = findRuntimeFetchCall(`https://owner.example/v2/sessions/${sessionId}/pending?includeDiscarded=1`);
        expectHeaderValue(ownerPendingCall?.[1]?.headers, 'Authorization', `Bearer ${ownerToken}`);
        expect(storage.getState().sessionPending[sessionId]?.messages.map((message) => message.text)).toEqual(['queued remotely']);
    });

    it('fences a captured active-owner request before dynamic transport after an account switch', async () => {
        const sessionId = 'active_pending_scope_preflight';
        const server = upsertServerProfile({ serverUrl: 'https://active-owner.example', name: 'Active owner' });
        setActiveServerId(server.id, { scope: 'device' });
        storage.getState().activateProfileScope({ serverId: server.id, accountId: 'account-a' });
        storage.getState().applySessions([{ ...createSession(sessionId), encryptionMode: 'plain' } as Session]);
        requestMock.mockResolvedValue(Response.json({ didUpdate: true }));
        const { sync } = await import('./sync');
        const ownerAccess = sync as unknown as {
            resolvePendingQueueOwnerContext: (candidateSessionId: string) => Promise<{
                request: (path: string, init?: RequestInit) => Promise<Response>;
            }>;
        };
        const owner = await ownerAccess.resolvePendingQueueOwnerContext(sessionId);

        storage.getState().activateProfileScope({ serverId: server.id, accountId: 'account-b' });
        await expect(owner.request(`/v2/sessions/${sessionId}/pending/p1/action`, { method: 'PATCH' }))
            .rejects.toThrow('Pending queue owner scope changed');
        expect(requestMock).not.toHaveBeenCalled();
    });

    it('routes patchSessionMetadataWithRetry through the scoped metadata updater', async () => {
        const sessionId = 'plain_metadata_session';
        storage.getState().applySessions([{
            ...createSession(sessionId),
            encryptionMode: 'plain',
            metadataVersion: 2,
            metadata: {
                path: '/tmp/repo',
                host: 'test-host',
            },
        } as Session]);
        emitSessionMetadataUpdateWithServerScopeMock.mockResolvedValue({
            result: 'success',
            version: 3,
            metadata: JSON.stringify({
                path: '/tmp/repo',
                host: 'test-host',
                summary: { text: 'Renamed session', updatedAt: 123 },
            }),
        });

        const { sync } = await import('./sync');

        await expect(
            sync.patchSessionMetadataWithRetry(sessionId, (metadata) => ({
                ...metadata,
                summary: { text: 'Renamed session', updatedAt: 123 },
            })),
        ).resolves.toBeUndefined();

        expect(emitSessionMetadataUpdateWithServerScopeMock).toHaveBeenCalledWith({
            sessionId,
            expectedVersion: 2,
            metadata: JSON.stringify({
                path: '/tmp/repo',
                host: 'test-host',
                summary: { text: 'Renamed session', updatedAt: 123 },
            }),
        });
        expect(storage.getState().sessions[sessionId]?.metadataVersion).toBe(3);
        expect((storage.getState().sessions[sessionId]?.metadata as any)?.summary?.text).toBe('Renamed session');
    });

    it('supports overriding the server scope used by patchSessionMetadataWithRetry', async () => {
        const sessionId = 'plain_metadata_session_override';
        storage.getState().applySessions([{
            ...createSession(sessionId),
            encryptionMode: 'plain',
            metadataVersion: 2,
            metadata: {
                path: '/tmp/repo',
                host: 'test-host',
            },
        } as Session]);
        emitSessionMetadataUpdateWithServerScopeMock.mockResolvedValue({
            result: 'success',
            version: 3,
            metadata: JSON.stringify({
                path: '/tmp/repo',
                host: 'test-host',
                summary: { text: 'Renamed session', updatedAt: 123 },
            }),
        });

        const { sync } = await import('./sync');

        await expect(
            sync.patchSessionMetadataWithRetry(
                sessionId,
                (metadata) => ({
                    ...metadata,
                    summary: { text: 'Renamed session', updatedAt: 123 },
                }),
                { serverId: 'server_override' },
            ),
        ).resolves.toBeUndefined();

        expect(emitSessionMetadataUpdateWithServerScopeMock).toHaveBeenCalledWith({
            sessionId,
            expectedVersion: 2,
            metadata: JSON.stringify({
                path: '/tmp/repo',
                host: 'test-host',
                summary: { text: 'Renamed session', updatedAt: 123 },
            }),
            serverId: 'server_override',
        });
    });

    it('hydrates lightweight session rows before patching metadata', async () => {
        const sessionId = 'plain_metadata_lightweight_row';
        requestMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    session: {
                        id: sessionId,
                        seq: 1,
                        createdAt: 1_000,
                        updatedAt: 1_000,
                        active: true,
                        activeAt: 1_000,
                        encryptionMode: 'plain',
                        dataEncryptionKey: null,
                        metadataVersion: 2,
                        metadata: JSON.stringify({
                            path: '/tmp/repo',
                            host: 'test-host',
                        }),
                        agentStateVersion: 1,
                        agentState: JSON.stringify({ controlledByUser: true }),
                        share: null,
                    },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        );
        requestMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
        emitSessionMetadataUpdateWithServerScopeMock.mockResolvedValue({
            result: 'success',
            version: 3,
            metadata: JSON.stringify({
                path: '/tmp/repo',
                host: 'test-host',
                summary: { text: 'Renamed session', updatedAt: 123 },
            }),
        });

        const { sync } = await import('./sync');
        const syncForMetadataPatch = sync as unknown as SyncMetadataPatchTestAccess;
        syncForMetadataPatch.credentials = { token: 'active-token', secret: 'active-secret' };
        syncForMetadataPatch.encryption = {
            decryptEncryptionKey: vi.fn(async () => null),
            initializeSessions: vi.fn(async () => undefined),
            getSessionEncryption: vi.fn(() => null),
        };

        await expect(
            sync.patchSessionMetadataWithRetry(sessionId, (metadata) => ({
                ...metadata,
                summary: { text: 'Renamed session', updatedAt: 123 },
            })),
        ).resolves.toBeUndefined();

        expect(requestMock).toHaveBeenCalledWith(
            `/v2/sessions/${sessionId}`,
            expect.objectContaining({
                method: 'GET',
            }),
        );
        expect(emitSessionMetadataUpdateWithServerScopeMock).toHaveBeenCalledWith({
            sessionId,
            expectedVersion: 2,
            metadata: JSON.stringify({
                path: '/tmp/repo',
                host: 'test-host',
                summary: { text: 'Renamed session', updatedAt: 123 },
            }),
        });
        expect(storage.getState().sessions[sessionId]?.metadata?.summary?.text).toBe('Renamed session');
    });

    it('drops stale direct transcript fetch results after the server scope resets mid-request', async () => {
        const sessionId = 'direct_session_scope_reset';
        storage.getState().applySessions([createDirectSession(sessionId)]);
        storage.getState().applyAutomations([{ id: 'old-server-automation', updatedAt: 1 } as any]);
        storage.getState().setAutomationRuns('old-server-automation', [{ id: 'old-server-run', automationId: 'old-server-automation', scheduledAt: 1, updatedAt: 1 } as any]);

        let resolvePage: ((value: {
            ok: true;
            items: Array<{
                id: string;
                createdAtMs: number;
                raw: { role: 'user'; content: { type: 'text'; text: string } };
            }>;
            nextCursor: string | null;
            hasMore: boolean;
        }) => void) | null = null;

        machineDirectSessionTranscriptPageMock.mockImplementationOnce(
            () => new Promise((resolve) => {
                resolvePage = resolve;
            }),
        );
        machineDirectSessionTranscriptReadAfterMock.mockResolvedValueOnce({
            ok: true,
            items: [],
            nextCursor: 'tail-cursor-stale',
            truncated: false,
        });

        const { sync } = await import('./sync');
        (sync as any).encryption = {
            getSessionEncryption: () => null,
        };
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;

        const fetchPromise = (sync as any).fetchMessages(sessionId);

        if (!resolvePage) {
            throw new Error('expected direct transcript page request to be pending');
        }
        (sync as any).resetServerScopedRuntimeState();

        const completePage = resolvePage as ((value: {
            ok: true;
            items: Array<{
                id: string;
                createdAtMs: number;
                raw: { role: 'user'; content: { type: 'text'; text: string } };
            }>;
            nextCursor: string | null;
            hasMore: boolean;
        }) => void) | null;
        if (!completePage) {
            throw new Error('expected direct transcript page request to remain pending');
        }
        completePage({
            ok: true,
            items: [
                {
                    id: 'direct-msg-stale',
                    createdAtMs: 1,
                    raw: { role: 'user', content: { type: 'text', text: 'stale direct' } },
                },
            ],
            nextCursor: 'older-cursor-stale',
            hasMore: true,
        });

        await expect(fetchPromise).resolves.toBeUndefined();
        expect(storage.getState().sessionMessages[sessionId]).toBeUndefined();
        expect(storage.getState().automations).toEqual({});
        expect(storage.getState().automationRunsByAutomationId).toEqual({});
        expect(machineDirectSessionTranscriptReadAfterMock).not.toHaveBeenCalled();
    });

    it('preserves the accepted direct transcript and cursors when replacement loading fails', async () => {
        const sessionId = 'direct_session_failed_replacement';
        storage.getState().applySessions([createDirectSession(sessionId)]);
        machineDirectSessionTranscriptPageMock.mockResolvedValueOnce({
            ok: true,
            items: [{ id: 'accepted-anchor', createdAtMs: 1, raw: { role: 'user', content: { type: 'text', text: 'accepted anchor' } } }],
            nextCursor: 'accepted-older',
            tailCursor: 'accepted-tail',
            hasMore: true,
        });
        const { sync } = await import('./sync');
        const internals = sync as unknown as {
            fetchMessages: (id: string) => Promise<void>;
            getDirectSessionTailCursor: (id: string) => string | null;
        };
        await internals.fetchMessages(sessionId);
        const accepted = storage.getState().sessionMessages[sessionId];
        machineDirectSessionTranscriptReadAfterMock.mockResolvedValueOnce({
            ok: true, items: [], nextCursor: 'replacement-tail', truncated: true,
        });
        machineDirectSessionTranscriptPageMock.mockRejectedValueOnce(new Error('machine unavailable'));

        await expect(internals.fetchMessages(sessionId)).rejects.toThrow('machine unavailable');

        expect(storage.getState().sessionMessages[sessionId]).toBe(accepted);
        expect(internals.getDirectSessionTailCursor(sessionId)).toBe('accepted-tail');
    });

    it.each(['hosted', 'direct', 'direct-link'] as const)('discards a held %s initial page after the Session switches transcript source', async (source) => {
        const sessionId = `held_${source}_handoff`;
        const { sync } = await import('./sync');
        const internals = sync as unknown as {
            encryption: { getSessionEncryption: () => null };
            fetchMessages(id: string): Promise<void>;
        };
        internals.encryption = { getSessionEncryption: () => null };
        const hosted = { ...createSession(sessionId), encryptionMode: 'plain' as const };
        const direct = { ...createDirectSession(sessionId), encryptionMode: 'plain' as const };
        const responseStarted = createDeferred<void>();
        const held = createDeferred<void>();
        const hostedPage = () => Response.json({ messages: [{ id: 'hosted-page', seq: 1, localId: null, createdAt: 1,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hosted page' } } } }],
            hasMore: false, nextBeforeSeq: null });
        const directPage = { ok: true, items: [{ id: 'direct-page', createdAtMs: 2,
            raw: { role: 'user', content: { type: 'text', text: 'direct page' } } }],
            nextCursor: null, tailCursor: 'direct-tail', hasMore: false };
        requestMock.mockImplementation(async () => {
            if (source === 'hosted') { responseStarted.resolve(); await held.promise; }
            return hostedPage();
        });
        machineDirectSessionTranscriptPageMock.mockImplementation(async () => {
            if (source !== 'hosted' && machineDirectSessionTranscriptPageMock.mock.calls.length === 1) {
                responseStarted.resolve(); await held.promise;
                return directPage;
            }
            return source === 'direct-link'
                ? { ...directPage, items: [{ ...directPage.items[0], id: 'rebound-page' }] }
                : directPage;
        });
        storage.getState().applySessions([source === 'hosted' ? hosted : direct]);
        const oldRead = internals.fetchMessages(sessionId);
        await responseStarted.promise;
        storage.getState().applySessions([source === 'hosted' ? direct : source === 'direct' ? hosted : {
            ...direct, metadata: { ...direct.metadata, directSessionV1: {
                ...direct.metadata!.directSessionV1!, remoteSessionId: 'replacement-source',
            } },
        }]);
        await internals.fetchMessages(sessionId);
        held.resolve();
        await oldRead;
        expect(Object.values(storage.getState().sessionMessages[sessionId]?.messagesById ?? {}).map((message) => message.realID))
            .toEqual([source === 'hosted' ? 'direct-page' : source === 'direct' ? 'hosted-page' : 'rebound-page']);
    });

    it('stages direct-link rebinding and the return to hosted storage without clearing last-known-good rows on failure', async () => {
        const sessionId = 'staged_direct_rebinding';
        const { sync } = await import('./sync');
        const internals = sync as unknown as {
            encryption: { getSessionEncryption: () => null };
            fetchMessages(id: string): Promise<void>;
        };
        internals.encryption = { getSessionEncryption: () => null };
        const direct = { ...createDirectSession(sessionId), encryptionMode: 'plain' as const };
        storage.getState().applySessions([direct]);
        const page = (id: string) => ({ ok: true, items: [{ id, createdAtMs: 1,
            raw: { role: 'user', content: { type: 'text', text: id } } }],
            nextCursor: 'older', tailCursor: 'same-tail', hasMore: true });
        machineDirectSessionTranscriptPageMock.mockResolvedValueOnce(page('original-source'));
        await internals.fetchMessages(sessionId);
        const accepted = storage.getState().sessionMessages[sessionId];
        const rebound = { ...direct, metadata: { ...direct.metadata, directSessionV1: {
            ...direct.metadata!.directSessionV1!, remoteSessionId: 'replacement-source',
        } } };
        storage.getState().applySessions([rebound]);
        machineDirectSessionTranscriptReadAfterMock.mockResolvedValue({ ok: true, items: [], nextCursor: 'same-tail', truncated: false });
        machineDirectSessionTranscriptPageMock.mockRejectedValueOnce(new Error('replacement offline'));
        await expect(internals.fetchMessages(sessionId)).rejects.toThrow('replacement offline');
        expect(storage.getState().sessionMessages[sessionId]).toBe(accepted);
        machineDirectSessionTranscriptPageMock.mockResolvedValueOnce(page('replacement-source'));
        await internals.fetchMessages(sessionId);
        expect(Object.values(storage.getState().sessionMessages[sessionId]?.messagesById ?? {}).map((message) => message.realID))
            .toEqual(['replacement-source']);
        // Presence/activity metadata does not change transcript identity.
        storage.getState().applySessions([{ ...rebound, metadata: { ...rebound.metadata,
            directSessionV1: { ...rebound.metadata.directSessionV1, lastKnownActivityAtMs: 100 },
        } }]);
        await internals.fetchMessages(sessionId);
        expect(machineDirectSessionTranscriptReadAfterMock).toHaveBeenCalledWith(expect.objectContaining({ cursor: 'same-tail' }), expect.anything());
        const reboundAccepted = storage.getState().sessionMessages[sessionId];
        storage.getState().applySessions([{ ...createSession(sessionId), encryptionMode: 'plain' }]);
        requestMock.mockRejectedValueOnce(new Error('hosted offline'));
        await expect(internals.fetchMessages(sessionId)).rejects.toThrow('hosted offline');
        expect(storage.getState().sessionMessages[sessionId]).toBe(reboundAccepted);
        requestMock.mockResolvedValueOnce(Response.json({ messages: [], hasMore: false, nextBeforeSeq: null }));
        await internals.fetchMessages(sessionId);
        expect(storage.getState().sessionMessages[sessionId]?.messageIdsOldestFirst).toEqual([]);
    });

    it.each(['warmed', 'advanced by a push'] as const)('admits an initial direct snapshot only while its cursor is current when %s', async (change) => {
        const sessionId = `direct_initial_cursor_${change}`;
        storage.getState().applySessions([createDirectSession(sessionId)]);
        const { sync } = await import('./sync');
        const internals = sync as unknown as {
            serverID: string;
            fetchMessages: (id: string) => Promise<void>;
            getDirectSessionTailCursor: (id: string) => string | null;
            setDirectSessionTailCursor: (id: string, cursor: string) => void;
            directSessionTailStateBySessionId: { delete: (id: string) => boolean };
            handleDirectSessionTranscriptEphemeralUpdate: (update: {
                sessionId: string; items: typeof latestPage.items; fromCursor: string; nextCursor: string;
                truncated: false; truncationReason: 'page_limit';
            }) => Promise<void>;
        };
        const server = upsertServerProfile({ serverUrl: 'https://direct-cursor.test', name: 'Direct Cursor' });
        resolvePreferredServerIdForSessionIdMock.mockReturnValue(server.id);
        internals.serverID = 'direct-cursor-account';
        internals.setDirectSessionTailCursor(sessionId, 'persisted-tail');
        // Simulate a cold volatile cursor cache without deleting its durable value.
        internals.directSessionTailStateBySessionId.delete(sessionId);
        if (change === 'advanced by a push') {
            expect(internals.getDirectSessionTailCursor(sessionId)).toBe('persisted-tail');
        }
        const latestPage = {
            ok: true as const,
            items: [{ id: 'latest', createdAtMs: 1, raw: { role: 'user', content: { type: 'text', text: 'latest' } } }],
            nextCursor: null, tailCursor: 'latest-tail', hasMore: false,
        };
        const held = createDeferred<typeof latestPage>();
        machineDirectSessionTranscriptPageMock.mockReturnValueOnce(held.promise);
        const pending = internals.fetchMessages(sessionId);
        await vi.waitFor(() => expect(machineDirectSessionTranscriptPageMock).toHaveBeenCalledTimes(1));
        expect(internals.getDirectSessionTailCursor(sessionId)).toBe('persisted-tail');
        if (change === 'advanced by a push') {
            await internals.handleDirectSessionTranscriptEphemeralUpdate({
                sessionId, items: [{ ...latestPage.items[0]!, id: 'pushed' }],
                fromCursor: 'persisted-tail', nextCursor: 'grown-tail', truncated: false, truncationReason: 'page_limit',
            });
        }
        held.resolve(latestPage);
        await pending;
        if (change === 'warmed') expect(storage.getState().sessionMessages[sessionId]?.isLoaded).toBe(true);
        expect(Object.values(storage.getState().sessionMessages[sessionId]?.messagesById ?? {}).map((message) => message.realID))
            .toEqual(change === 'warmed' ? ['latest'] : ['pushed']);
        expect(internals.getDirectSessionTailCursor(sessionId)).toBe(change === 'warmed' ? 'latest-tail' : 'grown-tail');
    });

    it('resumes only direct transcripts with a current live-content consumer', async () => {
        const hiddenId = 'direct_resume_hidden';
        const visibleId = 'direct_resume_visible';
        storage.getState().applySessions([createDirectSession(hiddenId), createDirectSession(visibleId)]);
        machineDirectSessionTranscriptPageMock.mockResolvedValue({
            ok: true,
            items: [{ id: 'initial', createdAtMs: 1, raw: { role: 'user', content: { type: 'text', text: 'initial' } } }],
            nextCursor: null, tailCursor: 'initial-tail', hasMore: false,
        });
        const { sync } = await import('./sync');
        const internals = sync as unknown as {
            fetchMessages: (id: string) => Promise<void>;
            catchUpLoadedDirectSessionsOnResume: () => Promise<void>;
        };
        await internals.fetchMessages(hiddenId);
        await internals.fetchMessages(visibleId);
        const hiddenMessages = storage.getState().sessionMessages[hiddenId];
        machineDirectSessionTranscriptReadAfterMock.mockResolvedValue({
            ok: true,
            items: [{ id: 'newer', createdAtMs: 2, raw: { role: 'user', content: { type: 'text', text: 'newer' } } }],
            nextCursor: 'newer-tail', truncated: false,
        });
        markSessionVisible(visibleId);
        try {
            await internals.catchUpLoadedDirectSessionsOnResume();
            expect(storage.getState().sessionMessages[hiddenId]).toBe(hiddenMessages);
            expect(Object.values(storage.getState().sessionMessages[visibleId]?.messagesById ?? {}))
                .toContainEqual(expect.objectContaining({ realID: 'newer' }));
        } finally {
            markSessionHidden(visibleId);
        }
    });

    it('refreshes loaded direct session transcripts through the shared messages invalidation path', async () => {
        const sessionId = 'direct_session_refresh';
        storage.getState().applySessions([createDirectSession(sessionId)]);
        machineDirectSessionTranscriptPageMock.mockResolvedValueOnce({
            ok: true,
            items: [
                {
                    id: 'direct-msg-1',
                    createdAtMs: 1,
                    raw: { role: 'user', content: { type: 'text', text: 'hello direct' } },
                },
            ],
            nextCursor: 'older-cursor-1',
            tailCursor: 'page-tail-cursor-1',
            hasMore: false,
        });
        machineDirectSessionTranscriptReadAfterMock
            .mockResolvedValueOnce({
                ok: true,
                items: [
                    {
                        id: 'direct-msg-2',
                        createdAtMs: 2,
                        raw: { role: 'user', content: { type: 'text', text: 'followed direct' } },
                    },
                ],
                nextCursor: 'tail-cursor-2',
                truncated: false,
            });

        const { sync } = await import('./sync');
        (sync as any).encryption = {
            getSessionEncryption: () => null,
        };
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;

        await (sync as any).fetchMessages(sessionId);
        await (sync as any).refreshSessionMessages(sessionId);

        expect(machineDirectSessionTranscriptReadAfterMock).toHaveBeenCalledTimes(1);
        expect(machineDirectSessionTranscriptReadAfterMock).toHaveBeenNthCalledWith(1, expect.objectContaining({
            machineId: 'machine-1',
            remoteSessionId: 'vendor-session-1',
            cursor: 'page-tail-cursor-1',
        }), expect.anything());
        const sessionMessages = storage.getState().sessionMessages[sessionId];
        const orderedTexts = (sessionMessages?.messageIdsOldestFirst ?? [])
            .map((id) => sessionMessages?.messagesById[id])
            .filter((message): message is NonNullable<typeof message> => Boolean(message))
            .filter((message) => message.kind === 'user-text')
            .map((message) => message.text);
        expect(orderedTexts).toEqual(['hello direct', 'followed direct']);
    });

    it('applies pushed direct-session transcript deltas and advances the tail cursor for fallback paging', async () => {
        const sessionId = 'direct_session_push_delta';
        storage.getState().applySessions([createDirectSession(sessionId)]);
        machineDirectSessionTranscriptPageMock.mockResolvedValueOnce({
            ok: true,
            items: [
                {
                    id: 'direct-msg-1',
                    createdAtMs: 1,
                    raw: { role: 'user', content: { type: 'text', text: 'hello direct' } },
                },
            ],
            nextCursor: 'older-cursor-1',
            tailCursor: 'page-tail-cursor-1',
            hasMore: false,
        });

        const { sync } = await import('./sync');
        (sync as any).encryption = {
            getSessionEncryption: () => null,
        };
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;

        await (sync as any).fetchMessages(sessionId);
        (sync as any).handleEphemeralUpdate({
            type: 'direct-session-transcript-delta',
            sessionId,
            items: [
                {
                    id: 'direct-msg-2',
                    createdAtMs: 2,
                    raw: { role: 'user', content: { type: 'text', text: 'followed direct' } },
                },
            ],
            fromCursor: 'page-tail-cursor-1',
            nextCursor: 'tail-cursor-2',
            truncated: false,
        });
        await new Promise((resolve) => setTimeout(resolve, 0));

        const sessionMessages = storage.getState().sessionMessages[sessionId];
        const orderedTexts = (sessionMessages?.messageIdsOldestFirst ?? [])
            .map((id) => sessionMessages?.messagesById[id])
            .filter((message): message is NonNullable<typeof message> => Boolean(message))
            .filter((message) => message.kind === 'user-text')
            .map((message) => message.text);
        expect(orderedTexts).toEqual(['hello direct', 'followed direct']);

        machineDirectSessionTranscriptReadAfterMock.mockResolvedValueOnce({
            ok: true,
            items: [],
            nextCursor: 'tail-cursor-3',
            truncated: false,
        });
        await (sync as any).refreshSessionMessages(sessionId);

        expect(machineDirectSessionTranscriptReadAfterMock).toHaveBeenCalledTimes(1);
        expect(machineDirectSessionTranscriptReadAfterMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            remoteSessionId: 'vendor-session-1',
            cursor: 'tail-cursor-2',
        }), expect.anything());
    });

    it('anchors an initial tail push and continues later reads from its next cursor', async () => {
        const sessionId = 'direct_session_initial_tail_push';
        storage.getState().applySessions([createDirectSession(sessionId)]);
        const { sync } = await import('./sync');
        (sync as any).encryption = { getSessionEncryption: () => null };
        const internals = sync as unknown as { getDirectSessionTailCursor: (id: string) => string | null };
        (sync as any).handleEphemeralUpdate({
            type: 'direct-session-transcript-delta',
            sessionId,
            items: [{
                id: 'direct-initial-push',
                createdAtMs: 1,
                raw: { role: 'user', content: { type: 'text', text: 'initial pushed direct' } },
            }],
            fromCursor: 'tail',
            nextCursor: 'tail-after-initial-push',
            truncated: false,
        });
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(internals.getDirectSessionTailCursor(sessionId)).toBe('tail-after-initial-push');
        expect(Object.values(storage.getState().sessionMessages[sessionId]?.messagesById ?? {}))
            .toContainEqual(expect.objectContaining({ realID: 'direct-initial-push' }));
    });

    it('does not advance a direct-session tail cursor from a discontinuous pushed delta', async () => {
        const sessionId = 'direct_session_push_delta_cursor_gap';
        storage.getState().applySessions([createDirectSession(sessionId)]);
        machineDirectSessionTranscriptPageMock.mockResolvedValueOnce({
            ok: true,
            items: [
                {
                    id: 'direct-msg-1',
                    createdAtMs: 1,
                    raw: { role: 'user', content: { type: 'text', text: 'hello direct' } },
                },
            ],
            nextCursor: 'older-cursor-1',
            tailCursor: 'page-tail-cursor-1',
            hasMore: false,
        });

        const { sync } = await import('./sync');
        (sync as any).encryption = {
            getSessionEncryption: () => null,
        };
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;

        await (sync as any).fetchMessages(sessionId);
        machineDirectSessionTranscriptReadAfterMock.mockResolvedValueOnce({
            ok: true,
            items: [
                {
                    id: 'direct-msg-2',
                    createdAtMs: 2,
                    raw: { role: 'user', content: { type: 'text', text: 'missed direct' } },
                },
                {
                    id: 'direct-msg-3',
                    createdAtMs: 3,
                    raw: { role: 'user', content: { type: 'text', text: 'later pushed direct' } },
                },
            ],
            nextCursor: 'tail-cursor-3',
            truncated: false,
        });
        (sync as any).handleEphemeralUpdate({
            type: 'direct-session-transcript-delta',
            sessionId,
            items: [
                {
                    id: 'direct-msg-3',
                    createdAtMs: 3,
                    raw: { role: 'user', content: { type: 'text', text: 'later pushed direct' } },
                },
            ],
            fromCursor: 'background-tail-cursor-late',
            nextCursor: 'tail-cursor-3',
            truncated: false,
        });
        await vi.waitFor(() => expect(machineDirectSessionTranscriptReadAfterMock).toHaveBeenCalledTimes(1));

        expect(machineDirectSessionTranscriptReadAfterMock).toHaveBeenCalledTimes(1);
        expect(machineDirectSessionTranscriptReadAfterMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            remoteSessionId: 'vendor-session-1',
            cursor: 'page-tail-cursor-1',
        }), expect.anything());

        const sessionMessages = storage.getState().sessionMessages[sessionId];
        const orderedTexts = (sessionMessages?.messageIdsOldestFirst ?? [])
            .map((id) => sessionMessages?.messagesById[id])
            .filter((message): message is NonNullable<typeof message> => Boolean(message))
            .filter((message) => message.kind === 'user-text')
            .map((message) => message.text);
        expect(orderedTexts).toEqual(['hello direct', 'missed direct', 'later pushed direct']);
    });

    it('tells the user a session they are not looking at finished its turn, once per ready event', async () => {
        const sessionId = 'session_ready_cursor_notification';
        storage.getState().applySessions([{ ...createSession(sessionId), encryptionMode: 'plain', latestReadyEventSeq: 1 }]);

        const { sync } = await import('./sync');
        (sync as any).encryption = {
            getSessionEncryption: () => null,
        };
        const readyCursorUpdate = (id: string, readySeq: number) => (sync as any).handleUpdate({
            id,
            seq: 100 + readySeq,
            createdAt: Date.now(),
            body: { t: 'update-session', id: sessionId, latestReadyEventSeq: readySeq, latestReadyEventAt: Date.now() },
        });

        // The session's transcript is not loaded: the ready cursor is the only signal.
        await readyCursorUpdate('ready-cursor-2', 2);
        await readyCursorUpdate('ready-cursor-2-again', 2);
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(notifyActivityReadyMock).toHaveBeenCalledTimes(1);
        expect(notifyActivityReadyMock).toHaveBeenCalledWith(sessionId);
    });

    it('leaves a session the app shows live to its transcript, which carries the reply for the notification', async () => {
        const sessionId = 'session_ready_cursor_live_transcript';
        storage.getState().applySessions([{ ...createSession(sessionId), encryptionMode: 'plain', latestReadyEventSeq: 1 }]);
        markSessionVisible(sessionId);
        try {
            const { sync } = await import('./sync');
            (sync as any).encryption = {
                getSessionEncryption: () => null,
            };
            await (sync as any).handleUpdate({
                id: 'ready-cursor-live-2',
                seq: 102,
                createdAt: Date.now(),
                body: { t: 'update-session', id: sessionId, latestReadyEventSeq: 2, latestReadyEventAt: Date.now() },
            });
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(notifyActivityReadyMock).not.toHaveBeenCalled();
        } finally {
            markSessionHidden(sessionId);
        }
    });

    it('emits activity ready notifications for pushed direct-session transcript deltas when voice is suppressed', async () => {
        const sessionId = 'direct_session_push_ready_notification';
        storage.getState().applySessions([createDirectSession(sessionId)]);

        const { sync } = await import('./sync');
        (sync as any).encryption = {
            getSessionEncryption: () => null,
        };

        (sync as any).handleEphemeralUpdate({
            type: 'direct-session-transcript-delta',
            sessionId,
            items: [
                {
                    id: 'direct-ready-1',
                    createdAtMs: 2,
                    raw: {
                        role: 'agent',
                        content: {
                            type: 'event',
                            id: 'direct-ready-event-1',
                            data: { type: 'ready' },
                        },
                    },
                },
            ],
            fromCursor: 'tail',
            nextCursor: 'ready-tail-cursor-1',
            truncated: false,
        });
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(notifyActivityReadyMock).toHaveBeenCalledWith(sessionId, expect.any(Array));
    });

    it('emits activity notifications for pushed direct-session agent replies without requiring a ready event', async () => {
        const sessionId = 'direct_session_push_agent_reply_notification';
        storage.getState().applySessions([createDirectSession(sessionId)]);

        const { sync } = await import('./sync');
        (sync as any).encryption = {
            getSessionEncryption: () => null,
        };

        (sync as any).handleEphemeralUpdate({
            type: 'direct-session-transcript-delta',
            sessionId,
            items: [
                {
                    id: 'direct-agent-reply-1',
                    createdAtMs: 2,
                    raw: {
                        role: 'agent',
                        content: {
                            type: 'codex',
                            data: {
                                type: 'message',
                                message: 'followed direct reply',
                            },
                        },
                    },
                },
            ],
            fromCursor: 'tail',
            nextCursor: 'agent-reply-tail-cursor-1',
            truncated: false,
        });
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(notifyActivityReadyMock).toHaveBeenCalledWith(sessionId, [
            expect.objectContaining({
                kind: 'agent-text',
                text: 'followed direct reply',
            }),
        ]);
    });

    it.each([
        { truncated: true, nextDemand: 'refresh' },
        { truncated: false, nextDemand: 'refresh' },
        { truncated: false, nextDemand: 'another capped push' },
    ])('merges known capped live direct backlog after a push ($nextDemand, legacy truncated=$truncated)', async ({ truncated, nextDemand }) => {
        const sessionId = `direct_session_truncated_delta_${truncated}_${nextDemand}`;
        storage.getState().applySessions([createDirectSession(sessionId)]);
        machineDirectSessionTranscriptPageMock.mockResolvedValueOnce({
                ok: true,
                items: [
                    {
                        id: 'direct-msg-1',
                        createdAtMs: 1,
                        raw: { role: 'user', content: { type: 'text', text: 'hello direct' } },
                    },
                ],
                nextCursor: null,
                tailCursor: 'tail-cursor-1',
                hasMore: false,
            });

        const { sync } = await import('./sync');
        (sync as any).encryption = {
            getSessionEncryption: () => null,
        };
        (sync as any).activeServerSessionIds = new Set<string>([sessionId]);
        (sync as any).hasFetchedSessionsSnapshotForActiveServer = true;

        await (sync as any).fetchMessages(sessionId);
        (sync as any).handleEphemeralUpdate({
            type: 'direct-session-transcript-delta',
            sessionId,
            items: [
                {
                    id: 'direct-msg-2',
                    createdAtMs: 2,
                    raw: { role: 'user', content: { type: 'text', text: 'partial direct' } },
                },
            ],
            nextCursor: 'tail-cursor-2',
            fromCursor: 'tail-cursor-1',
            truncated,
            truncationReason: 'page_limit',
        });
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(machineDirectSessionTranscriptPageMock).toHaveBeenCalledTimes(1);
        expect(sync.hasDeferredNewerMessages(sessionId)).toBe(true);

        const pushedTexts = (storage.getState().sessionMessages[sessionId]?.messageIdsOldestFirst ?? [])
            .map((id) => storage.getState().sessionMessages[sessionId]?.messagesById[id])
            .filter((message): message is NonNullable<typeof message> => Boolean(message))
            .filter((message) => message.kind === 'user-text')
            .map((message) => message.text);
        expect(pushedTexts).toEqual(['hello direct', 'partial direct']);

        machineDirectSessionTranscriptPageMock.mockResolvedValueOnce({
            ok: true,
            items: [{ id: 'direct-msg-latest', createdAtMs: 10_000, raw: { role: 'user', content: { type: 'text', text: 'latest direct' } } }],
            nextCursor: 'latest-older',
            tailCursor: 'latest-tail',
            hasMore: true,
        });
        machineDirectSessionTranscriptReadAfterMock.mockResolvedValueOnce({
            ok: true,
            items: [{
                id: 'direct-msg-3',
                createdAtMs: 3,
                raw: { role: 'user', content: { type: 'text', text: 'adjacent direct' } },
            }],
            nextCursor: 'tail-cursor-3',
            truncated: false,
        });
        if (nextDemand === 'another capped push') {
            const internals = sync as unknown as {
                handleDirectSessionTranscriptEphemeralUpdate(update: {
                    sessionId: string; items: Array<{ id: string; createdAtMs: number; raw: unknown }>;
                    fromCursor: string; nextCursor: string; truncated: boolean; truncationReason: 'page_limit';
                }): Promise<void>;
            };
            await internals.handleDirectSessionTranscriptEphemeralUpdate({
                sessionId,
                items: [{ id: 'replayed-next-page', createdAtMs: 3, raw: { role: 'user', content: { type: 'text', text: 'should not replay another page' } } }],
                fromCursor: 'tail-cursor-2', nextCursor: 'tail-cursor-3', truncated, truncationReason: 'page_limit',
            });
        } else {
            await sync.refreshSessionMessages(sessionId);
        }
        expect(machineDirectSessionTranscriptPageMock).toHaveBeenCalledTimes(2);
        expect(machineDirectSessionTranscriptReadAfterMock).not.toHaveBeenCalled();
        expect(sync.hasDeferredNewerMessages(sessionId)).toBe(false);

        const finalMessages = storage.getState().sessionMessages[sessionId];
        const orderedTexts = (finalMessages?.messageIdsOldestFirst ?? [])
            .map((id) => finalMessages?.messagesById[id])
            .filter((message): message is NonNullable<typeof message> => Boolean(message))
            .filter((message) => message.kind === 'user-text')
            .map((message) => message.text);
        expect(orderedTexts).toEqual(['hello direct', 'partial direct', 'latest direct']);
    });

    it('activates the account settings scope and reloads its pending settings', async () => {
        const server = upsertServerProfile({ serverUrl: 'https://settings-scope.example', name: 'Settings Scope' });
        setActiveServerId(server.id, { scope: 'device' });
        const scope = createAccountSettingsScope(server.id, 'account-settings-user');
        expect(scope).not.toBeNull();
        saveAccountSettings(scope!, { ...settingsDefaults, wrapLinesInDiffs: true }, 7);
        savePendingAccountSettings(scope!, { wrapLinesInDiffs: false });

        const { sync } = await import('./sync');

        (sync as any).activateAccountSettingsScope('account-settings-user');

        expect(storage.getState().settingsScope).toEqual(scope);
        expect(storage.getState().settingsVersion).toBe(7);
        expect(storage.getState().settings.wrapLinesInDiffs).toBe(true);
        expect((sync as any).pendingSettingsScope).toEqual(scope);
        expect((sync as any).pendingSettings).toEqual({ wrapLinesInDiffs: false });
    });

    it('switches the active account pet library projection with the account scope', async () => {
        const server = upsertServerProfile({ serverUrl: 'https://settings-scope.example', name: 'Settings Scope' });
        setActiveServerId(server.id, { scope: 'device' });

        const { sync } = await import('./sync');

        (sync as any).activateAccountSettingsScope('account-a');
        storage.getState().upsertAccountPet({
            accountPetId: 'pet-a',
            packageFormat: 'codex-compatible-atlas-v1',
            manifest: {
                id: 'blink-a',
                displayName: 'Blink A',
                description: 'Pet A',
                spritesheetPath: 'spritesheet.webp',
            },
            spritesheetAssetRef: {
                assetId: 'asset-a',
                mediaType: 'image/webp',
                digest: 'sha256:asset-a',
                sizeBytes: 5,
            },
            digest: 'sha256:pkg-a',
            sizeBytes: 128,
            createdAt: 1,
            updatedAt: 2,
            origin: { kind: 'manualImport' },
        });
        expect(Object.keys(storage.getState().accountPetsById)).toEqual(['pet-a']);

        (sync as any).activateAccountSettingsScope('account-b');

        expect(storage.getState().accountPetsById).toEqual({});
    });

    it('clears the account settings scope when a restore gets a malformed token', async () => {
        const server = upsertServerProfile({ serverUrl: 'https://settings-scope.example', name: 'Settings Scope' });
        setActiveServerId(server.id, { scope: 'device' });
        const scope = createAccountSettingsScope(server.id, 'account-settings-user');
        expect(scope).not.toBeNull();
        saveAccountSettings(scope!, { ...settingsDefaults, wrapLinesInDiffs: true }, 7);
        savePendingAccountSettings(scope!, { wrapLinesInDiffs: false });

        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const previousDebugFlag = process.env.EXPO_PUBLIC_PIGGERCODE_DEBUG_SETTINGS_SYNC;

        try {
            const { sync } = await import('./sync');
            (sync as any).activateAccountSettingsScope('account-settings-user');

            process.env.EXPO_PUBLIC_PIGGERCODE_DEBUG_SETTINGS_SYNC = '1';
            await expect(sync.restore({
                token: 'not-a-token',
                secret: encodeBase64(new Uint8Array(32).fill(4), 'base64url'),
            }, {} as any)).rejects.toThrow('Invalid auth token');

            expect(storage.getState().settingsScope).toBeNull();
            expect(storage.getState().settingsVersion).toBeNull();
            expect(storage.getState().settings.wrapLinesInDiffs).toBe(settingsDefaults.wrapLinesInDiffs);
            expect(storage.getState().accountPetsById).toEqual({});
            expect((sync as any).pendingSettingsScope).toBeNull();
            expect((sync as any).pendingSettings).toEqual({});
            expect(warnSpy).toHaveBeenCalledWith(
                '[settings-sync] Sync.parseAccountIdForSettingsScope: invalid token',
                expect.objectContaining({ error: expect.stringContaining('Invalid token') }),
            );
        } finally {
            if (previousDebugFlag === undefined) {
                delete process.env.EXPO_PUBLIC_PIGGERCODE_DEBUG_SETTINGS_SYNC;
            } else {
                process.env.EXPO_PUBLIC_PIGGERCODE_DEBUG_SETTINGS_SYNC = previousDebugFlag;
            }
            warnSpy.mockRestore();
        }
    });

    it('rejects create credentials with an empty token subject and clears the active settings scope', async () => {
        const server = upsertServerProfile({ serverUrl: 'https://settings-scope.example', name: 'Settings Scope' });
        setActiveServerId(server.id, { scope: 'device' });
        const scope = createAccountSettingsScope(server.id, 'account-settings-user');
        expect(scope).not.toBeNull();
        saveAccountSettings(scope!, { ...settingsDefaults, wrapLinesInDiffs: true }, 7);
        savePendingAccountSettings(scope!, { wrapLinesInDiffs: false });

        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const previousDebugFlag = process.env.EXPO_PUBLIC_PIGGERCODE_DEBUG_SETTINGS_SYNC;

        try {
            const { sync } = await import('./sync');
            (sync as any).activateAccountSettingsScope('account-settings-user');
            storage.getState().upsertAccountPet({
                accountPetId: 'pet-a',
                packageFormat: 'codex-compatible-atlas-v1',
                manifest: {
                    id: 'blink-a',
                    displayName: 'Blink A',
                    description: 'Pet A',
                    spritesheetPath: 'spritesheet.webp',
                },
                spritesheetAssetRef: {
                    assetId: 'asset-a',
                    mediaType: 'image/webp',
                    digest: 'sha256:asset-a',
                    sizeBytes: 5,
                },
                digest: 'sha256:pkg-a',
                sizeBytes: 128,
                createdAt: 1,
                updatedAt: 2,
                origin: { kind: 'manualImport' },
            });

            process.env.EXPO_PUBLIC_PIGGERCODE_DEBUG_SETTINGS_SYNC = '1';
            await expect(sync.create({
                token: buildTokenWithSub(''),
                secret: encodeBase64(new Uint8Array(32).fill(4), 'base64url'),
            }, {
                initializeSessions: async () => undefined,
                getContentPrivateKey: () => new Uint8Array(32).fill(5),
            } as any)).rejects.toThrow('Invalid auth token');

            expect(storage.getState().settingsScope).toBeNull();
            expect(storage.getState().settingsVersion).toBeNull();
            expect(storage.getState().accountPetsById).toEqual({});
            expect((sync as any).pendingSettingsScope).toBeNull();
            expect((sync as any).pendingSettings).toEqual({});
            expect(warnSpy).toHaveBeenCalledWith(
                '[settings-sync] Sync.parseAccountIdForSettingsScope: invalid token',
                expect.objectContaining({ error: expect.stringContaining('sub') }),
            );
        } finally {
            if (previousDebugFlag === undefined) {
                delete process.env.EXPO_PUBLIC_PIGGERCODE_DEBUG_SETTINGS_SYNC;
            } else {
                process.env.EXPO_PUBLIC_PIGGERCODE_DEBUG_SETTINGS_SYNC = previousDebugFlag;
            }
            warnSpy.mockRestore();
        }
    });

});
