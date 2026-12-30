/**
 * Session operations for remote procedure calls
 */

import { apiSocket } from '../api/session/apiSocket';
import { isRpcMethodNotAvailableError, readRpcErrorCode as readSessionRpcErrorCode } from '../runtime/rpcErrors';
import { buildResumeHappySessionRpcParams, type ResumeHappySessionRpcParams } from '../domains/session/resume/resumeSessionPayload';
import { resolveTerminalSpawnOptions } from '../domains/settings/terminalSettings';
import { readSpawnSessionRpcTimeoutMsFromEnv } from '../domains/session/spawn/spawnSessionRpcTimeout';
import { storage } from '../domains/state/storage';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolveSessionArchiveServerId } from '@/sync/domains/session/listing/sessionArchiveState';
import { machineStartsNativeTerminalSessions } from '../domains/machines/readMachineDaemonCliVersionForServerScope';
import { nowServerMs } from '../runtime/time';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { resolvePreferredServerIdForSessionId } from '@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId';
import { resolveServerScopedSessionContext } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedSessionContext';
import { sessionRpcWithPreferredSessionScope } from '@/sync/runtime/orchestration/serverScopedRpc/sessionRpcWithPreferredSessionScope';
import { runtimeFetchWithServerReachability } from '@/sync/runtime/connectivity/serverReachabilityRuntimeFetch';
import type {
    SessionAttachMetadataIdentityPolicy,
    SessionAuthoringValueV1,
    SpawnSessionResult,
} from '@piggercode/protocol';
import { ConnectedServiceAuthSelectionUnsupportedError, machineRpcWithConnectedServiceAuthAdmission } from './connectedServiceAuthSupport';
import {
    SessionAuthoringValueV1Schema,
    SPAWN_SESSION_ERROR_CODES,
} from '@piggercode/protocol';
import { RPC_ERROR_CODES, RPC_METHODS } from '@piggercode/protocol/rpc';
import { prepareAccountSettingsForDaemonSpawnIfNeeded } from './accountSettingsDaemonSpawnPreparation';
import { normalizeSpawnSessionResult } from './_shared';
import { isAccountSettingsScopeChangedDuringSpawnPreparationError } from '@/sync/engine/settings/accountSettingsSpawnPreparationError';
import { isSocketIoAckTimeoutError } from '@piggercode/protocol/rpcErrors';
import { readMachineControlTargetForSession } from './sessionMachineTarget';
import {
    machineDirectSessionCandidateDelete,
    machineDirectSessionCandidateRestore,
    machineDirectSessionCandidateTrash,
} from './machineDirectSessions';
import { readDirectSessionLink } from '../domains/session/directSessions/readDirectSessionLink';
import { log } from '@/log';
import { t } from '@/text';
import { stopSessionUsingCanonicalStrategy } from './sessionStopStrategy';
import type { Metadata } from '../domains/state/storageTypes';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { throwIfSessionArchiveAborted, withSessionArchiveDeadline, type SessionArchiveRequestOptions } from './sessionArchiveLifecycle';
import { AsyncTimeoutError, delay } from '@/utils/timing/time';

export {
    sessionScmBranchCheckout,
    sessionScmBranchCreate,
    sessionScmBranchMerge,
    sessionScmBranchList,
    sessionScmBranchOperationAbort,
    sessionScmBranchOperationContinue,
    sessionScmBranchRebase,
    sessionScmChangeDiscard,
    sessionScmChangeExclude,
    sessionScmChangeInclude,
    sessionScmCommitBackout,
    sessionScmCommitCreate,
    sessionScmDiffCommit,
    sessionScmDiffFile,
    sessionScmHostingRepositoryDescribePublishTargets,
    sessionScmHostingRepositoryPublish,
    sessionScmLogList,
    sessionScmRemoteAdd,
    sessionScmRemoteFetch,
    sessionScmRemotePull,
    sessionScmRemotePublish,
    sessionScmRemotePush,
    sessionScmRemoteRemove,
    sessionScmRemoteSetUrl,
    sessionScmRepositoryInit,
    sessionScmStatusSnapshot,
    sessionScmStashDrop,
    sessionScmStashList,
    sessionScmStashPop,
    sessionScmStashShow,
} from './sessionScm';

