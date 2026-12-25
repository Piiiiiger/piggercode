import { runTasksWithLimit } from '@/sync/runtime/orchestration/runTasksWithLimit';
import { resolveSessionArchiveServerId } from '@/sync/domains/session/listing/sessionArchiveState';
import {
    archiveSessionWithPendingState,
    isSessionArchivePending,
    resolveSessionStopFailureMessage,
    stopSessionAndWaitUntilEnded,
} from '@/components/sessions/sessionStopArchiveFlow';

import {
    createSessionBulkActionProgressTracker,
} from './sessionBulkActionProgress';
import {
    SESSION_BULK_ACTION_IDS,
    type SessionBulkActionExecutionContext,
    type SessionBulkActionExecutionResult,
    type SessionBulkActionId,
    type SessionBulkActionRequest,
    type SessionBulkActionTarget,
    type SessionBulkActionTargetResult,
    type SessionBulkMutationResult,
    type SessionBulkReadState,
    type SessionBulkServerGroup,
} from './sessionBulkActionTypes';
import { t } from '@/text';

export {
    SESSION_BULK_ACTION_IDS,
    type SessionBulkActionCancelSignal,
    type SessionBulkActionExecutionContext,
    type SessionBulkActionExecutionResult,
    type SessionBulkActionId,
    type SessionBulkActionProgressSnapshot,
    type SessionBulkActionRequest,
    type SessionBulkActionTarget,
    type SessionBulkActionTargetResult,
    type SessionBulkMutationResult,
    type SessionBulkReadState,
    type SessionBulkServerGroup,
} from './sessionBulkActionTypes';

const DEFAULT_CONCURRENCY_LIMIT = 4;

function normalizeConcurrencyLimit(value: number | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_CONCURRENCY_LIMIT;
    return Math.max(1, Math.trunc(value));
}

function normalizeTags(tags: readonly string[] | undefined): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const tag of tags ?? []) {
        const normalized = String(tag).trim();
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        out.push(normalized);
    }
    return out;
}

function createTargetResult(
    target: SessionBulkActionTarget,
    status: SessionBulkActionTargetResult['status'],
    params?: Readonly<{ reasonCode?: string; reason?: string }>,
): SessionBulkActionTargetResult {
    return {
        target,
        status,
        reasonCode: params?.reasonCode,
        reason: params?.reason,
    };
}

function reasonFromUnknown(error: unknown, fallback: string): string {
    if (error instanceof Error && error.message.trim()) return error.message;
    if (typeof error === 'string' && error.trim()) return error;
    return fallback;
}

function resultFromMutation(
    target: SessionBulkActionTarget,
    mutation: SessionBulkMutationResult,
    fallback: string,
): SessionBulkActionTargetResult {
    if (mutation.success) return createTargetResult(target, 'succeeded');
    return createTargetResult(target, 'failed', {
        reasonCode: mutation.code,
        reason: mutation.message || fallback,
    });
}

function buildExecutionResult(params: Readonly<{
    actionId: SessionBulkActionId;
    targetCount: number;
    results: readonly SessionBulkActionTargetResult[];
    progress: SessionBulkActionExecutionResult['progress'];
}>): SessionBulkActionExecutionResult {
    const succeeded = params.results.filter((entry) => entry.status === 'succeeded');
    const failed = params.results.filter((entry) => entry.status === 'failed');
    const skipped = params.results.filter((entry) => entry.status === 'skipped');
    const cancelled = params.results.filter((entry) => entry.status === 'cancelled');
    const remainingSelectedKeys = [...failed, ...skipped, ...cancelled].map((entry) => entry.target.key);

    return {
        actionId: params.actionId,
        targetCount: params.targetCount,
        results: params.results,
        succeeded,
        failed,
        skipped,
        cancelled,
        remainingSelectedKeys,
        progress: params.progress,
    };
}

