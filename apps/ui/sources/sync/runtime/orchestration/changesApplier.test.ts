import { describe, expect, it, vi } from 'vitest';
import { applyPlannedChangeActions } from './changesApplier';
import type { PlannedChangeActions } from './changesPlanner';
import type { ApiChangeEntry } from '@/sync/api/types/apiTypes';

function buildPlanned(partial: {
    changes?: ApiChangeEntry[];
    sessionIdsToCatchUp?: string[];
    sessionTranscriptRepairs?: PlannedChangeActions['sessionTranscriptRepairs'];
    unsupportedChanges?: PlannedChangeActions['unsupportedChanges'];
    invalidate?: Partial<PlannedChangeActions['invalidate']>;
    sessionDraftAddresses?: PlannedChangeActions['sessionDraftAddresses'];
}): PlannedChangeActions {
    return {
        changes: partial.changes ?? [],
        sessionIdsToCatchUp: partial.sessionIdsToCatchUp ?? [],
        sessionTranscriptRepairs: partial.sessionTranscriptRepairs ?? [],
        unsupportedChanges: partial.unsupportedChanges ?? [],
        invalidate: {
            sessions: false,
            machines: false,
            artifacts: false,
            settings: false,
            profile: false,
            friends: false,
            feed: false,
            automations: false,
            pets: false,
            ...(partial.invalidate ?? {}),
        },
        sessionDraftAddresses: partial.sessionDraftAddresses ?? [],
        sessionFolderAssignments: { mode: 'none' },
        sessionOrganization: { mode: 'none' },
    };
}

function buildChange(params: {
    cursor: number;
    kind: ApiChangeEntry['kind'];
    entityId?: string;
    hint?: ApiChangeEntry['hint'];
}): ApiChangeEntry {
    return {
        cursor: params.cursor,
        kind: params.kind,
        entityId: params.entityId ?? 'self',
        changedAt: params.cursor,
        hint: params.hint ?? null,
    };
}