// Permission operation types
interface SessionPermissionRequest {
    id: string;
    approved: boolean;
    reason?: string;
    mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan';
    allowedTools?: string[];
    decision?: 'approved' | 'approved_for_session' | 'approved_execpolicy_amendment' | 'denied' | 'abort';
    execPolicyAmendment?: {
        command: string[];
    };
    /**
     * Optional permission updates to apply inside the agent runtime (provider-specific).
     * This is used to accept provider-suggested permission changes (e.g. Claude Agent SDK `permission_suggestions`).
     */
    updatedPermissions?: unknown;
    /**
     * AskUserQuestion: structured answers keyed by question text.
     * When present, the agent can complete the tool call without requiring a follow-up user message.
     */
    answers?: Record<string, string>;
}

// Response types for spawn session
export type ResumeSessionResult = SpawnSessionResult;

/**
 * Options for resuming an inactive session.
 */
export interface ResumeSessionOptions {
    /** The Happy session ID to resume */
    sessionId: string;
    /** The machine ID where the session was running */
    machineId: string;
    /** The directory where the session was running */
    directory: string;
    /** The backend target to resume */
    backendTarget: import('@piggercode/protocol').BackendTargetRefV1;
    /** Optional vendor resume id (e.g. Claude/Codex session id). */
    resume?: string;
    environmentVariables?: Record<string, string>;
    connectedServices?: unknown;
    connectedServicesUpdatedAt?: number;
    agyAccountAssignmentV1?: import('@piggercode/protocol').AgyAccountAssignmentV1;
    terminalAccountAssignmentV1?: import('@piggercode/protocol').TerminalAccountAssignmentV1;
    attachMetadataIdentityPolicy?: SessionAttachMetadataIdentityPolicy;
    /** Optional explicit server scope for resume spawn routing. */
    serverId?: string;
    /**
     * Optional: publish an explicit UI-selected permission mode at resume time.
     * Use only when the UI selection is newer than metadata.permissionModeUpdatedAt.
     */
    permissionMode?: PermissionMode;
    permissionModeUpdatedAt?: number;
    agentModeId?: string;
    agentModeUpdatedAt?: number;
    /**
     * Optional: publish an explicit UI-selected model override at resume time.
     * Use only when the UI selection is newer than metadata.modelOverrideV1.updatedAt.
     *
     * NOTE: this should never be the sentinel "default" (that value is represented by omitting the override).
     */
    modelId?: string;
    modelUpdatedAt?: number;
    auditDiscussionMode?: import('@piggercode/protocol').SessionAuditMode;
    /**
     * Internal daemon freshness barrier. Resume callers should normally omit this and let
     * `resumeSession` capture a freshly flushed account-settings version at the RPC boundary.
     */
    accountSettingsVersionHint?: number;
    /**
     * Transcript cursor to use when the resume request is caused by a just-committed
     * wake message. The daemon should catch up after this seq so that prompt is
     * consumed without replaying older turns.
     */
    initialTranscriptAfterSeq?: number;
    executionAuthorization?: import('@piggercode/protocol').SpawnSessionExecutionAuthorization;
    /**
     * When true, use the requested machine/directory even if the current session metadata
     * still points at a previously reachable machine. This is required for session handoff
     * cutover where the source machine target remains visible until metadata is patched.
     */
    preferRequestedMachineTarget?: boolean;
    /**
     * When true, skip the active-machine RPC path and use server-scoped machine RPC directly.
     * This is required for cross-machine handoff cutover where the target daemon may not be
     * reachable yet through the app's active machine socket route.
     */
    preferScopedMachineRpc?: boolean;
}

