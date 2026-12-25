import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@piggercode/protocol';
import { Modal } from '@/modal';
import { storage } from '@/sync/domains/state/storage';

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true }).module;
});

// Delete loads a session this device lacks through the sync engine, a fetch of /v2/sessions/:id: the network boundary.
const syncBoundary = vi.hoisted(() => ({
    ensureSessionVisibleForMessageRoute: vi.fn(async (_sessionId: string, _options?: unknown): Promise<unknown> => ({ kind: 'missing' })),
}));
vi.mock('@/sync/runtime/getSyncSingleton', () => ({ getSyncSingleton: () => syncBoundary }));

import { HappyError } from '@/utils/errors/errors';
import { t } from '@/text';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';

import { createSessionActionTarget } from './sessionActionContext';
import {
    SESSION_ACTION_ARCHIVE_ID,
    SESSION_ACTION_CLEAR_ATTENTION_STANDING_ID,
    SESSION_ACTION_DELETE_ID,
    SESSION_ACTION_EDIT_TAGS_ID,
    SESSION_ACTION_MARK_READ_ID,
    SESSION_ACTION_MOVE_TO_FOLDER_ID,
    SESSION_ACTION_PIN_ID,
    SESSION_ACTION_RENAME_ID,
    SESSION_ACTION_SET_ATTENTION_STANDING_ID,
    SESSION_ACTION_STOP_ID,
    SESSION_ACTION_UNARCHIVE_ID,
} from './sessionActionIds';
import { confirmSessionDelete, executeSessionAction } from './sessionActionExecution';
import { executeSessionBulkAction, SESSION_BULK_ACTION_IDS } from './sessionBulkActionExecution';
import { isSessionArchivePending, stopSessionAndMaybeArchive } from '../sessionStopArchiveFlow';
import { createDeferred } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { Session } from '@/sync/domains/state/storageTypes';

function createSession(overrides: Partial<SessionListRenderableSession> = {}): SessionListRenderableSession {
    return {
        id: 'session_1',
        active: false,
        archivedAt: null,
        owner: 'user_1',
        accessLevel: undefined,
        seq: 4,
        lastViewedSessionSeq: 3,
        latestTurnStatus: 'completed',
        createdAt: 1,
        updatedAt: 1,
        activeAt: 1,
        metadataVersion: 1,
        agentStateVersion: 1,
        metadata: null,
        thinking: false,
        thinkingAt: 0,
        presence: 1,
        ...overrides,
    };
}

function createTarget(overrides: Partial<SessionListRenderableSession> = {}) {
    const session = createSession(overrides);
    return createSessionActionTarget({
        session,
        serverId: 'server_1',
        currentUserId: 'user_1',
        isConnected: true,
        isPinned: true,
    });
}