describe('changesApplier', () => {
    it('invalidates friend requests when friends invalidation is planned', async () => {
        const invalidateFriends = vi.fn(async () => {});
        const invalidateFriendRequests = vi.fn(async () => {});

        await applyPlannedChangeActions({
            planned: buildPlanned({ invalidate: { friends: true } }),
            isSessionMessagesLoaded: () => false,
            invalidate: {
                friends: invalidateFriends,
                friendRequests: invalidateFriendRequests,
            },
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
        });

        expect(invalidateFriends).toHaveBeenCalledTimes(1);
        expect(invalidateFriendRequests).toHaveBeenCalledTimes(1);
    });

    it('invalidates account pets when pet invalidation is planned', async () => {
        const invalidatePets = vi.fn(async () => {});

        await applyPlannedChangeActions({
            planned: buildPlanned({ invalidate: { pets: true } }),
            isSessionMessagesLoaded: () => false,
            invalidate: {
                pets: invalidatePets,
            },
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
        });

        expect(invalidatePets).toHaveBeenCalledTimes(1);
    });

    it('refreshes session folder assignments before advancing assignment-only session changes', async () => {
        const refreshSessionFolderAssignments = vi.fn(async () => {});

        const result = await applyPlannedChangeActions({
            planned: {
                ...buildPlanned({
                    changes: [
                        buildChange({
                            cursor: 1,
                            kind: 'session',
                            entityId: 's1',
                            hint: { sessionFolderAssignment: true, folderId: 'folder-a' },
                        }),
                    ],
                }),
                sessionFolderAssignments: {
                    mode: 'sessions',
                    sessionIds: ['s1'],
                    folderIds: ['folder-a'],
                },
            } as PlannedChangeActions,
            isSessionMessagesLoaded: () => true,
            invalidate: {},
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
            refreshSessionFolderAssignments,
        } as Parameters<typeof applyPlannedChangeActions>[0]);

        expect(result).toMatchObject({ status: 'complete', safeAdvanceCursor: '1' });
        expect(refreshSessionFolderAssignments).toHaveBeenCalledWith({
            mode: 'sessions',
            sessionIds: ['s1'],
            folderIds: ['folder-a'],
        });
    });

    it('does not advance assignment-only changes when organization refresh fails', async () => {
        const result = await applyPlannedChangeActions({
            planned: {
                ...buildPlanned({
                    changes: [
                        buildChange({
                            cursor: 1,
                            kind: 'session',
                            entityId: 's1',
                            hint: { sessionFolderAssignment: true, folderId: 'folder-a' },
                        }),
                    ],
                }),
                sessionFolderAssignments: {
                    mode: 'sessions',
                    sessionIds: ['s1'],
                    folderIds: ['folder-a'],
                },
                sessionOrganization: {
                    mode: 'snapshot',
                    assignmentSessionIds: ['s1'],
                    folderIds: ['folder-a'],
                    tagIds: [],
                    orderScopes: [],
                    includeFolders: false,
                    includeTags: false,
                    includeLabels: false,
                },
            } as PlannedChangeActions,
            isSessionMessagesLoaded: () => true,
            invalidate: {},
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
            refreshSessionFolderAssignments: async () => {},
            refreshSessionOrganization: async () => {
                throw new Error('refresh failed');
            },
        } as Parameters<typeof applyPlannedChangeActions>[0]);

        expect(result).toMatchObject({
            status: 'partial',
            safeAdvanceCursor: null,
            blockedCursor: '1',
            blockedReason: 'partial-materialization',
        });
    });

    it('refreshes session organization before advancing organization changes', async () => {
        const refreshSessionOrganization = vi.fn(async () => {});
        const plan = {
            mode: 'snapshot' as const,
            assignmentSessionIds: ['s1'],
            folderIds: ['folder-a'],
            tagIds: [],
            orderScopes: [],
            includeFolders: false,
            includeTags: false,
            includeLabels: false,
        };

        const result = await applyPlannedChangeActions({
            planned: {
                ...buildPlanned({
                    changes: [
                        buildChange({
                            cursor: 1,
                            kind: 'session',
                            entityId: 's1',
                            hint: { sessionFolderAssignment: true, folderId: 'folder-a' },
                        }),
                    ],
                }),
                sessionOrganization: plan,
            } as PlannedChangeActions,
            isSessionMessagesLoaded: () => true,
            invalidate: {},
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
            refreshSessionOrganization,
        } as Parameters<typeof applyPlannedChangeActions>[0]);

        expect(result).toMatchObject({ status: 'complete', safeAdvanceCursor: '1' });
        expect(refreshSessionOrganization).toHaveBeenCalledWith(plan);
    });

    it('does not advance organization changes when organization refresh fails', async () => {
        const result = await applyPlannedChangeActions({
            planned: {
                ...buildPlanned({
                    changes: [
                        buildChange({
                            cursor: 1,
                            kind: 'session',
                            entityId: 's1',
                            hint: { sessionFolderAssignment: true, folderId: 'folder-a' },
                        }),
                    ],
                }),
                sessionOrganization: {
                    mode: 'snapshot',
                    assignmentSessionIds: ['s1'],
                    folderIds: ['folder-a'],
                    tagIds: [],
                    orderScopes: [],
                    includeFolders: false,
                    includeTags: false,
                    includeLabels: false,
                },
            } as PlannedChangeActions,
            isSessionMessagesLoaded: () => true,
            invalidate: {},
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
            refreshSessionOrganization: async () => {
                throw new Error('refresh failed');
            },
        } as Parameters<typeof applyPlannedChangeActions>[0]);

        expect(result).toMatchObject({
            status: 'partial',
            safeAdvanceCursor: null,
            blockedCursor: '1',
            blockedReason: 'partial-materialization',
        });
    });

    it('does not advance account organization changes when organization refresh fails', async () => {
        const result = await applyPlannedChangeActions({
            planned: {
                ...buildPlanned({
                    changes: [
                        buildChange({
                            cursor: 1,
                            kind: 'account',
                            entityId: 'session-organization',
                            hint: { sessionOrganization: true, scope: 'pins', sessionIds: ['s1'] },
                        }),
                    ],
                }),
                sessionOrganization: {
                    mode: 'snapshot',
                    assignmentSessionIds: ['s1'],
                    folderIds: [],
                    tagIds: [],
                    orderScopes: [],
                    includeFolders: false,
                    includeTags: false,
                    includeLabels: false,
                },
            } as PlannedChangeActions,
            isSessionMessagesLoaded: () => false,
            invalidate: {},
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
            refreshSessionOrganization: async () => {
                throw new Error('refresh failed');
            },
        } as Parameters<typeof applyPlannedChangeActions>[0]);

        expect(result).toMatchObject({
            status: 'partial',
            safeAdvanceCursor: null,
            blockedCursor: '1',
            blockedReason: 'partial-materialization',
        });
    });

    it('only catches up messages for sessions that are already loaded', async () => {
        const invalidateMessagesForSession = vi.fn(async () => {});
        const invalidateScmStatusForSession = vi.fn(() => {});

        await applyPlannedChangeActions({
            planned: buildPlanned({ sessionIdsToCatchUp: ['s1', 's2'] }),
            isSessionMessagesLoaded: (sessionId) => sessionId === 's1',
            invalidate: {},
            invalidateMessagesForSession,
            invalidateScmStatusForSession,
        });

        expect(invalidateMessagesForSession).toHaveBeenCalledTimes(1);
        expect(invalidateMessagesForSession).toHaveBeenCalledWith('s1');
        expect(invalidateScmStatusForSession).toHaveBeenCalledTimes(1);
        expect(invalidateScmStatusForSession).toHaveBeenCalledWith('s1');
    });

    it('requires session-shell hydration for every changed session while limiting transcript catch-up to loaded sessions', async () => {
        const invalidateSessions = vi.fn(async () => {});
        const invalidateMessagesForSession = vi.fn(async () => {});

        await applyPlannedChangeActions({
            planned: buildPlanned({
                sessionIdsToCatchUp: ['loaded', 'unloaded'],
                invalidate: { sessions: true },
            }),
            isSessionMessagesLoaded: (sessionId) => sessionId === 'loaded',
            invalidate: {
                sessions: invalidateSessions,
            },
            invalidateMessagesForSession,
            invalidateScmStatusForSession: () => {},
        });

        expect(invalidateSessions).toHaveBeenCalledWith({
            requiredHydrationSessionIds: ['loaded', 'unloaded'],
            prioritizeSessionIds: ['loaded', 'unloaded'],
        });
        expect(invalidateMessagesForSession).toHaveBeenCalledTimes(1);
        expect(invalidateMessagesForSession).toHaveBeenCalledWith('loaded');
    });

    it('does not checkpoint an unloaded-transcript session change when its session-shell refresh fails', async () => {
        const result = await applyPlannedChangeActions({
            planned: buildPlanned({
                changes: [
                    buildChange({ cursor: 1, kind: 'session', entityId: 'unloaded' }),
                ],
                sessionIdsToCatchUp: ['unloaded'],
                invalidate: { sessions: true },
            }),
            isSessionMessagesLoaded: () => false,
            invalidate: {
                sessions: async () => {
                    throw new Error('session shell unavailable');
                },
            },
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
        });

        expect(result).toMatchObject({
            status: 'partial',
            safeAdvanceCursor: null,
            blockedCursor: '1',
            blockedReason: 'partial-materialization',
        });
    });

    it('respects concurrencyLimit when applying planned invalidations', async () => {
        let resolveFirst: () => void = () => {};
        const firstStarted: { value: boolean } = { value: false };
        const secondStarted: { value: boolean } = { value: false };

        const invalidateSettings = vi.fn(async () => {
            firstStarted.value = true;
            await new Promise<void>((resolve) => {
                resolveFirst = () => resolve();
            });
        });

        const invalidateProfile = vi.fn(async () => {
            secondStarted.value = true;
        });

        const p = applyPlannedChangeActions({
            planned: buildPlanned({ invalidate: { settings: true, profile: true } }),
            isSessionMessagesLoaded: () => false,
            invalidate: {
                settings: invalidateSettings,
                profile: invalidateProfile,
            },
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
            concurrencyLimit: 1,
        });

        await vi.waitFor(() => {
            expect(firstStarted.value).toBe(true);
        });

        expect(secondStarted.value).toBe(false);

        resolveFirst();
        await p;

        expect(invalidateSettings).toHaveBeenCalledTimes(1);
        expect(invalidateProfile).toHaveBeenCalledTimes(1);
    });

    it('waits for sessions invalidation before catching up session messages', async () => {
        let resolveSessions: () => void = () => {};
        let sessionsInvalidated = false;

        const invalidateSessions = vi.fn(async () => {
            await new Promise<void>((resolve) => {
                resolveSessions = resolve;
            });
            sessionsInvalidated = true;
        });

        const invalidateMessagesForSession = vi.fn(async () => {
            expect(sessionsInvalidated).toBe(true);
        });

        const p = applyPlannedChangeActions({
            planned: buildPlanned({ sessionIdsToCatchUp: ['s1'], invalidate: { sessions: true } }),
            isSessionMessagesLoaded: () => true,
            invalidate: {
                sessions: invalidateSessions,
            },
            invalidateMessagesForSession,
            invalidateScmStatusForSession: () => {},
            concurrencyLimit: 2,
        });

        await vi.waitFor(() => {
            expect(invalidateSessions).toHaveBeenCalledTimes(1);
        });
        expect(invalidateMessagesForSession).not.toHaveBeenCalled();

        resolveSessions();
        await p;

        expect(invalidateMessagesForSession).toHaveBeenCalledTimes(1);
        expect(invalidateMessagesForSession).toHaveBeenCalledWith('s1');
    });

    it('returns partial materialization when sessions invalidation fails during loaded session catch-up', async () => {
        const invalidateSessions = vi.fn(async () => {
            throw new Error('Required session hydration failed for s1');
        });
        const invalidateMessagesForSession = vi.fn(async () => {});

        const result = await applyPlannedChangeActions({
            planned: buildPlanned({
                changes: [
                    buildChange({ cursor: 1, kind: 'session', entityId: 's1' }),
                ],
                sessionIdsToCatchUp: ['s1'],
                invalidate: { sessions: true },
            }),
            isSessionMessagesLoaded: () => true,
            isSessionMessagesDeferred: () => true,
            invalidate: {
                sessions: invalidateSessions,
            },
            invalidateMessagesForSession,
            invalidateScmStatusForSession: () => {},
        });

        expect(result).toMatchObject({
            status: 'partial',
            safeAdvanceCursor: null,
            blockedCursor: '1',
            blockedReason: 'partial-materialization',
        });
        expect(invalidateMessagesForSession).not.toHaveBeenCalled();
    });

    it('runs all planned invalidations and catches up only loaded sessions', async () => {
        const invalidateSettings = vi.fn(async () => {});
        const invalidateProfile = vi.fn(async () => {});
        const invalidateMachines = vi.fn(async () => {});
        const invalidateArtifacts = vi.fn(async () => {});
        const invalidateFeed = vi.fn(async () => {});
        const invalidateAutomations = vi.fn(async () => {});
        const invalidateSessions = vi.fn(async () => {});
        const invalidateMessagesForSession = vi.fn(async () => {});
        const invalidateScmStatusForSession = vi.fn(() => {});

        await applyPlannedChangeActions({
            planned: buildPlanned({
                sessionIdsToCatchUp: ['s1', 's2'],
                invalidate: {
                    settings: true,
                    profile: true,
                    machines: true,
                    artifacts: true,
                    feed: true,
                    automations: true,
                    sessions: true,
                },
            }),
            isSessionMessagesLoaded: (sessionId) => sessionId === 's2',
            invalidate: {
                settings: invalidateSettings,
                profile: invalidateProfile,
                machines: invalidateMachines,
                artifacts: invalidateArtifacts,
                feed: invalidateFeed,
                automations: invalidateAutomations,
                sessions: invalidateSessions,
            },
            invalidateMessagesForSession,
            invalidateScmStatusForSession,
        });

        expect(invalidateSettings).toHaveBeenCalledTimes(1);
        expect(invalidateProfile).toHaveBeenCalledTimes(1);
        expect(invalidateMachines).toHaveBeenCalledTimes(1);
        expect(invalidateArtifacts).toHaveBeenCalledTimes(1);
        expect(invalidateFeed).toHaveBeenCalledTimes(1);
        expect(invalidateAutomations).toHaveBeenCalledTimes(1);
        expect(invalidateSessions).toHaveBeenCalledTimes(1);
        expect(invalidateMessagesForSession).toHaveBeenCalledTimes(1);
        expect(invalidateMessagesForSession).toHaveBeenCalledWith('s2');
        expect(invalidateScmStatusForSession).toHaveBeenCalledTimes(1);
        expect(invalidateScmStatusForSession).toHaveBeenCalledWith('s2');
    });

    it('does not advance through an unsupported change cursor so later resumes can recover it', async () => {
        const result = await applyPlannedChangeActions({
            planned: buildPlanned({
                changes: [
                    buildChange({ cursor: 1, kind: 'session', entityId: 'unloaded' }),
                    buildChange({ cursor: 2, kind: 'new-kind' as ApiChangeEntry['kind'], entityId: 'x' }),
                    buildChange({ cursor: 3, kind: 'session', entityId: 'also-unloaded' }),
                ],
                unsupportedChanges: [{ cursor: '2', kind: 'new-kind', entityId: 'x' }],
            }),
            isSessionMessagesLoaded: () => false,
            invalidate: {},
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
        });

        expect(result).toMatchObject({
            status: 'partial',
            safeAdvanceCursor: '1',
            blockedCursor: '2',
            blockedReason: 'unsupported-kind',
        });
    });

    it('leaves the safe cursor behind an unsupported head change', async () => {
        const result = await applyPlannedChangeActions({
            planned: buildPlanned({
                changes: [
                    buildChange({ cursor: 1, kind: 'new-kind' as ApiChangeEntry['kind'], entityId: 'x' }),
                    buildChange({ cursor: 2, kind: 'session', entityId: 'later-session' }),
                ],
                unsupportedChanges: [{ cursor: '1', kind: 'new-kind', entityId: 'x' }],
            }),
            isSessionMessagesLoaded: () => false,
            invalidate: {},
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
        });

        expect(result).toMatchObject({
            status: 'partial',
            safeAdvanceCursor: null,
            blockedCursor: '1',
            blockedReason: 'unsupported-kind',
        });
    });

    it('advances only through loaded session catch-ups that completed in feed order', async () => {
        const invalidateMessagesForSession = vi.fn(async (sessionId: string) => {
            if (sessionId === 's2') throw new Error('cancelled');
        });

        const result = await applyPlannedChangeActions({
            planned: buildPlanned({
                changes: [
                    buildChange({ cursor: 1, kind: 'session', entityId: 's1' }),
                    buildChange({ cursor: 2, kind: 'session', entityId: 's2' }),
                    buildChange({ cursor: 3, kind: 'session', entityId: 's3' }),
                ],
                sessionIdsToCatchUp: ['s1', 's2', 's3'],
            }),
            isSessionMessagesLoaded: () => true,
            isSessionMessagesDeferred: () => true,
            invalidate: {},
            invalidateMessagesForSession,
            invalidateScmStatusForSession: () => {},
        });

        expect(result).toMatchObject({
            status: 'partial',
            safeAdvanceCursor: '1',
            blockedCursor: '2',
            blockedReason: 'partial-materialization',
        });
    });

    it('blocks loaded session advancement until the materialized seq reaches the server hint', async () => {
        const result = await applyPlannedChangeActions({
            planned: buildPlanned({
                changes: [
                    buildChange({ cursor: 1, kind: 'session', entityId: 's1', hint: { lastMessageSeq: 120 } }),
                ],
                sessionIdsToCatchUp: ['s1'],
            }),
            isSessionMessagesLoaded: () => true,
            getSessionMaterializedMaxSeq: () => 119,
            invalidate: {},
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
        });

        expect(result).toMatchObject({
            status: 'partial',
            safeAdvanceCursor: null,
            blockedCursor: '1',
            blockedReason: 'partial-materialization',
        });
    });

    it('checkpoints a hydrated session when its history reader deliberately defers newer content', async () => {
        let deferred = false;
        const result = await applyPlannedChangeActions({
            planned: buildPlanned({
                changes: [buildChange({ cursor: 1, kind: 'session', entityId: 's1', hint: { lastMessageSeq: 900 } })],
                sessionIdsToCatchUp: ['s1'],
                invalidate: { sessions: true },
            }),
            isSessionMessagesLoaded: () => true,
            shouldCatchUpSessionMessages: () => true,
            getSessionMaterializedMaxSeq: () => 100,
            isSessionMessagesDeferred: () => deferred,
            invalidate: { sessions: async () => {} },
            invalidateMessagesForSession: async () => { deferred = true; },
            invalidateScmStatusForSession: () => {},
        });

        expect(result).toMatchObject({ status: 'complete', safeAdvanceCursor: '1', blockedChanges: 0 });
    });

    it('advances after session-shell hydration without catching up a hidden loaded transcript', async () => {
        const invalidateMessagesForSession = vi.fn(async () => {});
        const result = await applyPlannedChangeActions({
            planned: buildPlanned({
                changes: [
                    buildChange({ cursor: 1, kind: 'session', entityId: 's1', hint: { lastMessageSeq: 120 } }),
                ],
                sessionIdsToCatchUp: ['s1'],
                invalidate: { sessions: true },
            }),
            isSessionMessagesLoaded: () => true,
            shouldCatchUpSessionMessages: () => false,
            getSessionMaterializedMaxSeq: () => 119,
            invalidate: { sessions: async () => {} },
            invalidateMessagesForSession,
            invalidateScmStatusForSession: () => {},
        } as Parameters<typeof applyPlannedChangeActions>[0]);

        expect(result).toEqual({
            status: 'complete',
            safeAdvanceCursor: '1',
            processedChanges: 1,
            blockedChanges: 0,
        });
        expect(invalidateMessagesForSession).not.toHaveBeenCalled();
    });

    it('still repairs an edited row in a hidden loaded transcript without running bulk newer catch-up', async () => {
        const invalidateMessagesForSession = vi.fn(async () => {});
        const repairSessionTranscriptRevision = vi.fn(async () => {});
        const result = await applyPlannedChangeActions({
            planned: buildPlanned({
                changes: [
                    buildChange({
                        cursor: 1,
                        kind: 'session',
                        entityId: 's1',
                        hint: { lastMessageSeq: 120, updatedMessageSeq: 15, updatedMessageId: 'm15' },
                    }),
                ],
                sessionIdsToCatchUp: ['s1'],
                sessionTranscriptRepairs: [{ sessionId: 's1', minSeq: 15, messageIds: ['m15'] }],
                invalidate: { sessions: true },
            }),
            isSessionMessagesLoaded: () => true,
            shouldCatchUpSessionMessages: () => false,
            getSessionMaterializedMaxSeq: () => 15,
            invalidate: { sessions: async () => {} },
            invalidateMessagesForSession,
            repairSessionTranscriptRevision,
            invalidateScmStatusForSession: () => {},
        } as Parameters<typeof applyPlannedChangeActions>[0]);

        expect(result).toMatchObject({ status: 'complete', safeAdvanceCursor: '1' });
        expect(invalidateMessagesForSession).not.toHaveBeenCalled();
        expect(repairSessionTranscriptRevision).toHaveBeenCalledWith({
            sessionId: 's1',
            minSeq: 15,
            messageIds: ['m15'],
        });
    });

    it('advances loaded session rows when the materialized seq reaches the server hint', async () => {
        const result = await applyPlannedChangeActions({
            planned: buildPlanned({
                changes: [
                    buildChange({ cursor: 1, kind: 'session', entityId: 's1', hint: { lastMessageSeq: 120 } }),
                ],
                sessionIdsToCatchUp: ['s1'],
            }),
            isSessionMessagesLoaded: () => true,
            getSessionMaterializedMaxSeq: () => 120,
            invalidate: {},
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
        });

        expect(result).toEqual({
            status: 'complete',
            safeAdvanceCursor: '1',
            processedChanges: 1,
            blockedChanges: 0,
        });
    });

    it('repairs durable in-place transcript revisions before advancing their cursor', async () => {
        const repairSessionTranscriptRevision = vi.fn(async () => {});
        const change = buildChange({
            cursor: 1,
            kind: 'session',
            entityId: 's1',
            hint: { updatedMessageSeq: 15, updatedMessageId: 'm15' },
        });

        const result = await applyPlannedChangeActions({
            planned: buildPlanned({
                changes: [change],
                sessionIdsToCatchUp: ['s1'],
                sessionTranscriptRepairs: [{ sessionId: 's1', minSeq: 15, messageIds: ['m15'] }],
            }),
            isSessionMessagesLoaded: () => true,
            getSessionMaterializedMaxSeq: () => 15,
            invalidate: {},
            invalidateMessagesForSession: async () => {},
            repairSessionTranscriptRevision,
            invalidateScmStatusForSession: () => {},
        });

        expect(repairSessionTranscriptRevision).toHaveBeenCalledWith({
            sessionId: 's1',
            minSeq: 15,
            messageIds: ['m15'],
        });
        expect(result).toMatchObject({ status: 'complete', safeAdvanceCursor: '1' });
    });

    it('keeps the changes cursor before a durable transcript revision whose repair fails', async () => {
        const change = buildChange({
            cursor: 1,
            kind: 'session',
            entityId: 's1',
            hint: { updatedMessageSeq: 15, updatedMessageId: 'm15' },
        });

        const result = await applyPlannedChangeActions({
            planned: buildPlanned({
                changes: [change],
                sessionIdsToCatchUp: ['s1'],
                sessionTranscriptRepairs: [{ sessionId: 's1', minSeq: 15, messageIds: ['m15'] }],
            }),
            isSessionMessagesLoaded: () => true,
            isSessionMessagesDeferred: () => true,
            getSessionMaterializedMaxSeq: () => 15,
            invalidate: {},
            invalidateMessagesForSession: async () => {},
            repairSessionTranscriptRevision: async () => {
                throw new Error('revision fetch failed');
            },
            invalidateScmStatusForSession: () => {},
        });

        expect(result).toMatchObject({
            status: 'partial',
            safeAdvanceCursor: null,
            blockedCursor: '1',
            blockedReason: 'partial-materialization',
        });
    });

    it('blocks a pending-hint change when pending convergence fails', async () => {
        const result = await applyPlannedChangeActions({
            planned: buildPlanned({
                changes: [
                    buildChange({
                        cursor: 1,
                        kind: 'session',
                        entityId: 's1',
                        hint: { pendingVersion: 10, pendingCount: 1 },
                    }),
                ],
            }),
            isSessionMessagesLoaded: () => false,
            invalidate: {},
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
            convergePendingForSession: async () => {
                throw new Error('auth failed');
            },
        });

        expect(result).toMatchObject({
            status: 'partial',
            safeAdvanceCursor: null,
            blockedCursor: '1',
            blockedReason: 'pending-not-converged',
        });
    });

    it('materializes an exact draft before advancing its Account change cursor', async () => {
        const address = { kind: 'session', sessionId: 'session-a' } as const;
        const change = buildChange({
            cursor: 2,
            kind: 'account',
            entityId: 'session-draft:session/session-a',
            hint: { v: 1, sessionDraft: true, address, revision: 4, status: 'present' },
        });
        const materializeSessionDraft = vi.fn(async () => {});
        const result = await applyPlannedChangeActions({
            planned: buildPlanned({ changes: [change], sessionDraftAddresses: [address] }),
            isSessionMessagesLoaded: () => false,
            invalidate: {},
            invalidateMessagesForSession: async () => {},
            invalidateScmStatusForSession: () => {},
            materializeSessionDraft,
        });

        expect(materializeSessionDraft).toHaveBeenCalledWith(address);
        expect(result).toMatchObject({ status: 'complete', safeAdvanceCursor: '2' });
    });
});