async function runResumeSession(
    options: ResumeSessionOptions,
    presentation: 'explicit_resume' | 'ensure_pending_consumer',
): Promise<ResumeSessionResult> {
    // A pending-input wake does not authorize restoring an archived session.
    // Keep restoration with the explicit Resume action, before any lifecycle or RPC effects.
    if (presentation === 'ensure_pending_consumer' && storage.getState().sessions[options.sessionId]?.archivedAt != null) {
        return {
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
            errorMessage: 'session_archived',
        };
    }
    // Pending delivery also uses the daemon's spawn/adopt RPC so the daemon can prove whether the
    // recorded active runner is still serviceable. That serviceability check is not itself a user
    // resume. Only publish the resuming lifecycle when the caller explicitly resumed the session,
    // or when the current session snapshot already proves that a Pending consumer is inactive.
    const shouldPresentAsResuming = presentation === 'explicit_resume'
        || storage.getState().sessions[options.sessionId]?.active !== true;
    if (shouldPresentAsResuming) {
        storage.getState().markSessionResuming(options.sessionId);
    }
    try {
        const serverId = typeof options.serverId === 'string' ? options.serverId.trim() : null;
        const session = storage.getState().sessions[options.sessionId];
        if (session?.archivedAt != null) {
            const unarchiveResult = await sessionUnarchiveWithServerScope(options.sessionId, { serverId });
            if (!unarchiveResult.success) {
                if (shouldPresentAsResuming) {
                    storage.getState().clearSessionResuming(options.sessionId);
                }
                return {
                    type: 'error',
                    errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                    errorMessage: unarchiveResult.message ?? t('sessionInfo.failedToUnarchiveSession'),
                };
            }
        }

        const accountSettingsPreparation = typeof options.accountSettingsVersionHint === 'number'
            ? {}
            : await prepareAccountSettingsForDaemonSpawnIfNeeded(options.accountSettingsVersionHint);
        const preparedOptions = {
            ...options,
            ...accountSettingsPreparation,
        };
        const {
            sessionId,
            machineId: rawMachineId,
            directory: rawDirectory,
            backendTarget,
            resume,
            environmentVariables,
            connectedServices,
            connectedServicesUpdatedAt,
            agyAccountAssignmentV1,
            terminalAccountAssignmentV1,
            attachMetadataIdentityPolicy,
            permissionMode,
            permissionModeUpdatedAt,
            agentModeId,
            agentModeUpdatedAt,
            modelId,
            modelUpdatedAt,
            accountSettingsVersionHint,
            initialTranscriptAfterSeq,
            executionAuthorization,
            preferRequestedMachineTarget,
            preferScopedMachineRpc,
        } = preparedOptions;

        const machineTarget = readMachineControlTargetForSession(sessionId);
        const machineId = preferRequestedMachineTarget ? rawMachineId.trim() : machineTarget?.machineId ?? rawMachineId.trim();
        const directory = preferRequestedMachineTarget ? rawDirectory.trim() : machineTarget?.basePath ?? rawDirectory.trim();
        if (!machineId || !directory) {
            if (shouldPresentAsResuming) {
                storage.getState().clearSessionResuming(sessionId);
            }
            return {
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                errorMessage: t('files.sharedFolder.unavailableMessage'),
            };
        }

        // Every session opens as its CLI in a terminal, an older chat session too.
        if (
            !machineStartsNativeTerminalSessions({
                state: storage.getState(),
                machineId,
                serverId,
                activeServerId: storage.getState().profileScope?.serverId ?? null,
            })
        ) {
            if (shouldPresentAsResuming) {
                storage.getState().clearSessionResuming(sessionId);
            }
            return {
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                errorMessage: t('newSession.launchErrors.updateCli'),
            };
        }

        const parsedConnectedServicesRaw: SessionAuthoringValueV1['connectedServices'] | undefined =
            connectedServices === undefined
                ? undefined
                : (SessionAuthoringValueV1Schema.shape.connectedServices.parse(connectedServices) as SessionAuthoringValueV1['connectedServices']);
        const parsedConnectedServices = parsedConnectedServicesRaw == null ? undefined : parsedConnectedServicesRaw;
        const terminal = resolveTerminalSpawnOptions({ settings: storage.getState().settings, machineId });
        const params: ResumeHappySessionRpcParams = buildResumeHappySessionRpcParams({
            sessionId,
            directory,
            backendTarget,
            ...(terminal ? { terminal } : {}),
            ...(resume ? { resume } : {}),
            ...(environmentVariables ? { environmentVariables } : {}),
            ...(parsedConnectedServices !== undefined ? { connectedServices: parsedConnectedServices } : {}),
            ...(parsedConnectedServices !== undefined && typeof connectedServicesUpdatedAt === 'number' && Number.isFinite(connectedServicesUpdatedAt)
                ? { connectedServicesUpdatedAt }
                : {}),
            ...(agyAccountAssignmentV1 ? { agyAccountAssignmentV1 } : {}),
            ...(terminalAccountAssignmentV1 ? { terminalAccountAssignmentV1 } : {}),
            ...(attachMetadataIdentityPolicy ? { attachMetadataIdentityPolicy } : {}),
            ...(permissionMode ? { permissionMode } : {}),
            ...(typeof permissionModeUpdatedAt === 'number' ? { permissionModeUpdatedAt } : {}),
            ...(agentModeId ? { agentModeId } : {}),
            ...(typeof agentModeUpdatedAt === 'number' ? { agentModeUpdatedAt } : {}),
            ...(modelId ? { modelId } : {}),
            ...(typeof modelUpdatedAt === 'number' ? { modelUpdatedAt } : {}),
            ...(options.auditDiscussionMode ? { auditDiscussionMode: options.auditDiscussionMode } : {}),
            ...(typeof accountSettingsVersionHint === 'number' ? { accountSettingsVersionHint } : {}),
            ...(typeof initialTranscriptAfterSeq === 'number' ? { initialTranscriptAfterSeq } : {}),
            ...(executionAuthorization ? { executionAuthorization } : {}),
        });

        const result = await machineRpcWithConnectedServiceAuthAdmission<ResumeHappySessionRpcParams>({
            machineId,
            method: RPC_METHODS.SPAWN_HAPPY_SESSION,
            payload: params,
            serverId,
            timeoutMs: readSpawnSessionRpcTimeoutMsFromEnv(),
            ...(preferScopedMachineRpc ? { preferScoped: true } : {}),
        }, {
            backendTarget,
            connectedServices: parsedConnectedServices,
            terminalAccountAssignmentV1,
        });
        const normalizedResult = normalizeSpawnSessionResult(result);
        if (shouldPresentAsResuming) {
            if (normalizedResult.type === 'error') {
                storage.getState().clearSessionResuming(sessionId);
            } else {
                storage.getState().armSessionResumingFallback(sessionId);
            }
        }
        return normalizedResult;
    } catch (error) {
        if (shouldPresentAsResuming) {
            storage.getState().clearSessionResuming(options.sessionId);
        }
        if (error instanceof ConnectedServiceAuthSelectionUnsupportedError) {
            return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST, errorMessage: error.message };
        }
        if (isAccountSettingsScopeChangedDuringSpawnPreparationError(error)) {
            return {
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.ACCOUNT_SCOPE_CHANGED,
                errorMessage: t('newSession.launchErrors.accountChanged'),
            };
        }
        if (isRpcMethodNotAvailableError(error as any) || readSessionRpcErrorCode(error) === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) {
            return {
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE,
                errorMessage:
                    `Daemon RPC is not available (RPC method not available). ` +
                    `The daemon may be stopped, still starting, or not connected to the server.`,
            };
        }
        if (isSocketIoAckTimeoutError(error)) {
            return {
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
                errorMessage: t('newSession.sessionTimeout'),
            };
        }
        return {
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            errorMessage: error instanceof Error ? error.message : t('session.resumeFailed')
        };
    }
}