function buildEmptyExecutionResult(actionId: SessionBulkActionId): SessionBulkActionExecutionResult {
    const tracker = createSessionBulkActionProgressTracker({ total: 0 });
    return buildExecutionResult({
        actionId,
        targetCount: 0,
        results: [],
        progress: tracker.snapshot(),
    });
}

export function groupSessionBulkTargetsByServer(
    targets: readonly SessionBulkActionTarget[],
): SessionBulkServerGroup[] {
    const groups: SessionBulkServerGroup[] = [];
    const indexByServerId = new Map<string, number>();

    for (const target of targets) {
        const serverId = target.serverId ?? null;
        const key = serverId ?? '__local__';
        const existingIndex = indexByServerId.get(key);
        if (existingIndex !== undefined) {
            const existing = groups[existingIndex];
            groups[existingIndex] = {
                serverId: existing.serverId,
                targets: [...existing.targets, target],
            };
            continue;
        }

        indexByServerId.set(key, groups.length);
        groups.push({ serverId, targets: [target] });
    }

    return groups;
}

function flattenByServerGroup(targets: readonly SessionBulkActionTarget[]): SessionBulkActionTarget[] {
    return groupSessionBulkTargetsByServer(targets).flatMap((group) => group.targets);
}

async function executeNetworkTargets(params: Readonly<{
    actionId: SessionBulkActionId;
    targets: readonly SessionBulkActionTarget[];
    context: SessionBulkActionExecutionContext;
    runTarget: (target: SessionBulkActionTarget) => Promise<SessionBulkActionTargetResult>;
}>): Promise<SessionBulkActionExecutionResult> {
    const orderedTargets = flattenByServerGroup(params.targets);
    const tracker = createSessionBulkActionProgressTracker({
        total: orderedTargets.length,
        onProgress: params.context.onProgress,
    });

    const tasks = orderedTargets.map((target) => async (): Promise<SessionBulkActionTargetResult> => {
        if (params.context.cancelSignal?.isCancelled()) {
            tracker.cancel();
            return createTargetResult(target, 'cancelled', {
                reasonCode: 'cancelled',
                reason: 'Cancelled',
            });
        }

        tracker.start();
        try {
            const result = await params.runTarget(target);
            if (result.status === 'succeeded') {
                tracker.succeed();
            } else if (result.status === 'skipped') {
                tracker.skip();
            } else if (result.status === 'cancelled') {
                tracker.cancel();
            } else {
                tracker.fail();
            }
            return result;
        } catch (error) {
            tracker.fail();
            return createTargetResult(target, 'failed', {
                reason: reasonFromUnknown(error, t('errors.operationFailed')),
            });
        }
    });

    const results = await runTasksWithLimit(tasks, normalizeConcurrencyLimit(params.context.concurrencyLimit));

    return buildExecutionResult({
        actionId: params.actionId,
        targetCount: orderedTargets.length,
        results,
        progress: tracker.snapshot(),
    });
}

function requireOperation<T>(
    operation: T | undefined,
    name: string,
): T {
    if (!operation) {
        throw new Error(`${name} is required`);
    }
    return operation;
}

async function executePinAction(params: Readonly<{
    actionId: typeof SESSION_BULK_ACTION_IDS.pin | typeof SESSION_BULK_ACTION_IDS.unpin;
    targets: readonly SessionBulkActionTarget[];
    context: SessionBulkActionExecutionContext;
}>): Promise<SessionBulkActionExecutionResult> {
    const setSessionPin = requireOperation(
        params.context.setSessionPin,
        'setSessionPin',
    );
    const pinned = params.actionId === SESSION_BULK_ACTION_IDS.pin;

    return executeNetworkTargets({
        actionId: params.actionId,
        targets: params.targets,
        context: params.context,
        runTarget: async (target) => {
            await setSessionPin({ target, pinned });
            return createTargetResult(target, 'succeeded');
        },
    });
}