describe('executeSessionAction', () => {
    beforeEach(() => {
        vi.mocked(Modal.confirm).mockClear();
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        storage.getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: {} }) });
    });

    it.each([
        [SESSION_ACTION_ARCHIVE_ID, 'session.archive', 'archiveSession'],
        [SESSION_ACTION_UNARCHIVE_ID, 'session.unarchive', 'unarchiveSession'],
    ] as const)('honors cancellation when confirmation is enabled for %s', async (actionId, protocolId, operation) => {
        storage.getState().applySettingsLocal({ actionsSettingsV1: ActionsSettingsV1Schema.parse({
            v: 1, actions: { [protocolId]: { approvalRequiredSurfaces: ['ui_button'] } },
        }) });
        vi.mocked(Modal.confirm).mockResolvedValue(false);
        const mutate = vi.fn(async () => ({ success: true }));
        await executeSessionAction({
            actionId,
            target: createTarget({ archivedAt: actionId === SESSION_ACTION_UNARCHIVE_ID ? 1 : null }),
            context: { operations: { [operation]: mutate } },
        });
        expect(Modal.confirm).toHaveBeenCalled();
        expect(vi.mocked(Modal.confirm).mock.calls[0]?.[2]?.destructive).toBe(false);
        expect(mutate).not.toHaveBeenCalled();
    });

    it.each([SESSION_ACTION_ARCHIVE_ID, SESSION_ACTION_UNARCHIVE_ID] as const)('runs %s immediately when confirmation is off', async (actionId) => {
        const mutate = vi.fn(async () => ({ success: true }));
        await executeSessionAction({
            actionId,
            target: createTarget({ archivedAt: actionId === SESSION_ACTION_UNARCHIVE_ID ? 1 : null }),
            context: { operations: { archiveSession: mutate, unarchiveSession: mutate } },
        });
        expect(Modal.confirm).not.toHaveBeenCalled();
        expect(mutate).toHaveBeenCalledWith('session_1', { serverId: 'server_1' });
    });

    it('retains stop confirmation when archive discovers an active session after the click', async () => {
        vi.mocked(Modal.confirm).mockResolvedValue(false);
        const stopSession = vi.fn(async () => ({ success: true }));
        const archiveSession = vi.fn(async (): Promise<{ success: boolean; code?: string }> => ({ success: true }))
            .mockResolvedValueOnce({ success: false, code: 'session_active' });
        await executeSessionAction({
            actionId: SESSION_ACTION_ARCHIVE_ID,
            target: createTarget(),
            context: { operations: {
                archiveSession,
                stopSession,
            } },
        });
        expect(Modal.confirm).toHaveBeenCalled();
        expect(stopSession).not.toHaveBeenCalled();
    });

    it('does not stop or archive an active session when the stop confirmation is cancelled', async () => {
        vi.mocked(Modal.confirm).mockResolvedValue(false);
        const stopSession = vi.fn(async () => ({ success: true }));
        const archiveSession = vi.fn(async () => ({ success: true }));
        const result = await executeSessionAction({
            actionId: SESSION_ACTION_ARCHIVE_ID,
            target: createTarget({ active: true }),
            context: { operations: { stopSession, archiveSession } },
        });
        expect(result).toBe(false);
        expect(stopSession).not.toHaveBeenCalled();
        expect(archiveSession).not.toHaveBeenCalled();
    });
    it('archives an active session through the stop/archive flow', async () => {
        const stopArchiveFlow = vi.fn(async () => undefined);
        const archiveSession = vi.fn(async () => ({ success: true as const }));

        await executeSessionAction({
            actionId: SESSION_ACTION_ARCHIVE_ID,
            target: createTarget({ active: true }),
            context: {
                hideInactiveSessions: true,
                operations: {
                    stopArchiveFlow,
                    stopSession: vi.fn(async () => ({ success: true as const })),
                    archiveSession,
                },
            },
        });

        expect(stopArchiveFlow).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'session_1',
            archiveAfterStop: 'always',
            hideInactiveSessions: true,
            isPinned: true,
        }));
        expect(archiveSession).not.toHaveBeenCalled();
    });

    it('stops a recoverable preserved host before archiving an inactive session', async () => {
        const stopArchiveFlow = vi.fn(async () => undefined);
        const archiveSession = vi.fn(async () => ({ success: true as const }));

        await executeSessionAction({
            actionId: SESSION_ACTION_ARCHIVE_ID,
            target: createTarget({
                active: false,
                metadata: {
                    path: '',
                    terminalControlServiceabilityV1: {
                        v: 1,
                        attachmentId: 'attachment-preserved',
                        state: 'recoverable_unservable',
                        observedAt: 123,
                        reason: 'control_descriptor_missing',
                    },
                },
            }),
            context: {
                operations: {
                    stopArchiveFlow,
                    stopSession: vi.fn(async () => ({ success: true as const })),
                    archiveSession,
                },
            },
        });

        expect(stopArchiveFlow).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'session_1',
            archiveAfterStop: 'always',
        }));
        expect(archiveSession).not.toHaveBeenCalled();
    });

    it('falls back to the active-session stop/archive flow when direct archive returns a session-active conflict', async () => {
        const stopArchiveFlow = vi.fn(async () => undefined);
        const archiveSession = vi.fn(async () => ({
            success: false as const,
            code: 'session_active',
            message: 'Cannot archive an active session',
        }));

        await executeSessionAction({
            actionId: SESSION_ACTION_ARCHIVE_ID,
            target: createTarget({ active: false }),
            context: {
                operations: {
                    stopArchiveFlow,
                    stopSession: vi.fn(async () => ({ success: true as const })),
                    archiveSession,
                },
            },
        });

        expect(archiveSession).toHaveBeenCalledWith('session_1', { serverId: 'server_1' });
        expect(stopArchiveFlow).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'session_1',
            archiveAfterStop: 'always',
        }));
    });

    it('marks read and renames through the injected operation seam', async () => {
        const setManualReadState = vi.fn(async () => ({ success: true as const }));
        const renameSession = vi.fn(async () => ({ success: true as const }));

        await executeSessionAction({
            actionId: SESSION_ACTION_MARK_READ_ID,
            target: createTarget(),
            context: {
                operations: {
                    setManualReadState,
                    renameSession,
                },
            },
        });
        await executeSessionAction({
            actionId: SESSION_ACTION_RENAME_ID,
            target: createTarget(),
            input: { title: 'New title' },
            context: {
                operations: {
                    setManualReadState,
                    renameSession,
                },
            },
        });

        expect(setManualReadState).toHaveBeenCalledWith('session_1', 'read', { serverId: 'server_1' });
        expect(renameSession).toHaveBeenCalledWith('session_1', 'New title', { serverId: 'server_1' });
    });

    it('writes an explicit attention standing through the injected operation seam', async () => {
        const setAttentionStanding = vi.fn(async () => undefined);

        await executeSessionAction({
            actionId: SESSION_ACTION_SET_ATTENTION_STANDING_ID,
            target: createTarget(),
            context: { operations: { setAttentionStanding } },
        });
        await executeSessionAction({
            actionId: SESSION_ACTION_CLEAR_ATTENTION_STANDING_ID,
            target: createTarget(),
            context: { operations: { setAttentionStanding } },
        });

        expect(setAttentionStanding).toHaveBeenNthCalledWith(1, 'session_1', true, { serverId: 'server_1' });
        expect(setAttentionStanding).toHaveBeenNthCalledWith(2, 'session_1', false, { serverId: 'server_1' });
    });

    it('throws HappyError when a single-target operation reports failure', async () => {
        await expect(executeSessionAction({
            actionId: SESSION_ACTION_STOP_ID,
            target: createTarget({ active: true }),
            context: {
                operations: {
                    stopArchiveFlow: vi.fn(async () => {
                        throw new HappyError('stop failed', false);
                    }),
                    stopSession: vi.fn(async () => ({ success: false as const, message: 'stop failed' })),
                    archiveSession: vi.fn(async () => ({ success: true as const })),
                },
            },
        })).rejects.toMatchObject({ message: 'stop failed' });
    });

    it('preserves unavailable-control recovery through the single-target action surface', async () => {
        await expect(executeSessionAction({
            actionId: SESSION_ACTION_STOP_ID,
            target: createTarget({ active: true }),
            context: {
                operations: {
                    stopSession: vi.fn(async () => ({
                        success: false as const,
                        message: 'RPC method not available',
                        code: 'session_stop_control_unavailable',
                        recovery: 'retry_when_runtime_available' as const,
                    })),
                    archiveSession: vi.fn(async () => ({ success: true as const })),
                },
            },
        })).rejects.toMatchObject({
            message: t('sessionInfo.stopSessionControlUnavailable'),
        });
    });

    it('says a failure the relay or the app words in English in the language of the app', async () => {
        const failed = t('sessionInfo.failedToUnarchiveSession');
        for (const [message, shown] of [
            ['{"error":"Session not found"}', `${failed}\n\n${t('errors.sessionNotFound')}`],
            ['Unknown error', failed],
        ] as const) {
            await expect(executeSessionAction({
                actionId: SESSION_ACTION_UNARCHIVE_ID,
                target: createTarget({ archivedAt: 123 }),
                context: { operations: { unarchiveSession: vi.fn(async () => ({ success: false as const, message })) } },
            }), message).rejects.toMatchObject({ message: shown });
        }
    });

    it('uses the unarchive failure message for unarchive failures', async () => {
        await expect(executeSessionAction({
            actionId: SESSION_ACTION_UNARCHIVE_ID,
            target: createTarget({ archivedAt: 123 }),
            context: {
                operations: {
                    unarchiveSession: vi.fn(async () => ({ success: false as const })),
                },
            },
        })).rejects.toMatchObject({ message: t('sessionInfo.failedToUnarchiveSession') });
    });

    it('executes pin through the injected local action seam', async () => {
        const setPinned = vi.fn(async () => ({ success: true as const }));

        await executeSessionAction({
            actionId: SESSION_ACTION_PIN_ID,
            target: createTarget(),
            context: {
                operations: {
                    setPinned,
                },
            },
        });

        expect(setPinned).toHaveBeenCalledWith('session_1', true, { serverId: 'server_1' });
    });

    it('executes tags and move-to-folder through injected local action seams', async () => {
        const setTags = vi.fn(async () => ({ success: true as const }));
        const moveToFolder = vi.fn(async () => ({ success: true as const }));
        const target = createTarget();

        await executeSessionAction({
            actionId: SESSION_ACTION_EDIT_TAGS_ID,
            target,
            input: { tags: ['urgent'] },
            context: {
                operations: {
                    setTags,
                    moveToFolder,
                },
            },
        });
        await executeSessionAction({
            actionId: SESSION_ACTION_MOVE_TO_FOLDER_ID,
            target,
            input: { folderId: 'folder_1' },
            context: {
                operations: {
                    setTags,
                    moveToFolder,
                },
            },
        });

        expect(setTags).toHaveBeenCalledWith('session_1', ['urgent'], { serverId: 'server_1' });
        expect(moveToFolder).toHaveBeenCalledWith(target, { folderId: 'folder_1' });
    });

    it('does not silently ignore local action ids without an injected operation', async () => {
        await expect(executeSessionAction({
            actionId: SESSION_ACTION_PIN_ID,
            target: createTarget(),
        })).rejects.toBeInstanceOf(HappyError);
    });

    describe('archive pending state', () => {
        const sessionId = 'session_archive_pending';
        const readArchiving = () => isSessionArchivePending(sessionId, 'server_1');

        beforeEach(() => {
            storage.setState({ sessionArchiveOperations: {} });
            storage.getState().mergeSessionListRenderables([createSession({ id: sessionId })]);
        });

        it('does not duplicate a bulk archive that starts while stop confirmation is open', async () => {
            const confirmation = createDeferred<boolean>();
            const stopped = createDeferred<{ success: boolean }>();
            vi.mocked(Modal.confirm).mockReturnValueOnce(confirmation.promise);
            const stopSession = vi.fn(() => stopped.promise);
            const archiveSession = vi.fn(async () => ({ success: true }));
            const single = executeSessionAction({
                actionId: SESSION_ACTION_ARCHIVE_ID,
                target: createTarget({ id: sessionId, active: true }),
                context: { operations: { stopSession, archiveSession } },
            });
            const bulk = executeSessionBulkAction({
                action: { id: SESSION_BULK_ACTION_IDS.archive },
                targets: [{
                    key: `server_1:${sessionId}`, sessionId, serverId: 'server_1', active: true,
                    archived: false, hasAdminAccess: true, canStop: true, canArchive: true,
                    pinned: false, tags: [],
                }],
                context: { stopSession, archiveSession, stopSessionAndMaybeArchive: (params) => stopSessionAndMaybeArchive({ ...params, serverId: params.target.serverId }) },
            });
            await vi.waitFor(() => expect(stopSession).toHaveBeenCalledTimes(1));
            confirmation.resolve(true);
            try {
                await Promise.resolve();
                await Promise.resolve();
                expect(stopSession).toHaveBeenCalledTimes(1);
                expect(readArchiving()).toBe(true);
            } finally {
                stopped.resolve({ success: true });
                await Promise.all([single, bulk]);
            }
            expect(archiveSession).toHaveBeenCalledTimes(1);
            expect(readArchiving()).toBe(false);
        });

        it('marks an inactive session archiving while the archive request is in flight and clears it on success', async () => {
            const observed: boolean[] = [];
            const archiveSession = vi.fn(async () => {
                observed.push(readArchiving());
                return { success: true };
            });

            await executeSessionAction({
                actionId: SESSION_ACTION_ARCHIVE_ID,
                target: createTarget({ id: sessionId }),
                context: { operations: { archiveSession } },
            });

            expect(observed).toEqual([true]);
            expect(readArchiving()).toBe(false);
        });

        it('allows the same session id on two servers to archive independently', async () => {
            const request = createDeferred<{ success: boolean }>();
            const archiveSession = vi.fn(() => request.promise);
            const run = (serverId: string) => executeSessionAction({
                actionId: SESSION_ACTION_ARCHIVE_ID,
                target: { ...createTarget({ id: sessionId }), serverId },
                context: { operations: { archiveSession } },
            });
            const first = run('server_1');
            await vi.waitFor(() => expect(archiveSession).toHaveBeenCalledTimes(1));
            const second = run('server_2');
            try {
                await vi.waitFor(() => expect(archiveSession).toHaveBeenCalledTimes(2));
            } finally {
                request.resolve({ success: true });
                await Promise.all([first, second]);
            }
        });

        it('prevents duplicate archives even when the remote session has no active-store renderable', async () => {
            const remoteId = 'uncached_remote_session';
            const request = createDeferred<{ success: boolean }>();
            const archiveSession = vi.fn(() => request.promise);
            const run = () => executeSessionAction({
                actionId: SESSION_ACTION_ARCHIVE_ID,
                target: { ...createTarget({ id: remoteId }), serverId: 'server_2' },
                context: { operations: { archiveSession } },
            });
            const first = run();
            await vi.waitFor(() => expect(archiveSession).toHaveBeenCalledTimes(1));
            const second = run();
            try {
                await Promise.resolve();
                await Promise.resolve();
                expect(archiveSession).toHaveBeenCalledTimes(1);
            } finally {
                request.resolve({ success: true });
                await Promise.all([first, second]);
            }
        });

        it('retains admission when the active-server renderables are replaced during a request', async () => {
            const request = createDeferred<{ success: boolean }>();
            const archiveSession = vi.fn(() => request.promise);
            const run = () => executeSessionAction({
                actionId: SESSION_ACTION_ARCHIVE_ID,
                target: createTarget({ id: sessionId }),
                context: { operations: { archiveSession } },
            });
            const first = run();
            await vi.waitFor(() => expect(archiveSession).toHaveBeenCalledTimes(1));
            storage.setState({ sessionListRenderables: { [sessionId]: createSession({ id: sessionId }) } });
            const second = run();
            try {
                await Promise.resolve();
                await Promise.resolve();
                expect(archiveSession).toHaveBeenCalledTimes(1);
            } finally {
                request.resolve({ success: true });
                await Promise.all([first, second]);
            }
        });

        it('does not start a second archive while one is already in flight for the session', async () => {
            let release: () => void = () => {};
            const gate = new Promise<{ success: boolean }>((resolve) => {
                release = () => resolve({ success: true });
            });
            const archiveSession = vi.fn(() => gate);
            const run = () => executeSessionAction({
                actionId: SESSION_ACTION_ARCHIVE_ID,
                target: createTarget({ id: sessionId }),
                context: { operations: { archiveSession } },
            });

            const first = run();
            await vi.waitFor(() => expect(archiveSession).toHaveBeenCalledTimes(1));
            const second = run();
            release();

            await expect(second).resolves.toBe(false);
            await first;
            expect(archiveSession).toHaveBeenCalledTimes(1);
            expect(readArchiving()).toBe(false);
        });

        it('reverts the archiving state when the archive fails', async () => {
            const observed: boolean[] = [];
            const archiveSession = vi.fn(async () => {
                observed.push(readArchiving());
                return { success: false, message: 'archive boom' };
            });

            await expect(executeSessionAction({
                actionId: SESSION_ACTION_ARCHIVE_ID,
                target: createTarget({ id: sessionId }),
                context: { operations: { archiveSession } },
            })).rejects.toMatchObject({ message: `${t('sessionInfo.failedToArchiveSession')}\n\narchive boom` });

            expect(observed).toEqual([true]);
            expect(readArchiving()).toBe(false);
        });

        it('keeps a running session archiving from stop through archive and reverts when stop fails', async () => {
            const observedDuringStop: boolean[] = [];
            const stopSession = vi.fn(async () => {
                observedDuringStop.push(readArchiving());
                return { success: false, message: 'stop boom', code: 'session_stop_failed' };
            });
            const archiveSession = vi.fn(async () => ({ success: true }));

            await expect(executeSessionAction({
                actionId: SESSION_ACTION_ARCHIVE_ID,
                target: createTarget({ id: sessionId, active: true }),
                context: { operations: { stopSession, archiveSession } },
            })).rejects.toMatchObject({ message: `${t('sessionInfo.failedToStopSession')}\n\nstop boom` });

            expect(observedDuringStop).toEqual([true]);
            expect(archiveSession).not.toHaveBeenCalled();
            expect(readArchiving()).toBe(false);
        });
    });
});