/**
 * Resume an inactive session by spawning a new CLI process that reconnects
 * to the existing Happy session and resumes the agent.
 */
export async function resumeSession(options: ResumeSessionOptions): Promise<ResumeSessionResult> {
    return await runResumeSession(options, 'explicit_resume');
}

/**
 * Allow a permission request
 */
export async function sessionAllow(
    sessionId: string,
    id: string,
    mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan',
    allowedTools?: string[],
    decision?: 'approved' | 'approved_for_session' | 'approved_execpolicy_amendment',
    execPolicyAmendment?: { command: string[] }
): Promise<void> {
    const request: SessionPermissionRequest = {
        id,
        approved: true,
        mode,
        allowedTools,
        decision,
        execPolicyAmendment
    };
    await sessionRpcWithPreferredSessionScope<void, SessionPermissionRequest>({
        sessionId,
        method: 'permission',
        payload: request,
    });
}

/**
 * Deny a permission request
 */
export async function sessionDeny(
    sessionId: string,
    id: string,
    mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan',
    allowedTools?: string[],
    decision?: 'denied' | 'abort',
    reason?: string,
): Promise<void> {
    const request: SessionPermissionRequest = { id, approved: false, mode, allowedTools, decision, reason };
    await sessionRpcWithPreferredSessionScope<void, SessionPermissionRequest>({
        sessionId,
        method: 'permission',
        payload: request,
    });

    // Best-effort local UX recovery: deny/abort decisions should immediately return
    // the session to non-thinking state even if lifecycle events arrive out of order.
    const session = storage.getState().sessions[sessionId];
    storage.getState().clearSessionOptimisticThinking(sessionId);
    storage.getState().clearSessionThinkingGrace(sessionId);
    if (!session || session.thinking !== true) {
        return;
    }

    storage.getState().applySessions([
        {
            ...session,
            thinking: false,
            updatedAt: nowServerMs(),
        },
    ]);
}

/**
 * Push provider meta updates to the CLI session without sending a user message.
 *
 * Deprecated: provider meta updates should be driven by account settings sync instead of ad-hoc session RPCs.
 */

export interface SessionStopResponse {
    success: boolean;
    message?: string;
    code?: import('./sessionStopContract').SessionStopResponseCode;
    recovery?: import('./sessionStopContract').SessionStopRecovery;
}