async function executeAttentionStandingAction(params: Readonly<{
    actionId: typeof SESSION_BULK_ACTION_IDS.setAttentionStanding | typeof SESSION_BULK_ACTION_IDS.clearAttentionStanding;
    targets: readonly SessionBulkActionTarget[];
    context: SessionBulkActionExecutionContext;
}>): Promise<SessionBulkActionExecutionResult> {
    const setSessionAttentionStanding = requireOperation(
        params.context.setSessionAttentionStanding,
        'setSessionAttentionStanding',
    );
    const standing = params.actionId === SESSION_BULK_ACTION_IDS.setAttentionStanding;

    return executeNetworkTargets({
        actionId: params.actionId,
        targets: params.targets,
        context: params.context,
        runTarget: async (target) => {
            // `buildSessionBulkActionTargetFromSessionItem` leaves `standing` undefined when the
            // action is unreachable for that session (archived, view-only, band off), so a mixed
            // selection reaches here with targets the row's own menu refuses to offer. Skip them the
            // way `executeReadStateAction` skips an unavailable read state, instead of writing a
            // standing the server would reject for an archived session and silently accept for a
            // view-only one.
            if (typeof target.standing !== 'boolean') {
                return createTargetResult(target, 'skipped', {
                    reasonCode: 'attention_standing_unavailable',
                    reason: t('sessionActionErrors.attentionUnavailable'),
                });
            }
            await setSessionAttentionStanding({ target, standing });
            return createTargetResult(target, 'succeeded');
        },
    });
}

async function executeTagAction(params: Readonly<{
    action: Extract<SessionBulkActionRequest, { tags: readonly string[] }>;
    targets: readonly SessionBulkActionTarget[];
    context: SessionBulkActionExecutionContext;
}>): Promise<SessionBulkActionExecutionResult> {
    const setSessionTagAssignments = requireOperation(
        params.context.setSessionTagAssignments,
        'setSessionTagAssignments',
    );
    const actionTags = normalizeTags(params.action.tags);

    return executeNetworkTargets({
        actionId: params.action.id,
        targets: params.targets,
        context: params.context,
        runTarget: async (target) => {
            const existing = normalizeTags(target.tags);
            let tags: string[];
            if (params.action.id === SESSION_BULK_ACTION_IDS.tagsAdd) {
                tags = normalizeTags([...existing, ...actionTags]);
            } else if (params.action.id === SESSION_BULK_ACTION_IDS.tagsRemove) {
                const toRemove = new Set(actionTags);
                tags = existing.filter((tag) => !toRemove.has(tag));
            } else {
                tags = actionTags;
            }
            await setSessionTagAssignments({ target, tags });
            return createTargetResult(target, 'succeeded');
        },
    });
}

function skipAll(params: Readonly<{
    actionId: SessionBulkActionId;
    targets: readonly SessionBulkActionTarget[];
    reasonCode: string;
    reason: string;
}>): SessionBulkActionExecutionResult {
    const tracker = createSessionBulkActionProgressTracker({
        total: params.targets.length,
        initiallySkipped: params.targets.length,
    });
    const results = params.targets.map((target) => createTargetResult(target, 'skipped', {
        reasonCode: params.reasonCode,
        reason: params.reason,
    }));
    return buildExecutionResult({
        actionId: params.actionId,
        targetCount: params.targets.length,
        results,
        progress: tracker.snapshot(),
    });
}

function isFoldersFeatureEnabled(context: SessionBulkActionExecutionContext): boolean {
    return context.foldersFeatureDecision?.state === 'enabled';
}

