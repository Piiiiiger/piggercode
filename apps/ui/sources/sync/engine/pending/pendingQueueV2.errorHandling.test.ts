import { beforeEach, describe, expect, it } from 'vitest';

import { storage } from '@/sync/domains/state/storage';
import { loadPendingOutboxForSession, savePendingOutboxMessage } from '@/sync/domains/state/pendingOutboxPersistence';

import {
    enqueuePendingMessageV2 as enqueuePendingMessageV2Impl,
    replayPersistedPendingOutboxForSession,
    retryPendingOutboxOperationV2 as retryPendingOutboxOperationV2Impl,
} from './pendingQueueV2';
import {
    buildSession,
    createPendingQueueEncryption,
    resetPendingQueueState,
    withExactPendingEnqueueAckIdentityForTest,
} from './pendingQueueV2.testHelpers';

const outboxScope = { serverId: 'server-a', accountId: 'account-a' } as const;
const enqueuePendingMessageV2 = (
    params: Omit<Parameters<typeof enqueuePendingMessageV2Impl>[0], 'requestedAction' | 'wireMode'>,
) => enqueuePendingMessageV2Impl({
    ...params,
    request: withExactPendingEnqueueAckIdentityForTest(params.request),
    requestedAction: { v: 1, kind: 'enqueue' },
    wireMode: 'pending_input_v1',
});
const retryPendingOutboxOperationV2 = (
    params: Omit<Parameters<typeof retryPendingOutboxOperationV2Impl>[0], 'wireMode'>,
) => retryPendingOutboxOperationV2Impl({
    ...params,
    request: withExactPendingEnqueueAckIdentityForTest(params.request),
    wireMode: 'pending_input_v1',
});