export async function sessionStopWithServerScope(
    sessionId: string,
    opts?: Readonly<{ serverId?: string | null }>,
): Promise<SessionStopResponse> {
    const stopResult = await stopSessionUsingCanonicalStrategy({
        sessionId,
        serverId: opts?.serverId ?? null,
    });
    if (stopResult.success) {
        return { success: true };
    }

    if (stopResult.reason === 'requested') {
        return {
            success: false,
            message: stopResult.message,
            code: 'session_stop_requested',
            recovery: stopResult.recovery,
        };
    }

    if (stopResult.reason === 'not_found') {
        return { success: false, message: stopResult.message, code: 'session_stop_not_found' };
    }

    if (stopResult.reason === 'control_unavailable') {
        return {
            success: false,
            message: stopResult.message,
            code: 'session_stop_control_unavailable',
            recovery: stopResult.recovery,
        };
    }

    return { success: false, message: stopResult.message, code: 'session_stop_failed' };
}

export interface SessionArchiveResponse {
    success: boolean;
    archivedAt?: number | null;
    message?: string;
    code?: string;
}


type ArchiveRequestParams = Readonly<{
    sessionId: string;
    serverId?: string | null;
    action: 'archive' | 'unarchive' | 'trash' | 'restore';
    signal?: AbortSignal;
}>;

function archiveRequestWithContext(params: ArchiveRequestParams): Promise<Response>;
function archiveRequestWithContext<T>(params: ArchiveRequestParams, consumeResponse: (response: Response) => Promise<T>): Promise<T>;
async function archiveRequestWithContext<T>(params: ArchiveRequestParams, consumeResponse?: (response: Response) => Promise<T>): Promise<Response | T> {
    const context = await resolveServerScopedSessionContext({
        serverId: params.serverId ?? resolvePreferredServerIdForSessionId(params.sessionId) ?? null,
    });
    const path = `/v2/sessions/${params.sessionId}/${params.action}`;
    const init: RequestInit = { method: 'POST', ...(params.signal ? { signal: params.signal } : {}) };

    if (context.scope === 'active') {
        return consumeResponse
            ? await apiSocket.request(path, init, consumeResponse)
            : await apiSocket.request(path, init);
    }

    const response = await runtimeFetchWithServerReachability({
        serverUrl: context.targetServerUrl,
        token: context.token,
        url: `${context.targetServerUrl}${path}`,
        init: {
            ...init,
            headers: {
                Authorization: `Bearer ${context.token}`,
            },
        },
        timeoutMs: context.timeoutMs,
        signal: params.signal,
    });
    return consumeResponse ? await consumeResponse(response) : response;
}

async function applyArchivedAtToLocalSession(sessionId: string, archivedAt: number | null, capturedServerId: string): Promise<void> {
    const serverId = resolveSessionArchiveServerId(capturedServerId);
    const updatedAt = nowServerMs();
    const session = storage.getState().sessions[sessionId];
    if (session && areServerProfileIdentifiersEquivalent(serverId, getActiveServerSnapshot().serverId)) {
        storage.getState().applySessions([
            {
                ...session,
                archivedAt,
                updatedAt,
            },
        ]);
        return;
    }

    storage.getState().applySessionListRenderablePatches([
        {
            sessionId,
            patch: {
                archivedAt,
                updatedAt,
            },
        },
    ], serverId);
}

export async function sessionArchiveWithServerScope(
    sessionId: string,
    opts?: Readonly<{ serverId?: string | null }> & SessionArchiveRequestOptions,
): Promise<SessionArchiveResponse> {
    try {
        const serverId = resolveSessionArchiveServerId(opts?.serverId ?? resolvePreferredServerIdForSessionId(sessionId));
        const archive = async (signal: AbortSignal): Promise<SessionArchiveResponse> => {
            try {
                throwIfSessionArchiveAborted(signal);
                const result = await archiveRequestWithContext({ sessionId, serverId, action: 'archive', signal }, async (response): Promise<SessionArchiveResponse> => {
                    if (!response.ok) {
                        const message = await response.text().catch(() => '');
                        throwIfSessionArchiveAborted(signal);
                        if (response.status === 409) {
                            return { success: false, message: t('sessionActionErrors.stopFirst'), code: 'session_active' };
                        }
                        return { success: false, message: message || t('sessionInfo.failedToArchiveSession') };
                    }
                    const json: unknown = await response.json().catch(() => null);
                    throwIfSessionArchiveAborted(signal);
                    const archivedAt = json !== null && typeof json === 'object' && 'archivedAt' in json && typeof json.archivedAt === 'number'
                        ? json.archivedAt
                        : null;
                    return { success: true, archivedAt };
                });
                throwIfSessionArchiveAborted(signal);
                if (result.success) {
                    await applyArchivedAtToLocalSession(sessionId, result.archivedAt ?? null, serverId);
                }
                return result;
            } catch (error) {
                // Fetch may replace the controller's timeout reason with a generic AbortError.
                throwIfSessionArchiveAborted(signal);
                throw error;
            }
        };
        // Stop-and-archive supplies one enclosing deadline across all 409 attempts. Direct archive
        // owns the same finite lifecycle here; a caller-provided signal never starts another timer.
        return opts?.signal
            ? await archive(opts.signal)
            : await withSessionArchiveDeadline(async ({ signal }) => await archive(signal));
    } catch (error) {
        if (error instanceof AsyncTimeoutError) return { success: false, code: 'session_archive_timeout' };
        return { success: false, message: error instanceof Error ? error.message : 'Unknown error' };
    }
}