async function executeStopAction(params: Readonly<{
    targets: readonly SessionBulkActionTarget[];
    context: SessionBulkActionExecutionContext;
}>): Promise<SessionBulkActionExecutionResult> {
    const stopSession = requireOperation(params.context.stopSession, 'stopSession');
    return executeNetworkTargets({
        actionId: SESSION_BULK_ACTION_IDS.stop,
        targets: params.targets,
        context: params.context,
        runTarget: async (target) => {
            if (target.active === false) {
                return createTargetResult(target, 'skipped', {
                    reasonCode: 'session_inactive',
                    reason: t('sessionActionErrors.alreadyInactive'),
                });
            }
            if (target.canStop !== true) {
                return createTargetResult(target, 'skipped', {
                    reasonCode: 'permission_denied',
                    reason: t('sessionActionErrors.noPermission'),
                });
            }
            const result = await stopSession(target);
            if (result.success) return createTargetResult(target, 'succeeded');
            return createTargetResult(target, 'failed', {
                reasonCode: result.code,
                reason: resolveSessionStopFailureMessage(result, t('sessionInfo.failedToStopSession')),
            });
        },
    });
}

async function executeArchiveAction(params: Readonly<{
    targets: readonly SessionBulkActionTarget[];
    context: SessionBulkActionExecutionContext;
}>): Promise<SessionBulkActionExecutionResult> {
    const archiveSession = requireOperation(params.context.archiveSession, 'archiveSession');
    const stopSession = params.context.stopSession;
    const stopSessionAndMaybeArchive = params.context.stopSessionAndMaybeArchive;

    return executeNetworkTargets({
        actionId: SESSION_BULK_ACTION_IDS.archive,
        targets: params.targets.map((target) => ({
            ...target,
            serverId: resolveSessionArchiveServerId(target.serverId),
        })),
        context: params.context,
        runTarget: async (target) => {
            if (target.archived === true) {
                return createTargetResult(target, 'skipped', {
                    reasonCode: 'already_archived',
                    reason: t('sessionActionErrors.alreadyArchived'),
                });
            }

            if (target.canArchive !== true) {
                return createTargetResult(target, 'skipped', {
                    reasonCode: 'permission_denied',
                    reason: t('sessionActionErrors.noPermission'),
                });
            }

            // An archive of this session is already in flight; a second one would race its lifecycle.
            if (isSessionArchivePending(target.sessionId, target.serverId)) {
                return createTargetResult(target, 'skipped', {
                    reasonCode: 'archive_in_progress',
                    reason: t('sessionActionErrors.archiving'),
                });
            }

            if (target.active === true) {
                if (!stopSession || !stopSessionAndMaybeArchive) {
                    return createTargetResult(target, 'failed', {
                        reasonCode: 'missing_active_archive_adapter',
                        reason: t('sessionActionErrors.stopFirst'),
                    });
                }

                const result = await stopSessionAndMaybeArchive({
                    target,
                    sessionId: target.sessionId,
                    hideInactiveSessions: params.context.hideInactiveSessions === true,
                    isPinned: target.pinned === true,
                    archiveAfterStop: 'always',
                    stopSession: () => stopSession(target),
                    archiveSession: (options) => archiveSession(target, options),
                    stopErrorMessage: params.context.stopErrorMessage ?? t('sessionInfo.failedToStopSession'),
                    archiveErrorMessage: params.context.archiveErrorMessage ?? t('sessionInfo.failedToArchiveSession'),
                });
                if (result === false) return createTargetResult(target, 'skipped', { reasonCode: 'archive_in_progress', reason: t('sessionActionErrors.archiving') });
                return createTargetResult(target, 'succeeded');
            }

            const result = await archiveSessionWithPendingState(target.sessionId, async () => await archiveSession(target), target.serverId);
            if (result === false) return createTargetResult(target, 'skipped', { reasonCode: 'archive_in_progress', reason: t('sessionActionErrors.archiving') });
            return resultFromMutation(
                target,
                result,
                params.context.archiveErrorMessage ?? t('sessionInfo.failedToArchiveSession'),
            );
        },
    });
}

