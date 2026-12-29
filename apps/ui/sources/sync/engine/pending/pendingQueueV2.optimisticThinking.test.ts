import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Encryption } from '@/sync/encryption/encryption';
import { storage } from '@/sync/domains/state/storage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    loadPendingOutboxForSession,
    savePendingOutboxMessage,
} from '@/sync/domains/state/pendingOutboxPersistence';

import {
    enqueuePendingMessageV2 as enqueuePendingMessageV2Impl,
    fetchAndApplyPendingMessagesV2,
    replayPersistedPendingOutboxForSession,
    retryPendingOutboxOperationV2 as retryPendingOutboxOperationV2Impl,
} from './pendingQueueV2';
import { buildSession, createPendingQueueEncryption, resetPendingQueueState } from './pendingQueueV2.testHelpers';

const testOutboxScope = { serverId: 'server-test', accountId: 'account-test' } as const;
const enqueuePendingMessageV2 = (
    params: Omit<Parameters<typeof enqueuePendingMessageV2Impl>[0], 'outboxScope' | 'requestedAction' | 'wireMode'>,
) => enqueuePendingMessageV2Impl({
    ...params,
    outboxScope: testOutboxScope,
    requestedAction: { v: 1, kind: 'enqueue' },
    wireMode: 'pending_input_v1',
});
const retryPendingOutboxOperationV2 = (
    params: Omit<Parameters<typeof retryPendingOutboxOperationV2Impl>[0], 'wireMode'>,
) => retryPendingOutboxOperationV2Impl({ ...params, wireMode: 'pending_input_v1' });

function plainPendingBody(localId: string, text: string): string {
    return JSON.stringify({
        localId,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text }, meta: {} } },
        messageRole: 'user',
        requestedAction: { v: 1, kind: 'enqueue' },
    });
}

function acknowledgedEnqueueResponse(payload: Record<string, unknown> = {}): Response {
    return Response.json({
        requestedAction: { v: 1, kind: 'enqueue' },
        ...payload,
    });
}

function acknowledgedEnqueueResponseForRequest(
    init: RequestInit | undefined,
    payload: Record<string, unknown> = {},
): Response {
    const body = JSON.parse(String(init?.body ?? '{}')) as { localId?: unknown };
    const pending = payload.pending && typeof payload.pending === 'object' && !Array.isArray(payload.pending)
        ? payload.pending as Record<string, unknown>
        : {};
    return acknowledgedEnqueueResponse({
        ...payload,
        pending: { localId: body.localId, ...pending },
    });
}

async function persistLocalPending(params: Readonly<{
    sessionId: string;
    localId: string;
    text: string;
    scope: ServerAccountScope;
    operation?: 'enqueue' | 'cancel';
}>): Promise<void> {
    const rawRecord = { role: 'user' as const, content: { type: 'text' as const, text: params.text }, meta: {} };
    (await savePendingOutboxMessage({
        sessionId: params.sessionId,
        localId: params.localId,
        createdAt: 111,
        text: params.text,
        rawRecord,
        ...(params.operation ? { operation: params.operation } : {}),
        request: { v: 1, body: plainPendingBody(params.localId, params.text) },
    }, params.scope));
    storage.getState().upsertPendingMessage(params.sessionId, {
        id: params.localId,
        localId: params.localId,
        createdAt: 111,
        updatedAt: 111,
        source: 'local_outbound',
        deliveryStatus: 'queued',
        pendingOutboxScope: params.scope,
        pendingOutboxOperation: params.operation ?? 'enqueue',
        text: params.text,
        rawRecord,
    });
}