describe('deleting a session', () => {
    beforeEach(() => {
        vi.mocked(Modal.confirm).mockClear();
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        syncBoundary.ensureSessionVisibleForMessageRoute.mockReset();
        syncBoundary.ensureSessionVisibleForMessageRoute.mockImplementation(async () => ({ kind: 'missing' }));
        storage.setState({ sessions: {} });
    });

    /** What a list row knows of a linked (direct) session: that it is one, not where its copy lives. */
    const linkedRowMetadata = { path: '/w', directSessionV1: { v: 1 as const, providerId: 'codex' } };
    /** The link the loaded session carries, which the trash needs to move the copy on its machine. */
    const loadedLink = {
        v: 1, providerId: 'codex', machineId: 'machine-1', remoteSessionId: 'thread-1', source: { kind: 'codexHome', home: 'user' },
    };

    function inactiveTarget() {
        return createSessionActionTarget({ session: createSession(), serverId: 'server_1', currentUserId: 'user_1', isConnected: false });
    }

    it('deletes a session that does not run without stopping it', async () => {
        const stopSession = vi.fn(async () => ({ success: true }));
        const deleteSession = vi.fn(async () => ({ success: true }));
        await executeSessionAction({ actionId: SESSION_ACTION_DELETE_ID, target: inactiveTarget(), context: { operations: { stopSession, deleteSession } } });
        expect(stopSession).not.toHaveBeenCalled();
        expect(deleteSession).toHaveBeenCalledWith('session_1', { serverId: 'server_1' });
        expect(Modal.confirm).not.toHaveBeenCalled();
    });

    it('stops a running session, then deletes it', async () => {
        const calls: string[] = [];
        const stopSession = vi.fn(async () => { calls.push('stop'); return { success: true }; });
        const deleteSession = vi.fn(async () => { calls.push('delete'); return { success: true }; });
        await executeSessionAction({ actionId: SESSION_ACTION_DELETE_ID, target: createTarget({ active: true }), context: { operations: { stopSession, deleteSession } } });
        expect(calls).toEqual(['stop', 'delete']);
        expect(stopSession).toHaveBeenCalledWith('session_1', { serverId: 'server_1' });
    });

    it('deletes once a stop is accepted, or when nothing is left to stop', async () => {
        for (const stopResult of [
            { success: false, code: 'session_stop_requested', recovery: 'wait_for_inactive' as const },
            { success: false, code: 'session_stop_not_found' },
        ]) {
            const deleteSession = vi.fn(async () => ({ success: true }));
            await executeSessionAction({
                actionId: SESSION_ACTION_DELETE_ID,
                target: createTarget({ active: true }),
                context: { operations: { stopSession: vi.fn(async () => stopResult), deleteSession, isSessionActive: () => false } },
            });
            expect(deleteSession).toHaveBeenCalledTimes(1);
        }
        expect(Modal.confirm).not.toHaveBeenCalled();
    });

    it('asks before deleting a session that was asked to stop but still runs', async () => {
        const deleteSession = vi.fn(async () => ({ success: true }));
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);
        const kept = await executeSessionAction({
            actionId: SESSION_ACTION_DELETE_ID,
            target: createTarget({ active: true }),
            context: { operations: {
                stopSession: vi.fn(async () => ({ success: false, code: 'session_stop_requested', recovery: 'wait_for_inactive' as const })),
                deleteSession,
                // Not in this device's list (another server is open): counted as running.
                isSessionActive: () => null,
            } },
        });
        expect(kept).toBe(false);
        expect(deleteSession).not.toHaveBeenCalled();
    }, 30_000);

    it('asks before deleting a session that could not be stopped', async () => {
        const stopSession = vi.fn(async () => ({ success: false, message: 'machine offline' }));
        const deleteSession = vi.fn(async () => ({ success: true }));
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);
        const kept = await executeSessionAction({ actionId: SESSION_ACTION_DELETE_ID, target: createTarget({ active: true }), context: { operations: { stopSession, deleteSession } } });
        expect(kept).toBe(false);
        expect(deleteSession).not.toHaveBeenCalled();
        expect(vi.mocked(Modal.confirm).mock.calls[0]?.[1]).toBe(t('sessionInfo.deleteSessionStopFailed', { reason: 'machine offline' }));

        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        await executeSessionAction({ actionId: SESSION_ACTION_DELETE_ID, target: createTarget({ active: true }), context: { operations: { stopSession, deleteSession } } });
        expect(deleteSession).toHaveBeenCalledTimes(1);
    });

    it('loads a session this device has not loaded before it stops and deletes it', async () => {
        const calls: string[] = [];
        syncBoundary.ensureSessionVisibleForMessageRoute.mockImplementation(async (sessionId: string) => {
            calls.push(`load:${sessionId}`);
            return { kind: 'available', sessionId };
        });
        const stopSession = vi.fn(async () => { calls.push('stop'); return { success: true }; });
        const deleteSession = vi.fn(async () => { calls.push('delete'); return { success: true }; });

        await executeSessionAction({ actionId: SESSION_ACTION_DELETE_ID, target: createTarget({ active: true }), context: { operations: { stopSession, deleteSession } } });

        expect(calls).toEqual(['load:session_1', 'stop', 'delete']);
        expect(syncBoundary.ensureSessionVisibleForMessageRoute).toHaveBeenCalledWith('session_1', { serverId: 'server_1' });
    });

    it('refuses a linked session whose link cannot be read, saying why, without stopping or deleting it', async () => {
        const stopSession = vi.fn(async () => ({ success: true }));
        const deleteSession = vi.fn(async () => ({ success: true }));

        const error = await executeSessionAction({
            actionId: SESSION_ACTION_DELETE_ID,
            target: createTarget({ active: true, metadata: linkedRowMetadata }),
            context: { operations: { stopSession, deleteSession } },
        }).then(() => null, (failure: unknown) => failure);

        expect(error).toBeInstanceOf(HappyError);
        expect((error as Error).message).toBe(t('sessionInfo.deleteLinkedSessionNotLoaded'));
        expect(stopSession).not.toHaveBeenCalled();
        expect(deleteSession).not.toHaveBeenCalled();
    });

    it('deletes a linked session once its link reads from the loaded session', async () => {
        syncBoundary.ensureSessionVisibleForMessageRoute.mockImplementation(async (sessionId: string) => {
            const loaded = createSessionFixture({
                id: sessionId,
                metadata: { ...createSessionFixture().metadata, directSessionV1: loadedLink } as Session['metadata'],
            });
            storage.setState((state) => ({ sessions: { ...state.sessions, [sessionId]: loaded } }));
            return { kind: 'available', sessionId };
        });
        const deleteSession = vi.fn(async () => ({ success: true }));
        const linked = createSessionActionTarget({
            session: createSession({ metadata: linkedRowMetadata }), serverId: 'server_1', currentUserId: 'user_1', isConnected: false,
        });

        await executeSessionAction({ actionId: SESSION_ACTION_DELETE_ID, target: linked, context: { operations: { deleteSession } } });

        expect(deleteSession).toHaveBeenCalledWith('session_1', { serverId: 'server_1' });
    });

    it('says in its confirmation when the session is stopped first', async () => {
        await confirmSessionDelete(inactiveTarget());
        await confirmSessionDelete(createTarget({ active: true }));
        await confirmSessionDelete();
        expect(vi.mocked(Modal.confirm).mock.calls.map((call) => call[1])).toEqual([
            t('sessionInfo.deleteSessionWarning'),
            t('sessionInfo.deleteRunningSessionWarning'),
            t('sessionInfo.deleteSessionWarning'),
        ]);
    });
});