async function executeUnarchiveAction(params: Readonly<{
    targets: readonly SessionBulkActionTarget[];
    context: SessionBulkActionExecutionContext;
}>): Promise<SessionBulkActionExecutionResult> {
    const unarchiveSession = requireOperation(params.context.unarchiveSession, 'unarchiveSession');
    return executeNetworkTargets({
        actionId: SESSION_BULK_ACTION_IDS.unarchive,
        targets: params.targets,
        context: params.context,
        runTarget: async (target) => {
            if (target.archived !== true) {
                return createTargetResult(target, 'skipped', {
                    reasonCode: 'not_archived',
                    reason: t('sessionActionErrors.notArchived'),
                });
            }
            if (target.hasAdminAccess !== true) {
                return createTargetResult(target, 'skipped', {
                    reasonCode: 'permission_denied',
                    reason: t('sessionActionErrors.noPermission'),
                });
            }
            return resultFromMutation(
                target,
                await unarchiveSession(target),
                t('sessionInfo.failedToUnarchiveSession'),
            );
        },
    });
}

async function executeReadStateAction(params: Readonly<{
    actionId: typeof SESSION_BULK_ACTION_IDS.markRead | typeof SESSION_BULK_ACTION_IDS.markUnread;
    targets: readonly SessionBulkActionTarget[];
    context: SessionBulkActionExecutionContext;
}>): Promise<SessionBulkActionExecutionResult> {
    const setManualReadState = requireOperation(params.context.setManualReadState, 'setManualReadState');
    const readState: SessionBulkReadState = params.actionId === SESSION_BULK_ACTION_IDS.markRead ? 'read' : 'unread';
    return executeNetworkTargets({
        actionId: params.actionId,
        targets: params.targets,
        context: params.context,
        runTarget: async (target) => {
            if (target.readState !== 'read' && target.readState !== 'unread') {
                return createTargetResult(target, 'skipped', {
                    reasonCode: 'read_state_unavailable',
                    reason: t('sessionActionErrors.readStateUnavailable'),
                });
            }
            if (target.readState === readState) {
                return createTargetResult(target, 'succeeded');
            }
            return resultFromMutation(
                target,
                await setManualReadState(target, readState),
                t(readState === 'unread' ? 'sessionInfo.failedToMarkSessionUnread' : 'sessionInfo.failedToMarkSessionRead'),
            );
        },
    });
}

async function executeMoveToFolderAction(params: Readonly<{
    action: Extract<SessionBulkActionRequest, { id: typeof SESSION_BULK_ACTION_IDS.moveToFolder }>;
    targets: readonly SessionBulkActionTarget[];
    context: SessionBulkActionExecutionContext;
}>): Promise<SessionBulkActionExecutionResult> {
    if (!isFoldersFeatureEnabled(params.context)) {
        return skipAll({
            actionId: SESSION_BULK_ACTION_IDS.moveToFolder,
            targets: params.targets,
            reasonCode: 'feature_disabled',
            reason: t('sessionActionErrors.foldersOff'),
        });
    }

    const setSessionFolderAssignment = requireOperation(
        params.context.setSessionFolderAssignment,
        'setSessionFolderAssignment',
    );

    return executeNetworkTargets({
        actionId: SESSION_BULK_ACTION_IDS.moveToFolder,
        targets: params.targets,
        context: params.context,
        runTarget: async (target) => {
            if (target.canMoveToFolder === false) {
                return createTargetResult(target, 'skipped', {
                    reasonCode: 'folder_assignment_unavailable',
                    reason: t('sessionActionErrors.folderUnavailable'),
                });
            }
            await setSessionFolderAssignment({
                target,
                folderId: params.action.folderId,
            });
            return createTargetResult(target, 'succeeded');
        },
    });
}

/**
 * Delete each selected session the way the row menu's Delete does: one this device has not loaded is loaded
 * first (its machine stops it, and a linked session's machine copy moves with it), a running one is stopped
 * and waited for, then it goes to the trash. A session whose load is refused or whose stop fails stays (and
 * stays selected) instead of the single Delete's "delete anyway?" question.
 */