describe('pendingQueueV2 optimistic thinking', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        resetPendingQueueState();
    });

    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    it('keeps optimistic thinking and marks the pending row accepted after successful enqueue', async () => {
        const sessionId = 's_test';
        storage.getState().applySessions([buildSession({ sessionId })]);
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 7 });

        expect(storage.getState().sessions[sessionId].optimisticThinkingAt ?? null).toBeNull();

        const result = await enqueuePendingMessageV2({
            sessionId,
            text: 'hello',
            encryption,
            request: async (_path, init) => acknowledgedEnqueueResponseForRequest(init),
        });

        expect(result).toEqual({
            localId: expect.any(String),
            accepted: true,
        });
        expect(storage.getState().sessions[sessionId].optimisticThinkingAt ?? null).not.toBeNull();
        expect(storage.getState().sessionPending[sessionId]?.messages[0]?.deliveryStatus).toBe('accepted');
    });

    it('marks encrypted pending enqueue payloads as user messages', async () => {
        const sessionId = 's_test_encrypted_message_role';
        storage.getState().applySessions([buildSession({ sessionId })]);
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 7 });

        const bodies: unknown[] = [];
        await enqueuePendingMessageV2({
            sessionId,
            text: 'hello',
            encryption,
            request: async (_path, init) => {
                bodies.push(JSON.parse(String(init?.body ?? 'null')));
                return acknowledgedEnqueueResponseForRequest(init);
            },
        });

        expect(bodies).toHaveLength(1);
        expect(bodies[0]).toEqual(expect.objectContaining({
            ciphertext: expect.any(String),
            messageRole: 'user',
        }));
    });

    it('retains custody when a non-terminal acknowledgement names another Pending local id', async () => {
        const sessionId = 's_test_wrong_ack_identity';
        const localId = 'expected-local-id';
        storage.getState().applySessions([buildSession({ sessionId })]);
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 7 });

        await expect(enqueuePendingMessageV2({
            sessionId,
            localId,
            text: 'retain wrong acknowledgement identity',
            encryption,
            request: async () => acknowledgedEnqueueResponse({
                pending: { localId: 'different-local-id' },
            }),
        })).resolves.toEqual({ localId, accepted: false });
        expect((await loadPendingOutboxForSession(sessionId, testOutboxScope))).toEqual([
            expect.objectContaining({ localId, operation: 'enqueue' }),
        ]);
    });

    it('requires the server to atomically claim an external handoff before acknowledging enqueue', async () => {
        const sessionId = 's_test_external_handoff';
        storage.getState().applySessions([buildSession({ sessionId })]);
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 7 });
        const bodies: unknown[] = [];

        const result = await enqueuePendingMessageV2({
            sessionId,
            text: 'hello',
            localId: 'voice-local-1',
            deliveryMode: 'external_handoff',
            encryption,
            request: async (_path, init) => {
                bodies.push(JSON.parse(String(init?.body ?? 'null')));
                return acknowledgedEnqueueResponseForRequest(init, {
                    pending: { deliveryStatus: { status: 'external_handoff' } },
                });
            },
        });

        expect(bodies).toEqual([expect.objectContaining({
            localId: 'voice-local-1',
            deliveryMode: 'external_handoff',
        })]);
        expect(result).toEqual({
            localId: 'voice-local-1',
            accepted: true,
            externalHandoffClaimed: true,
        });
        expect(storage.getState().sessionPending[sessionId]?.messages[0]?.pendingDeliveryStatus)
            .toBe('external_handoff');
    });

    it('fails closed when an external handoff enqueue response lacks the claimed state', async () => {
        const sessionId = 's_test_external_handoff_unclaimed';
        storage.getState().applySessions([buildSession({ sessionId })]);
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 7 });

        await expect(enqueuePendingMessageV2({
            sessionId,
            text: 'hello',
            localId: 'voice-local-1',
            deliveryMode: 'external_handoff',
            encryption,
            request: async () => acknowledgedEnqueueResponse({
                pending: { localId: 'voice-local-1', deliveryStatus: { status: 'queued' } },
            }),
        })).resolves.toEqual({ localId: 'voice-local-1', accepted: false });
        expect((await loadPendingOutboxForSession(sessionId, testOutboxScope))).toEqual([
            expect.objectContaining({ localId: 'voice-local-1', operation: 'enqueue' }),
        ]);
        expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
            expect.objectContaining({ localId: 'voice-local-1', source: 'local_outbound' }),
        ]);
    });

    it('uses the frozen action and external-handoff mode when rejoining an existing outbox row', async () => {
        const sessionId = 's_test_frozen_external_handoff';
        const localId = 'voice-frozen-local';
        const rawRecord = { role: 'user', content: { type: 'text', text: 'frozen' }, meta: {} } as const;
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain' } })]);
        (await savePendingOutboxMessage({
            sessionId,
            localId,
            createdAt: 111,
            text: 'frozen',
            rawRecord,
            request: {
                v: 1,
                body: JSON.stringify({
                    localId,
                    content: { t: 'plain', v: rawRecord },
                    messageRole: 'user',
                    requestedAction: { v: 1, kind: 'send_now' },
                    deliveryMode: 'external_handoff',
                }),
            },
        }, testOutboxScope));
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 7 });
        const bodies: unknown[] = [];

        await expect(enqueuePendingMessageV2({
            sessionId,
            localId,
            text: 'ignored replacement',
            encryption,
            request: async (_path, init) => {
                bodies.push(JSON.parse(String(init?.body ?? 'null')));
                return acknowledgedEnqueueResponseForRequest(init, {
                    requestedAction: { v: 1, kind: 'send_now' },
                    pending: { deliveryStatus: { status: 'external_handoff' } },
                });
            },
        })).resolves.toEqual({
            localId,
            accepted: true,
            externalHandoffClaimed: true,
        });
        expect(bodies).toEqual([expect.objectContaining({
            requestedAction: { v: 1, kind: 'send_now' },
            deliveryMode: 'external_handoff',
        })]);
        expect(storage.getState().sessionPending[sessionId]?.messages[0]).toEqual(expect.objectContaining({
            requestedAction: { v: 1, kind: 'send_now' },
            pendingDeliveryStatus: 'external_handoff',
        }));
    });

    it('keeps a newly enqueued pending row in queued delivery state until the server accepts it', async () => {
        const sessionId = 's_test_delivery_state';
        storage.getState().applySessions([buildSession({ sessionId })]);
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 7 });

        let acceptRequest!: () => void;
        const requestGate = new Promise<void>((resolve) => {
            acceptRequest = resolve;
        });

        const promise = enqueuePendingMessageV2({
            sessionId,
            text: 'hello',
            encryption,
            request: async (_path, init) => {
                await requestGate;
                return acknowledgedEnqueueResponseForRequest(init);
            },
        });

        await vi.waitFor(() => expect(storage.getState().sessionPending[sessionId]?.messages[0]?.deliveryStatus).toBe('queued'));

        acceptRequest();
        await promise;

        expect(storage.getState().sessionPending[sessionId]?.messages[0]?.deliveryStatus).toBe('accepted');
    });

    it('notifies when the local pending row is projected before the server accepts it', async () => {
        const sessionId = 's_test_local_projection_callback';
        storage.getState().applySessions([buildSession({ sessionId })]);
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 7 });
        const projections: Array<{ localId: string; status: unknown }> = [];

        let acceptRequest!: () => void;
        const requestGate = new Promise<void>((resolve) => {
            acceptRequest = resolve;
        });

        const promise = enqueuePendingMessageV2({
            sessionId,
            text: 'hello',
            encryption,
            request: async (_path, init) => {
                await requestGate;
                return acknowledgedEnqueueResponseForRequest(init);
            },
            onLocalPendingProjectionCreated: ({ localId }) => {
                projections.push({
                    localId,
                    status: storage.getState().sessionPending[sessionId]?.messages[0]?.deliveryStatus,
                });
            },
        });

        await vi.waitFor(() => expect(projections).toEqual([{
            localId: expect.any(String),
            status: 'queued',
        }]));

        acceptRequest();
        await promise;

        expect(projections).toHaveLength(1);
        expect(storage.getState().sessionPending[sessionId]?.messages[0]?.deliveryStatus).toBe('accepted');
    });

    it('reconciles the exact-scope durable projection to a colliding server refresh row', async () => {
        const sessionId = 's_test_scoped_refresh_collision';
        const localId = 'same-refresh-local';
        storage.getState().applySessions([buildSession({
            sessionId,
            overrides: { encryptionMode: 'plain' },
        })]);
        (await persistLocalPending({
            sessionId,
            localId,
            text: 'durable projection',
            scope: testOutboxScope,
        }));
        const encryption = await createPendingQueueEncryption({ sessionId });

        await fetchAndApplyPendingMessagesV2({
            sessionId,
            encryption,
            outboxScope: testOutboxScope,
            isOutboxScopeCurrent: () => true,
            request: async () => new Response(JSON.stringify({
                pending: [{
                    localId,
                    content: {
                        t: 'plain',
                        v: { role: 'user', content: { type: 'text', text: 'durable projection' }, meta: {} },
                    },
                    requestedAction: { v: 1, kind: 'enqueue' },
                    status: 'queued',
                    position: 0,
                    createdAt: 222,
                    updatedAt: 222,
                }],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        });

        expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
            expect.objectContaining({
                localId,
                text: 'durable projection',
                source: 'server_pending',
            }),
        ]);
        expect((await loadPendingOutboxForSession(sessionId, testOutboxScope))).toEqual([]);
    });

    it('retains and replays a durable cancellation when the server snapshot is merely discarded', async () => {
        const sessionId = 's_test_scoped_discarded_collision';
        const localId = 'same-discarded-local';
        storage.getState().applySessions([buildSession({
            sessionId,
            overrides: { encryptionMode: 'plain' },
        })]);
        (await persistLocalPending({
            sessionId,
            localId,
            text: 'durable cancellation',
            scope: testOutboxScope,
            operation: 'cancel',
        }));
        const encryption = await createPendingQueueEncryption({ sessionId });

        await fetchAndApplyPendingMessagesV2({
            sessionId,
            encryption,
            outboxScope: testOutboxScope,
            isOutboxScopeCurrent: () => true,
            request: async () => new Response(JSON.stringify({
                pending: [{
                    localId,
                    content: {
                        t: 'plain',
                        v: { role: 'user', content: { type: 'text', text: 'server discarded row' }, meta: {} },
                    },
                    requestedAction: { v: 1, kind: 'enqueue' },
                    status: 'discarded',
                    position: 0,
                    createdAt: 222,
                    updatedAt: 223,
                    discardedAt: 223,
                    discardedReason: 'manual',
                }],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
        });

        expect(storage.getState().sessionPending[sessionId]).toEqual(expect.objectContaining({
            messages: [],
            discarded: [expect.objectContaining({ localId, source: 'server_pending', text: 'server discarded row' })],
        }));
        expect((await loadPendingOutboxForSession(sessionId, testOutboxScope))).toEqual([
            expect.objectContaining({ localId, operation: 'cancel' }),
        ]);
        expect((await replayPersistedPendingOutboxForSession(sessionId, testOutboxScope))).toEqual([localId]);
        expect((await loadPendingOutboxForSession(sessionId, testOutboxScope))).toEqual([
            expect.objectContaining({ localId, operation: 'cancel' }),
        ]);

        const requests: Array<{ path: string; method: string | undefined }> = [];
        await retryPendingOutboxOperationV2({
            sessionId,
            localId,
            outboxScope: testOutboxScope,
            request: async (path, init) => {
                requests.push({ path, method: init?.method });
                return new Response(null, { status: 204 });
            },
        });
        expect(requests).toEqual([{
            path: `/v2/sessions/${sessionId}/pending/${localId}`,
            method: 'DELETE',
        }]);
        expect((await loadPendingOutboxForSession(sessionId, testOutboxScope))).toEqual([]);
    });

    it('does not replace another scope projection when scoped enqueue is accepted', async () => {
        const sessionId = 'same-session-accept-projection';
        const localId = 'same-local-accept-projection';
        const scopeA = { serverId: 'server-a', accountId: 'account-a' } as const;
        const scopeB = { serverId: 'server-b', accountId: 'account-b' } as const;
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain' } })]);

        let postStarted!: () => void;
        const postStartedGate = new Promise<void>((resolve) => { postStarted = resolve; });
        let releasePost!: () => void;
        const postGate = new Promise<void>((resolve) => { releasePost = resolve; });
        const enqueueA = enqueuePendingMessageV2Impl({
            sessionId,
            localId,
            text: 'accept A',
            encryption: { getSessionEncryption: () => null } as unknown as Encryption,
            outboxScope: scopeA,
            requestedAction: { v: 1, kind: 'enqueue' },
            wireMode: 'pending_input_v1',
            request: async (_path, init) => {
                if (init?.method === 'POST') {
                    postStarted();
                    await postGate;
                }
                return acknowledgedEnqueueResponseForRequest(init);
            },
        });
        await postStartedGate;

        (await persistLocalPending({ sessionId, localId, text: 'keep B', scope: scopeB }));
        releasePost();
        await enqueueA;

        expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
            expect.objectContaining({ localId, text: 'keep B', pendingOutboxScope: scopeB }),
        ]);
        expect((await loadPendingOutboxForSession(sessionId, scopeB))).toEqual([
            expect.objectContaining({ localId, text: 'keep B', operation: 'enqueue' }),
        ]);
    });

    it('keeps queued pending messages in call order even when earlier encryption resolves later', async () => {
        const sessionId = 's_test_enqueue_order';
        storage.getState().applySessions([buildSession({ sessionId })]);

        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((resolve) => {
            releaseFirst = () => resolve();
        });

        const requestCiphertexts: string[] = [];
        const encryption = {
            getSessionEncryption: () =>
                ({
                    encryptRawRecord: async (rawRecord: any) => {
                        const text = rawRecord?.content?.text;
                        if (text === 'first') {
                            await firstGate;
                        }
                        return `cipher-${String(text)}`;
                    },
                }) as unknown as ReturnType<Encryption['getSessionEncryption']>,
        } as unknown as Encryption;

        const request = async (_path: string, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body ?? 'null')) as any;
            requestCiphertexts.push(String(body?.ciphertext ?? ''));
            return acknowledgedEnqueueResponseForRequest(init);
        };

        const promiseFirst = enqueuePendingMessageV2({
            sessionId,
            text: 'first',
            encryption,
            request,
        });
        const promiseSecond = enqueuePendingMessageV2({
            sessionId,
            text: 'second',
            encryption,
            request,
        });

        releaseFirst();

        await Promise.all([promiseFirst, promiseSecond]);

        const pending = storage.getState().sessionPending[sessionId]?.messages ?? [];
        expect(pending.map((m) => m.text)).toEqual(['first', 'second']);
        expect(requestCiphertexts).toEqual(['cipher-first', 'cipher-second']);
    });

    it('coalesces concurrent enqueues that share one explicit local ID', async () => {
        const sessionId = 's_test_concurrent_same_local_id';
        const localId = 'same-explicit-local';
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain' } })]);
        const bodies: unknown[] = [];
        let firstPostStarted!: () => void;
        const firstPostStartedGate = new Promise<void>((resolve) => { firstPostStarted = resolve; });
        let releaseFirstPost!: () => void;
        const firstPostGate = new Promise<void>((resolve) => { releaseFirstPost = resolve; });
        const request = async (_path: string, init?: RequestInit) => {
            bodies.push(JSON.parse(String(init?.body ?? 'null')));
            if (bodies.length === 1) {
                firstPostStarted();
                await firstPostGate;
            }
            return acknowledgedEnqueueResponseForRequest(init);
        };
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 23 });

        const first = enqueuePendingMessageV2({ sessionId, localId, text: 'first identity owner', encryption, request });
        const second = enqueuePendingMessageV2({ sessionId, localId, text: 'must rejoin first', encryption, request });
        await firstPostStartedGate;
        releaseFirstPost();
        await Promise.all([first, second]);

        expect(bodies).toHaveLength(1);
        expect(bodies[0]).toEqual(expect.objectContaining({
            localId,
            content: expect.objectContaining({
                t: 'plain',
                v: expect.objectContaining({ content: expect.objectContaining({ text: 'first identity owner' }) }),
            }),
        }));
        expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
            expect.objectContaining({ localId, text: 'first identity owner' }),
        ]);
    });

    it('invalidates an older in-flight snapshot before retiring confirmed outbox custody', async () => {
        const sessionId = 's_test_confirm_invalidates_snapshot';
        const localId = 'confirmed-after-snapshot-start';
        storage.getState().applySessions([buildSession({ sessionId })]);
        let decryptStarted!: () => void;
        const decryptStartedGate = new Promise<void>((resolve) => { decryptStarted = resolve; });
        let releaseDecrypt!: () => void;
        const decryptGate = new Promise<void>((resolve) => { releaseDecrypt = resolve; });
        const staleRefresh = fetchAndApplyPendingMessagesV2({
            sessionId,
            outboxScope: testOutboxScope,
            isOutboxScopeCurrent: () => true,
            encryption: {
                getSessionEncryption: () => ({
                    decryptRaw: async () => {
                        decryptStarted();
                        await decryptGate;
                        return { role: 'user', content: { type: 'text', text: 'stale server row' }, meta: {} };
                    },
                }),
            },
            request: async () => Response.json({
                pending: [{
                    localId: 'stale-server-local',
                    content: { t: 'encrypted', c: 'stale-ciphertext' },
                    messageRole: 'user',
                    requestedAction: { v: 1, kind: 'enqueue' },
                    status: 'queued',
                    position: 0,
                    createdAt: 10,
                    updatedAt: 10,
                    discardedAt: null,
                    discardedReason: null,
                }],
            }),
        });
        await decryptStartedGate;

        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 24 });
        await enqueuePendingMessageV2({
            sessionId,
            localId,
            text: 'confirmed local row',
            encryption,
            request: async () => acknowledgedEnqueueResponse({ pending: { localId } }),
        });
        releaseDecrypt();
        await staleRefresh;

        expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
            expect.objectContaining({ localId, source: 'local_outbound', deliveryStatus: 'accepted' }),
        ]);
    });

    it('clears optimistic thinking when encryption fails', async () => {
        const sessionId = 's_test_encrypt_fail';
        storage.getState().applySessions([buildSession({ sessionId })]);

        const encryption = {
            getSessionEncryption: () =>
                ({
                    encryptRawRecord: async () => {
                        throw new Error('encrypt-failed');
                    },
                }) as unknown as ReturnType<Encryption['getSessionEncryption']>,
        } as unknown as Encryption;

        expect(storage.getState().sessions[sessionId].optimisticThinkingAt ?? null).toBeNull();

        const promise = enqueuePendingMessageV2({
            sessionId,
            text: 'hello',
            encryption,
            request: async () => acknowledgedEnqueueResponse(),
        }).catch(() => null);

        expect(storage.getState().sessions[sessionId].optimisticThinkingAt ?? null).not.toBeNull();

        await promise;

        expect(storage.getState().sessions[sessionId].optimisticThinkingAt ?? null).toBeNull();
    });

    it('includes metaOverrides (e.g. meta.happier) for queued sends', async () => {
        const sessionId = 's_test_meta_overrides';
        storage.getState().applySessions([buildSession({ sessionId })]);

        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 7 });

        await enqueuePendingMessageV2({
            sessionId,
            text: 'hello',
            encryption,
            metaOverrides: {
                happier: {
                    kind: 'review_comments.v1',
                    payload: { sessionId, comments: [] },
                },
            },
            request: async (_path, init) => acknowledgedEnqueueResponseForRequest(init),
        });

        const pending = storage.getState().sessionPending[sessionId]?.messages ?? [];
        expect(pending.length).toBe(1);
        const metadata = pending[0]?.rawRecord?.meta as Record<string, unknown> | undefined;
        expect((metadata as any)?.happier?.kind).toBe('review_comments.v1');
    });

    it('removes queued pending message and clears optimistic thinking when enqueue request fails', async () => {
        const sessionId = 's_test_request_fail';
        storage.getState().applySessions([buildSession({ sessionId })]);
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 8 });

        await expect(
            enqueuePendingMessageV2({
                sessionId,
                text: 'hello',
                encryption,
                request: async () => new Response(null, { status: 500 }),
            }),
        ).rejects.toThrow('Failed to enqueue pending message (500)');

        const pendingState = storage.getState().sessionPending[sessionId];
        expect(pendingState?.messages ?? []).toEqual([]);
        expect(storage.getState().sessions[sessionId].optimisticThinkingAt ?? null).toBeNull();
    });

    it('retains a pre-existing ambiguous outbox row when its rejoined enqueue fails definitively', async () => {
        const sessionId = 's_test_rejoined_outbox_definitive_failure';
        const localId = 'rejoined-outbox-definitive-failure';
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain' } })]);
        (await persistLocalPending({
            sessionId,
            localId,
            text: 'existing ambiguous custody',
            scope: testOutboxScope,
        }));
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 25 });

        await expect(enqueuePendingMessageV2({
            sessionId,
            localId,
            text: 'must use retained envelope',
            encryption,
            request: async () => new Response(null, { status: 500 }),
        })).rejects.toThrow('Failed to enqueue pending message (500)');

        expect((await loadPendingOutboxForSession(sessionId, testOutboxScope))).toEqual([
            expect.objectContaining({ localId, text: 'existing ambiguous custody', operation: 'enqueue' }),
        ]);
        expect(storage.getState().sessionPending[sessionId]?.messages).toEqual([
            expect.objectContaining({
                localId,
                source: 'local_outbound',
                sendState: 'unconfirmed',
                text: 'existing ambiguous custody',
            }),
        ]);
    });

    it('replays a valid frozen envelope when direct rejoin finds invalid auxiliary rawRecord', async () => {
        const sessionId = 's_test_direct_rejoin_invalid_auxiliary_projection';
        const localId = 'direct-rejoin-invalid-auxiliary-projection';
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
                body: plainPendingBody(localId, 'valid frozen envelope'),
            },
        }, testOutboxScope));
        (await replayPersistedPendingOutboxForSession(sessionId, testOutboxScope));
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 26 });
        const frozenBody = (await loadPendingOutboxForSession(sessionId, testOutboxScope))[0]!.request.body;
        const sentBodies: string[] = [];

        await expect(enqueuePendingMessageV2({
            sessionId,
            localId,
            text: 'must retain frozen custody',
            encryption,
            request: async (_path, init) => {
                sentBodies.push(String(init?.body ?? ''));
                return acknowledgedEnqueueResponseForRequest(init);
            },
        })).resolves.toEqual({ localId, accepted: true });

        expect(sentBodies).toEqual([frozenBody]);
        expect((await loadPendingOutboxForSession(sessionId, testOutboxScope))).toEqual([]);
        expect(storage.getState().sessionPending[sessionId]?.messages ?? []).toEqual([]);
    });

    it.each([401, 403] as const)('surfaces enqueue auth status %s as not_authenticated', async (status) => {
        const sessionId = `s_test_request_auth_${status}`;
        storage.getState().applySessions([buildSession({ sessionId })]);
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 8 });

        await expect(
            enqueuePendingMessageV2({
                sessionId,
                text: 'hello',
                encryption,
                request: async () => new Response(null, { status }),
            }),
        ).rejects.toMatchObject({
            name: 'HappyError',
            canTryAgain: false,
            kind: 'auth',
            code: 'not_authenticated',
            status,
        });

        const pendingState = storage.getState().sessionPending[sessionId];
        expect(pendingState?.messages ?? []).toEqual([]);
        expect(storage.getState().sessions[sessionId].optimisticThinkingAt ?? null).toBeNull();
    });

    it('sends plaintext pending payloads when session encryptionMode is plain', async () => {
        const sessionId = 's_test_plain_send';
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain' } })]);
        const encryption = await createPendingQueueEncryption({ sessionId, seedByte: 8 });

        const bodies: unknown[] = [];
        await enqueuePendingMessageV2({
            sessionId,
            text: 'hello',
            encryption,
            request: async (_path, init) => {
                bodies.push(JSON.parse(String(init?.body ?? 'null')));
                return acknowledgedEnqueueResponseForRequest(init);
            },
        });

        expect(bodies).toHaveLength(1);
        expect(bodies[0]).toEqual(
            expect.objectContaining({
                localId: expect.any(String),
                content: expect.objectContaining({ t: 'plain', v: expect.any(Object) }),
                messageRole: 'user',
            }),
        );
        expect(bodies[0]).not.toEqual(expect.objectContaining({ ciphertext: expect.anything() }));
    });

    it('does not require a session encryption key when session encryptionMode is plain', async () => {
        const sessionId = 's_test_plain_send_no_key';
        storage.getState().applySessions([buildSession({ sessionId, overrides: { encryptionMode: 'plain' } })]);

        const bodies: unknown[] = [];
        const encryptionWithoutSessionKey = {
            getSessionEncryption: () => null,
        } as unknown as Encryption;
        await enqueuePendingMessageV2({
            sessionId,
            text: 'hello',
            encryption: encryptionWithoutSessionKey,
            request: async (_path, init) => {
                bodies.push(JSON.parse(String(init?.body ?? 'null')));
                return acknowledgedEnqueueResponseForRequest(init);
            },
        });

        expect(bodies).toHaveLength(1);
        expect(bodies[0]).toEqual(
            expect.objectContaining({
                localId: expect.any(String),
                content: expect.objectContaining({ t: 'plain', v: expect.any(Object) }),
                messageRole: 'user',
            }),
        );
        expect(bodies[0]).not.toEqual(expect.objectContaining({ ciphertext: expect.anything() }));
    });
});