describe('pendingQueueV2 error handling', () => {
    beforeEach(() => {
        resetPendingQueueState();
    });

    it('keeps the local pending row when pending enqueue fails from transient connectivity', async () => {
        const sessionId = 's_test_enqueue_timeout';
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain' } })]);
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 10 });
        const timeoutError = Object.assign(new Error('operation has timed out'), {
            name: 'ServerFetchConnectivityTimeoutError',
        });

        await expect(enqueuePendingMessageV2({
            sessionId,
            text: 'hello',
            encryption,
            outboxScope,
            request: async () => {
                throw timeoutError;
            },
        })).resolves.toEqual({
            accepted: false,
            localId: expect.any(String),
        });

        expect(storage.getState().sessionPending[sessionId]?.messages ?? []).toEqual([
            expect.objectContaining({
                source: 'local_outbound',
                deliveryStatus: 'queued',
                text: 'hello',
            }),
        ]);
        expect(storage.getState().sessions[sessionId].optimisticThinkingAt ?? null).toBeNull();
    });

    it('keeps the local pending row when the server reports retryable transaction backpressure', async () => {
        const sessionId = 's_test_enqueue_transaction_unavailable';
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain' } })]);
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 11 });

        await expect(enqueuePendingMessageV2({
            sessionId,
            text: 'hello',
            encryption,
            outboxScope,
            request: async () => new Response(
                JSON.stringify({ error: 'transaction-unavailable', retryAfterMs: 1_000 }),
                { status: 503, headers: { 'Retry-After': '1' } },
            ),
        })).resolves.toEqual({
            accepted: false,
            localId: expect.any(String),
        });

        expect(storage.getState().sessionPending[sessionId]?.messages ?? []).toEqual([
            expect.objectContaining({
                source: 'local_outbound',
                deliveryStatus: 'queued',
                text: 'hello',
            }),
        ]);
        expect(storage.getState().sessions[sessionId].optimisticThinkingAt ?? null).toBeNull();
    });

    it.each(['.', '..'] as const)('rejects unsafe pending collection ID %s before issuing a request', async (localId) => {
        const sessionId = `s_test_unsafe_pending_collection_id_${localId.length}`;
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain' } })]);
        const encryption = await createPendingQueueEncryption({ sessionId });
        let requestCalled = false;

        expect(() => enqueuePendingMessageV2({
            sessionId,
            localId,
            text: 'unsafe id',
            encryption,
            outboxScope,
            request: async () => {
                requestCalled = true;
                return Response.json({ requestedAction: { v: 1, kind: 'enqueue' } });
            },
        })).toThrow('Pending message ID cannot be a dot path segment');

        expect(requestCalled).toBe(false);
    });

    it('retries a locally queued pending enqueue and marks the row accepted after the server accepts it', async () => {
        const sessionId = 's_test_retry_pending_enqueue';
        storage.getState().applySessions([buildSession({ sessionId })]);

        storage.getState().upsertPendingMessage(sessionId, {
            id: 'local-pending-retry',
            localId: 'local-pending-retry',
            createdAt: 111,
            updatedAt: 111,
            source: 'local_outbound',
            deliveryStatus: 'queued',
            pendingOutboxScope: outboxScope,
            text: 'retry me',
            rawRecord: {
                role: 'user',
                content: { type: 'text', text: 'retry me' },
                meta: {},
            },
        });
        (await savePendingOutboxMessage({
            sessionId,
            localId: 'local-pending-retry',
            createdAt: 111,
            text: 'retry me',
            rawRecord: { role: 'user', content: { type: 'text', text: 'retry me' }, meta: {} },
            request: {
                v: 1,
                body: '{"localId":"local-pending-retry","content":{"t":"plain","v":{}},"messageRole":"user"}',
            },
        }, outboxScope));

        const bodies: unknown[] = [];
        await expect(retryPendingOutboxOperationV2({
            sessionId,
            localId: 'local-pending-retry',
            outboxScope,
            request: async (_path, init) => {
                bodies.push(JSON.parse(String(init?.body ?? 'null')));
                return Response.json({ requestedAction: { v: 1, kind: 'enqueue' } });
            },
        })).resolves.toEqual({ accepted: true });

        expect(bodies).toEqual([
            expect.objectContaining({
                localId: 'local-pending-retry',
                messageRole: 'user',
            }),
        ]);
        expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
            expect.objectContaining({
                id: 'local-pending-retry',
                localId: 'local-pending-retry',
                source: 'local_outbound',
                deliveryStatus: 'accepted',
                text: 'retry me',
            }),
        ]);
    });

    it('keeps the locally queued pending enqueue row when retry still has transient connectivity', async () => {
        const sessionId = 's_test_retry_pending_enqueue_transient';
        storage.getState().applySessions([buildSession({ sessionId })]);

        storage.getState().upsertPendingMessage(sessionId, {
            id: 'local-pending-retry-transient',
            localId: 'local-pending-retry-transient',
            createdAt: 111,
            updatedAt: 111,
            source: 'local_outbound',
            deliveryStatus: 'queued',
            pendingOutboxScope: outboxScope,
            text: 'retry transient',
            rawRecord: {
                role: 'user',
                content: { type: 'text', text: 'retry transient' },
                meta: {},
            },
        });
        (await savePendingOutboxMessage({
            sessionId,
            localId: 'local-pending-retry-transient',
            createdAt: 111,
            text: 'retry transient',
            rawRecord: { role: 'user', content: { type: 'text', text: 'retry transient' }, meta: {} },
            request: {
                v: 1,
                body: '{"localId":"local-pending-retry-transient","content":{"t":"plain","v":{}},"messageRole":"user"}',
            },
        }, outboxScope));

        await expect(retryPendingOutboxOperationV2({
            sessionId,
            localId: 'local-pending-retry-transient',
            outboxScope,
            request: async () => {
                throw new TypeError('Failed to fetch');
            },
        })).resolves.toEqual({ accepted: false });

        expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
            expect.objectContaining({
                id: 'local-pending-retry-transient',
                localId: 'local-pending-retry-transient',
                source: 'local_outbound',
                deliveryStatus: 'queued',
                text: 'retry transient',
            }),
        ]);
    });

    it('keeps a post-2xx retry parse failure unconfirmed because the server commit may exist', async () => {
        const sessionId = 's_test_retry_post_2xx_parse_failure';
        const localId = 'retry-post-2xx-parse-failure';
        const rawRecord = { role: 'user' as const, content: { type: 'text' as const, text: 'ambiguous parse' }, meta: {} };
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain' } })]);
        storage.getState().upsertPendingMessage(sessionId, {
            id: localId,
            localId,
            createdAt: 111,
            updatedAt: 111,
            source: 'local_outbound',
            deliveryStatus: 'queued',
            sendState: 'unconfirmed',
            pendingOutboxScope: outboxScope,
            text: 'ambiguous parse',
            rawRecord,
        });
        (await savePendingOutboxMessage({
            sessionId,
            localId,
            createdAt: 111,
            text: 'ambiguous parse',
            rawRecord,
            request: {
                v: 1,
                body: JSON.stringify({
                    localId,
                    content: { t: 'plain', v: rawRecord },
                    messageRole: 'user',
                    requestedAction: { v: 1, kind: 'enqueue' },
                }),
            },
        }, outboxScope));

        await expect(retryPendingOutboxOperationV2({
            sessionId,
            localId,
            outboxScope,
            request: async () => new Response('{not-json', {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }),
        })).rejects.toThrow('Server did not acknowledge the persisted Pending requested action');

        expect((await loadPendingOutboxForSession(sessionId, outboxScope))).toHaveLength(1);
        expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
            expect.objectContaining({ localId, sendState: 'unconfirmed' }),
        ]);
    });

    it('keeps external handoff visible after exact replay when auxiliary rawRecord is invalid', async () => {
        const sessionId = 's_test_retry_invalid_auxiliary_projection';
        const localId = 'retry-invalid-auxiliary-projection';
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain' } })]);
        (await savePendingOutboxMessage({
            sessionId,
            localId,
            createdAt: 111,
            text: 'valid frozen envelope',
            // Boundary fixture deliberately persists malformed auxiliary projection data beside a valid frozen envelope.
            rawRecord: ({ role: 'assistant', content: { type: 'text', text: 'invalid auxiliary projection' } } as unknown as Parameters<typeof savePendingOutboxMessage>[0]['rawRecord']),
            request: {
                v: 1,
                body: JSON.stringify({
                    localId,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'valid frozen envelope' }, meta: {} } },
                    messageRole: 'user',
                    requestedAction: { v: 1, kind: 'enqueue' },
                    deliveryMode: 'external_handoff',
                }),
            },
        }, outboxScope));
        (await replayPersistedPendingOutboxForSession(sessionId, outboxScope));
        const frozenBody = (await loadPendingOutboxForSession(sessionId, outboxScope))[0]!.request.body;
        const sentBodies: string[] = [];

        await expect(retryPendingOutboxOperationV2({
            sessionId,
            localId,
            outboxScope,
            request: async (_path, init) => {
                sentBodies.push(String(init?.body ?? ''));
                return Response.json({
                    requestedAction: { v: 1, kind: 'enqueue' },
                    pending: { deliveryStatus: { status: 'external_handoff' } },
                });
            },
        })).resolves.toEqual({ accepted: true });

        expect(sentBodies).toEqual([frozenBody]);
        expect((await loadPendingOutboxForSession(sessionId, outboxScope))).toEqual([]);
        expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
            expect.objectContaining({
                localId,
                source: 'server_pending',
                pendingDeliveryStatus: 'external_handoff',
                text: 'valid frozen envelope',
                pendingDecryptFailure: { kind: 'decrypt_failed' },
            }),
        ]);
    });

    it.each([401, 403] as const)('retains an ambiguous enqueue after retry auth failure %s', async (status) => {
        const sessionId = `s_test_retry_pending_auth_${status}`;
        storage.getState().applySessions([buildSession({ sessionId })]);
        storage.getState().upsertPendingMessage(sessionId, {
            id: 'local-pending-auth',
            localId: 'local-pending-auth',
            createdAt: 111,
            updatedAt: 111,
            source: 'local_outbound',
            deliveryStatus: 'queued',
            sendState: 'unconfirmed',
            text: 'retry after auth',
            rawRecord: { role: 'user', content: { type: 'text', text: 'retry after auth' }, meta: {} },
            pendingOutboxScope: outboxScope,
        } as any);
        (await savePendingOutboxMessage({
            sessionId,
            localId: 'local-pending-auth',
            createdAt: 111,
            text: 'retry after auth',
            rawRecord: { role: 'user', content: { type: 'text', text: 'retry after auth' }, meta: {} },
            request: {
                v: 1,
                body: '{"localId":"local-pending-auth","content":{"t":"plain","v":{}},"messageRole":"user"}',
            },
        }, outboxScope));

        await expect(retryPendingOutboxOperationV2({
            sessionId,
            localId: 'local-pending-auth',
            outboxScope,
            request: async () => new Response(null, { status }),
        })).rejects.toMatchObject({ kind: 'auth', status });

        expect((await loadPendingOutboxForSession(sessionId, outboxScope))).toHaveLength(1);
        expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
            expect.objectContaining({ localId: 'local-pending-auth', sendState: 'failed' }),
        ]);
    });

});