async function executeDeleteAction(params: Readonly<{
    targets: readonly SessionBulkActionTarget[];
    context: SessionBulkActionExecutionContext;
}>): Promise<SessionBulkActionExecutionResult> {
    const deleteSession = requireOperation(params.context.deleteSession, 'deleteSession');
    const { loadSession, stopSession, isSessionActive } = params.context;
    return executeNetworkTargets({
        actionId: SESSION_BULK_ACTION_IDS.delete,
        targets: params.targets,
        context: params.context,
        runTarget: async (target) => {
            if (target.canDelete !== true) {
                return createTargetResult(target, 'skipped', {
                    reasonCode: 'permission_denied',
                    reason: t('sessionActionErrors.noPermission'),
                });
            }
            try {
                await loadSession?.(target);
            } catch (error) {
                return createTargetResult(target, 'failed', {
                    reasonCode: 'load_failed',
                    reason: reasonFromUnknown(error, t('sessionInfo.failedToDeleteSession')),
                });
            }
            if (target.stopsBeforeDelete === true) {
                const problem = await stopSessionAndWaitUntilEnded({
                    sessionId: target.sessionId,
                    stopSession: async () => await requireOperation(stopSession, 'stopSession')(target),
                    stopErrorMessage: params.context.stopErrorMessage ?? t('sessionInfo.failedToStopSession'),
                    ...(isSessionActive ? { isActive: isSessionActive } : {}),
                });
                if (problem !== null) {
                    return createTargetResult(target, 'failed', { reasonCode: 'stop_failed', reason: problem });
                }
            }
            return resultFromMutation(target, await deleteSession(target), t('sessionInfo.failedToDeleteSession'));
        },
    });
}

export async function executeSessionBulkAction(params: Readonly<{
    action: SessionBulkActionRequest;
    targets: readonly SessionBulkActionTarget[];
    context: SessionBulkActionExecutionContext;
}>): Promise<SessionBulkActionExecutionResult> {
    if (params.targets.length === 0) {
        return buildEmptyExecutionResult(params.action.id);
    }

    switch (params.action.id) {
        case SESSION_BULK_ACTION_IDS.pin:
        case SESSION_BULK_ACTION_IDS.unpin:
            return executePinAction({
                actionId: params.action.id,
                targets: params.targets,
                context: params.context,
            });
        case SESSION_BULK_ACTION_IDS.setAttentionStanding:
        case SESSION_BULK_ACTION_IDS.clearAttentionStanding:
            return executeAttentionStandingAction({
                actionId: params.action.id,
                targets: params.targets,
                context: params.context,
            });
        case SESSION_BULK_ACTION_IDS.tagsAdd:
        case SESSION_BULK_ACTION_IDS.tagsRemove:
        case SESSION_BULK_ACTION_IDS.tagsSet:
            return executeTagAction({
                action: params.action,
                targets: params.targets,
                context: params.context,
            });
        case SESSION_BULK_ACTION_IDS.stop:
            return executeStopAction({
                targets: params.targets,
                context: params.context,
            });
        case SESSION_BULK_ACTION_IDS.archive:
            return executeArchiveAction({
                targets: params.targets,
                context: params.context,
            });
        case SESSION_BULK_ACTION_IDS.unarchive:
            return executeUnarchiveAction({
                targets: params.targets,
                context: params.context,
            });
        case SESSION_BULK_ACTION_IDS.markRead:
        case SESSION_BULK_ACTION_IDS.markUnread:
            return executeReadStateAction({
                actionId: params.action.id,
                targets: params.targets,
                context: params.context,
            });
        case SESSION_BULK_ACTION_IDS.moveToFolder:
            return executeMoveToFolderAction({
                action: params.action,
                targets: params.targets,
                context: params.context,
            });
        case SESSION_BULK_ACTION_IDS.delete:
            return executeDeleteAction({
                targets: params.targets,
                context: params.context,
            });
        default: {
            const unreachable: never = params.action;
            throw new Error(`Unsupported bulk session action: ${String(unreachable)}`);
        }
    }
}