export async function sessionUnarchiveWithServerScope(
    sessionId: string,
    opts?: Readonly<{ serverId?: string | null }>,
): Promise<SessionArchiveResponse> {
    try {
        const serverId = resolveSessionArchiveServerId(opts?.serverId ?? resolvePreferredServerIdForSessionId(sessionId));
        const response = await archiveRequestWithContext({ sessionId, serverId, action: 'unarchive' });
        if (!response.ok) {
            const message = await response.text().catch(() => '');
            return { success: false, message: message || t('sessionInfo.failedToUnarchiveSession') };
        }
        await response.json().catch(() => null);
        await applyArchivedAtToLocalSession(sessionId, null, serverId);
        return { success: true, archivedAt: null };
    } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : 'Unknown error' };
    }
}

type ProviderCopyChange = 'trash' | 'restore' | 'delete';
type ProviderCopyOutcome = Readonly<{ success: true; changed: boolean }> | Readonly<{ success: false; message: string }>;

/**
 * A session linked to a provider session (direct storage) keeps its conversation on the machine. Trashing,
 * restoring and deleting the session do the same to that provider copy first, so the machine and the list
 * stay in sync; when the machine cannot confirm the change, the Happier session is left as it was.
 * `metadata` is passed for a session that is not in the store (one in the trash).
 *
 * Deleting for good lets a provider that cannot delete its copy keep the Happier-only delete. Trash and restore
 * proceed without the machine only when the machine says the provider keeps no copy it could move
 * (`unsupported`): any other negative answer (a runner still live, a timeout, an offline machine) refuses.
 */
async function changeLinkedProviderSession(
    change: ProviderCopyChange,
    sessionId: string,
    serverId: string | null,
    metadata?: unknown,
): Promise<ProviderCopyOutcome> {
    const link = readDirectSessionLink(metadata ?? storage.getState().sessions[sessionId]?.metadata);
    if (!link) return { success: true, changed: false };
    const request = {
        machineId: link.machineId,
        providerId: link.providerId,
        source: link.source,
        remoteSessionId: link.remoteSessionId,
    };
    try {
        const response = change === 'trash'
            ? await machineDirectSessionCandidateTrash({ ...request, sessionId }, { serverId })
            : change === 'restore'
                ? await machineDirectSessionCandidateRestore(request, { serverId })
                : await machineDirectSessionCandidateDelete(request, { serverId });
        if (response.ok) return { success: true, changed: true };
        const keepsNoCopy = change === 'delete'
            ? response.errorCode === 'provider_unavailable' || response.errorCode === 'invalid_request'
            : (response as { unsupported?: unknown }).unsupported === true;
        if (keepsNoCopy) {
            log.log(`[sessionTrash] left the provider session of ${sessionId} alone (${change}): ${response.errorCode}: ${response.error}`);
            return { success: true, changed: false };
        }
        return { success: false, message: response.error };
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Failed to change the provider session',
        };
    }
}

export async function sessionDeleteWithServerScope(
    sessionId: string,
    opts?: Readonly<{ serverId?: string | null; metadata?: unknown }>,
): Promise<{ success: boolean; message?: string }> {
    const providerDeletion = await changeLinkedProviderSession('delete', sessionId, opts?.serverId ?? null, opts?.metadata);
    if (!providerDeletion.success) return { success: false, message: providerDeletion.message };

    const context = await resolveServerScopedSessionContext({ serverId: opts?.serverId ?? null });
    try {
        if (context.scope === 'active') {
            const response = await apiSocket.request(`/v1/sessions/${sessionId}`, { method: 'DELETE' });
            if (response.ok) {
                await response.json().catch(() => null);
                return { success: true };
            }
            const error = await response.text().catch(() => '');
            return { success: false, message: error || t('sessionInfo.failedToDeleteSession') };
        }

        const response = await runtimeFetchWithServerReachability({
            serverUrl: context.targetServerUrl,
            token: context.token,
            url: `${context.targetServerUrl}/v1/sessions/${sessionId}`,
            init: {
                method: 'DELETE',
                headers: {
                    Authorization: `Bearer ${context.token}`,
                },
            },
        });
        if (response.ok) {
            await response.json().catch(() => null);
            return { success: true };
        }
        const error = await response.text().catch(() => '');
        return { success: false, message: error || t('sessionInfo.failedToDeleteSession') };
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Unknown error',
        };
    }
}

type TrashServerResult = Readonly<{ success: boolean; message?: string }>;

/**
 * The server half of trash and restore. A trash request waits for a session that is still winding down
 * (409 `session-active`) the way archive does, within the same deadline.
 */
async function requestTrashTransition(
    sessionId: string,
    serverId: string | null,
    action: 'trash' | 'restore',
): Promise<TrashServerResult> {
    // The body is read inside the request's consumer callback, so the deadline also covers a stalled body.
    const attempt = async (signal?: AbortSignal): Promise<TrashServerResult & { sessionActive?: boolean }> => (
        await archiveRequestWithContext({ sessionId, serverId, action, ...(signal ? { signal } : {}) }, async (response) => {
            if (response.ok) {
                await response.json().catch(() => null);
                return { success: true } as const;
            }
            const message = await response.text().catch(() => '');
            if (response.status === 409) return { success: false, sessionActive: true, message: t('sessionInfo.stopSessionStillRunning') } as const;
            return { success: false, message: message || t(action === 'trash' ? 'sessionInfo.failedToDeleteSession' : 'sessionActionErrors.restoreFailed') } as const;
        })
    );
    try {
        if (action === 'restore') return await attempt();
        return await withSessionArchiveDeadline(async ({ signal, deadlineMs, retryActiveSession }) => {
            let result = await attempt(signal);
            while (retryActiveSession && result.sessionActive && Date.now() < deadlineMs) {
                await delay(Math.min(200, Math.max(0, deadlineMs - Date.now())));
                if (signal.aborted || Date.now() >= deadlineMs) break;
                result = await attempt(signal);
            }
            return result;
        });
    } catch (error) {
        if (error instanceof AsyncTimeoutError) return { success: false, message: t('sessionInfo.stopSessionStillRunning') };
        return { success: false, message: error instanceof Error ? error.message : 'Unknown error' };
    }
}

type SessionServerPresence = 'present' | 'absent' | 'unknown';

/**
 * Asks the server whether the session is still listed for its owner. A trashed (or deleted) session answers 404,
 * so `absent` after a trash means the trash committed even if its reply was lost. Anything else unreadable is `unknown`.
 */
async function readSessionServerPresence(sessionId: string, serverId: string | null): Promise<SessionServerPresence> {
    const classify = async (response: Response): Promise<SessionServerPresence> => (
        response.status === 404 ? 'absent' : response.ok ? 'present' : 'unknown'
    );
    try {
        return await requestSessionDetailFromServer(sessionId, serverId, classify);
    } catch {
        return 'unknown';
    }
}

/** GET of the session's detail on its server (the open one over the socket, another one over its URL); `consume` reads the response. */
async function requestSessionDetailFromServer<T>(
    sessionId: string,
    serverId: string | null,
    consume: (response: Response) => Promise<T>,
): Promise<T> {
    const context = await resolveServerScopedSessionContext({ serverId });
    const path = `/v2/sessions/${sessionId}`;
    if (context.scope === 'active') {
        return await apiSocket.request(path, { method: 'GET' }, consume);
    }
    const response = await runtimeFetchWithServerReachability({
        serverUrl: context.targetServerUrl,
        token: context.token,
        url: `${context.targetServerUrl}${path}`,
        init: { method: 'GET', headers: { Authorization: `Bearer ${context.token}` } },
        timeoutMs: context.timeoutMs,
    });
    return await consume(response);
}

/**
 * Whether the server lists the session as running right now: the server's own answer, not this device's copy
 * of it (which can lag behind a stop). `null` when the server cannot say (unreachable, refused, or the session is gone).
 */
export async function sessionServerActiveState(
    sessionId: string,
    opts?: Readonly<{ serverId?: string | null }>,
): Promise<boolean | null> {
    const serverId = opts?.serverId ?? resolvePreferredServerIdForSessionId(sessionId) ?? null;
    try {
        return await requestSessionDetailFromServer(sessionId, serverId, async (response) => {
            if (!response.ok) return null;
            const body = await response.json().catch(() => null) as { session?: { active?: unknown } } | null;
            const active = body?.session?.active;
            return typeof active === 'boolean' ? active : null;
        });
    } catch {
        return null;
    }
}

/** Puts the machine copy back the way it was after the server step failed; best effort, the server error is what the caller shows. */
async function compensateProviderCopy(
    change: 'trash' | 'restore',
    sessionId: string,
    serverId: string | null,
    metadata: unknown,
): Promise<void> {
    const undone = await changeLinkedProviderSession(change, sessionId, serverId, metadata);
    if (!undone.success) {
        log.log(`[sessionTrash] could not undo the provider change of ${sessionId} (${change}): ${undone.message}`);
    }
}

/**
 * Delete a session the way the Delete action does: it goes to the trash (回收站) for
 * `SESSION_TRASH_RETENTION_DAYS` days and can be restored. The provider copy of a linked session is moved
 * aside on its machine first; when the machine cannot do that the session stays where it was, and when the
 * server then refuses, the machine copy is put back.
 */
export async function sessionTrashWithServerScope(
    sessionId: string,
    opts?: Readonly<{ serverId?: string | null }>,
): Promise<{ success: boolean; message?: string }> {
    const serverId = opts?.serverId ?? resolvePreferredServerIdForSessionId(sessionId) ?? null;
    const metadata = storage.getState().sessions[sessionId]?.metadata;
    const providerChange = await changeLinkedProviderSession('trash', sessionId, serverId, metadata);
    if (!providerChange.success) return { success: false, message: providerChange.message };
    const result = await requestTrashTransition(sessionId, serverId, 'trash');
    if (result.success || !providerChange.changed) return result;
    // A failed request may still have committed (its reply lost): ask before undoing the machine copy.
    switch (await readSessionServerPresence(sessionId, serverId)) {
        case 'absent':
            return { success: true };
        case 'present':
            await compensateProviderCopy('restore', sessionId, serverId, metadata);
            return result;
        case 'unknown':
            // Keep the machine entry: the daemon's hourly reconciliation restores the copy if the trash did not commit.
            return { success: false, message: t('sessionTrash.resultPending') };
    }
}

/**
 * Put a trashed session back. The machine's provider copy comes back first, so a machine that is offline
 * leaves the session in the trash (with the error shown) rather than listed without its conversation; when
 * the server then refuses, the machine copy goes back to the trash.
 */
export async function sessionRestoreFromTrashWithServerScope(
    sessionId: string,
    opts?: Readonly<{ serverId?: string | null; metadata?: unknown }>,
): Promise<{ success: boolean; message?: string }> {
    const serverId = opts?.serverId ?? resolvePreferredServerIdForSessionId(sessionId) ?? null;
    const providerChange = await changeLinkedProviderSession('restore', sessionId, serverId, opts?.metadata);
    if (!providerChange.success) return { success: false, message: providerChange.message };
    const result = await requestTrashTransition(sessionId, serverId, 'restore');
    if (result.success || !providerChange.changed) return result;
    switch (await readSessionServerPresence(sessionId, serverId)) {
        case 'present':
            // The restore committed (its reply was lost): the machine copy is already where it belongs.
            return { success: true };
        case 'absent':
            await compensateProviderCopy('trash', sessionId, serverId, opts?.metadata);
            return result;
        case 'unknown':
            // Put the copy back in the trash either way: if the restore did commit, the daemon's reconciliation heals it.
            await compensateProviderCopy('trash', sessionId, serverId, opts?.metadata);
            return { success: false, message: t('sessionTrash.resultPending') };
    }
}

interface SessionRenameResponse {
    success: boolean;
    message?: string;
}

/**
 * Rename a session by updating its metadata summary
 * This updates the session title displayed in the UI
 */
export async function sessionRename(
    sessionId: string,
    title: string,
    options?: Readonly<{ serverId?: string | null }>,
): Promise<SessionRenameResponse> {
    try {
        const sid = String(sessionId ?? '').trim();
        const normalizedTitle = String(title ?? '').trim();
        if (!sid || !normalizedTitle) {
            return { success: false, message: 'invalid_parameters' };
        }

        const sync = getSyncSingleton();
        const updatedAt = Date.now();

        await sync.patchSessionMetadataWithRetry(
            sid,
            (metadata: Metadata) => ({
                ...(metadata ?? {}),
                summary: { text: normalizedTitle, updatedAt },
            }),
            { serverId: options?.serverId ?? null },
        );

        return { success: true };
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

// Export types for external use
export type {
    SessionRenameResponse
};
