import Constants from 'expo-constants';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { type AuthCredentials } from '@/auth/storage/tokenStorage';
import {
    ClientVersionCheckRequestV1Schema,
    ClientVersionCheckResponseV1Schema,
    isRecoveredHistoryTranscriptObservationProvenance,
    projectSessionMetadataForWire,
    readPendingLocalId,
    type DirectTranscriptRawMessageV1,
    type DirectTranscriptTruncationReason,
    resolveDirectTranscriptContinuation,
} from '@piggercode/protocol';
import { readCurrentUiClientCompatibilityDeclaration } from '@/sync/runtime/clientCompatibility/uiClientCompatibility';
import { applyUiClientUpgradeRequired } from '@/sync/runtime/clientCompatibility/uiClientUpgradeRequired';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { Encryption } from '@/sync/encryption/encryption';
import {
    clearActiveViewingSessionsForServerScopeReset,
    getActiveViewingSessionId,
    getVisibleSessionIds,
} from '@/sync/domains/session/activeViewingSession';
import { storage } from './domains/state/storage';
import type { ApiEphemeralActivityUpdate } from './api/types/apiTypes';
import { Session, MetadataSchema, type Metadata } from './domains/state/storageTypes';
import { InvalidateSync } from '@/utils/sessions/sync';
import { PauseController } from '@/utils/timing/pauseController';
import {
    invalidateAllServerReachabilitySupervisors,
    setServerReachabilityNetworkAllowed,
    stopServerReachabilitySupervisors,
} from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { bindManagedConnectionStateToRealtimeStore } from '@/sync/runtime/connectivity/bindManagedConnectionStateToRealtimeStore';
import { isTerminalAuthError } from '@/sync/runtime/connectivity/authErrors';
import { applyInitialAppStateConnectivityGate } from '@/sync/runtime/connectivity/appStateConnectivityGate';
import { loadSyncTuning, type SyncTuning } from '@/sync/runtime/syncTuning';
import {
    computeSessionMessagesPaginationUpdateFromPage,
    type SessionMessagesPaginationState,
} from '@/sync/runtime/sessionMessagesPagination';
import {
    applyTailDiscontinuityOpaqueForwardPage,
    openTailDiscontinuityFromSnapshot,
    openTailDiscontinuityFromOpaqueSnapshot,
    type SessionMessagesTailDiscontinuity,
} from '@/sync/runtime/sessionMessagesTailDiscontinuity';
import {
    acknowledgeStaleTranscriptRepair,
    acknowledgeTranscriptGap,
    clearDeferredTranscriptStateForSession,
    createDeferredTranscriptState,
    hasStaleTranscriptMarkers,
    markDeferredTranscriptRemoteSeq,
    markTranscriptDeferred,
    markTranscriptGap,
    markTranscriptStale,
    readDeferredTranscriptDurableSeq,
    readStaleTranscriptMessageIds,
    readStaleTranscriptMessageSeqs,
    readStaleTranscriptMinSeq,
    readTranscriptGap,
    type DeferredTranscriptMarker,
    type DeferredTranscriptState,
} from '@/sync/domains/session/realtime/deferredTranscriptState';
import {
    clearDeferredSessionStateHydration,
    createDeferredSessionStateHydrationState,
    hasDeferredSessionStateHydration,
    markSessionStateHydrationDeferred,
    type DeferredSessionStateHydrationState,
} from '@/sync/domains/session/realtime/deferredSessionStateHydration';
import { normalizeSessionListAttentionPromotionMode } from '@/sync/domains/session/listing/attentionPromotion/sessionListAttentionPromotion';
import {
    buildSessionOrganizationProjection,
    buildSessionOrganizationSnapshotFromProjection,
    listSessionOrganizationRequiredHydrationSessionIds,
    type SessionOrganizationProjection,
} from '@/sync/domains/session/organization';
import { fetchAndApplySessionOrganizationSnapshot } from '@/sync/ops/sessionOrganization';
import { createSessionListOrganizationSnapshotRequest } from '@/sync/engine/sessions/sessionListOrganizationSnapshotRequest';
import { ActivityUpdateAccumulator, type ActivityUpdateAccumulatorFlushOptions } from './reducer/activityUpdateAccumulator';
import { MachineActivityAccumulator, type MachineActivityUpdate } from './reducer/machineActivityAccumulator';
import { Platform, AppState } from 'react-native';
import { NormalizedMessage } from './typesRaw';
import { Settings } from './domains/settings/settings';
import {
    resolveUiClientEncryptionRequirement,
} from './domains/settings/clientEncryptionRequirement';
import { profileDefaults } from './domains/profiles/profile';
import {
    loadSessionMaterializedMaxSeqById,
    saveSessionMaterializedMaxSeqById,
    loadChangesCursor,
    loadDirectSessionTailCursor,
    loadPendingSettings,
    loadProfile as loadPersistedProfile,
    pruneStaleInstanceChangesCursors,
    saveDirectSessionTailCursor,
    type ChangesCursorScope,
} from './domains/state/persistence';
import {
    loadPendingAccountSettings,
    savePendingAccountSettings,
} from './domains/state/accountSettingsPersistence';
import {
    listPendingOutboxSessionIds,
} from './domains/state/pendingOutboxPersistence';
import {
    deletePersistedSessionViewport,
    loadPersistedSessionViewports,
} from './domains/state/sessionViewportPersistence';
import { sessionViewportStorageKey } from './domains/state/sessionLocalStateKeys';
import { getActiveServerAccountScope } from './domains/scope/activeServerAccountScope';
import {
    areServerAccountScopesEqual,
    createServerAccountScope,
    serverAccountScopeKeySuffix,
    type ServerAccountScope,
} from './domains/scope/serverAccountScope';
import {
    areAccountSettingsScopesEqual,
    createAccountSettingsScope,
    type AccountSettingsScope,
} from './domains/settings/scope/accountSettingsScope';

type LoadOlderMessagesOptions = Readonly<{
    limit?: number;
}>;

class PendingOutboxSessionNotHydratedError extends Error {}

type ResolvedPendingQueueOwnerContext = Readonly<{
    outboxScope: ServerAccountScope;
    request: (path: string, init?: RequestInit) => Promise<Response>;
    enqueueEncryption: PendingQueueEncryption;
    readEncryption: PendingQueueReadEncryption;
}>;

import { createSyncGenerationGuard } from './domains/scope/syncGenerationGuard';
import {
    clearWarmCacheAccountScope,
    loadMachineDisplayWarmCacheEntries,
    loadSessionListWarmCacheEntries,
    loadSessionOrganizationWarmCacheSnapshot,
    readPersistedSessionListWarmCacheEntries,
    resolveWarmCacheAccountScope,
    saveSessionOrganizationWarmCacheSnapshot,
    setWarmCacheAccountScope,
} from './domains/state/warmCachePersistence';
import {
    buildMachineDisplayCacheEntriesFromRenderables,
    buildMachineDisplayRenderableFromCacheEntry,
    buildSessionListCacheEntriesFromRenderables,
    buildSessionListRenderableFromCacheEntry,
} from './domains/state/warmCacheAdapters';
import {
    isTerminalTaskLifecycleEventType,
    type TaskLifecycleEvent,
} from '@/sync/engine/sessions/taskLifecycle';
import { parseToken } from '@/utils/auth/parseToken';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { isTauriDesktop } from '@/utils/platform/tauri';
import { getActiveServerSnapshot } from './domains/server/serverRuntime';
import {
    areServerProfileIdentifiersEquivalent,
    getServerProfileById,
    getServerProfileLegacyServerIds,
} from './domains/server/serverProfiles';
import { migratePendingSetupIntentScopes } from './domains/pending/pendingSetupIntent';
import { migratePendingTerminalConnectScopes } from './domains/pending/pendingTerminalConnect';
import { migratePendingNotificationActionScopes } from './domains/pending/pendingNotificationAction';
import { migratePendingNotificationNavScopes } from './domains/pending/pendingNotificationNav';
import { setActiveServerSessionListCache } from './store/sessionListCache';
import { config } from '@/config';
import { log } from '@/log';
import { t } from '@/text';
import { scmStatusSync } from '@/scm/scmStatusSync';
import { ingestWorkspaceMutationMessages } from '@/scm/refresh/workspaceMutationIngestionRuntime';
import { projectManager } from './runtime/orchestration/projectManager';
import { clearMountedSessionRealtimeScmConsumerScopes } from './runtime/sessionRealtimeScmConsumers';
import { notifyActivityReady } from '@/activity/notifications/runtime/activityLocalNotificationBus';
import { Message } from './domains/messages/messageTypes';
import { nowServerMs } from './runtime/time';
import { computeNextReadStateV1 } from './domains/state/readStateV1';
import { updateSessionMetadataWithRetry as updateSessionMetadataWithRetryRpc } from './domains/session/metadata/updateSessionMetadataWithRetry';
import type { DecryptedArtifact } from './domains/artifacts/artifactTypes';
import { getUserProfile } from './api/social/apiFriends';
import { UserProfile } from './domains/social/friendTypes';
import { HappyError } from '@/utils/errors/errors';
import {
    createAccountSettingsFailedStatus,
    createAccountSettingsIdleStatus,
    createAccountSettingsRetryingStatus,
    createAccountSettingsSyncedStatus,
} from './domains/settings/accountSettingsSyncStatus';
import { dbgSettings, warnSettings } from './domains/settings/debugSettings';
import { stripLocalOnlyAccountSettings } from './domains/settings/localOnlyAccountSettings';
import { decryptSecretValueWithKeys, deriveSettingsSecretsKeySet, encryptSecretString } from './encryption/secretSettings';
import { scheduleDebouncedPendingSettingsFlush } from './engine/pending/pendingSettings';
import {
    applySettingsLocalDelta,
    syncSettings as syncSettingsEngine,
    type AccountSettingExclusiveUpdate,
    type SyncSettingsParams,
} from './engine/settings/syncSettings';
import { removeCommittedPendingSettings } from './engine/settings/writeback/accountSettingsRawDeltaMerge';
import {
    prepareAccountSettingsForDaemonSpawn as prepareAccountSettingsForDaemonSpawnEngine,
    type PreparedAccountSettingsForDaemonSpawn,
} from './engine/settings/prepareAccountSettingsForDaemonSpawn';
import { registerAccountSettingsDaemonSpawnPreparation } from './ops/accountSettingsDaemonSpawnPreparation';
import { fetchChanges, fetchCurrentChangesCursor } from './api/session/apiChanges';
import {
    resolveWebSyncClientIdentity,
    type WebSyncClientIdentity,
} from '@/sync/runtime/webSyncClientIdentity';
import { decideChangesCursorCheckpoint } from '@/sync/runtime/orchestration/changesCursorCheckpoint';
import {
    evaluateSafeCursorLagTripwire,
    rememberBlockedCursorLag,
    type SafeCursorLagTripwireState,
} from '@/sync/runtime/orchestration/safeCursorLagTripwire';
import { runWithInFlightDedupe } from '@/sync/runtime/orchestration/runWithInFlightDedupe';
import { createTaskLimiter, runTasksWithLimit } from '@/sync/runtime/orchestration/runTasksWithLimit';
import { readServerFetchWriteTimeoutMs } from '@/sync/runtime/connectivity/serverReachabilityTuning';
import {
    emitSyncPerformanceSummaryToConsole,
    installSyncPerformanceTelemetryGlobal,
    syncPerformanceTelemetry,
} from '@/sync/runtime/syncPerformanceTelemetry';
import {
    createJsThreadLagTelemetry,
    type JsThreadLagTelemetry,
} from '@/sync/runtime/performance/jsThreadLagTelemetry';
import {
    installSyncReliabilityTelemetryGlobal,
    syncReliabilityTelemetry,
} from '@/sync/runtime/syncReliabilityTelemetry';
import { decideMessageCatchUpPolicy } from '@/sync/runtime/orchestration/messageCatchUpPolicy';
import { installSessionRealtimeTranscriptSuppressionGlobal } from '@/sync/runtime/sessionRealtimeTranscriptSuppression';
import { resolveSessionLiveConsumption } from '@/sync/runtime/sessionLiveConsumption';
import {
    readMountedSessionTranscriptConsumerSessionIdsForRetention,
    subscribeSessionTranscriptConsumerReleases,
} from '@/sync/runtime/sessionRealtimeTranscriptConsumers';
import {
    createSessionTranscriptRetentionController,
    type SessionTranscriptRetentionController,
} from './engine/sessions/sessionTranscriptRetention';
import { applyMessageCatchUpDecision } from '@/sync/runtime/orchestration/applyMessageCatchUpDecision';
import { readDirectSessionLink, type DirectSessionLink } from '@/sync/domains/session/directSessions/readDirectSessionLink';
import { useSessionTrashStore } from '@/sync/domains/session/trash/sessionTrashStore';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { normalizeDirectTranscriptMessages } from '@/sync/runtime/directSessions/normalizeDirectTranscriptMessages';
import { resolvePreferredServerIdForSessionId } from '@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId';
import { resolveServerIdForSessionIdFromLocalCache } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache';
import { emitSessionMetadataUpdateWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/emitSessionMetadataUpdateWithServerScope';
import { fetchSessionByIdWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/fetchSessionByIdWithServerScope';
import type {
    EnsureSessionVisibleForRouteResult,
    SessionRouteHydrationMissingCause,
    SessionRouteHydrationRetryCause,
} from '@/sync/domains/session/sessionRouteHydrationState';
import {
    createSessionRequestForResolvedServerScope,
    createSessionRequestWithServerScope,
    resolveSessionRequestForServerAccountScope,
} from '@/sync/runtime/orchestration/serverScopedRpc/createSessionRequestWithServerScope';
import { resolveServerScopedSessionContext } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedSessionContext';
import { resolveScopedPendingSessionEncryption } from '@/sync/runtime/orchestration/serverScopedRpc/resolveScopedPendingSessionEncryption';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import {
    machineDirectSessionTranscriptPage,
    machineDirectSessionTranscriptReadAfter,
} from '@/sync/ops/machineDirectSessions';
import { createArtifactViaApi, fetchAndApplyArtifactsList, fetchArtifactWithBodyFromApi, updateArtifactViaApi, type ArtifactDataKeyCache } from './engine/artifacts/syncArtifacts';
import { fetchAndApplyFeed } from './engine/social/syncFeed';
import { fetchAndApplyFriends } from './engine/social/syncFriends';
import { fetchAndApplyProfile, registerPushTokenIfAvailable } from './engine/account/syncAccount';
import { fetchAndApplyMachines, readMachinesOnce, type MachineDataKeyCacheEntry } from './engine/machines/syncMachines';
import { fetchAndApplyAutomations } from './engine/automations/syncAutomations';
import { fetchAndApplyAccountPets } from './engine/pets/syncAccountPets';
import { applyPlannedChangeActions } from './runtime/orchestration/changesApplier';
import { runSocketReconnectCatchUpViaChanges } from './runtime/orchestration/socketReconnectViaChanges';
import {
    SessionDraftRuntimeHydrationGate,
    materializeSessionDraftSocketWake,
    parseSessionDraftSocketWake,
} from './runtime/orchestration/sessionDraftSyncRuntime';
import { verifyChangesCursorMaterializationProofs } from './runtime/orchestration/cursorMaterializationDetector';
import { fetchAndApplySessionFolderAssignments } from '@/sync/ops/sessionOrganization';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { isRuntimeFeatureEnabled } from '@/sync/domains/features/featureDecisionInputs';
import { fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import { createApiSessionDraftsTransport } from '@/sync/api/account/apiSessionDrafts';
import { createSessionDraftCipher } from '@/sync/encryption/sessionDraftEncryption';
import {
    configureSessionDraftRepository,
    ensureSessionDraftRepositoryHydrated,
    materializeExactSessionDraft,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { migrateLegacySessionDrafts } from '@/sync/domains/input/drafts/sessionDraftLegacyMigration';
import { serverFetch } from './http/client';
import { logNativeUpdateFetchFailure } from '@/sync/runtime/nativeUpdate/logNativeUpdateFetchFailure';
import { fetchAndApplySessions, fetchAndApplyMessages, fetchAndApplyNewerMessages, handleDeleteSessionSocketUpdate, repairInvalidReadStateV1 as repairInvalidReadStateV1Engine } from './engine/sessions/syncSessions';
import { fetchAndApplyTranscriptRepair } from './engine/sessions/fetchAndApplyTranscriptRepair';
import {
    buildSessionListFetchHydrationTelemetryFields,
    type SessionListFetchHydrationTelemetrySource,
} from './engine/sessions/sessionListHydrationTelemetry';
import { normalizeSessionListHydrationSessionIds } from './engine/sessions/sessionListHydrationPriority';
import {
    fetchUserMessageHistoryPage,
    USER_MESSAGE_HISTORY_REMOTE_PAGE_SIZE,
    type FetchUserMessageHistoryPageResult,
} from './engine/sessions/fetchUserMessageHistoryPage';
import {
    enqueuePendingMessageV2,
    fetchAndApplyPendingMessagesV2,
    replayPersistedPendingOutboxForSession,
    retryPendingOutboxOperationV2,
    setPendingMessageSendState,
    type PendingMessageEnqueueResultV2,
    type PendingQueueEncryption,
    type PendingQueueReadEncryption,
} from './engine/pending/pendingQueueV2';
import { createPendingQueueRequest } from './engine/pending/createPendingQueueRequest';
import { resolvePendingInputServerWireMode } from './engine/pending/pendingInputServerWireContract';
import {
    pendingOutboxProjectionIdentityKey,
} from './engine/pending/pendingOutboxProjectionIdentity';
import { flushActivityUpdates as flushActivityUpdatesEngine, flushMachineActivityUpdates as flushMachineActivityUpdatesEngine, handleEphemeralSocketUpdate, handleSocketUpdate, resetSocketSessionProjectionStateForServerScope } from './engine/socket/socket';
import { actionOperationStore } from './domains/actionOperations/actionOperationStore';
import { openActionOperationRevisionEphemeral } from './domains/actionOperations/actionOperationEphemeral';

const SESSION_LIST_BACKGROUND_HYDRATION_SCROLL_SETTLE_MS = 180;
const WEB_INITIAL_SESSION_MESSAGES_PAGE_SIZE = 12;

/**
 * How long a successful `/v1/version` answer stays fresh.
 *
 * The answer depends on the installed app version and the server's published minimum, neither of
 * which can change while this process is foregrounded, so a burst of app switches asked the same
 * question repeatedly. Longer than the 30 s machines window because the fact is far less volatile,
 * and short enough that an `upgrade-required` transition is still picked up in the same sitting.
 */
const NATIVE_UPDATE_CHECK_STALE_MS = 15 * 60_000;

export type SessionViewportSource = 'default' | 'observed';

export type SessionViewportAnchorKind = 'message' | 'toolGroup' | 'item';

export type SessionViewportAnchorSnapshot = Readonly<{
    kind: SessionViewportAnchorKind;
    messageId?: string | null;
    /** Message seq stamped at persistence time; present on hydrated anchors (identity-first restore). */
    seq?: number | null;
    itemId: string;
    itemOffsetPx: number;
    capturedAtMs: number;
}>;

export type SessionViewportSnapshot = Readonly<{
    isPinned: boolean;
    offsetY: number;
    anchor?: SessionViewportAnchorSnapshot | null;
    lastUpdatedAt: number;
    source: SessionViewportSource;
}>;

type SessionMessagesScope = 'main' | 'sidechain';

function hasAuthoritativeSessionRouteData(session: Session | null | undefined): boolean {
    return Boolean(session?.metadata != null);
}

function recordTerminalAuthSyncError(
    error: unknown,
    options?: Readonly<{
        serverId?: string | null;
    }>,
): void {
    const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
    const scopedServerId = String(options?.serverId ?? '').trim();
    const serverId = scopedServerId || activeServerId;
    storage.getState().setSyncError({
        message: error instanceof Error ? error.message : t('errors.signInRequired'),
        retryable: false,
        kind: 'auth',
        at: Date.now(),
        ...(serverId ? { serverId } : {}),
    });
}

function normalizeScopedServerId(value: unknown): string | undefined {
    const serverId = String(value ?? '').trim();
    return serverId || undefined;
}

function isKnownServerId(serverId: string, activeServerId: string): boolean {
    return areServerProfileIdentifiersEquivalent(serverId, activeServerId) || getServerProfileById(serverId) !== null;
}

function resolveMessageRouteHydrationServerId(sessionId: string, explicitServerIdRaw: unknown): string | undefined {
    const activeServerId = normalizeScopedServerId(getActiveServerSnapshot().serverId);
    const explicitServerId = normalizeScopedServerId(explicitServerIdRaw);
    if (explicitServerId && activeServerId && isKnownServerId(explicitServerId, activeServerId)) {
        return explicitServerId;
    }

    const cachedServerId = normalizeScopedServerId(resolveServerIdForSessionIdFromLocalCache(sessionId));
    if (cachedServerId && activeServerId && isKnownServerId(cachedServerId, activeServerId)) {
        return cachedServerId;
    }

    return activeServerId;
}

function createEnsureSessionVisibleAvailableResult(
    sessionId: string,
    serverId?: string,
): EnsureSessionVisibleForRouteResult {
    return serverId
        ? { kind: 'available', sessionId, serverId }
        : { kind: 'available', sessionId };
}

function createEnsureSessionVisibleMissingResult(
    sessionId: string,
    cause: SessionRouteHydrationMissingCause,
    serverId?: string,
): EnsureSessionVisibleForRouteResult {
    return serverId
        ? { kind: 'missing', sessionId, serverId, cause }
        : { kind: 'missing', sessionId, cause };
}

function createEnsureSessionVisibleRetryableResult(
    sessionId: string,
    cause: SessionRouteHydrationRetryCause,
    serverId?: string,
): EnsureSessionVisibleForRouteResult {
    return serverId
        ? { kind: 'retryable_failure', sessionId, serverId, cause }
        : { kind: 'retryable_failure', sessionId, cause };
}

function mapSessionByIdTerminalCodeToMissingCause(code: string): SessionRouteHydrationMissingCause | null {
    if (code === 'not_found' || code === 'unauthorized' || code === 'forbidden') {
        return code;
    }
    return null;
}

function mapSessionByIdRetryableCodeToCause(code: string): SessionRouteHydrationRetryCause {
    if (code === 'network_error') {
        return 'server_unavailable';
    }
    if (code === 'session_encryption_not_found') {
        return 'decrypting';
    }
    return 'unknown';
}

function classifyRouteHydrationErrorCause(error: unknown): SessionRouteHydrationRetryCause {
    if (error instanceof Error) {
        if (
            error.name === 'ServerFetchConnectivityTimeoutError'
            || error.name === 'ServerFetchAbortedForServerSwitchError'
        ) {
            return 'server_unavailable';
        }
    }
    return 'unknown';
}

function createSessionRouteHydrationInFlightKey(sessionId: string, serverId?: string): string {
    return `${serverId ?? ''}\n${sessionId}`;
}

type FetchSessionsOptions = Readonly<{
    awaitSessionListHydration?: boolean;
    requiredHydrationSessionIds?: ReadonlyArray<string>;
    prioritizeSessionIds?: ReadonlyArray<string>;
    hydrationTelemetrySource?: SessionListFetchHydrationTelemetrySource;
    mode?: 'replace' | 'append';
}>;

type FetchArchivedSessionsOptions = Readonly<{
    mode?: 'replace' | 'append';
}>;

function canShareFetchSessionsInFlight(options?: FetchSessionsOptions): boolean {
    return options?.awaitSessionListHydration !== true
        && (options?.requiredHydrationSessionIds?.length ?? 0) === 0
        && (options?.prioritizeSessionIds?.length ?? 0) === 0
        && options?.mode !== 'append';
}

type SessionOrganizationSyncState = Pick<
    ReturnType<typeof storage.getState>,
    | 'sessionOrganizationSchemaVersionByServerId'
    | 'sessionOrganizationSnapshotVersionByServerId'
    | 'sessionOrganizationPinsBySessionKey'
    | 'sessionOrganizationFoldersByFolderKey'
    | 'sessionOrganizationFolderAssignmentsBySessionKey'
    | 'sessionOrganizationTagsByTagKey'
    | 'sessionOrganizationTagAssignmentsBySessionKey'
    | 'sessionOrganizationAttentionStandingsBySessionKey'
    | 'sessionOrganizationOrderEntriesByScopeKey'
    | 'sessionOrganizationLabelsByLabelKey'
>;

function buildOrganizationProjectionForServer(
    state: SessionOrganizationSyncState,
    serverId: string | null,
): SessionOrganizationProjection | null {
    const normalizedServerId = typeof serverId === 'string' && serverId.trim().length > 0 ? serverId.trim() : null;
    if (!normalizedServerId) return null;
    return buildSessionOrganizationProjection({
        schemaVersionByServerId: state.sessionOrganizationSchemaVersionByServerId,
        snapshotVersionByServerId: state.sessionOrganizationSnapshotVersionByServerId,
        pinsBySessionKey: state.sessionOrganizationPinsBySessionKey,
        foldersByFolderKey: state.sessionOrganizationFoldersByFolderKey,
        folderAssignmentsBySessionKey: state.sessionOrganizationFolderAssignmentsBySessionKey,
        tagsByTagKey: state.sessionOrganizationTagsByTagKey,
        tagAssignmentsBySessionKey: state.sessionOrganizationTagAssignmentsBySessionKey,
        attentionStandingsBySessionKey: state.sessionOrganizationAttentionStandingsBySessionKey,
        orderEntriesByScopeKey: state.sessionOrganizationOrderEntriesByScopeKey,
        labelsByLabelKey: state.sessionOrganizationLabelsByLabelKey,
    }, normalizedServerId);
}

/**
 * Persist the organization the list is currently painting so the next boot repaints it before
 * the refresh lands. Written from the store rather than from a response so partial refreshes
 * (`refreshSessionOrganization`) stay represented, and skipped whenever the store does not hold
 * a complete snapshot for this server yet.
 */
function persistSessionOrganizationWarmCache(
    serverId: string | null,
    accountId: string | null,
    projection: SessionOrganizationProjection | null,
): void {
    if (!serverId || !projection) return;
    const snapshot = buildSessionOrganizationSnapshotFromProjection(projection);
    if (!snapshot) return;
    saveSessionOrganizationWarmCacheSnapshot(serverId, accountId, snapshot);
}

function shouldIncludeSessionListAttentionRows(settings: Pick<Settings, 'sessionListAttentionPromotionModeV1'>): boolean {
    return normalizeSessionListAttentionPromotionMode(settings.sessionListAttentionPromotionModeV1) !== 'off';
}

function requireActivePendingOutboxScope(): ServerAccountScope {
    const scope = getActiveServerAccountScope();
    if (!scope) throw new Error('Pending enqueue requires an active server-account scope');
    return scope;
}

/**
 * Outcome of the changes-based resume catch-up.
 *
 * `refreshedByCatchUp` records which whole-list refreshes the catch-up already completed for this
 * resume so the resume tail does not issue the same full refresh a second time. Without it a
 * foreground resume ran two complete catch-up waves: the catch-up's own
 * `invalidate.sessions`/`invalidate.machines`, and then the socket-offline recovery block below.
 */
type ResumeViaChangesOutcome = Readonly<{
    status: 'ok' | 'fallback' | 'aborted';
    refreshedByCatchUp: Readonly<{ sessions: boolean; machines: boolean }>;
}>;

class Sync {

        encryption!: Encryption;
        serverID!: string;
        private credentials!: AuthCredentials;
        private pauseController = new PauseController();
        private syncTuning: SyncTuning = loadSyncTuning();
        private readonly snapshotSyncAttemptLimiter = createTaskLimiter(this.syncTuning.bootstrapConcurrencyLimit);
        private sessionTranscriptRetention!: SessionTranscriptRetentionController;
      private resumeInFlight: Promise<void> | null = null;
      private changesCatchUpQueuedAfterResume = false;
      private pendingOutboxRearmInFlightByScope = new Map<string, Promise<void>>();
      private readonly usesPersistentDesktopSync = isTauriDesktop();
      private isForeground = this.usesPersistentDesktopSync || AppState.currentState === 'active';
    private sessionsSync: InvalidateSync;
    private fetchSessionsInFlight: { generation: number; promise: Promise<void> } | null = null;
    private fetchMoreSessionsInFlight: Promise<void> | null = null;
    private sessionListNextCursor: string | null = null;
    private sessionListHasMore = false;
    private sessionListScrollActive = false;
    private sessionListScrollActiveUntilMs = 0;
    private sessionListScrollSettleTimer: ReturnType<typeof setTimeout> | null = null;
    private sessionListScrollIdleResolvers: Array<() => void> = [];
    private fetchMoreArchivedSessionsInFlight: Promise<void> | null = null;
    private trashRefreshGeneration = 0;
    /** Bumped when a session is deleted or trashed; a by-id hydration started before that must not apply (it would clear the newer tombstone). */
    private sessionHydrationEpochs = new Map<string, number>();
    private archivedSessionListNextCursor: string | null = null;
    private archivedSessionListHasMore = false;
    private messagesSync = new Map<string, InvalidateSync>();
    private activeServerSessionIds = new Set<string>();
    private hasFetchedSessionsSnapshotForActiveServer = false;
    private serverScopeGeneration = 0;
      private sessionByIdHydrationInFlight = new Map<string, Promise<EnsureSessionVisibleForRouteResult>>();
      private sessionReceivedMessages = new Map<string, Map<string, number>>();
      private sessionMessagesBeforeSeqByKey = new Map<string, number>();
      private sessionMessagesHasMoreOlderByKey = new Map<string, boolean>();
      private deferredMessagesFetchSessionIds = new Set<string>();
      private sessionMessagesPaginationSupportedByKey = new Map<string, boolean>();
      // Tail-reset discontinuity walks (MAIN chain only) — see sessionMessagesTailDiscontinuity.ts.
      private sessionMessagesTailDiscontinuityBySessionId = new Map<string, SessionMessagesTailDiscontinuity>();
      private directSessionLatestSnapshotPendingBySessionId = new Set<string>();
      // An observed source reset cannot be forgotten: index/offset cursors may become valid
      // again after the replacement source grows, without restoring the accepted history.
      private directSessionTailStateBySessionId = new Map<string, {
          cursor: string | null;
          readonly sourceKey: string | null;
          readonly requiresRefresh: boolean;
          lastSourceMessageIds?: readonly string[];
      }>();
      private sessionViewport = new Map<string, SessionViewportSnapshot>();
      private sessionViewportHydratedStorageKey: string | null = null;
      private deferredForwardLoadingSessions = new Set<string>();
      private explicitSessionTailProbeIds = new Set<string>();
      private sessionDataKeys = new Map<string, Uint8Array>(); // Store session data encryption keys internally
      private sessionDataKeyEnvelopes = new Map<string, string>(); // Track wrapped DEK envelopes so unchanged keys can be reused safely
      private machineDataKeys = new Map<string, MachineDataKeyCacheEntry>(); // Unwrapped machine data keys + the envelope each came from, so an unchanged envelope is never re-opened
      private artifactDataKeys: ArtifactDataKeyCache = new Map(); // Unwrapped artifact data keys + the envelope each came from, so an unchanged envelope is never re-opened
    private readStateV1RepairAttempted = new Set<string>();
    private readStateV1RepairInFlight = new Set<string>();
    private settingsSync: InvalidateSync;
    private profileSync: InvalidateSync;
    private machinesSync: InvalidateSync;
    private pushTokenSync: InvalidateSync;
    private nativeUpdateSync: InvalidateSync;
    private artifactsSync: InvalidateSync;
    private friendsSync: InvalidateSync;
    private friendRequestsSync: InvalidateSync;
    private feedSync: InvalidateSync;
    private pendingOutboxOperationRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private automationsSync: InvalidateSync;
    private accountPetsSync: InvalidateSync;
    private activityAccumulator: ActivityUpdateAccumulator;
    private machineActivityAccumulator: MachineActivityAccumulator;
    private pendingSettings: Partial<Settings> = {};
    private pendingSettingsScope: AccountSettingsScope | null = null;
    private isBootstrapSyncRunning = false;
    private legacySessionOrganizationImportedPinnedSessionIdsForBootstrap = new Set<string>();
    private pendingSettingsFlushTimer: ReturnType<typeof setTimeout> | null = null;
    private pendingSettingsDirty = false;
    private sessionMaterializedMaxSeqById: Record<string, number> = {};
    private deferredTranscriptState: DeferredTranscriptState = createDeferredTranscriptState();
    private deferredSessionStateHydrationState: DeferredSessionStateHydrationState = createDeferredSessionStateHydrationState();
    /** The newest ready event each session's "finished" notification went out for. */
    private readyNotifiedSeqBySessionId: Record<string, number> = {};
    private sessionMaterializedMaxSeqFlushTimer: ReturnType<typeof setTimeout> | null = null;
    private sessionMaterializedMaxSeqDirty = false;
    private nativeInactiveCheckpointTimer: ReturnType<typeof setTimeout> | null = null;
    private jsThreadLagTelemetry: JsThreadLagTelemetry | null = null;
      private changesCursor: string | null = null;
        private safeCursorLagState: SafeCursorLagTripwireState | null = null;
        private webSyncClientIdentity: WebSyncClientIdentity | null = null;
        private webSyncClientIdentityHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
        private webLifecycleHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
        private webLifecycleHeartbeatLastNowMs: number | null = null;
        private userRequestLeases = new Set<symbol>();
        private deferredWebVisibilityTeardown: (() => void) | null = null;
		      private lastSocketDisconnectedAtMs: number | null = null;
		      private lastSocketOfflineDurationMs: number | null = null;
              private socketOfflineCatchUpConsumedSessionIds = new Set<string>();
              private socketStatus: 'disconnected' | 'connecting' | 'connected' | 'error' = 'disconnected';
              private postSubscriptionChangesCatchUpPending = false;
	    private settingsSecretsKey: Uint8Array | null = null;
	    private settingsSecretsReadKeys: readonly Uint8Array[] = [];
    private updatesSubscribed = false;
    private sessionDraftSyncEnabled = false;
    private sessionDraftOfflineCatchUpPending = false;
    private sessionDraftRepositoryConfiguredScope: ServerAccountScope | null = null;
    private readonly sessionDraftRuntimeHydrationGate = new SessionDraftRuntimeHydrationGate();

	    private machinesRefreshInFlight: Promise<void> | null = null;
	    private lastMachinesRefreshAt = 0;
	    private lastNativeUpdateCheckAt = 0;

    private readSocketOfflineDurationMs(): number {
        if (this.lastSocketDisconnectedAtMs != null) {
            return Math.max(0, Date.now() - this.lastSocketDisconnectedAtMs);
        }
        return Math.max(0, this.lastSocketOfflineDurationMs ?? 0);
    }

    private readSocketOfflineDurationMsForSession(sessionId: string): number {
        const offlineForMs = this.readSocketOfflineDurationMs();
        if (offlineForMs <= 0) return 0;
        if (
            this.lastSocketDisconnectedAtMs == null
            && this.socketOfflineCatchUpConsumedSessionIds.has(sessionId)
        ) {
            return 0;
        }
        return offlineForMs;
    }

    private markSocketOfflineCatchUpConsumedForSession(sessionId: string, offlineForMs: number): void {
        if (!sessionId || offlineForMs <= 0 || this.lastSocketDisconnectedAtMs != null) return;
        this.socketOfflineCatchUpConsumedSessionIds.add(sessionId);
    }

    private connectSocketWithPostSubscriptionCatchUp(): void {
        if (this.socketStatus !== 'connected') {
            this.postSubscriptionChangesCatchUpPending = true;
        }
        apiSocket.connect();
    }

    private disconnectSocketIntentionally(): void {
        this.postSubscriptionChangesCatchUpPending = false;
        this.socketStatus = 'disconnected';
        apiSocket.disconnect();
    }

    private resumeAfterForegroundTransition(tag: string): void {
        const resume = this.resumeSync('app-foreground');
        fireAndForget(resume, { tag });
        try {
            this.connectSocketWithPostSubscriptionCatchUp();
        } catch {
            // The foreground resume still repairs the HTTP snapshot. A later successful connect
            // consumes the armed post-subscription catch-up demand.
        }
    }

    private requestChangesCatchUp(): void {
        if (!this.isForeground) return;
        const activeResume = this.resumeInFlight;
        if (!activeResume) {
            fireAndForget(this.resumeSync('changes-catch-up'), { tag: 'Sync.resumeSync.changes-catch-up' });
            return;
        }
        if (this.changesCatchUpQueuedAfterResume) return;
        this.changesCatchUpQueuedAfterResume = true;
        void activeResume.then(
            () => this.runQueuedChangesCatchUp(),
            () => this.runQueuedChangesCatchUp(),
        );
    }

    private runQueuedChangesCatchUp(): void {
        if (!this.changesCatchUpQueuedAfterResume) return;
        this.changesCatchUpQueuedAfterResume = false;
        this.requestChangesCatchUp();
    }

	        constructor() {
        syncPerformanceTelemetry.configure({
            enabled: this.syncTuning.syncPerformanceTelemetryEnabled,
            slowThresholdMs: this.syncTuning.syncPerformanceTelemetrySlowThresholdMs,
            flushIntervalMs: this.syncTuning.syncPerformanceTelemetryFlushIntervalMs,
            emitSummary: emitSyncPerformanceSummaryToConsole,
        });
        installSyncPerformanceTelemetryGlobal(syncPerformanceTelemetry);
        installSyncReliabilityTelemetryGlobal(syncReliabilityTelemetry);
        installSessionRealtimeTranscriptSuppressionGlobal();
        registerAccountSettingsDaemonSpawnPreparation(this.prepareAccountSettingsForDaemonSpawn);
        this.syncJsThreadLagTelemetryRuntime();
        // Bounded transcript retention: sweep is triggered by transcript-surface
        // unmounts (registry releases) and by sessions becoming visible — never polled.
        this.sessionTranscriptRetention = createSessionTranscriptRetentionController({
            readHydratedSessionIds: () => Object.keys(storage.getState().sessionMessages),
            readProtectedSessionIds: () => this.readTranscriptRetentionProtectedSessionIds(),
            readLastViewedAtBySessionId: () => storage.getState().sessionLastViewed,
            evictSessionTranscript: (sessionId) => this.evictSessionTranscript(sessionId),
            tuning: {
                recentKeepCount: this.syncTuning.sessionTranscriptRetentionRecentKeepCount,
                graceMs: this.syncTuning.sessionTranscriptRetentionGraceMs,
                sweepDebounceMs: this.syncTuning.sessionTranscriptRetentionSweepDebounceMs,
            },
        });
        subscribeSessionTranscriptConsumerReleases(() => this.sessionTranscriptRetention.scheduleSweep());
        fireAndForget(Promise.resolve().then(() => {
            const pruned = pruneStaleInstanceChangesCursors({
                nowMs: Date.now(),
                retentionMs: this.syncTuning.webSyncInstanceCursorRetentionMs,
                maxKeys: 500,
            });
            if (pruned > 0) {
                syncReliabilityTelemetry.record('sync.webInstanceCursor.reaped', { pruned });
            }
        }), { tag: 'Sync.pruneStaleInstanceChangesCursors' });
        dbgSettings('Sync.constructor: loaded pendingSettings', {
            pendingKeys: Object.keys(this.pendingSettings).sort(),
        });
        applyInitialAppStateConnectivityGate({
            isForeground: this.isForeground,
            pauseController: this.pauseController,
            setNetworkAllowed: setServerReachabilityNetworkAllowed,
        });
        const onConnectionStateChange = (apiSocket as {
            onConnectionStateChange?: typeof apiSocket.onConnectionStateChange;
        } | undefined)?.onConnectionStateChange;
        if (typeof onConnectionStateChange === 'function') {
            let skippedInitialIdleConnectionState = false;
            bindManagedConnectionStateToRealtimeStore({
                subscribe: (listener) => onConnectionStateChange((state) => {
                    if (!skippedInitialIdleConnectionState && state.phase === 'idle') {
                        skippedInitialIdleConnectionState = true;
                        return;
                    }
                    skippedInitialIdleConnectionState = true;
                    listener(state);
                }),
                setEndpointConnectivity: (snapshot) => {
                    storage.getState().setEndpointConnectivity(snapshot);
                },
                onOnline: () => {
                    queueMicrotask(() => {
                        fireAndForget(this.resumeSync('server-reachable'), { tag: 'Sync.resumeSync.server-reachable' });
                    });
                },
            });
        }
        const onSuccess = () => {
            storage.getState().clearSyncError();
            storage.getState().setLastSyncAt(Date.now());
        };
        const onError = (e: any) => {
            const message = e instanceof Error ? e.message : String(e);
            const retryable = !(e instanceof HappyError && e.canTryAgain === false);
            const kind: 'auth' | 'config' | 'network' | 'server' | 'unknown' =
                e instanceof HappyError && e.kind ? e.kind : 'unknown';
            storage.getState().setSyncError({ message, retryable, kind, at: Date.now() });
        };
        const readPendingServerSettingsKeys = () => Object
            .keys(stripLocalOnlyAccountSettings(this.pendingSettings))
            .sort();
        const onSettingsSuccess = () => {
            const now = Date.now();
            storage.getState().clearSyncError();
            storage.getState().setLastSyncAt(now);
            storage.getState().setAccountSettingsSyncStatus(createAccountSettingsSyncedStatus(now));
        };
        const onSettingsError = (e: any) => {
            onError(e);
            storage.getState().setAccountSettingsSyncStatus(createAccountSettingsFailedStatus({
                error: e,
                pendingServerKeys: readPendingServerSettingsKeys(),
            }));
        };
        const onSettingsRetryFailure = (
            e: any,
            info: { failuresCount: number; nextDelayMs: number; nextRetryAt: number },
        ) => {
            storage.getState().setAccountSettingsSyncStatus(createAccountSettingsRetryingStatus({
                error: e,
                retryInfo: info,
                pendingServerKeys: readPendingServerSettingsKeys(),
            }));
        };

          const onRetry = (info: { failuresCount: number; nextDelayMs: number; nextRetryAt: number }) => {
              const ex = storage.getState().syncError;
              if (!ex) return;
              storage.getState().setSyncError({ ...ex, failuresCount: info.failuresCount, nextRetryAt: info.nextRetryAt });
          };

            const pause = this.pauseController;
            const backoff = {
                minDelayMs: this.syncTuning.invalidateSyncBackoffMinDelayMs,
                maxDelayMs: this.syncTuning.invalidateSyncBackoffMaxDelayMs,
                maxFailureCount: 'infinite' as const,
            };

            // Wait budgets belong to bootstrap/resume callers; capacity belongs
            // to the actual network attempt. Holding the permit here prevents a
            // timed-out waiter from starting an unbounded second wave while the
            // first request is still running. Backoff sleeps occur outside the
            // permit because InvalidateSync invokes this wrapper per attempt.
            const limitSnapshotSyncAttempt = (command: () => Promise<void>) => (
                () => this.snapshotSyncAttemptLimiter.run(command)
            );

            this.sessionsSync = new InvalidateSync(limitSnapshotSyncAttempt(this.fetchSessions), { onError, onSuccess, onRetry, pause, backoff });
            this.settingsSync = new InvalidateSync(limitSnapshotSyncAttempt(this.syncSettings), {
                onError: onSettingsError,
                onSuccess: onSettingsSuccess,
                onRetry,
                onRetryFailure: onSettingsRetryFailure,
                pause,
                backoff,
            });
            this.profileSync = new InvalidateSync(limitSnapshotSyncAttempt(this.fetchProfile), { onError, onSuccess, onRetry, pause, backoff });
            this.machinesSync = new InvalidateSync(limitSnapshotSyncAttempt(this.fetchMachines), { onError, onSuccess, onRetry, pause, backoff });
            this.nativeUpdateSync = new InvalidateSync(limitSnapshotSyncAttempt(this.fetchNativeUpdate), { pause, backoff });
            this.artifactsSync = new InvalidateSync(limitSnapshotSyncAttempt(this.fetchArtifactsList), { pause, backoff });
            this.friendsSync = new InvalidateSync(limitSnapshotSyncAttempt(this.fetchFriends), { pause, backoff });
            this.friendRequestsSync = new InvalidateSync(limitSnapshotSyncAttempt(this.fetchFriendRequests), { pause, backoff });
            this.feedSync = new InvalidateSync(limitSnapshotSyncAttempt(this.fetchFeed), { pause, backoff });
            this.automationsSync = new InvalidateSync(limitSnapshotSyncAttempt(this.fetchAutomations), { pause, backoff });
            this.accountPetsSync = new InvalidateSync(limitSnapshotSyncAttempt(this.fetchAccountPets), { pause, backoff });

          const registerPushToken = async () => {
              if (__DEV__ && config.enableDevPushTokenRegistration !== true) {
                  return;
              }
              await this.registerPushToken();
          }
            this.pushTokenSync = new InvalidateSync(limitSnapshotSyncAttempt(registerPushToken), { pause, backoff });
            this.activityAccumulator = new ActivityUpdateAccumulator(
                this.flushActivityUpdates.bind(this),
                this.syncTuning.activityUpdateDebounceMs,
            );
            this.machineActivityAccumulator = new MachineActivityAccumulator(this.flushMachineActivityUpdates.bind(this), 300);

          // Listen for app state changes to pause sync + run a single centralized resume pipeline.
          AppState.addEventListener('change', (nextAppState) => {
              if (this.usesPersistentDesktopSync && nextAppState !== 'active') {
                  this.clearNativeInactiveCheckpointTimer();
                  this.isForeground = true;
                  setServerReachabilityNetworkAllowed(true);
                  this.pauseController.resume();
                  return;
              }
              if (nextAppState === 'active') {
                  this.clearNativeInactiveCheckpointTimer();
                  this.isForeground = true;
                  this.resumeNativeCryptoWorkerDispatchAfterForeground('Sync.nativeCryptoWorkerQueue.active.appState');
                  setServerReachabilityNetworkAllowed(true);
                  log.log('📱 App became active');
                  this.pauseController.resume();
                  // The desktop app kept syncing while it was hidden: a connection that is up with a current server
                  // heartbeat is the one in use, and a fresh probe would only drop it. One that is down, or went
                  // stale while the computer slept, is asked again now. Elsewhere the app comes back from a pause.
                  if (!this.usesPersistentDesktopSync || !apiSocket.hasWorkingConnection()) {
                      fireAndForget(invalidateAllServerReachabilitySupervisors(), { tag: 'Sync.invalidateAllServerReachabilitySupervisors' });
                  }
                  this.resumeAfterForegroundTransition('Sync.resumeSync.app-foreground');
              } else {
                  this.isForeground = false;
                  this.markNativeCryptoWorkerBackgroundQuiescent();
                  setServerReachabilityNetworkAllowed(false);
                  log.log(`📱 App state changed to: ${nextAppState}`);
                  this.pauseController.pause();
                  try {
                      this.disconnectSocketIntentionally();
                  } catch {
                      // ignore
                  }
                  fireAndForget(stopServerReachabilitySupervisors(), { tag: 'Sync.stopServerReachabilitySupervisors' });
                  if (nextAppState === 'inactive') {
                      this.scheduleNativeInactiveCheckpoint();
                  } else {
                      this.clearNativeInactiveCheckpointTimer();
                      this.flushBackgroundSyncCheckpointsNow();
                  }
              }
          });

          // Web: AppState events are not always reliable when tabs are backgrounded. Mirror the
          // pause/resume behavior using document visibility.
          if (Platform.OS === 'web' && !this.usesPersistentDesktopSync) {
              const doc = (globalThis as unknown as { document?: any }).document;
              if (doc && typeof doc.addEventListener === 'function' && typeof doc.removeEventListener === 'function') {
                  const pauseForWebBackground = (tag: string, hardBoundary = false) => {
                      if (hardBoundary) {
                          this.userRequestLeases.clear();
                          this.deferredWebVisibilityTeardown = null;
                      } else if (this.userRequestLeases.size > 0) {
                          this.deferredWebVisibilityTeardown = () => pauseForWebBackground(tag);
                          return;
                      }
                      this.isForeground = false;
                      this.markNativeCryptoWorkerBackgroundQuiescent();
                      setServerReachabilityNetworkAllowed(false);
                      this.pauseController.pause();
                      try {
                          this.disconnectSocketIntentionally();
                      } catch {
                          // ignore
                      }
                      fireAndForget(stopServerReachabilitySupervisors(), { tag });
                      this.flushBackgroundSyncCheckpointsNow();
                  };
                  const resumeForWebForeground = (tag: string) => {
                      this.deferredWebVisibilityTeardown = null;
                      this.isForeground = true;
                      this.resumeNativeCryptoWorkerDispatchAfterForeground(`${tag}.nativeCryptoWorkerQueue`);
                      setServerReachabilityNetworkAllowed(true);
                      this.pauseController.resume();
                      fireAndForget(invalidateAllServerReachabilitySupervisors(), { tag: `${tag}.reachability` });
                      this.resumeAfterForegroundTransition(tag);
                  };
                  const onVisibilityChange = () => {
                      const state = String(doc.visibilityState ?? '').trim().toLowerCase();
                      if (state === 'visible') {
                          this.deferredWebVisibilityTeardown = null;
                      }
                      if (state === 'hidden' || state === 'visible') {
                          const nextIsForeground = state === 'visible';
                          if (this.isForeground === nextIsForeground) {
                              return;
                          }
                      }
                      if (state === 'hidden') {
                          pauseForWebBackground('Sync.stopServerReachabilitySupervisors.visibility');
                          return;
                      }
                      if (state === 'visible') {
                          resumeForWebForeground('Sync.resumeSync.visibility');
                      }
                  };
                  const onPageHide = () => {
                      pauseForWebBackground('Sync.stopServerReachabilitySupervisors.pagehide', true);
                  };
                  const onPageShow = (event?: { persisted?: boolean }) => {
                      const state = String(doc.visibilityState ?? '').trim().toLowerCase();
                      if (event?.persisted === true || state === 'visible') {
                          resumeForWebForeground('Sync.resumeSync.pageshow');
                      }
                  };
                  const onFreeze = () => {
                      pauseForWebBackground('Sync.stopServerReachabilitySupervisors.freeze', true);
                  };
                  const onResume = () => {
                      resumeForWebForeground('Sync.resumeSync.page-lifecycle-resume');
                  };
                  const startWebLifecycleHeartbeat = () => {
                      if (this.webLifecycleHeartbeatTimer) return;
                      this.webLifecycleHeartbeatLastNowMs = Date.now();
                      this.webLifecycleHeartbeatTimer = setInterval(() => {
                          const previous = this.webLifecycleHeartbeatLastNowMs ?? Date.now();
                          const now = Date.now();
                          this.webLifecycleHeartbeatLastNowMs = now;
                          this.evaluateSafeCursorLagTripwireNow(now);
                          const elapsedMs = now - previous;
                          if (elapsedMs < this.syncTuning.webLifecycleHeartbeatDriftMs) {
                              return;
                          }
                          const state = String(doc.visibilityState ?? '').trim().toLowerCase();
                          if (state === 'visible') {
                              resumeForWebForeground('Sync.resumeSync.lifecycle-heartbeat');
                          }
                      }, this.syncTuning.webLifecycleHeartbeatTickMs);
                      try {
                          (this.webLifecycleHeartbeatTimer as unknown as { unref?: () => void }).unref?.();
                      } catch {
                          // ignore
                      }
                  };
                  try {
                      doc.addEventListener('visibilitychange', onVisibilityChange);
                  } catch {
                      // ignore
                  }
                  const eventTarget = globalThis as unknown as {
                      addEventListener?: (event: string, listener: (event?: { persisted?: boolean }) => void) => void;
                  };
                  try {
                      eventTarget.addEventListener?.('pagehide', onPageHide);
                      eventTarget.addEventListener?.('pageshow', onPageShow);
                      eventTarget.addEventListener?.('freeze', onFreeze);
                      eventTarget.addEventListener?.('resume', onResume);
                  } catch {
                      // ignore
                  }
                  startWebLifecycleHeartbeat();
                  if (doc.wasDiscarded === true) {
                      syncReliabilityTelemetry.recordCritical('sync.webPage.wasDiscarded', {
                          visibilityState: String(doc.visibilityState ?? ''),
                      });
                      const state = String(doc.visibilityState ?? '').trim().toLowerCase();
                      if (state !== 'hidden') {
                          resumeForWebForeground('Sync.resumeSync.document-was-discarded');
                      }
                  }
                  // Seed initial visibility state so a tab that starts hidden is treated as backgrounded immediately.
                  try {
                      onVisibilityChange();
                  } catch {
                      // ignore
                  }
              }
          }
      }

      public acquireUserRequestLease(): () => void {
          const lease = Symbol('user-request');
          this.userRequestLeases.add(lease);
          let released = false;
          return () => {
              if (released) return;
              released = true;
              this.userRequestLeases.delete(lease);
              if (this.userRequestLeases.size !== 0) return;
              const teardown = this.deferredWebVisibilityTeardown;
              this.deferredWebVisibilityTeardown = null;
              teardown?.();
          };
      }

      private resolveSessionListScrollIdleWaiters(): void {
          const waiters = this.sessionListScrollIdleResolvers.splice(0, this.sessionListScrollIdleResolvers.length);
          for (const resolve of waiters) {
              resolve();
          }
      }

      private clearSessionListScrollActivity(): void {
          if (this.sessionListScrollSettleTimer) {
              clearTimeout(this.sessionListScrollSettleTimer);
              this.sessionListScrollSettleTimer = null;
          }
          this.sessionListScrollActive = false;
          this.sessionListScrollActiveUntilMs = 0;
          this.resolveSessionListScrollIdleWaiters();
      }

      private scheduleSessionListScrollSettleTimer(delayMs: number): void {
          if (this.sessionListScrollSettleTimer) return;
          const safeDelayMs = Math.max(0, Math.trunc(delayMs));
          this.sessionListScrollSettleTimer = setTimeout(() => {
              this.sessionListScrollSettleTimer = null;
              const remainingMs = this.sessionListScrollActiveUntilMs - Date.now();
              if (remainingMs > 0) {
                  this.scheduleSessionListScrollSettleTimer(remainingMs);
                  return;
              }
              this.sessionListScrollActive = false;
              this.resolveSessionListScrollIdleWaiters();
          }, safeDelayMs);
      }

      public markSessionListScrollActivity(): void {
          this.sessionListScrollActive = true;
          this.sessionListScrollActiveUntilMs = Date.now() + SESSION_LIST_BACKGROUND_HYDRATION_SCROLL_SETTLE_MS;
          this.scheduleSessionListScrollSettleTimer(SESSION_LIST_BACKGROUND_HYDRATION_SCROLL_SETTLE_MS);
      }

      private waitForSessionListScrollIdle = async (): Promise<void> => {
          if (!this.sessionListScrollActive) return;
          await new Promise<void>((resolve) => {
              this.sessionListScrollIdleResolvers.push(resolve);
          });
      };

      private getSessionMessagesPageSize(options?: LoadOlderMessagesOptions): number {
          const optionLimit = options?.limit;
          if (typeof optionLimit === 'number' && Number.isFinite(optionLimit)) {
              return Math.max(1, Math.trunc(optionLimit));
          }
          return Math.max(1, Math.trunc(this.syncTuning.sessionMessagesPageSize));
      }

      private getInitialSessionMessagesPageSize(): number {
          if (Platform.OS === 'web') {
              return WEB_INITIAL_SESSION_MESSAGES_PAGE_SIZE;
          }
          // A first native viewport and a native history prepend have the same
          // bounded rendering job. Reuse the transcript page owner instead of
          // decrypting a larger catch-up page before the first paint.
          return this.getSessionMessagesPageSize({
              limit: this.syncTuning.transcriptNativeOlderMessagesPageSize,
          });
      }

      private getMessageDecryptBatchOptions() {
          return {
              initialMessageDecryptBatchSize: this.syncTuning.initialMessageDecryptBatchSize,
              messageDecryptBatchSize: this.syncTuning.messageDecryptBatchSize,
              messageDecryptYieldDelayMs: this.syncTuning.messageDecryptYieldDelayMs,
          };
      }

      private syncJsThreadLagTelemetryRuntime(): void {
          if (!this.jsThreadLagTelemetry) {
              this.jsThreadLagTelemetry = createJsThreadLagTelemetry({
                  telemetry: syncPerformanceTelemetry,
                  sampleIntervalMs: this.syncTuning.jsThreadLagTelemetrySampleIntervalMs,
                  flushIntervalMs: this.syncTuning.syncPerformanceTelemetryFlushIntervalMs,
                  thresholdMs: this.syncTuning.jsThreadLagTelemetryThresholdMs,
                  maxSamples: this.syncTuning.jsThreadLagTelemetryMaxSamples,
              });
          }
          if (!syncPerformanceTelemetry.isEnabled()) {
              this.stopJsThreadLagTelemetryRuntime();
              return;
          }
          this.jsThreadLagTelemetry.start();
      }

      private stopJsThreadLagTelemetryRuntime(): void {
          const telemetry = this.jsThreadLagTelemetry;
          if (!telemetry) return;
          const summary = telemetry.snapshot();
          telemetry.stop();
          if (summary.count > 0 && syncPerformanceTelemetry.isEnabled()) {
              telemetry.flushSummary();
          }
          telemetry.reset();
      }

      private markNativeCryptoWorkerBackgroundQuiescent(): void {
          Encryption.markNativeCryptoWorkerQueueQuiescent({
              telemetryEnabled: this.syncTuning.nativeCryptoWorkerTelemetryEnabled,
          });
      }

      private resumeNativeCryptoWorkerDispatchAfterForeground(tag: string): void {
          const activeEncryption = (this as { encryption?: Encryption }).encryption;
          fireAndForget(Encryption.markNativeCryptoWorkerQueueActive({
              telemetryEnabled: this.syncTuning.nativeCryptoWorkerTelemetryEnabled,
              capabilityStalenessMs: this.syncTuning.nativeCryptoWorkerCapabilityStalenessMs,
              revalidationTimeoutMs: this.syncTuning.nativeCryptoWorkerTimeoutMs,
              revalidateCapabilities: this.syncTuning.nativeCryptoWorkerMode === 'off' || !activeEncryption
                  ? undefined
                  : async () => {
                      await activeEncryption.warmNativeCryptoWorkerForDiagnostics();
                  },
          }), { tag });
      }

      private configureEncryptionRuntime(encryption: Encryption, accountId: string): void {
          const serverId = String(getActiveServerSnapshot().serverId ?? '').trim() || null;
          encryption.configureAesBatchConcurrencyLimit(this.syncTuning.encryptionAesBatchConcurrencyLimit);
          // Routing is NOT set here. It arrives with the instance: Encryption resolves it
          // from SyncTuning at construction, so every instance — active, server-scoped RPC,
          // concurrent server — runs the same configured routing. This call owns only the
          // active account's scope binding. Re-declaring routing here is what made this the
          // one configured instance and left every other one on the built-in 'off'.
          encryption.configureNativeCryptoWorker({
              scope: {
                  accountId,
                  serverId,
                  generation: 0,
              },
          });
          if (this.syncTuning.nativeCryptoWorkerMode !== 'off') {
              void encryption.warmNativeCryptoWorkerForDiagnostics();
          }
      }

      public reconfigureSessionDraftRepositoryForAccountMode(
          credentials: AuthCredentials,
          accountMode: 'plain' | 'e2ee',
      ): void {
          const scope = getActiveServerAccountScope();
          if (!scope || !this.encryption || credentials.token !== this.credentials?.token) {
              throw new Error('Session draft repository scope is unavailable');
          }
          configureSessionDraftRepository({
              scope,
              transport: this.sessionDraftSyncEnabled
                  ? createApiSessionDraftsTransport({ credentials })
                  : undefined,
              cipher: createSessionDraftCipher({
                  ...(accountMode === 'plain'
                      ? { accountMode, accountCryptoMaterial: null }
                      : { accountMode, accountCryptoMaterial: resolveAccountScopedCryptoMaterialFromCredentials(credentials) }),
                  getSessionContext: (sessionId) => {
                      const session = storage.getState().sessions[sessionId] ?? null;
                      if (!session) return null;
                      if (session.encryptionMode === 'plain') return { mode: 'plain' };
                      return {
                          mode: 'e2ee',
                          encryption: this.encryption.getSessionEncryption(sessionId),
                      };
                  },
                  randomBytes: getRandomBytes,
              }),
              syncEnabled: this.sessionDraftSyncEnabled,
          });
      }

      private ensureSessionDraftRepositoryRuntimeReady(params: Readonly<{
          forceSnapshotHydration?: boolean;
      }> = {}): Promise<void> {
          const scope = getActiveServerAccountScope();
          const credentials = this.credentials;
          if (!scope || !credentials || !this.encryption) {
              return Promise.resolve();
          }
          const capturedScope = scope;
          const capturedGeneration = this.serverScopeGeneration;
          const shouldContinue = () => (
              this.serverScopeGeneration === capturedGeneration
              && areServerAccountScopesEqual(getActiveServerAccountScope(), capturedScope)
          );
          return this.sessionDraftRuntimeHydrationGate.run({
            scope: capturedScope,
            force: params.forceSnapshotHydration === true,
            hydrate: async () => {
              if (
                  params.forceSnapshotHydration === true
                  || !areServerAccountScopesEqual(this.sessionDraftRepositoryConfiguredScope, capturedScope)
              ) {
                  const serverId = capturedScope.serverId;
                  const syncEnabled = await isRuntimeFeatureEnabled({
                      featureId: 'sessions.drafts',
                      serverId,
                  });
                  if (!shouldContinue()) return false;
                  this.sessionDraftSyncEnabled = syncEnabled;
                  if (syncEnabled) {
                      const mode = await fetchAccountEncryptionMode(credentials);
                      if (!shouldContinue()) return false;
                      this.reconfigureSessionDraftRepositoryForAccountMode(credentials, mode.mode);
                  } else {
                      configureSessionDraftRepository({ syncEnabled: false });
                  }
                  this.sessionDraftRepositoryConfiguredScope = capturedScope;
              }
              if (!shouldContinue()) return false;
              await migrateLegacySessionDrafts(capturedScope);
              if (!shouldContinue()) return false;
              await ensureSessionDraftRepositoryHydrated(capturedScope);
              if (!shouldContinue()) return false;
              if (params.forceSnapshotHydration === true) {
                  this.sessionDraftOfflineCatchUpPending = false;
              }
              return true;
            },
          });
      }

      private async refreshSessionDraftRepositoryForSync(params: Readonly<{
          forceSnapshotHydration?: boolean;
      }> = {}): Promise<void> {
          try {
              await this.ensureSessionDraftRepositoryRuntimeReady(params);
          } catch {
              // Drafts are locally durable and the hydration gate retries after a failed run.
              // A draft-only outage must not suppress already-loaded account projections.
              log.log('[session-drafts] Snapshot hydration unavailable; retaining local drafts and retrying on the next sync');
          }
      }

      /**
       * Decrypted plaintext deliberately does NOT hang off the transcript-derived-cache
       * seam.
       *
       * That seam exists for memo caches whose entries root store objects — the
       * per-session message arrays in `sync/store/hooks.ts` keep a `SessionMessages`
       * entry alive through `sourceRef`s, so dropping the store entry without clearing
       * them frees nothing. A `DecryptedMessage` is a plain record and roots none of
       * that, so it never belonged to that concern.
       *
       * Registering it there conflated two different lifetimes and cost far more than it
       * saved: bounded retention eviction (`evictSessionMessages`) fires the seam, so
       * every evicted transcript ALSO threw away plaintext whose validity had not
       * changed at all — the cache is keyed by `(messageId, ciphertext fingerprint)` and
       * stays correct across an eviction. Returning to the session then paid full
       * decryption again. Measured on device 2026-08-18, returning to a session parked
       * past the retention grace: `toDecrypt 368, cached 0` — a 0% hit rate and 1.6s of
       * re-decryption for memory that the encryption cache's own byte budget was already
       * bounding.
       *
       * The two lifetimes that genuinely invalidate plaintext still clear it, each at its
       * own owner: a session key change (`initializeSessionEncryption`) and session
       * deletion (`removeSessionEncryption`, reached from the delete path in
       * `syncSessions`). Size is bounded by the cache's LRU byte budget. Nothing here
       * needs a third opinion.
       */

    private getWebSyncClientIdentity(): WebSyncClientIdentity | null {
        if (Platform.OS !== 'web') return null;
        if (this.webSyncClientIdentity) return this.webSyncClientIdentity;
        if (typeof globalThis.sessionStorage === 'undefined' || typeof globalThis.localStorage === 'undefined') {
            return null;
        }

        try {
            const identity = resolveWebSyncClientIdentity({
                sessionStorage: globalThis.sessionStorage,
                localStorage: globalThis.localStorage,
                nowMs: Date.now(),
                liveTtlMs: this.syncTuning.webSyncInstanceLiveTtlMs,
            });
            this.webSyncClientIdentity = identity;
            if (!this.webSyncClientIdentityHeartbeatTimer) {
                const timer = setInterval(() => {
                    identity.heartbeat(Date.now());
                }, this.syncTuning.webSyncInstanceHeartbeatMs);
                const nodeTimer = timer as unknown as { unref?: () => void };
                nodeTimer.unref?.();
                this.webSyncClientIdentityHeartbeatTimer = timer;
            }
            return identity;
        } catch {
            return null;
        }
    }

    private buildCursorScopeForServer(serverScopeRaw: string | null | undefined): ChangesCursorScope | null {
        const scope = String(serverScopeRaw ?? '').trim();
        const accountId = String(this.serverID ?? '').trim();
        if (!scope || !accountId) return null;
        const identity = this.getWebSyncClientIdentity();
        if (!identity) return { serverScope: scope, accountId };
        return { serverScope: scope, accountId, instanceId: identity.instanceId };
    }

    private getChangesCursorScope(): ChangesCursorScope | null {
        return this.buildCursorScopeForServer(String(getActiveServerSnapshot().serverId ?? '').trim());
    }

    private getDirectSessionCursorScope(sessionId: string): ChangesCursorScope | null {
        return this.buildCursorScopeForServer(this.getDirectSessionServerScope(sessionId) ?? String(getActiveServerSnapshot().serverId ?? '').trim());
    }

    private clearActiveAccountSettingsScope(): void {
        this.flushSessionMaterializedMaxSeqForCurrentScopeNow();
        this.pendingSettings = {};
        this.pendingSettingsScope = null;
        this.sessionMaterializedMaxSeqById = {};
        this.deferredTranscriptState = createDeferredTranscriptState();
        this.deferredSessionStateHydrationState = createDeferredSessionStateHydrationState();
        this.readyNotifiedSeqBySessionId = {};
        storage.getState().clearSettingsScope();
        storage.getState().clearProfileScope();
        storage.getState().clearPetsScope();
        storage.getState().clearSessionLocalStateScope();
        storage.getState().resetAccountSettingsSyncStatus();
    }

    private activateAccountSettingsScope(accountId: string): AccountSettingsScope | null {
        const serverId = String(getActiveServerSnapshot().serverId ?? '').trim();
        const scope = createAccountSettingsScope(serverId, accountId);
        if (!scope) {
            this.clearActiveAccountSettingsScope();
            return null;
        }

        if (!areAccountSettingsScopesEqual(this.pendingSettingsScope, scope)) {
            this.flushSessionMaterializedMaxSeqForCurrentScopeNow();
            storage.getState().resetAccountSettingsSyncStatus();
        }
        const legacyScopes = getServerProfileLegacyServerIds(serverId)
            .map((legacyServerId) => createAccountSettingsScope(legacyServerId, accountId))
            .filter((legacyScope): legacyScope is AccountSettingsScope =>
                !!legacyScope && !areAccountSettingsScopesEqual(legacyScope, scope));

        migratePendingSetupIntentScopes(scope, legacyScopes);
        migratePendingTerminalConnectScopes(scope, legacyScopes);
        migratePendingNotificationActionScopes(scope, legacyScopes);
        migratePendingNotificationNavScopes(scope, legacyScopes);
        storage.getState().activateSettingsScope(scope, legacyScopes);
        storage.getState().activateProfileScope(scope, legacyScopes);
        storage.getState().activatePetsScope(scope, legacyScopes);
        storage.getState().activateSessionLocalStateScope(scope, legacyScopes);
        this.pendingSettings = loadPendingAccountSettings(scope);
        this.pendingSettingsScope = scope;
        this.sessionMaterializedMaxSeqById = loadSessionMaterializedMaxSeqById(scope);
        this.deferredTranscriptState = createDeferredTranscriptState();
        this.deferredSessionStateHydrationState = createDeferredSessionStateHydrationState();
        this.readyNotifiedSeqBySessionId = {};
        this.sessionMaterializedMaxSeqDirty = false;
        dbgSettings('Sync.activateAccountSettingsScope: loaded pendingSettings', {
            scope,
            pendingKeys: Object.keys(this.pendingSettings).sort(),
        });
        return scope;
    }

    private parseAccountIdForSettingsScope(
        credentials: AuthCredentials,
        context: string,
    ): string | null {
        try {
            return parseToken(credentials.token);
        } catch (error) {
            this.clearActiveAccountSettingsScope();
            warnSettings('Sync.parseAccountIdForSettingsScope: invalid token', {
                context,
                error: error instanceof Error ? error.message : 'Unknown error',
            });
            return null;
        }
    }

    /**
     * Persists the pending account settings now and starts their server sync, instead of after the
     * debounce: for callers about to reload the app (the language picker).
     */
    flushPendingSettingsNow(): void {
        // Without an active account scope (signed out, account switch) there is nothing of this
        // account to save, and a server sync would run with the previous account's credentials.
        if (!this.pendingSettingsScope) return;
        this.flushPendingSettingsForCurrentScopeNow();
        this.settingsSync.invalidate();
    }

    private flushPendingSettingsForCurrentScopeNow(): void {
        if (this.pendingSettingsFlushTimer) {
            clearTimeout(this.pendingSettingsFlushTimer);
            this.pendingSettingsFlushTimer = null;
        }
        this.pendingSettingsDirty = false;
        if (!this.pendingSettingsScope) return;
        savePendingAccountSettings(this.pendingSettingsScope, this.pendingSettings);
    }

    private schedulePendingSettingsFlush = () => {
        scheduleDebouncedPendingSettingsFlush({
            getTimer: () => this.pendingSettingsFlushTimer,
            setTimer: (timer) => {
                this.pendingSettingsFlushTimer = timer;
            },
            markDirty: () => {
                this.pendingSettingsDirty = true;
            },
            consumeDirty: () => {
                if (!this.pendingSettingsDirty) {
                    return false;
                }
                this.pendingSettingsDirty = false;
                return true;
            },
            flush: () => {
                // Persist pending settings for crash/restart safety.
                if (this.pendingSettingsScope) {
                    savePendingAccountSettings(this.pendingSettingsScope, this.pendingSettings);
                }
                // Trigger server sync (can be retried later).
                this.settingsSync.invalidate();
            },
            delayMs: 900,
        });
    };

    async create(credentials: AuthCredentials, encryption: Encryption) {
        const accountId = this.parseAccountIdForSettingsScope(credentials, 'create');
        if (!accountId) throw new Error('Invalid auth token');
        this.configureEncryptionRuntime(encryption, accountId);
        this.credentials = credentials;
        this.encryption = encryption;
        this.serverID = accountId;
        setWarmCacheAccountScope(this.serverID);
        this.activateAccountSettingsScope(accountId);
        this.changesCursor = loadChangesCursor(this.getChangesCursorScope());
        // Derive a stable per-account key for field-level secret settings.
        // This is separate from the outer settings blob encryption.
        try {
            const keySet = deriveSettingsSecretsKeySet(resolveAccountScopedCryptoMaterialFromCredentials(credentials));
            this.settingsSecretsKey = keySet.writeKey;
            this.settingsSecretsReadKeys = keySet.readKeys;
        } catch {
            this.settingsSecretsKey = null;
            this.settingsSecretsReadKeys = [];
        }
        this.hydrateWarmCachesForActiveServer();
        this.syncJsThreadLagTelemetryRuntime();
        await this.#init();

        // UX: avoid blocking login forever if initial sync fetches hang/retry indefinitely.
        // We still kick off the sync work in #init(); this just bounds the time we block the login call.
        const initialAwaitTimeoutMs = 2500;
        await Promise.all([
            this.settingsSync.awaitQueue({ timeoutMs: initialAwaitTimeoutMs }),
            this.profileSync.awaitQueue({ timeoutMs: initialAwaitTimeoutMs }),
        ]);
    }

    async restore(credentials: AuthCredentials, encryption: Encryption) {
        const accountId = this.parseAccountIdForSettingsScope(credentials, 'restore');
        if (!accountId) throw new Error('Invalid auth token');
        // NOTE: No awaiting anything here, we're restoring from a disk (ie app restarted)
        this.configureEncryptionRuntime(encryption, accountId);
        this.credentials = credentials;
        this.encryption = encryption;
        this.serverID = accountId;
        setWarmCacheAccountScope(this.serverID);
        this.activateAccountSettingsScope(accountId);
        this.changesCursor = loadChangesCursor(this.getChangesCursorScope());
        try {
            const keySet = deriveSettingsSecretsKeySet(resolveAccountScopedCryptoMaterialFromCredentials(credentials));
            this.settingsSecretsKey = keySet.writeKey;
            this.settingsSecretsReadKeys = keySet.readKeys;
        } catch {
            this.settingsSecretsKey = null;
            this.settingsSecretsReadKeys = [];
        }
        this.hydrateWarmCachesForActiveServer();
        this.syncJsThreadLagTelemetryRuntime();
        await this.#init();
    }

    private hydrateWarmCachesForActiveServer(): void {
        const serverId = String(getActiveServerSnapshot().serverId ?? '').trim();
        const accountId = resolveWarmCacheAccountScope(loadPersistedProfile().id);
        if (!serverId || !accountId) return;

        const machineEntries = loadMachineDisplayWarmCacheEntries(serverId, accountId);
        if (Object.keys(machineEntries).length > 0) {
            storage.getState().replaceMachineDisplays(
                Object.values(machineEntries).map((entry) => buildMachineDisplayRenderableFromCacheEntry(entry)),
            );
        }

        const sessionEntries = loadSessionListWarmCacheEntries(serverId, accountId);
        if (Object.keys(sessionEntries).length > 0) {
            storage.getState().replaceSessionListRenderables(
                Object.values(sessionEntries).map((entry) => buildSessionListRenderableFromCacheEntry(entry)),
            );
        }

        // Warm rows without their organization would paint unpinned and ungrouped and then
        // rearrange, so the organization is restored through the same owner the refresh uses;
        // that refresh is version-gated and replaces this only when the server is ahead.
        const organizationSnapshot = loadSessionOrganizationWarmCacheSnapshot(serverId, accountId);
        if (organizationSnapshot) {
            storage.getState().applySessionOrganizationSnapshot(
                serverId,
                organizationSnapshot,
                createSessionListOrganizationSnapshotRequest(),
            );
        }
    }

    private resetServerScopedRuntimeState = () => {
        this.changesCatchUpQueuedAfterResume = false;
        this.postSubscriptionChangesCatchUpPending = false;
        this.sessionDraftSyncEnabled = false;
        this.sessionDraftOfflineCatchUpPending = false;
        this.sessionDraftRepositoryConfiguredScope = null;
        this.sessionDraftRuntimeHydrationGate.reset();
        configureSessionDraftRepository({ syncEnabled: false });
        this.userRequestLeases.clear();
        this.deferredWebVisibilityTeardown = null;
        this.stopJsThreadLagTelemetryRuntime();
        this.serverScopeGeneration += 1;
        this.flushPendingSettingsForCurrentScopeNow();
        this.flushSessionMaterializedMaxSeq();
        this.clearActiveAccountSettingsScope();
        this.disconnectSocketIntentionally();
        this.activityAccumulator.reset();
        this.machineActivityAccumulator.reset();

        for (const timer of this.pendingOutboxOperationRetryTimers.values()) {
            clearTimeout(timer);
        }
        this.pendingOutboxOperationRetryTimers.clear();

        for (const timer of this.messagesSync.values()) {
            timer.stop();
        }
        this.messagesSync.clear();
        this.sessionReceivedMessages.clear();
        this.sessionMessagesBeforeSeqByKey.clear();
        this.sessionMessagesHasMoreOlderByKey.clear();
        this.sessionMessagesTailDiscontinuityBySessionId.clear();
        this.deferredMessagesFetchSessionIds.clear();
        this.sessionMessagesPaginationSupportedByKey.clear();
        this.directSessionTailStateBySessionId.clear();
        this.sessionViewport.clear();
        // Re-hydrate persisted viewport anchors for whichever scope becomes
        // active next; persisted records themselves are scope-keyed and survive.
        this.sessionViewportHydratedStorageKey = null;
        this.sessionByIdHydrationInFlight.clear();
        resetSocketSessionProjectionStateForServerScope();
        clearActiveViewingSessionsForServerScopeReset();
        clearMountedSessionRealtimeScmConsumerScopes();
        this.deferredForwardLoadingSessions.clear();
        this.explicitSessionTailProbeIds.clear();
        this.activeServerSessionIds.clear();
        this.hasFetchedSessionsSnapshotForActiveServer = false;
        this.fetchMoreSessionsInFlight = null;
        this.sessionListNextCursor = null;
        this.sessionListHasMore = false;
        this.clearSessionListScrollActivity();
        this.fetchMoreArchivedSessionsInFlight = null;
        this.archivedSessionListNextCursor = null;
        this.archivedSessionListHasMore = false;
        this.trashRefreshGeneration += 1;
        this.sessionHydrationEpochs.clear();
        useSessionTrashStore.getState().reset();
        this.sessionDataKeys.clear();
        this.sessionDataKeyEnvelopes.clear();
        this.machineDataKeys.clear();
        this.artifactDataKeys.clear();
        this.readStateV1RepairAttempted.clear();
        this.readStateV1RepairInFlight.clear();

        this.lastSocketDisconnectedAtMs = null;
        this.lastSocketOfflineDurationMs = null;
        this.socketOfflineCatchUpConsumedSessionIds.clear();
        this.changesCursor = null;

        storage.setState((state) => ({
            ...state,
            profile: { ...profileDefaults },
            sessions: {},
            sessionListRenderables: {},
            sessionListViewData: null,
            sessionListViewDataByServerId: setActiveServerSessionListCache(
                state.sessionListViewDataByServerId,
                null,
            ),
            sessionScmStatus: {},
            machines: {},
            machineDisplayById: {},
            machineListByServerId: (() => {
                const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
                if (!activeServerId) return state.machineListByServerId;
                if (!(activeServerId in state.machineListByServerId)) return state.machineListByServerId;
                const next = { ...state.machineListByServerId };
                delete next[activeServerId];
                return next;
            })(),
            machineListStatusByServerId: (() => {
                const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
                if (!activeServerId) return state.machineListStatusByServerId;
                if (!(activeServerId in state.machineListStatusByServerId)) return state.machineListStatusByServerId;
                const next = { ...state.machineListStatusByServerId };
                delete next[activeServerId];
                return next;
            })(),
            sessionMessages: {},
            sessionMessagesHistoryStartLoaded: {},
            sessionPending: {},
            artifacts: {},
            automations: {},
            automationRunsByAutomationId: {},
            friends: {},
            users: {},
            friendsLoaded: false,
            feedItems: [],
            feedHead: null,
            feedTail: null,
            feedLoaded: false,
            isDataReady: false,
            socketStatus: 'disconnected',
            socketLastError: null,
            socketLastErrorAt: null,
            syncError: null,
            accountSettingsSyncStatus: createAccountSettingsIdleStatus(),
            lastSyncAt: null,
        }));
    };

    public async switchServer(credentials: AuthCredentials): Promise<void> {
        const encryption = await createEncryptionFromAuthCredentials(credentials);

        this.resetServerScopedRuntimeState();
        apiSocket.initialize({ endpoint: getActiveServerSnapshot().serverUrl, token: credentials.token }, encryption);
        await this.restore(credentials, encryption);
    }

    public disconnectServer(): void {
        this.resetServerScopedRuntimeState();
        clearWarmCacheAccountScope();
    }

    /**
     * Encrypt a secret value into an encrypted-at-rest container.
     * Used for transient persistence (e.g. local drafts) where plaintext must never be stored.
     */
    public encryptSecretValue(value: string): import('./encryption/secretSettings').SecretString | null {
        const v = typeof value === 'string' ? value.trim() : '';
        if (!v) return null;
        if (!this.settingsSecretsKey) return null;
        return { _isSecretValue: true, encryptedValue: encryptSecretString(v, this.settingsSecretsKey) };
    }

    /**
     * Generic secret-string decryption helper for settings-like objects.
     * Prefer this over adding per-field helpers unless a field needs special handling.
     */
    public decryptSecretValue(input: import('./encryption/secretSettings').SecretString | null | undefined): string | null {
        return decryptSecretValueWithKeys(input, this.settingsSecretsReadKeys);
    }

    async #init() {

        // Subscribe to updates
        if (!this.updatesSubscribed) {
            this.subscribeToUpdates();
            this.updatesSubscribed = true;
        }

        // Initial bootstrap sync is orchestrated to avoid request storms.
        fireAndForget(this.bootstrapSync(), { tag: 'Sync.bootstrapSync' });
    }


        onSessionVisible = (sessionId: string) => {
            this.ensureSessionViewportHydrated();
            // Opening a session grows the hydrated working set; bound it (coalesced sweep).
            this.sessionTranscriptRetention.scheduleSweep();
            const prevViewport = this.sessionViewport.get(sessionId);
            if (prevViewport) {
                this.sessionViewport.set(sessionId, { ...prevViewport, lastUpdatedAt: Date.now() });
            } else {
                this.markSessionLiveTailIntent(sessionId);
            }
            if (storage.getState().sessionMessages[sessionId]?.isLoaded === true) {
                this.explicitSessionTailProbeIds.add(sessionId);
            }
            if (hasStaleTranscriptMarkers(this.deferredTranscriptState, sessionId)) {
                // C6/D2a: a row was edited while hidden. Refetch only the stale region and merge
                // it in place (applyMessages upserts) instead of wiping the whole transcript —
                // the previous full reset discarded all paginated older history to repair an edit.
                const staleMinSeq = readStaleTranscriptMinSeq(this.deferredTranscriptState, sessionId);
                const staleMessageIds = readStaleTranscriptMessageIds(this.deferredTranscriptState, sessionId);
                fireAndForget(this.repairDeferredStaleTranscriptRegion(sessionId, {
                    minSeq: staleMinSeq,
                    messageIds: staleMessageIds,
                    messageSeqs: readStaleTranscriptMessageSeqs(this.deferredTranscriptState, sessionId),
                }), {
                    tag: 'Sync.onSessionVisible.staleRefetch',
                });
            }
            if (hasDeferredSessionStateHydration(this.deferredSessionStateHydrationState, sessionId)) {
                this.deferredSessionStateHydrationState = clearDeferredSessionStateHydration(
                    this.deferredSessionStateHydrationState,
                    sessionId,
                );
                fireAndForget(this.ensureSessionVisibleForMessageRoute(sessionId, { forceRefresh: true }), {
                    tag: 'Sync.onSessionVisible.deferredSessionStateHydration',
                });
            }
            this.replayDeferredMessagesFetch(sessionId);
            this.getOrCreateMessagesSync(sessionId).invalidateCoalesced();
    }

        refreshSessionMessages = async (sessionId: string): Promise<void> => {
            const normalized = String(sessionId ?? '').trim();
            if (!normalized) return;
            await this.getOrCreateMessagesSync(normalized).invalidateAndAwait();
        }

        /**
         * Hydrate a visible session by id for deep links / hard refreshes.
         *
         * @remarks
         * The sessions list is paginated and bounded. When the user deep-links directly into a session/message,
         * the active server snapshot may not include that session id yet, which causes message fetch to no-op.
         * This helper fetches `/v2/sessions/:id` and initializes encryption so messages can be loaded.
         */
        ensureSessionVisibleForMessageRoute = async (
            sessionId: string,
            options?: Readonly<{ forceRefresh?: boolean; serverId?: string }>,
        ): Promise<EnsureSessionVisibleForRouteResult> => {
            const normalized = String(sessionId ?? '').trim();
            if (!normalized) return createEnsureSessionVisibleMissingResult(normalized, 'not_found');
            const forceRefresh = options?.forceRefresh === true;
            const scopedServerId = resolveMessageRouteHydrationServerId(normalized, options?.serverId);
            const explicitServerId = normalizeScopedServerId(options?.serverId);
            const inFlightKey = createSessionRouteHydrationInFlightKey(normalized, scopedServerId);
            const hydrationGeneration = this.serverScopeGeneration;
            const activeServerIdAtHydrationStart = normalizeScopedServerId(getActiveServerSnapshot().serverId);
            const isRouteHydrationScopeCurrent = () => (
                this.serverScopeGeneration === hydrationGeneration
                && normalizeScopedServerId(getActiveServerSnapshot().serverId) === activeServerIdAtHydrationStart
            );

            const DEBUG_SESSION_HYDRATE =
                typeof globalThis !== 'undefined'
                && (
                    (globalThis as any).__PIGGERCODE_DEBUG_SESSION_HYDRATE__ === true
                    || (() => {
                        try {
                            return typeof localStorage !== 'undefined' && localStorage.getItem('happier.debug.sessionHydrate') === '1';
                        } catch {
                            return false;
                        }
                    })()
                );

            // Fast-path when we already know the session exists on this server and the stored record is
            // already authoritatively hydrated (deep links can occur before the sessions snapshot bootstraps).
            const existingSession = storage.getState().sessions[normalized];
            if (!forceRefresh && this.isSessionKnownOnActiveServer(normalized) && existingSession) {
                const encryptionMode: 'e2ee' | 'plain' = existingSession.encryptionMode === 'plain' ? 'plain' : 'e2ee';
                const hasEncryption = encryptionMode === 'plain'
                    ? false
                    : Boolean(this.encryption.getSessionEncryption(normalized));
                const hasAuthoritativeSessionRouteState = hasAuthoritativeSessionRouteData(existingSession);
                if (DEBUG_SESSION_HYDRATE) {
                    log.log(`[sessionHydrate] fast-path check ${normalized} mode=${encryptionMode} hasEncryption=${hasEncryption} hasRouteState=${hasAuthoritativeSessionRouteState}`);
                }
                if (hasAuthoritativeSessionRouteState && (encryptionMode === 'plain' || hasEncryption)) {
                    if (DEBUG_SESSION_HYDRATE) {
                        log.log(`[sessionHydrate] fast-path hit ${normalized}`);
                    }
                    return createEnsureSessionVisibleAvailableResult(normalized, scopedServerId);
                }
            }

            // Sync might not be fully initialized yet (e.g. very early during app bootstrap).
            const credentials = this.credentials;
            if (!credentials) {
                if (DEBUG_SESSION_HYDRATE) {
                    log.log(`[sessionHydrate] missing credentials for ${normalized}`);
                }
                return createEnsureSessionVisibleRetryableResult(normalized, 'unknown', scopedServerId);
            }

            const existing = this.sessionByIdHydrationInFlight.get(inFlightKey);
            if (existing) {
                if (DEBUG_SESSION_HYDRATE) {
                    log.log(`[sessionHydrate] awaiting in-flight hydration for ${normalized}`);
                }
                return await existing;
            }

            const inFlight = (async () => {
                try {
                    if (DEBUG_SESSION_HYDRATE) {
                        log.log(`[sessionHydrate] fetching session by id ${normalized}`);
                    }
                    const stagedSessionDataKeys = new Map(this.sessionDataKeys);
                    const stagedSessionDataKeyEnvelopes = new Map(this.sessionDataKeyEnvelopes);
                    const result = await fetchSessionByIdWithServerScope({
                        sessionId: normalized,
                        serverId: scopedServerId,
                        activeCredentials: credentials,
                        activeEncryption: this.encryption,
                        sessionDataKeys: stagedSessionDataKeys,
                        sessionDataKeyEnvelopes: stagedSessionDataKeyEnvelopes,
                        activeRequest: (path, init) => apiSocket.request(path, init),
                        getExistingSession: (sessionId) => storage.getState().sessions[sessionId] ?? null,
                        applySessions: (sessions) => {
                            if (!isRouteHydrationScopeCurrent()) return;
                            this.applySessions(sessions);
                        },
                        log,
                        includeTurnsProjection: false,
                    });
                    if (!isRouteHydrationScopeCurrent()) {
                        return createEnsureSessionVisibleRetryableResult(normalized, 'unknown', scopedServerId);
                    }
                    if (!result.ok) {
                        const code = typeof result.errorCode === 'string' ? result.errorCode : '';
                        const missingCause = mapSessionByIdTerminalCodeToMissingCause(code);
                        if (missingCause) {
                            if (missingCause === 'unauthorized') {
                                recordTerminalAuthSyncError(new Error(t('errors.signInRequired')), { serverId: scopedServerId });
                            }
                            return createEnsureSessionVisibleMissingResult(
                                normalized,
                                missingCause,
                                explicitServerId ?? undefined,
                            );
                        }
                        return createEnsureSessionVisibleRetryableResult(
                            normalized,
                            mapSessionByIdRetryableCodeToCause(code),
                            scopedServerId,
                        );
                    }
                    this.commitSessionDataKeyCacheEntry(
                        normalized,
                        stagedSessionDataKeys,
                        stagedSessionDataKeyEnvelopes,
                    );

                    // Ensure the *current* encryption instance is initialized for this session.
                    // During app bootstrap / key restoration, the sync encryption instance can change while
                    // the session-by-id hydration request is in-flight. Re-initializing here ensures
                    // subsequent message fetches can proceed immediately.
                    const hydratedSessionEncryptionMode = result.session?.encryptionMode === 'plain' ? 'plain' : 'e2ee';
                    const hydratedServerId = String(result.session?.serverId ?? '').trim();
                    if (hydratedSessionEncryptionMode === 'e2ee') {
                        const sessionDataKey = this.sessionDataKeys.get(normalized) ?? null;
                        const sessionScope = hydratedServerId
                            ? { serverId: hydratedServerId }
                            : undefined;
                        await this.encryption.initializeSessions(new Map([[normalized, sessionDataKey]]), sessionScope);
                    }
                    if (!isRouteHydrationScopeCurrent()) {
                        return createEnsureSessionVisibleRetryableResult(normalized, 'unknown', scopedServerId);
                    }

                    const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
                    if (!hydratedServerId || areServerProfileIdentifiersEquivalent(hydratedServerId, activeServerId)) {
                        this.activeServerSessionIds.add(normalized);
                    }
                    if (DEBUG_SESSION_HYDRATE) {
                        const hasEncryption = hydratedSessionEncryptionMode === 'plain'
                            ? false
                            : Boolean(this.encryption.getSessionEncryption(normalized));
                        log.log(`[sessionHydrate] hydration ok ${normalized} hasEncryption=${hasEncryption}`);
                    }
                    return createEnsureSessionVisibleAvailableResult(
                        normalized,
                        hydratedServerId || scopedServerId,
                    );
                } catch (err) {
                    if (!isRouteHydrationScopeCurrent()) {
                        return createEnsureSessionVisibleRetryableResult(normalized, 'unknown', scopedServerId);
                    }
                    if (isTerminalAuthError(err)) {
                        recordTerminalAuthSyncError(err, { serverId: scopedServerId });
                        return createEnsureSessionVisibleMissingResult(normalized, 'unauthorized', scopedServerId);
                    }
                    log.log(`⚠️ ensureSessionVisibleForMessageRoute failed for ${normalized}: ${err instanceof Error ? err.message : 'unknown error'}`);
                    return createEnsureSessionVisibleRetryableResult(
                        normalized,
                        classifyRouteHydrationErrorCause(err),
                        scopedServerId,
                    );
                }
            })();

            this.sessionByIdHydrationInFlight.set(inFlightKey, inFlight);
            inFlight.finally(() => {
                if (this.sessionByIdHydrationInFlight.get(inFlightKey) === inFlight) {
                    this.sessionByIdHydrationInFlight.delete(inFlightKey);
                }
            });

            const result = await inFlight;
            if (result.kind === 'available') {
                // A message invalidation may have observed the session before this route
                // hydration committed its owner. Replay that deferred attempt now that the
                // owner is authoritative, instead of leaving the transcript permanently empty.
                this.replayDeferredMessagesFetch(normalized);
                this.getOrCreateMessagesSync(normalized).invalidateCoalesced();
            }
            return result;
        }

    private commitSessionDataKeyCacheEntry(
        sessionId: string,
        stagedSessionDataKeys: ReadonlyMap<string, Uint8Array>,
        stagedSessionDataKeyEnvelopes: ReadonlyMap<string, string>,
    ): void {
        const stagedKey = stagedSessionDataKeys.get(sessionId);
        if (stagedKey) {
            this.sessionDataKeys.set(sessionId, stagedKey);
        } else {
            this.sessionDataKeys.delete(sessionId);
        }

        const stagedEnvelope = stagedSessionDataKeyEnvelopes.get(sessionId);
        if (typeof stagedEnvelope === 'string') {
            this.sessionDataKeyEnvelopes.set(sessionId, stagedEnvelope);
        } else {
            this.sessionDataKeyEnvelopes.delete(sessionId);
        }
    }

    schedulePendingOutboxOperationRetry(params: {
        sessionId: string;
        localId: string;
        outboxScope: ServerAccountScope;
    }): void {
        const key = pendingOutboxProjectionIdentityKey(params);
        if (this.pendingOutboxOperationRetryTimers.has(key)) {
            return;
        }

        const clearRetry = (): void => {
            const existing = this.pendingOutboxOperationRetryTimers.get(key);
            if (existing) {
                clearTimeout(existing);
            }
            this.pendingOutboxOperationRetryTimers.delete(key);
        };

        // Automatic outbox retries never give up silently: exhaustion keeps the durable row and
        // exposes a typed failed send/cancellation state for explicit recovery.
        const markSendFailed = async (): Promise<void> => {
            await setPendingMessageSendState(params.sessionId, params.localId, 'failed', params.outboxScope);
        };

        const scheduleRetryWithBackoff = async (attempt: number): Promise<void> => {
            const nextAttempt = attempt + 1;
            if (nextAttempt >= 6) {
                await markSendFailed();
                clearRetry();
                return;
            }
            const baseDelayMs = Math.min(30_000, 1_000 * Math.pow(2, nextAttempt));
            const jitterMs = Math.floor(Math.random() * 250);
            const timeout = setTimeout(() => {
                fireAndForget(run(nextAttempt), { tag: `Sync.pendingOutboxOperationRetry:${key}` });
            }, baseDelayMs + jitterMs);
            this.pendingOutboxOperationRetryTimers.set(key, timeout);
        };

        const run = async (attempt: number): Promise<void> => {
            try {
                const request = await resolveSessionRequestForServerAccountScope({
                    scope: params.outboxScope,
                    activeRequest: this.createSessionRequest(params.sessionId),
                });
                const wireMode = resolvePendingInputServerWireMode(await getServerFeaturesSnapshot({
                    serverId: params.outboxScope.serverId,
                }));
                const result = await retryPendingOutboxOperationV2({
                    sessionId: params.sessionId,
                    localId: params.localId,
                    request,
                    outboxScope: params.outboxScope,
                    wireMode,
                    onWireContractMismatch: async () => {
                        await getServerFeaturesSnapshot({
                            serverId: params.outboxScope.serverId,
                            force: true,
                        });
                    },
                });
                if (result.accepted || result.terminal || result.waitingForWireMode) {
                    clearRetry();
                    return;
                }
                await scheduleRetryWithBackoff(attempt);
            } catch (error) {
                if (error instanceof PendingOutboxSessionNotHydratedError) {
                    await scheduleRetryWithBackoff(attempt);
                    return;
                }
                if (isTerminalAuthError(error)) {
                    recordTerminalAuthSyncError(error);
                }
                await markSendFailed();
                clearRetry();
            }
        };

        const timeout = setTimeout(() => {
            fireAndForget(run(0), { tag: `Sync.pendingOutboxOperationRetry:${key}` });
        }, 1_000);
        this.pendingOutboxOperationRetryTimers.set(key, timeout);
    }

    private async updateSessionMetadataWithRetry(
        sessionId: string,
        updater: (metadata: Metadata) => Metadata,
        options?: Readonly<{ serverId?: string | null; shouldContinue?: () => boolean }>,
    ): Promise<void> {
        const resolvedServerIdOverride =
            typeof options?.serverId === 'string' && options.serverId.trim().length > 0
                ? options.serverId.trim()
                : null;

        const fetchLatestSession = async () => {
            if (!this.credentials) {
                throw new Error('Sync credentials not available');
            }
            await fetchSessionByIdWithServerScope({
                sessionId,
                serverId: resolvedServerIdOverride ?? resolvePreferredServerIdForSessionId(sessionId),
                activeCredentials: this.credentials,
                activeEncryption: this.encryption,
                sessionDataKeys: this.sessionDataKeys,
                sessionDataKeyEnvelopes: this.sessionDataKeyEnvelopes,
                activeRequest: (path, init) => apiSocket.request(path, init),
                applySessions: (sessions) => this.applySessions(sessions),
                getExistingSession: (targetSessionId) => storage.getState().sessions[targetSessionId] ?? null,
                log,
            });
        };

        const resolvePatchContext = () => {
            const session = storage.getState().sessions[sessionId] ?? null;
            const sessionEncryptionMode: 'e2ee' | 'plain' = session?.encryptionMode === 'plain' ? 'plain' : 'e2ee';
            const encryption = sessionEncryptionMode === 'plain' ? null : this.encryption.getSessionEncryption(sessionId);
            return { session, sessionEncryptionMode, encryption };
        };

        let patchContext = resolvePatchContext();
        if (!patchContext.session?.metadata || (patchContext.sessionEncryptionMode === 'e2ee' && !patchContext.encryption)) {
            await fetchLatestSession();
            patchContext = resolvePatchContext();
        }

        if (patchContext.sessionEncryptionMode === 'e2ee' && !patchContext.encryption) {
            throw new Error(`Session ${sessionId} not found`);
        }

        await updateSessionMetadataWithRetryRpc<Metadata>({
            sessionId,
            getSession: () => {
                const s = storage.getState().sessions[sessionId];
                if (!s?.metadata) return null;
                return { metadataVersion: s.metadataVersion, metadata: s.metadata };
            },
            refreshSessions: async () => {
                await fetchLatestSession();
                patchContext = resolvePatchContext();
            },
            encryptMetadata: async (metadata) => {
                if (patchContext.sessionEncryptionMode === 'plain') {
                    return JSON.stringify(projectSessionMetadataForWire(metadata));
                }
                if (!patchContext.encryption) {
                    throw new Error(`Session ${sessionId} not found`);
                }
                return await patchContext.encryption.encryptMetadata(metadata);
            },
            decryptMetadata: async (version, encrypted) => {
                if (patchContext.sessionEncryptionMode !== 'plain') {
                    if (!patchContext.encryption) {
                        throw new Error(`Session ${sessionId} not found`);
                    }
                    return await patchContext.encryption.decryptMetadata(version, encrypted);
                }
                try {
                    const parsedJson = JSON.parse(encrypted);
                    const parsed = MetadataSchema.safeParse(parsedJson);
                    return parsed.success ? parsed.data : null;
                } catch {
                    return null;
                }
            },
            emitUpdateMetadata: async (payload) => await emitSessionMetadataUpdateWithServerScope({
                sessionId,
                expectedVersion: payload.expectedVersion,
                metadata: payload.metadata,
                ...(resolvedServerIdOverride ? { serverId: resolvedServerIdOverride } : {}),
            }),
            applySessionMetadata: ({ metadataVersion, metadata }) => {
                const currentSession = storage.getState().sessions[sessionId];
                if (!currentSession) return;
                this.applySessions([{
                    ...currentSession,
                    metadata,
                    metadataVersion,
                }]);
            },
            updater,
            maxAttempts: 8,
            shouldContinue: options?.shouldContinue,
        });
    }

    private repairInvalidReadStateV1 = async (params: { sessionId: string; sessionSeqUpperBound: number }): Promise<void> => {
        await repairInvalidReadStateV1Engine({
            sessionId: params.sessionId,
            sessionSeqUpperBound: params.sessionSeqUpperBound,
            attempted: this.readStateV1RepairAttempted,
            inFlight: this.readStateV1RepairInFlight,
            getSession: (sessionId) => storage.getState().sessions[sessionId],
            updateSessionMetadataWithRetry: (sessionId, updater) => this.updateSessionMetadataWithRetry(sessionId, updater),
            now: nowServerMs,
        });
    }

    private applyLocalReadCursor(sessionId: string, lastViewedSessionSeq: number): void {
        const session = storage.getState().sessions[sessionId];
        if (!session) return;

        const nextViewedSeq = Math.max(0, Math.trunc(lastViewedSessionSeq));
        const existingViewedSeq =
            typeof session.lastViewedSessionSeq === 'number' && Number.isFinite(session.lastViewedSessionSeq)
                ? Math.max(0, Math.trunc(session.lastViewedSessionSeq))
                : 0;
        const effectiveViewedSeq = Math.max(existingViewedSeq, nextViewedSeq);
        if (session.lastViewedSessionSeq === effectiveViewedSeq) return;

        storage.getState().applySessions([{
            ...session,
            lastViewedSessionSeq: effectiveViewedSeq,
        }]);
    }

    async markSessionViewed(sessionId: string, opts?: { sessionSeq?: number; pendingActivityAt?: number }): Promise<void> {
        const session = storage.getState().sessions[sessionId];
        if (!session) return;

        const sessionSeq = opts?.sessionSeq ?? session.seq ?? 0;
        // Pending queue does not affect unread; keep pendingActivityAt at 0 for backwards compatibility.
        const pendingActivityAt = 0;
        const existing = session.metadata?.readStateV1;
        const existingSeq = existing?.sessionSeq ?? 0;
        const needsRepair = existingSeq > sessionSeq;
        const existingAuthoritativeSeq =
            typeof session.lastViewedSessionSeq === 'number' && Number.isFinite(session.lastViewedSessionSeq)
                ? Math.max(0, Math.trunc(session.lastViewedSessionSeq))
                : 0;
        const nextAuthoritativeSeq = Math.max(existingAuthoritativeSeq, sessionSeq);

        const early = computeNextReadStateV1({
            prev: existing,
            sessionSeq,
            pendingActivityAt,
            now: nowServerMs(),
        });

        const shouldPublishReadCursor = nextAuthoritativeSeq > existingAuthoritativeSeq;
        if (!needsRepair && !early.didChange && !shouldPublishReadCursor) return;

        if (shouldPublishReadCursor) {
            this.applyLocalReadCursor(sessionId, nextAuthoritativeSeq);

            try {
                const result = await apiSocket.emitWithAck<{
                    result: 'success' | 'forbidden' | 'error';
                    lastViewedSessionSeq?: number;
                }>('update-read-cursor', {
                    sid: sessionId,
                    lastViewedSessionSeq: nextAuthoritativeSeq,
                });

                if (result.result === 'success') {
                    const acknowledgedSeq =
                        typeof result.lastViewedSessionSeq === 'number' && Number.isFinite(result.lastViewedSessionSeq)
                            ? Math.max(0, Math.trunc(result.lastViewedSessionSeq))
                            : nextAuthoritativeSeq;
                    this.applyLocalReadCursor(sessionId, acknowledgedSeq);
                }
            } catch {
                // The local read cursor is a UI observation. Keep it even if the server publish is retried by later sync.
            }
        }

        if (!session.metadata) {
            return;
        }

        await this.updateSessionMetadataWithRetry(sessionId, (metadata) => {
            const result = computeNextReadStateV1({
                prev: metadata.readStateV1,
                sessionSeq,
                pendingActivityAt,
                now: nowServerMs(),
            });
            if (!result.didChange) return metadata;
            return { ...metadata, readStateV1: result.next };
        });
    }

    async fetchPendingMessages(
        sessionId: string,
        expectedOutboxScope?: ServerAccountScope,
    ): Promise<void> {
        // Replay the durable outbox first so a message persisted before an app kill during a stalled
        // send is re-hydrated (visible + retriable) and reconciled against the server pending list.
        if (
            expectedOutboxScope
            && !areServerAccountScopesEqual(getActiveServerAccountScope(), expectedOutboxScope)
        ) {
            return;
        }
        const ownerContext = await this.resolvePendingQueueOwnerContext(sessionId);
        const outboxScope = ownerContext.outboxScope;
        if (
            expectedOutboxScope
            && !areServerAccountScopesEqual(outboxScope, expectedOutboxScope)
        ) {
            return;
        }
        const replayLocalIds = await replayPersistedPendingOutboxForSession(sessionId, outboxScope);
        for (const localId of replayLocalIds) {
            this.schedulePendingOutboxOperationRetry({ sessionId, localId, outboxScope });
        }
        await fetchAndApplyPendingMessagesV2({
            sessionId,
            encryption: ownerContext.readEncryption,
            request: ownerContext.request,
            outboxScope,
            isOutboxScopeCurrent: () => this.isPendingQueueOwnerScopeCurrent(sessionId, outboxScope),
        });
    }

    private rearmPendingOutboxForActiveScope = (): Promise<void> => {
        const outboxScope = getActiveServerAccountScope();
        if (!outboxScope) {
            return Promise.resolve();
        }
        const scopeKey = serverAccountScopeKeySuffix(outboxScope);
        return runWithInFlightDedupe(
            {
                get: () => this.pendingOutboxRearmInFlightByScope.get(scopeKey) ?? null,
                set: (value) => {
                    if (value) {
                        this.pendingOutboxRearmInFlightByScope.set(scopeKey, value);
                    } else {
                        this.pendingOutboxRearmInFlightByScope.delete(scopeKey);
                    }
                },
            },
            async () => {
                const sessionIds = await listPendingOutboxSessionIds(outboxScope);
                await runTasksWithLimit(
                    sessionIds.map((sessionId) => async () => {
                        if (!areServerAccountScopesEqual(getActiveServerAccountScope(), outboxScope)) {
                            return;
                        }
                        try {
                            await this.fetchPendingMessages(sessionId, outboxScope);
                        } catch {
                            // The durable row remains authoritative and the next lifecycle edge retries it.
                        }
                    }),
                    this.syncTuning.resumeConcurrencyLimit,
                );
            },
        );
    };

    async enqueuePendingMessage(
        sessionId: string,
        text: string,
        displayText?: string,
        metaOverrides?: Record<string, unknown>,
        options?: Readonly<{
            localId?: string | null;
            deliveryMode?: 'external_handoff';
            onLocalPendingProjectionCreated?: (event: Readonly<{ localId: string }>) => void;
            requestedAction: import('@piggercode/protocol').PendingRequestedActionV1;
            resumeWhenAvailable?: true;
        }>,
    ): Promise<PendingMessageEnqueueResultV2> {
        const ownerContext = await this.resolvePendingQueueOwnerContext(sessionId);
        const outboxScope = ownerContext.outboxScope;
        const wireMode = resolvePendingInputServerWireMode(await getServerFeaturesSnapshot({
            serverId: outboxScope.serverId,
        }));
        this.markSessionLiveTailIntent(sessionId);
        const result = await enqueuePendingMessageV2({
            sessionId,
            text,
            displayText,
            localId: options?.localId ?? undefined,
            deliveryMode: options?.deliveryMode,
            metaOverrides,
            encryption: ownerContext.enqueueEncryption,
            fetchArtifactWithBody: (artifactId) => this.fetchArtifactWithBody(artifactId),
            updateArtifact: (artifact) => storage.getState().updateArtifact(artifact),
            request: ownerContext.request,
            outboxScope,
            requestedAction: options?.requestedAction ?? { v: 1, kind: 'enqueue' },
            ...(options?.resumeWhenAvailable === true ? { resumeWhenAvailable: true as const } : {}),
            wireMode,
            onWireContractMismatch: async () => {
                await getServerFeaturesSnapshot({ serverId: outboxScope.serverId, force: true });
            },
            onLocalPendingProjectionCreated: options?.onLocalPendingProjectionCreated,
        });
        if (result.accepted === false && !result.terminal && !result.waitingForWireMode && readPendingLocalId(result.localId) !== null) {
            this.schedulePendingOutboxOperationRetry({ sessionId, localId: result.localId, outboxScope });
        }
        return result;
    }

    applySettings = (delta: Partial<Settings>) => {
        applySettingsLocalDelta({
            delta,
            settingsSecretsKey: this.settingsSecretsKey,
            getPendingSettings: () => this.pendingSettings,
            setPendingSettings: (next) => {
                this.pendingSettings = next;
            },
            schedulePendingSettingsFlush: () => this.schedulePendingSettingsFlush(),
        });
    }

    /**
     * Registration only consumes an already-granted OS permission, so a newly granted permission
     * must re-run it immediately instead of waiting for the next bootstrap or resume.
     */
    onPushPermissionGranted = () => {
        this.pushTokenSync.invalidate();
    }

    refreshProfile = async () => {
        await this.profileSync.invalidateAndAwait();
    }

    /**
     * One strict read of the account settings and, when `update.decide` returns a value, one write of that
     * key against the version read: nothing queued that could land later, no retries. Rejects when signed
     * out, when the settings cannot be read or opened, and when they changed before the write.
     */
    updateAccountSettingOnce = async (update: AccountSettingExclusiveUpdate) => {
        const params = this.createSettingsSyncParams();
        if (!params) throw new Error('Not signed in');
        await syncSettingsEngine({ ...params, exclusiveUpdate: update });
    }

    /**
     * The machines the server lists now, each decrypted by this one foreground read (not the store's cached
     * metadata); rejects when signed out, when a request fails, and when the server scope changes meanwhile.
     */
    readMachinesOrThrow = async () => {
        const credentials = this.credentials;
        if (!credentials) throw new Error('Not signed in');
        const generation = this.serverScopeGeneration;
        return await readMachinesOnce({
            credentials,
            encryption: this.encryption,
            getAccountEncryptionMode: async () => (await fetchAccountEncryptionMode(credentials, { retry: 'none' })).mode,
            machineDataKeys: this.machineDataKeys,
            request: (path, init) => serverFetch(path, init, { includeAuth: false, retry: 'none' }),
            shouldContinue: () => this.serverScopeGeneration === generation,
        });
    }

    async assumeUsers(userIds: string[]): Promise<void> {
        if (!this.credentials || userIds.length === 0) return;
        
        const state = storage.getState();
        // Filter out users we already have in cache (including null for 404s)
        const missingIds = userIds.filter(id => !(id in state.users));
        
        if (missingIds.length === 0) return;

        const isNotFoundError = (error: unknown): boolean => {
            const e = error as any;
            const status =
                e?.status ??
                e?.response?.status ??
                e?.data?.status ??
                e?.cause?.status ??
                null;
            return status === 404;
        };

        // Fetch missing users in parallel. Only cache null for explicit "not found" responses.
        // Do not cache null for transient errors; otherwise we permanently treat that user as absent.
        const results = await Promise.all(
            missingIds.map(async (id) => {
                try {
                    const profile = await getUserProfile(this.credentials!, id);
                    return { id, profile, cache: true };
                } catch (error) {
                    if (isNotFoundError(error)) {
                        return { id, profile: null as UserProfile | null, cache: true };
                    }
                    return { id, profile: undefined as unknown as UserProfile | null, cache: false };
                }
            }),
        );

        const usersMap: Record<string, UserProfile | null> = {};
        for (const r of results) {
            if (!r.cache) continue;
            usersMap[r.id] = r.profile;
        }

        if (Object.keys(usersMap).length > 0) {
            storage.getState().applyUsers(usersMap);
        }
    }

    //
    // Private
    //

    private getPrioritizedSessionHydrationIds = (): string[] => {
        const activeViewingSessionId = getActiveViewingSessionId();
        const visibleSessionIds = getVisibleSessionIds();
        const viewportPriorityLimit = Math.max(0, this.syncTuning.sessionViewportHydrationPriorityMaxRows);
        const prioritizedByViewport = Array.from(this.sessionViewport.entries())
            .sort((left, right) => right[1].lastUpdatedAt - left[1].lastUpdatedAt)
            .slice(0, viewportPriorityLimit)
            .map(([sessionId]) => sessionId);

        return Array.from(new Set([
            ...(activeViewingSessionId ? [activeViewingSessionId] : []),
            ...visibleSessionIds,
            ...prioritizedByViewport,
        ]));
    }

    private fetchSessions = async (options?: FetchSessionsOptions) => {
        if (!this.credentials) return;
        const generation = this.serverScopeGeneration;
        if (canShareFetchSessionsInFlight(options)) {
            const existing = this.fetchSessionsInFlight;
            if (existing && existing.generation === generation) {
                return existing.promise;
            }
        }
        const runFetch = this.fetchSessionsOnce(options, generation);
        if (canShareFetchSessionsInFlight(options)) {
            const sharedFetch = runFetch.finally(() => {
                if (this.fetchSessionsInFlight?.promise === sharedFetch) {
                    this.fetchSessionsInFlight = null;
                }
            });
            this.fetchSessionsInFlight = { generation, promise: sharedFetch };
            return sharedFetch;
        }
        return runFetch;
    }

    private fetchSessionsOnce = async (options: FetchSessionsOptions | undefined, generation: number) => {
        const shouldContinue = () => this.serverScopeGeneration === generation;
        const initialState = storage.getState();
        const activeServerSnapshot = getActiveServerSnapshot();
        const activeServerId = String(activeServerSnapshot.serverId ?? '').trim() || null;
        const warmCacheAccountId = resolveWarmCacheAccountScope(initialState.profile?.id);
        // Reuse the entries the warm cache already holds instead of allocating a fresh
        // projection of every renderable on every fetch (including every resume); rows
        // outside the persisted window are still projected so metadata coverage is
        // unchanged.
        const cachedSessionListEntries = buildSessionListCacheEntriesFromRenderables(
            initialState.sessionListRenderables,
            readPersistedSessionListWarmCacheEntries(activeServerId, warmCacheAccountId),
        );
        const activeViewingSessionId = getActiveViewingSessionId();
        const visibleSessionIds = getVisibleSessionIds();
        const activeHydrationSessionIds = Array.from(new Set([
            ...(activeViewingSessionId ? [activeViewingSessionId] : []),
            ...visibleSessionIds,
        ]));
        const activeHydrationSessionIdSet = new Set(activeHydrationSessionIds);
        const explicitPrioritizedHydrationIds = normalizeSessionListHydrationSessionIds(options?.prioritizeSessionIds);
        const explicitPrioritizedHydrationIdSet = new Set(explicitPrioritizedHydrationIds);
        const runtimePrioritizedHydrationIds = normalizeSessionListHydrationSessionIds(this.getPrioritizedSessionHydrationIds());
        const prioritizedHydrationIds = Array.from(new Set([
            ...explicitPrioritizedHydrationIds,
            ...runtimePrioritizedHydrationIds,
        ])).filter((sessionId) => (
            !activeHydrationSessionIdSet.has(sessionId)
            || explicitPrioritizedHydrationIdSet.has(sessionId)
        ));
        const isAppend = options?.mode === 'append';
        const includeActiveSessionRows = !isAppend;
        const includeSessionListAttentionRows = !isAppend && shouldIncludeSessionListAttentionRows(initialState.settings);
        // The list paints pinned rows, folders and manual order from organization state, so a
        // boot with none of it would either wait for this round trip or rearrange itself once
        // the snapshot lands. The warm cache removes both: boot hydration restores the
        // organization the user left behind, which is what makes this a background refresh.
        // Only a scope that has never cached an organization still waits, and it has nothing
        // on screen that could move.
        const hasLastKnownOrganizationSnapshot = activeServerId
            ? typeof initialState.sessionOrganizationSnapshotVersionByServerId[activeServerId] === 'number'
            : false;
        const organizationSnapshotRefresh = !isAppend && activeServerId
            ? fetchAndApplySessionOrganizationSnapshot({
                credentials: this.credentials,
                serverId: activeServerId,
                serverUrl: activeServerSnapshot.serverUrl,
                request: createSessionListOrganizationSnapshotRequest(),
                shouldContinue,
            })
            : null;
        if (organizationSnapshotRefresh) {
            if (hasLastKnownOrganizationSnapshot) {
                void organizationSnapshotRefresh
                    .then(() => {
                        if (!shouldContinue()) return;
                        persistSessionOrganizationWarmCache(
                            activeServerId,
                            warmCacheAccountId,
                            buildOrganizationProjectionForServer(storage.getState(), activeServerId),
                        );
                    })
                    .catch(() => undefined);
            } else {
                await organizationSnapshotRefresh;
            }
        }
        const organizationProjection = isAppend
            ? null
            : buildOrganizationProjectionForServer(storage.getState(), activeServerId);
        const hasOrganizationSnapshot = organizationProjection?.version != null;
        // One owner for the organization rows this list must hold — pinned sessions and sessions the
        // user explicitly kept in Needs attention — so a placement the snapshot already carries can
        // never be computed against a row the cursor page left behind.
        const organizationRequiredSessionIds = listSessionOrganizationRequiredHydrationSessionIds(organizationProjection);
        if (hasOrganizationSnapshot) {
            persistSessionOrganizationWarmCache(activeServerId, warmCacheAccountId, organizationProjection);
        }
        const requiredHydrationSessionIds = Array.from(new Set([
            ...normalizeSessionListHydrationSessionIds(options?.requiredHydrationSessionIds),
            ...organizationRequiredSessionIds,
        ]));
        const awaitSessionListHydration = options?.awaitSessionListHydration === true
            || organizationRequiredSessionIds.length > 0;
        if (syncPerformanceTelemetry.isEnabled()) {
            syncPerformanceTelemetry.count(
                'sync.sessions.fetch.hydrationInputs',
                buildSessionListFetchHydrationTelemetryFields({
                    mode: options?.mode ?? 'replace',
                    awaitSessionListHydration,
                    source: options?.hydrationTelemetrySource,
                    requiredHydrationSessionIds: options?.requiredHydrationSessionIds,
                    organizationRequiredSessionIds,
                    explicitPrioritizedSessionIds: explicitPrioritizedHydrationIds,
                    runtimePrioritizedSessionIds: runtimePrioritizedHydrationIds,
                    prioritizedHydrationSessionIds: prioritizedHydrationIds,
                    activeViewingSessionId,
                    visibleSessionIds,
                    activeHydrationSessionIds,
                    includeActiveSessionRows,
                    includeSessionListAttentionRows,
                }),
            );
        }
        const result = await fetchAndApplySessions({
            clientEncryptionRequirement: resolveUiClientEncryptionRequirement({
                syncedSettings: storage.getState().settings,
                localSettings: storage.getState().settings,
            }),
            serverId: activeServerId,
            sessionListCursor: isAppend ? this.sessionListNextCursor : null,
            sessionListMaxPages: 1,
            includeActiveSessionRows,
            includeSessionListAttentionRows,
            credentials: this.credentials,
            encryption: this.encryption,
            sessionDataKeys: this.sessionDataKeys,
            sessionDataKeyEnvelopes: this.sessionDataKeyEnvelopes,
            getExistingSession: (sessionId) => storage.getState().sessions[sessionId] ?? null,
            getCurrentSessionListRenderable: (sessionId) => storage.getState().sessionListRenderables[sessionId] ?? null,
            cachedSessionListEntries,
            shouldContinue,
            applySessionListRenderables: (sessions, applyOptions) => {
                if (!shouldContinue()) return;
                if (isAppend) {
                    storage.getState().mergeSessionListRenderables(sessions);
                    return;
                }
                storage.getState().replaceSessionListRenderables(sessions, {
                    coversWholeList: applyOptions?.coversWholeList === true,
                });
            },
            applySessionListRenderablePatches: (patches) => {
                if (!shouldContinue()) return;
                storage.getState().applySessionListRenderablePatches(patches);
            },
            onSnapshotFetched: (sessionIds) => {
                if (!shouldContinue()) return;
                this.activeServerSessionIds = isAppend
                    ? new Set([...this.activeServerSessionIds, ...sessionIds])
                    : new Set(sessionIds);
                this.hasFetchedSessionsSnapshotForActiveServer = true;
            },
            prioritizeSessionIds: prioritizedHydrationIds,
            activeSessionIds: activeHydrationSessionIds,
            requiredHydrationSessionIds,
            awaitSessionListHydration,
            sessionListEagerHydrationCount: isAppend
                ? this.syncTuning.sessionListAppendEagerHydrationCount
                : this.syncTuning.sessionListEagerHydrationCount,
            sessionListHydrationConcurrencyLimit: this.syncTuning.sessionListHydrationConcurrencyLimit,
            sessionListBackgroundHydrationConcurrencyLimit: this.syncTuning.sessionListBackgroundHydrationConcurrencyLimit,
            sessionListBackgroundHydrationMaxRows: this.syncTuning.sessionListBackgroundHydrationMaxRows,
            sessionListBackgroundHydrationYieldDelayMs: this.syncTuning.sessionListBackgroundHydrationYieldDelayMs,
            sessionListBackgroundHydrationYieldEveryRows: this.syncTuning.sessionListBackgroundHydrationYieldEveryRows,
            sessionListBackgroundHydrationGate: isAppend ? this.waitForSessionListScrollIdle : undefined,
            sessionListBackgroundHydrationApplyBatchSize: this.syncTuning.sessionListBackgroundHydrationApplyBatchSize,
            sessionListBackgroundHydrationApplyFlushDelayMs: this.syncTuning.sessionListBackgroundHydrationApplyFlushDelayMs,
            applySessions: (sessions) => {
                if (!shouldContinue()) return;
                this.applySessions(sessions);
            },
            repairInvalidReadStateV1: (params) => this.repairInvalidReadStateV1(params),
            log,
        });
        if (!shouldContinue()) return;
        const fetchedSessionIdSet = new Set(result.sessionIds);
        const missingRequiredHydrationSessionIds = requiredHydrationSessionIds.filter(
            (sessionId) => !fetchedSessionIdSet.has(sessionId),
        );
        const activeCredentials = this.credentials;
        const activeEncryption = this.encryption;
        if (!activeCredentials || !activeEncryption) return;
        await runTasksWithLimit(
            missingRequiredHydrationSessionIds.map((sessionId) => async () => {
                const stagedSessionDataKeys = new Map(this.sessionDataKeys);
                const stagedSessionDataKeyEnvelopes = new Map(this.sessionDataKeyEnvelopes);
                const exactResult = await fetchSessionByIdWithServerScope({
                    sessionId,
                    serverId: activeServerId,
                    activeCredentials,
                    activeEncryption,
                    sessionDataKeys: stagedSessionDataKeys,
                    sessionDataKeyEnvelopes: stagedSessionDataKeyEnvelopes,
                    activeRequest: (path, init) => apiSocket.request(path, init),
                    getExistingSession: (targetSessionId) => storage.getState().sessions[targetSessionId] ?? null,
                    applySessions: (sessions) => {
                        if (!shouldContinue()) return;
                        this.applySessions(sessions);
                    },
                    log,
                    includeTurnsProjection: false,
                });
                if (!shouldContinue()) return;
                if (!exactResult.ok) {
                    if (exactResult.errorCode === 'not_found') {
                        stagedSessionDataKeys.delete(sessionId);
                        stagedSessionDataKeyEnvelopes.delete(sessionId);
                        handleDeleteSessionSocketUpdate({
                            sessionId,
                            deleteSession: (targetSessionId) => storage.getState().deleteSession(targetSessionId),
                            removeSessionEncryption: (targetSessionId) => activeEncryption.removeSessionEncryption(targetSessionId),
                            removeProjectManagerSession: (targetSessionId) => projectManager.removeSession(targetSessionId),
                            clearScmStatusForSession: (targetSessionId) => scmStatusSync.clearForSession(targetSessionId),
                            log,
                        });
                        this.commitSessionDataKeyCacheEntry(
                            sessionId,
                            stagedSessionDataKeys,
                            stagedSessionDataKeyEnvelopes,
                        );
                        return;
                    }
                    throw new Error(
                        `Required session shell hydration failed for ${sessionId}: ${exactResult.errorCode ?? 'unknown'}`,
                    );
                }
                this.commitSessionDataKeyCacheEntry(
                    sessionId,
                    stagedSessionDataKeys,
                    stagedSessionDataKeyEnvelopes,
                );
            }),
            this.syncTuning.sessionListHydrationConcurrencyLimit,
        );
        if (!shouldContinue()) return;
        this.sessionListNextCursor = result.hasNext ? result.nextCursor : null;
        this.sessionListHasMore = result.hasNext;
    }

    public fetchMoreSessions = async (): Promise<void> => {
        if (!this.credentials || !this.sessionListHasMore || !this.sessionListNextCursor) return;
        if (this.fetchMoreSessionsInFlight) return this.fetchMoreSessionsInFlight;
        const promise = this.fetchSessions({ mode: 'append' }).finally(() => {
            if (this.fetchMoreSessionsInFlight === promise) {
                this.fetchMoreSessionsInFlight = null;
            }
        });
        this.fetchMoreSessionsInFlight = promise;
        return promise;
    }

    private fetchArchivedSessionsPage = async (options?: FetchArchivedSessionsOptions): Promise<void> => {
        if (!this.credentials) return;
        const generation = this.serverScopeGeneration;
        const shouldContinue = () => this.serverScopeGeneration === generation;
        const isAppend = options?.mode === 'append';
        const result = await fetchAndApplySessions({
            clientEncryptionRequirement: resolveUiClientEncryptionRequirement({
                syncedSettings: storage.getState().settings,
                localSettings: storage.getState().settings,
            }),
            sessionListPath: '/v2/sessions/archived',
            sessionListCursor: isAppend ? this.archivedSessionListNextCursor : null,
            sessionListMaxPages: 1,
            serverId: String(getActiveServerSnapshot().serverId ?? '').trim() || null,
            credentials: this.credentials,
            encryption: this.encryption,
            sessionDataKeys: this.sessionDataKeys,
            sessionDataKeyEnvelopes: this.sessionDataKeyEnvelopes,
            getExistingSession: (sessionId) => storage.getState().sessions[sessionId] ?? null,
            shouldContinue,
            applySessions: (sessions) => {
                if (!shouldContinue()) return;
                this.applySessions(sessions);
            },
            repairInvalidReadStateV1: (params) => this.repairInvalidReadStateV1(params),
            log,
        });
        if (!shouldContinue()) return;
        this.archivedSessionListNextCursor = result.hasNext ? result.nextCursor : null;
        this.archivedSessionListHasMore = result.hasNext;
    }

    public fetchArchivedSessions = async (): Promise<void> => {
        return this.fetchArchivedSessionsPage({ mode: 'replace' });
    }

    public fetchMoreArchivedSessions = async (): Promise<void> => {
        if (!this.credentials || !this.archivedSessionListHasMore || !this.archivedSessionListNextCursor) return;
        if (this.fetchMoreArchivedSessionsInFlight) return this.fetchMoreArchivedSessionsInFlight;
        const promise = this.fetchArchivedSessionsPage({ mode: 'append' }).finally(() => {
            if (this.fetchMoreArchivedSessionsInFlight === promise) {
                this.fetchMoreArchivedSessionsInFlight = null;
            }
        });
        this.fetchMoreArchivedSessionsInFlight = promise;
        return promise;
    }

    /**
     * Reads the active server's trash (回收站) into `useSessionTrashStore`. The trash is not part of the
     * session store, so its rows are collected here as they decrypt. The previous list stays until the new
     * read has rows; a newer read (or a server switch) supersedes an older one. A failed read leaves the
     * list as it was and marks the store `error`, so the screen can offer a retry instead of showing "empty".
     */
    public refreshTrashedSessions = async (): Promise<void> => {
        if (!this.credentials) return;
        const refreshGeneration = ++this.trashRefreshGeneration;
        const scopeGeneration = this.serverScopeGeneration;
        const shouldContinue = () => this.serverScopeGeneration === scopeGeneration && this.trashRefreshGeneration === refreshGeneration;
        const collected = new Map<string, Session>();
        const reported = new Set<string>();
        let pagesDone = false;
        const trashStore = useSessionTrashStore.getState();
        trashStore.update({ status: 'loading', complete: false });
        const publish = () => {
            if (!shouldContinue()) return;
            const hydratedAll = [...reported].every((id) => collected.has(id));
            useSessionTrashStore.getState().update({
                sessions: [...collected.values()],
                count: reported.size,
                ...(pagesDone ? { status: 'ready' as const, complete: hydratedAll } : {}),
            });
        };
        try {
            let cursor: string | null = null;
            do {
                const result = await fetchAndApplySessions({
                    clientEncryptionRequirement: resolveUiClientEncryptionRequirement({
                        syncedSettings: storage.getState().settings,
                        localSettings: storage.getState().settings,
                    }),
                    sessionListPath: '/v2/sessions/trash',
                    sessionListCursor: cursor,
                    sessionListMaxPages: 1,
                    serverId: String(getActiveServerSnapshot().serverId ?? '').trim() || null,
                    credentials: this.credentials,
                    encryption: this.encryption,
                    sessionDataKeys: this.sessionDataKeys,
                    sessionDataKeyEnvelopes: this.sessionDataKeyEnvelopes,
                    shouldContinue,
                    onSnapshotFetched: (sessionIds) => {
                        for (const id of sessionIds) reported.add(id);
                        publish();
                    },
                    applySessions: (sessions) => {
                        for (const session of sessions) {
                            if (typeof session.trashedAt === 'number') collected.set(session.id, session as Session);
                        }
                        publish();
                    },
                    repairInvalidReadStateV1: (params) => this.repairInvalidReadStateV1(params),
                    log,
                });
                if (!shouldContinue()) return;
                cursor = result.hasNext ? result.nextCursor : null;
            } while (cursor);
            pagesDone = true;
            // An empty trash applies no rows, so publish the (possibly empty) result once the read is done.
            publish();
        } catch (error) {
            if (shouldContinue()) useSessionTrashStore.getState().update({ status: 'error', complete: false });
            throw error;
        }
    }

    private trashRefreshTimer: ReturnType<typeof setTimeout> | null = null;

    /** Re-reads the trash shortly after a session was trashed, restored or deleted; bursts collapse into one read. */
    public scheduleTrashRefresh = (): void => {
        if (this.trashRefreshTimer) clearTimeout(this.trashRefreshTimer);
        this.trashRefreshTimer = setTimeout(() => {
            this.trashRefreshTimer = null;
            fireAndForget(this.refreshTrashedSessions(), { tag: 'Sync.scheduleTrashRefresh', logToConsole: false });
        }, 500);
    }

    private isSessionKnownOnActiveServer = (sessionId: string): boolean => {
        if (this.activeServerSessionIds.has(sessionId)) {
            return true;
        }

        if (!this.hasFetchedSessionsSnapshotForActiveServer) {
            return Boolean(storage.getState().sessions[sessionId]);
        }

        return false;
    }

    private isSessionKnownOnResolvedOwnerServer = (sessionId: string): boolean => {
        if (this.isSessionKnownOnActiveServer(sessionId)) {
            return true;
        }

        const preferredServerId = resolvePreferredServerIdForSessionId(sessionId);
        const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
        if (preferredServerId && !areServerProfileIdentifiersEquivalent(preferredServerId, activeServerId)) {
            return true;
        }
        // The active-server list snapshot is not an exhaustive session registry: archived
        // sessions and rows beyond the snapshot page are absent while still being owned by
        // the active server. A storage-present session whose resolved owner IS the active
        // server is known — this guard exists to prevent cross-server fetches, not to
        // classify snapshot membership.
        return Boolean(storage.getState().sessions[sessionId]);
    }

    private createSessionRequest = (sessionId: string): ((path: string, init?: RequestInit) => Promise<Response>) => {
        return createSessionRequestWithServerScope({
            serverId: resolvePreferredServerIdForSessionId(sessionId),
            activeRequest: (path, init) => apiSocket.request(path, init),
        });
    }

    private async resolvePendingQueueOwnerRoute(sessionId: string) {
        const preferredServerId = resolvePreferredServerIdForSessionId(sessionId);
        const context = await resolveServerScopedSessionContext({
            serverId: preferredServerId,
            timeoutMs: this.syncTuning.sessionRpcTimeoutMs,
        });
        if (context.scope === 'active') {
            return { context, outboxScope: requireActivePendingOutboxScope() } as const;
        }

        const outboxScope = createServerAccountScope(context.targetServerId, context.targetAccountId);
        if (!outboxScope) {
            throw new Error('Pending queue owner did not resolve to a server-account scope');
        }
        return { context, outboxScope } as const;
    }

    private async resolvePendingQueueOwnerContext(
        sessionId: string,
        expectedActiveScope?: ServerAccountScope,
    ): Promise<ResolvedPendingQueueOwnerContext> {
        const ownPendingRequest = (
            request: (path: string, init?: RequestInit) => Promise<Response>,
        ) => createPendingQueueRequest({
            request,
            writeTimeoutMs: readServerFetchWriteTimeoutMs(),
        });
        if (expectedActiveScope) {
            const assertCapturedActiveScope = (): void => {
                if (!areServerAccountScopesEqual(getActiveServerAccountScope(), expectedActiveScope)) {
                    throw new Error('Pending queue owner scope changed');
                }
            };
            return {
                outboxScope: expectedActiveScope,
                request: ownPendingRequest(async (path, init) => {
                    assertCapturedActiveScope();
                    const response = await apiSocket.request(path, init);
                    assertCapturedActiveScope();
                    return response;
                }),
                enqueueEncryption: this.encryption,
                readEncryption: this.encryption,
            };
        }
        const route = await this.resolvePendingQueueOwnerRoute(sessionId);
        if (route.context.scope === 'active') {
            const assertCapturedActiveScope = (): void => {
                if (!areServerAccountScopesEqual(getActiveServerAccountScope(), route.outboxScope)) {
                    throw new Error('Pending queue owner scope changed');
                }
            };
            return {
                outboxScope: route.outboxScope,
                request: ownPendingRequest(async (path, init) => {
                    // apiSocket is dynamically bound to the active account. Fence immediately
                    // before entering it, then fence again before any caller applies completion.
                    assertCapturedActiveScope();
                    const response = await apiSocket.request(path, init);
                    assertCapturedActiveScope();
                    return response;
                }),
                enqueueEncryption: this.encryption,
                readEncryption: this.encryption,
            };
        }

        const session = storage.getState().sessions[sessionId] ?? null;
        const sessionEncryption = session?.encryptionMode === 'plain'
            ? null
            : await resolveScopedPendingSessionEncryption({ context: route.context, sessionId });
        const ownerEncryption = {
            getSessionEncryption: (candidateSessionId: string) =>
                candidateSessionId === sessionId ? sessionEncryption : null,
        } satisfies PendingQueueEncryption & PendingQueueReadEncryption;
        return {
            outboxScope: route.outboxScope,
            request: ownPendingRequest(createSessionRequestForResolvedServerScope({
                context: route.context,
                activeRequest: async () => {
                    throw new Error('Pending queue owner unexpectedly resolved through the active request');
                },
            })),
            enqueueEncryption: ownerEncryption,
            readEncryption: ownerEncryption,
        };
    }

    private async isPendingQueueOwnerScopeCurrent(
        sessionId: string,
        expectedScope: ServerAccountScope,
    ): Promise<boolean> {
        const preferredServerId = resolvePreferredServerIdForSessionId(sessionId);
        const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
        if (!preferredServerId || areServerProfileIdentifiersEquivalent(preferredServerId, activeServerId)) {
            return areServerAccountScopesEqual(getActiveServerAccountScope(), expectedScope);
        }
        const context = await resolveServerScopedSessionContext({
            serverId: preferredServerId,
            timeoutMs: this.syncTuning.sessionRpcTimeoutMs,
        });
        return context.scope === 'scoped'
            && areServerAccountScopesEqual(
                createServerAccountScope(context.targetServerId, context.targetAccountId),
                expectedScope,
            );
    }

    private createSessionMessagesRequest = (sessionId: string): ((path: string) => Promise<Response>) => {
        const request = this.createSessionRequest(sessionId);
        return (path: string) => request(path, { method: 'GET' });
    }

    /**
     * Get the decrypted per-session data encryption key (DEK) if available.
     *
     * @remarks
     * This is intentionally in-memory only; it returns null if the session key
     * hasn't been fetched/decrypted yet.
     */
    public getSessionDataKey(sessionId: string): Uint8Array | null {
        const key = this.sessionDataKeys.get(sessionId);
        if (!key) return null;
        // Defensive copy (callers should treat keys as immutable).
        return new Uint8Array(key);
    }

    public refreshMachines = async () => {
        return this.fetchMachines();
    }

      public retryNow = () => {
          let reconnectSocket = false;
          try {
              storage.getState().clearSyncError();
              this.disconnectSocketIntentionally();
              reconnectSocket = true;
          } catch {
              // ignore
          }
          try {
              this.settingsSync.invalidateCoalesced();
          } catch {
              // ignore
          }
          try {
              fireAndForget(invalidateAllServerReachabilitySupervisors(), {
                  tag: 'Sync.invalidateAllServerReachabilitySupervisors.manual',
              });
          } catch {
              // ignore
          }
          const resume = this.resumeSync('manual');
          fireAndForget(resume, { tag: 'Sync.resumeSync.manual' });
          if (reconnectSocket) {
              try {
                  this.connectSocketWithPostSubscriptionCatchUp();
              } catch {
                  // The manual HTTP resume remains active; the next successful connection will
                  // consume the armed post-subscription catch-up demand.
              }
          }
      }

      public resumeSync = (reason: 'app-foreground' | 'socket-reconnect' | 'manual' | 'server-reachable' | 'changes-catch-up'): Promise<void> => {
          return runWithInFlightDedupe(
              {
                  get: () => this.resumeInFlight,
                  set: (value) => {
                      this.resumeInFlight = value;
                  },
              },
              async () => {
                  const shouldContinue = this.createServerScopeGuard();
                  if (
                      (reason === 'socket-reconnect' || reason === 'server-reachable' || reason === 'changes-catch-up')
                      && !this.isForeground
                  ) {
                      return;
                  }
                  if (this.pauseController.isPaused()) {
                      return;
                  }
                  await this.pauseController.waitUntilResumed();
                  if (!shouldContinue()) {
                      return;
                  }
                  if (!this.credentials) {
                      return;
                  }

                  const accountId = String(this.serverID ?? '').trim() || null;

                  if (!accountId) {
                      if (!shouldContinue()) {
                          return;
                      }
                      await this.snapshotRefreshOnResume({ mode: 'fallback', reason: 'missing-profile' });
                      return;
                  }

                  if (reason !== 'changes-catch-up') {
                      await this.rearmPendingOutboxForActiveScope();
                      if (!shouldContinue()) {
                          return;
                      }

                      await this.refreshSessionDraftRepositoryForSync({
                          forceSnapshotHydration: reason === 'manual' || this.sessionDraftOfflineCatchUpPending,
                      });
                      if (!shouldContinue()) {
                          return;
                      }
                  }

                  const { status, refreshedByCatchUp } = await this.resumeViaChanges({
                      accountId,
                      shouldContinue,
                      allowOfflineSnapshotRefresh: reason !== 'changes-catch-up',
                  });
                  if (status === 'aborted') {
                      return;
                  }
                  if (status === 'fallback') {
                      if (!shouldContinue()) {
                          return;
                      }
                      await this.snapshotRefreshOnResume({ mode: 'fallback', reason: 'changes-fallback' });
                      return;
                  }

                  if (reason === 'changes-catch-up') {
                      return;
                  }

                  if (!shouldContinue()) {
                      return;
                  }
                  await this.catchUpLoadedDirectSessionsOnResume();
                  if (!shouldContinue()) {
                      return;
                  }

                  const invalidateBounded = async (syncUnit: InvalidateSync, timeoutMs: number): Promise<void> => {
                      if (!shouldContinue()) {
                          return;
                      }
                      syncUnit.invalidateCoalesced();
                      await syncUnit.awaitQueue({ timeoutMs });
                  };

                  // Activity/presence updates are delivered via ephemerals and are not recovered for the
                  // window in which the socket was down. Gate this on measured socket downtime rather than the
                  // resume reason: a background→foreground cycle disconnects the socket intentionally, and an
                  // intentional disconnect resets apiSocket's reconnect bookkeeping, so `socket-reconnect`
                  // never fires for it. Gating on the reason left a resuming client with stale session.active
                  // and machine-online state until the next keep-alive ephemeral (0–20s).
                  //
                  // Skip whatever the changes catch-up already refreshed in this same resume: it
                  // runs the identical full refresh (session-organization + sessions/active +
                  // /v2/sessions?includeAttention, /v1/machines) and its session refresh awaits
                  // hydration, so repeating it here fired a second complete catch-up wave seconds
                  // after the first.
                  if (this.readSocketOfflineDurationMs() > 0) {
                      const offlineRecoveryTasks: Array<() => Promise<void>> = [];
                      if (!refreshedByCatchUp.sessions) {
                          offlineRecoveryTasks.push(
                              () => invalidateBounded(this.sessionsSync, this.syncTuning.resumeQuickInvalidateTimeoutMs),
                          );
                      }
                      if (!refreshedByCatchUp.machines) {
                          offlineRecoveryTasks.push(
                              () => invalidateBounded(this.machinesSync, this.syncTuning.resumeQuickInvalidateTimeoutMs),
                          );
                      }
                      if (offlineRecoveryTasks.length > 0) {
                          await runTasksWithLimit(offlineRecoveryTasks, this.syncTuning.resumeConcurrencyLimit);
                      }
                  }

                    await runTasksWithLimit(
                        [
                            () => invalidateBounded(this.pushTokenSync, this.syncTuning.resumeQuickInvalidateTimeoutMs),
                            () => invalidateBounded(this.nativeUpdateSync, this.syncTuning.resumeQuickInvalidateTimeoutMs),
                        ],
                        this.syncTuning.resumeConcurrencyLimit
                    );
                }
            );
        };

      private bootstrapSync = async (): Promise<void> => {
          if (this.isBootstrapSyncRunning) {
              return;
          }
          await this.pauseController.waitUntilResumed();
          if (!this.credentials) {
              return;
          }
          if (this.isBootstrapSyncRunning) {
              return;
          }
          this.isBootstrapSyncRunning = true;
          this.legacySessionOrganizationImportedPinnedSessionIdsForBootstrap.clear();

          const invalidateBounded = async (syncUnit: InvalidateSync, timeoutMs: number): Promise<void> => {
              syncUnit.invalidateCoalesced();
              await syncUnit.awaitQueue({ timeoutMs });
          };

          try {
              // Bootstrap concurrency is slightly higher to reduce time-to-first-render.
              const bootstrapConcurrencyLimit = this.syncTuning.bootstrapConcurrencyLimit;

              // Phase 1: load core UI state and every projection consumed immediately after readiness.
              await runTasksWithLimit(
                  [
                      () => invalidateBounded(this.settingsSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                      () => invalidateBounded(this.profileSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                      () => invalidateBounded(this.sessionsSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                      () => invalidateBounded(this.machinesSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                      () => invalidateBounded(this.artifactsSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                      () => invalidateBounded(this.accountPetsSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                  ],
                  bootstrapConcurrencyLimit
              );

              await this.refreshSessionDraftRepositoryForSync();

              await this.rearmPendingOutboxForActiveScope();

              const importedPinnedSessionIds = this.consumeBootstrapLegacyOrganizationImportedPinnedSessionIds();
              if (importedPinnedSessionIds.length > 0) {
                  await this.fetchSessions({
                      awaitSessionListHydration: true,
                      requiredHydrationSessionIds: importedPinnedSessionIds,
                      prioritizeSessionIds: importedPinnedSessionIds,
                      hydrationTelemetrySource: 'bootstrapImportedPins',
                  });
              }

              try {
                  storage.getState().applyReady();
              } catch {
                  // ignore
              }

              // Phase 2: load non-critical lists.
              await runTasksWithLimit(
                  [
                      () => invalidateBounded(this.automationsSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                      () => invalidateBounded(this.friendsSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                      () => invalidateBounded(this.friendRequestsSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                      () => invalidateBounded(this.feedSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                      () => invalidateBounded(this.pushTokenSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                      () => invalidateBounded(this.nativeUpdateSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                  ],
                  this.syncTuning.resumeConcurrencyLimit
              );
          } finally {
              this.isBootstrapSyncRunning = false;
              this.legacySessionOrganizationImportedPinnedSessionIdsForBootstrap.clear();
          }
        };

      private snapshotRefreshOnResume = async (opts: { mode: 'fallback' | 'long-offline'; reason: string }): Promise<void> => {
          if (this.pauseController.isPaused()) {
              return;
          }
          await this.pauseController.waitUntilResumed();
          if (!this.credentials) {
              return;
          }

          const invalidateBounded = async (syncUnit: InvalidateSync, timeoutMs: number): Promise<void> => {
              syncUnit.invalidateCoalesced();
              await syncUnit.awaitQueue({ timeoutMs });
          };

          const concurrencyLimit = this.syncTuning.resumeConcurrencyLimit;

          // Rebuild core lists first (sessions drives most downstream state).
          await runTasksWithLimit(
              [
                  () => invalidateBounded(this.sessionsSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                  () => invalidateBounded(this.machinesSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
              ],
              concurrencyLimit
          );

          await this.refreshSessionDraftRepositoryForSync({ forceSnapshotHydration: true });

          // Catch up transcripts only for sessions that are already loaded locally AND are live
          // content consumers right now. The catch-up policy already no-ops for hidden
          // non-consumers (see fetchMessages); this filter just avoids enqueueing idle
          // InvalidateSync units for every loaded-but-hidden session on each reconnect sweep.
          const loadedSessionIds: string[] = [];
          try {
              const sessions = storage.getState().sessionMessages;
              for (const sessionId of Object.keys(sessions)) {
                  if (
                      sessions[sessionId]?.isLoaded === true
                      && resolveSessionLiveConsumption(sessionId).isFullContentConsumer
                  ) {
                      loadedSessionIds.push(sessionId);
                  }
              }
          } catch {
              // ignore
          }

          await runTasksWithLimit(
              loadedSessionIds.map((sessionId) => async () => {
                  await invalidateBounded(this.getOrCreateMessagesSync(sessionId), this.syncTuning.invalidateSyncAwaitTimeoutMs);
                  scmStatusSync.invalidate(sessionId);
              }),
              this.syncTuning.messageCatchUpConcurrencyLimit
          );

          // Refresh the rest with bounded concurrency.
          await runTasksWithLimit(
              [
                  () => invalidateBounded(this.artifactsSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                  () => invalidateBounded(this.accountPetsSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                  () => invalidateBounded(this.automationsSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                  () => invalidateBounded(this.friendsSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                  () => invalidateBounded(this.friendRequestsSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                  () => invalidateBounded(this.feedSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                  () => invalidateBounded(this.settingsSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
                  () => invalidateBounded(this.profileSync, this.syncTuning.invalidateSyncAwaitTimeoutMs),
              ],
              concurrencyLimit
          );
      };

    public refreshMachinesThrottled = async (params?: { staleMs?: number; force?: boolean }) => {
        if (!this.credentials) return;
        const staleMs = params?.staleMs ?? 30_000;
        const force = params?.force ?? false;
        const now = Date.now();

        if (!force && (now - this.lastMachinesRefreshAt) < staleMs) {
            return;
        }

        if (this.machinesRefreshInFlight) {
            return this.machinesRefreshInFlight;
        }

        this.machinesRefreshInFlight = this.fetchMachines()
            .then(() => {
                this.lastMachinesRefreshAt = Date.now();
            })
            .finally(() => {
                this.machinesRefreshInFlight = null;
            });

        return this.machinesRefreshInFlight;
    }

    public refreshSessions = async (options?: Readonly<{ awaitSessionListHydration?: boolean }>) => {
        if (options?.awaitSessionListHydration === true) {
            return await this.fetchSessions({ awaitSessionListHydration: true });
        }
        return this.sessionsSync.invalidateAndAwait();
    }

    /**
     * Generic session metadata patching surface for feature modules that need to
     * atomically update encrypted metadata (with version-mismatch retries).
     */
    public patchSessionMetadataWithRetry = async (
        sessionId: string,
        updater: (metadata: Metadata) => Metadata,
        options?: Readonly<{ serverId?: string | null }>,
    ): Promise<void> => {
        await this.updateSessionMetadataWithRetry(sessionId, updater, options);
    }

    public getCredentials() {
        return this.credentials;
    }

    // Artifact methods
    public fetchArtifactsList = async (): Promise<void> => {
        const generation = this.serverScopeGeneration;
        const { shouldContinue } = createSyncGenerationGuard({
            capturedGeneration: generation,
            getCurrentGeneration: () => this.serverScopeGeneration,
        });
        await fetchAndApplyArtifactsList({
            credentials: this.credentials,
            encryption: this.encryption,
            artifactDataKeys: this.artifactDataKeys,
            shouldContinue,
            applyArtifacts: (artifacts) => storage.getState().applyArtifacts(artifacts),
        });
    }

    public async fetchArtifactWithBody(artifactId: string): Promise<DecryptedArtifact | null> {
        if (!this.credentials) return null;

        return await fetchArtifactWithBodyFromApi({
            credentials: this.credentials,
            artifactId,
            encryption: this.encryption,
            artifactDataKeys: this.artifactDataKeys,
        });
    }

    public async createArtifact(
        title: string | null, 
        body: string | null,
        sessions?: string[],
        draft?: boolean
    ): Promise<string> {
        if (!this.credentials) {
            throw new Error('Not authenticated');
        }

        return await createArtifactViaApi({
            credentials: this.credentials,
            title,
            body,
            sessions,
            draft,
            encryption: this.encryption,
            artifactDataKeys: this.artifactDataKeys,
            addArtifact: (artifact) => storage.getState().addArtifact(artifact),
        });
    }

    public async updateArtifact(
        artifactId: string, 
        title: string | null, 
        body: string | null,
        sessions?: string[],
        draft?: boolean
    ): Promise<void> {
        if (!this.credentials) {
            throw new Error('Not authenticated');
        }

        await updateArtifactViaApi({
            credentials: this.credentials,
            artifactId,
            title,
            body,
            sessions,
            draft,
            encryption: this.encryption,
            artifactDataKeys: this.artifactDataKeys,
            getArtifact: (id) => storage.getState().artifacts[id],
            updateArtifact: (artifact) => storage.getState().updateArtifact(artifact),
        });
    }

    private fetchMachines = async () => {
        if (!this.credentials) return;
        const generation = this.serverScopeGeneration;
        const sourceServerId = String(getActiveServerSnapshot().serverId ?? '').trim() || null;
        const shouldContinue = () => this.serverScopeGeneration === generation;
        const cachedMachineDisplayEntries = buildMachineDisplayCacheEntriesFromRenderables(storage.getState().machineDisplayById);

        await fetchAndApplyMachines({
            credentials: this.credentials,
            encryption: this.encryption,
            getAccountEncryptionMode: async () => (await fetchAccountEncryptionMode(this.credentials, { retry: 'none' })).mode,
            machineDataKeys: this.machineDataKeys,
            throwOnError: false,
            getExistingMachine: (machineId) => storage.getState().machines[machineId] ?? null,
            cachedMachineDisplayEntries,
            shouldContinue,
            applyMachineDisplayEntries: (machines) => {
                if (!shouldContinue()) return;
                storage.getState().replaceMachineDisplays(machines, { sourceServerId });
            },
            machineDisplayHydrationConcurrencyLimit: this.syncTuning.machineDisplayHydrationConcurrencyLimit,
            machineDisplayBackgroundHydrationApplyBatchSize: this.syncTuning.machineDisplayBackgroundHydrationApplyBatchSize,
            applyMachines: (machines, replace) => {
                if (!shouldContinue()) return;
                storage.getState().applyMachines(machines, replace, { sourceServerId });
            },
            replace: true,
        });
    }

    private fetchFriends = async () => {
        if (!this.credentials) return;
        const generation = this.serverScopeGeneration;
        const { shouldContinue } = createSyncGenerationGuard({
            capturedGeneration: generation,
            getCurrentGeneration: () => this.serverScopeGeneration,
        });
        await fetchAndApplyFriends({
            credentials: this.credentials,
            shouldContinue,
            applyFriends: (friends) => storage.getState().applyFriends(friends),
        });
    }

    private fetchFriendRequests = async () => {
        // Friend requests are now included in the friends list with status='pending'
        // This method is kept for backward compatibility but does nothing
        log.log('👥 fetchFriendRequests called - now handled by fetchFriends');
    }

    private fetchAutomations = async () => {
        const generation = this.serverScopeGeneration;
        const { shouldContinue } = createSyncGenerationGuard({
            capturedGeneration: generation,
            getCurrentGeneration: () => this.serverScopeGeneration,
        });
        await fetchAndApplyAutomations({
            credentials: this.credentials,
            shouldContinue,
            applyAutomations: (automations) => storage.getState().applyAutomations(automations),
            loadedAutomationRunIds: Object.keys(storage.getState().automationRunsByAutomationId),
            setAutomationRuns: (automationId, runs) => storage.getState().setAutomationRuns(automationId, runs),
        });
    }

    private fetchAccountPets = async () => {
        const generation = this.serverScopeGeneration;
        const { shouldContinue } = createSyncGenerationGuard({
            capturedGeneration: generation,
            getCurrentGeneration: () => this.serverScopeGeneration,
        });
        await fetchAndApplyAccountPets({
            credentials: this.credentials,
            shouldContinue,
            readScope: () => storage.getState().petsScope,
            applyAccountPets: (pets) => storage.getState().applyAccountPets(pets),
            applyAccountPetsForScope: (scope, pets) => storage.getState().applyAccountPetsForScope(scope, pets),
        });
    }

    private fetchFeed = async () => {
        if (!this.credentials) return;
        const generation = this.serverScopeGeneration;
        const { shouldContinue } = createSyncGenerationGuard({
            capturedGeneration: generation,
            getCurrentGeneration: () => this.serverScopeGeneration,
        });
        await fetchAndApplyFeed({
            credentials: this.credentials,
            getFeedItems: () => storage.getState().feedItems,
            getFeedHead: () => storage.getState().feedHead,
            assumeUsers: (userIds) => this.assumeUsers(userIds),
            getUsers: () => storage.getState().users,
            shouldContinue,
            applyFeedItems: (items) => storage.getState().applyFeedItems(items),
            log,
        });
    }

    private syncSettings = async () => {
        const settingsSyncParams = this.createSettingsSyncParams();
        if (!settingsSyncParams) return;
        await syncSettingsEngine(settingsSyncParams);
    }

    private createSettingsSyncParams(): SyncSettingsParams | null {
        if (!this.credentials) return null;
        const settingsScope = this.pendingSettingsScope;
        const pendingSettings = { ...this.pendingSettings };
        const generation = this.serverScopeGeneration;
        return {
            credentials: this.credentials,
            encryption: this.encryption,
            settingsScope,
            pendingSettings,
            settingsSecretsKey: this.settingsSecretsKey,
            settingsSecretsReadKeys: this.settingsSecretsReadKeys,
            clearPendingSettings: (nextPendingSettings) => {
                if (settingsScope) {
                    savePendingAccountSettings(settingsScope, nextPendingSettings);
                    if (areAccountSettingsScopesEqual(this.pendingSettingsScope, settingsScope)) {
                        this.pendingSettings = nextPendingSettings;
                    }
                    return;
                }
                this.pendingSettings = nextPendingSettings;
            },
            onLegacySessionOrganizationImported: ({ pinnedSessionIds }) => {
                this.handleLegacySessionOrganizationImported({
                    generation,
                    settingsScope,
                    pinnedSessionIds,
                });
            },
            // The persisted queue (shared with other tabs of this account) and this tab's live edits (their
            // save is debounced); after a scope change, only that scope's persisted queue.
            readPendingSettings: () => {
                const persisted = settingsScope ? loadPendingAccountSettings(settingsScope) : loadPendingSettings();
                const isCurrentScope = !settingsScope || areAccountSettingsScopesEqual(this.pendingSettingsScope, settingsScope);
                return { persisted, live: isCurrentScope ? { ...this.pendingSettings } : {} };
            },
        };
    }

    private handleLegacySessionOrganizationImported(params: Readonly<{
        generation: number;
        settingsScope: AccountSettingsScope | null;
        pinnedSessionIds: readonly string[];
    }>): void {
        if (params.generation !== this.serverScopeGeneration) return;
        if (!params.settingsScope || !areAccountSettingsScopesEqual(this.pendingSettingsScope, params.settingsScope)) return;
        const pinnedSessionIds = Array.from(new Set(
            params.pinnedSessionIds
                .map((sessionId) => String(sessionId ?? '').trim())
                .filter(Boolean),
        ));
        if (pinnedSessionIds.length === 0) return;
        if (this.isBootstrapSyncRunning) {
            for (const sessionId of pinnedSessionIds) {
                this.legacySessionOrganizationImportedPinnedSessionIdsForBootstrap.add(sessionId);
            }
            return;
        }
        fireAndForget((async () => {
            await this.sessionsSync.awaitQueue({ timeoutMs: this.syncTuning.invalidateSyncAwaitTimeoutMs });
            if (params.generation !== this.serverScopeGeneration) return;
            if (!areAccountSettingsScopesEqual(this.pendingSettingsScope, params.settingsScope)) return;
            await this.fetchSessions({
                awaitSessionListHydration: true,
                requiredHydrationSessionIds: pinnedSessionIds,
                prioritizeSessionIds: pinnedSessionIds,
                hydrationTelemetrySource: 'legacyImportedPins',
            });
        })(), { tag: 'Sync.legacySessionOrganizationImportedPins.fetchSessions' });
    }

    private consumeBootstrapLegacyOrganizationImportedPinnedSessionIds(): string[] {
        const sessionIds = [...this.legacySessionOrganizationImportedPinnedSessionIdsForBootstrap];
        this.legacySessionOrganizationImportedPinnedSessionIdsForBootstrap.clear();
        return sessionIds;
    }

    public prepareAccountSettingsForDaemonSpawn = async (): Promise<PreparedAccountSettingsForDaemonSpawn> => {
        this.flushPendingSettingsForCurrentScopeNow();
        return await prepareAccountSettingsForDaemonSpawnEngine({
            settingsScope: this.pendingSettingsScope,
            pendingSettings: { ...this.pendingSettings },
            getActiveSettingsScope: () => storage.getState().settingsScope,
            getCurrentSettingsVersion: () => storage.getState().settingsVersion,
            flushPendingServerSettings: async () => {
                await this.syncSettings();
            },
            clearPendingSettings: (submittedPendingSettings) => {
                const settingsScope = this.pendingSettingsScope;
                const nextPendingSettings = removeCommittedPendingSettings(this.pendingSettings, submittedPendingSettings);
                if (settingsScope) {
                    savePendingAccountSettings(settingsScope, nextPendingSettings);
                }
                this.pendingSettings = nextPendingSettings;
            },
        });
    }

    private fetchProfile = async () => {
        if (!this.credentials) return;
        const generation = this.serverScopeGeneration;
        const { shouldContinue } = createSyncGenerationGuard({
            capturedGeneration: generation,
            getCurrentGeneration: () => this.serverScopeGeneration,
        });
        const scope = this.pendingSettingsScope;
        await fetchAndApplyProfile({
            credentials: this.credentials,
            shouldContinue,
            applyProfile: (profile) => {
                if (scope) {
                    storage.getState().applyProfileForScope(scope, profile);
                    return;
                }
                storage.getState().applyProfile(profile);
            },
            noteReadFailed: () => storage.getState().noteProfileReadFailed(),
        });
    }

    private fetchNativeUpdate = async () => {
        try {
            // Skip in development
            if ((Platform.OS !== 'android' && Platform.OS !== 'ios') || !Constants.expoConfig?.version) {
                return;
            }
            if (Platform.OS === 'ios' && !Constants.expoConfig?.ios?.bundleIdentifier) {
                return;
            }
            if (Platform.OS === 'android' && !Constants.expoConfig?.android?.package) {
                return;
            }
            // The released client version cannot change between two foregrounds of the same app
            // process, so this fired once per foreground for an answer that was already known.
            // Gated at the owner, like `refreshMachinesThrottled`, so every invalidation path — the
            // resume tail, bootstrap, and any future caller — inherits it; the stamp advances only
            // on a successful check so a failed one is retried at the next invalidation.
            if ((Date.now() - this.lastNativeUpdateCheckAt) < NATIVE_UPDATE_CHECK_STALE_MS) {
                return;
            }

            // Use the same canonical client identity as HTTP and Socket.IO session sync.
            const declaration = readCurrentUiClientCompatibilityDeclaration();
            const version = Constants.expoConfig?.version!;
            const appId = (Platform.OS === 'ios' ? Constants.expoConfig?.ios?.bundleIdentifier! : Constants.expoConfig?.android?.package!);
            const requestBody = ClientVersionCheckRequestV1Schema.parse({
                v: 1,
                clientKind: declaration.clientKind,
                appVersion: version,
                ...(declaration.releaseChannel ? { releaseChannel: declaration.releaseChannel } : {}),
                appId,
            });

            const response = await serverFetch('/v1/version', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(requestBody),
            }, { includeAuth: false });

            if (!response.ok) {
                log.log(`[fetchNativeUpdate] Request failed: ${response.status}`);
                return;
            }

            const parsed = ClientVersionCheckResponseV1Schema.safeParse(await response.json());
            if (!parsed.success) {
                throw new Error('Invalid /v1/version response');
            }
            const data = parsed.data;
            this.lastNativeUpdateCheckAt = Date.now();

            // Apply update status to storage
            if (data.status === 'upgrade-required') {
                applyUiClientUpgradeRequired(data);
            } else if (data.status === 'update-available') {
                storage.getState().applyNativeUpdateStatus({
                    available: true,
                    updateUrl: data.updateUrl,
                });
            } else {
                storage.getState().applyNativeUpdateStatus({
                    available: false
                });
            }
        } catch (error) {
            logNativeUpdateFetchFailure(error, log);
            storage.getState().applyNativeUpdateStatus(null);
        }
    }

    private applySessionThinkingFromTaskLifecycle = (
        sessionId: string,
        event: TaskLifecycleEvent,
    ) => {
        // Message catch-up pages can contain historical task_started markers.
        // We only use lifecycle catch-up to clear stale thinking state.
        if (event.type === 'task_started') {
            return;
        }

        if (isTerminalTaskLifecycleEventType(event.type)) {
            const createdAt = event.createdAt || nowServerMs();
            storage.getState().applyMessages(sessionId, [{
                // Deterministic id to keep lifecycle event application stable if the same event is observed twice.
                id: `task-lifecycle-${sessionId}-${event.type}-${event.id}-${createdAt}`,
                localId: null,
                createdAt,
                role: 'event',
                content: {
                    type: 'task-lifecycle',
                    event: event.type,
                    id: event.id,
                },
                isSidechain: false,
            }]);
        }

        const session = storage.getState().sessions[sessionId];
        if (!session) {
            return;
        }

        const nextThinking = false;
        if (!nextThinking) {
            // Even when session.thinking is already false, a delayed lifecycle event
            // should clear any optimistic thinking marker left from the send path.
            storage.getState().clearSessionOptimisticThinking(sessionId);
        }

        if (session.thinking === nextThinking) {
            return;
        }

        this.applySessions([
            {
                ...session,
                thinking: nextThinking,
                updatedAt: nowServerMs(),
            },
        ]);
    }

    private replayDeferredMessagesFetch(sessionId: string): void {
        if (this.deferredMessagesFetchSessionIds.delete(sessionId)) {
            // A deferred fetch may have been discovered by the currently running
            // invalidation cycle (for example while route hydration resolves the
            // session's owner server). `invalidateCoalesced()` intentionally does
            // nothing while a cycle is already active, so it can strand the deferred
            // transcript forever. Use the normal invalidation entry point here: it
            // schedules the required post-run cycle when the first attempt is active,
            // while retaining coalescing when no attempt has started yet.
            this.getOrCreateMessagesSync(sessionId).invalidate();
        }
    }

    private fetchMessages = async (sessionId: string) => {
        if (this.hasFetchedSessionsSnapshotForActiveServer && !this.isSessionKnownOnResolvedOwnerServer(sessionId)) {
            // Do not fetch messages when we cannot resolve the session to either the active server
            // or a locally known owner server. This avoids cross-server message fetches. The owner
            // can be transiently unresolved while a deep-link session row is being applied; do not
            // publish that race as a successful empty transcript. Route hydration / the next
            // visibility invalidation replays this deferred fetch once ownership is known.
            this.deferredMessagesFetchSessionIds.add(sessionId);
            return;
        }

          const session = storage.getState().sessions[sessionId] ?? null;
          const directSessionLink = readDirectSessionLink(session?.metadata);
          const replacesDirectTranscript = !directSessionLink && (
              this.directSessionTailStateBySessionId.has(sessionId)
              || this.sessionMessagesTailDiscontinuityBySessionId.get(sessionId)?.kind === 'opaque'
          );
          const isSourceCurrent = this.createSessionTranscriptSourceGuard(sessionId);
          const retiredDirectWindow = this.directSessionTailStateBySessionId.get(sessionId);
          const shouldContinue = () => isSourceCurrent() && (!replacesDirectTranscript
              || (this.directSessionTailStateBySessionId.get(sessionId) === retiredDirectWindow
                  && this.isDirectSessionLiveTail(sessionId)));
          const hasLoadedMessages = storage.getState().sessionMessages[sessionId]?.isLoaded === true;
          const hasExplicitTailProbe = this.explicitSessionTailProbeIds.has(sessionId);
          // IMPORTANT: `session.seq` is a "latest known session message seq" hint (often coming from `/sessions`),
          // not necessarily the last message seq that *this device has materialized*. Using it here can cause gaps.
          const afterSeq = hasLoadedMessages ? this.readSessionMessagesCatchUpAfterSeq(sessionId) : 0;
          const deferredDurableSeq = readDeferredTranscriptDurableSeq(this.deferredTranscriptState, sessionId);
          const sessionSeqHint = Math.max(
              session?.seq ?? 0,
              deferredDurableSeq ?? 0,
              readTranscriptGap(this.deferredTranscriptState, sessionId)?.throughSeq ?? 0,
          );

          const viewport = this.sessionViewport.get(sessionId) ?? null;
          const isPinned = viewport?.isPinned ?? true;
          const offlineForMs = this.readSocketOfflineDurationMsForSession(sessionId);
          const hasAcceptedLocalPending = (storage.getState().sessionPending[sessionId]?.messages ?? []).some((message) => (
              message.deliveryStatus === 'accepted'
              && message.source !== 'server_pending'
          ));
          const requestMessages = this.createSessionMessagesRequest(sessionId);
          const sessionEncryptionMode = session?.encryptionMode === 'plain' ? 'plain' : 'e2ee';

          if (directSessionLink) {
              // Target/sidechain pages can accept source rows before the main
              // initial-load flag. They still need normal handoff/viewport admission.
              const hasAcceptedRows = (storage.getState().sessionMessages[sessionId]?.reducerState.messageIds.size ?? 0) > 0;
              if (!hasLoadedMessages && !hasAcceptedRows) {
                  await this.fetchDirectSessionMessages(sessionId, directSessionLink);
                  return;
              }

              await this.catchUpDirectSessionMessages(sessionId, directSessionLink);
              this.explicitSessionTailProbeIds.delete(sessionId);
              return;
          }

          const loadedTranscript = storage.getState().sessionMessages[sessionId];
          const hasMaterializedMessages = Object.keys(loadedTranscript?.messagesById ?? {}).length > 0;
          // A previous empty or interrupted open can leave a non-empty session hint with a loaded,
          // zero-row cache. Recover with a snapshot so catch-up does not preserve the blank projection.
          const needsSnapshotLoad = replacesDirectTranscript || !hasLoadedMessages || (!hasMaterializedMessages && sessionSeqHint > 0);
          if (needsSnapshotLoad) {
              if (replacesDirectTranscript) {
                  this.deferredForwardLoadingSessions.add(sessionId);
                  if (!this.isDirectSessionLiveTail(sessionId)) return;
              } else {
                  this.deferredForwardLoadingSessions.delete(sessionId);
              }
              // Stage a source handoff with separate dedupe receipts; the accepted rows,
              // cursors and gap remain authoritative until the replacement can commit.
              const receivedMessages = replacesDirectTranscript ? new Map<string, Map<string, number>>() : this.sessionReceivedMessages;
              const fetchSnapshot = () => fetchAndApplyMessages({
                  sessionId,
                  shouldContinue,
                  sessionEncryptionMode,
                  limit: this.getInitialSessionMessagesPageSize(),
                  getSessionEncryption: (id) => this.encryption.getSessionEncryption(id),
                  isSessionKnown: (id) => this.isSessionKnownOnResolvedOwnerServer(id),
                  request: requestMessages,
                  sessionReceivedMessages: receivedMessages,
                  applyMessages: (sid, messages) => {
                      if (replacesDirectTranscript) {
                          this.resetSessionTranscriptState(sid);
                          this.sessionReceivedMessages.set(sid, receivedMessages.get(sid) ?? new Map());
                      }
                      this.applyMessages(sid, messages);
                  },
                  onTaskLifecycleEvent: (event) => this.applySessionThinkingFromTaskLifecycle(sessionId, event),
                  markMessagesLoaded: (sid) => {
                      this.publishSessionMessagesHistoryStartCoverage(sid);
                      storage.getState().applyMessagesLoaded(sid);
                  },
                  onMessagesPage: (page) => {
                      this.updateSessionMessagesPaginationFromPage(sessionId, { scope: 'main' }, page, {
                          allowHasMoreInference: true,
                          deferHistoryStartCoverage: true,
                      });
                  },
                  ...this.getMessageDecryptBatchOptions(),
                  log,
              });
              await fetchSnapshot();
              if (replacesDirectTranscript && !this.isDirectSessionLiveTail(sessionId)) return;
              if (hasExplicitTailProbe) {
                  this.explicitSessionTailProbeIds.delete(sessionId);
              }
              return;
          }

            const decision = decideMessageCatchUpPolicy({
                isForeground: this.isForeground && !this.pauseController.isPaused(),
                // Gate catch-up on the REAL live-content-consumer signal (visible OR SCM
                // consumer), read at decision time — the same fan-out realtime routing consumes.
                // Hardcoding `true` here ran destructive off-screen resets on every reconnect.
                isSessionVisible: resolveSessionLiveConsumption(sessionId).isFullContentConsumer,
                isPinned,
                materializedMaxSeq: afterSeq,
                sessionSeqHint,
                offlineForMs,
                hasAcceptedLocalPending,
                hasExplicitTailProbe,
                hasDeferredNewer: this.hasDeferredNewerMessages(sessionId),
                thresholds: {
                    largeGapSeq: this.syncTuning.messageLargeGapSeq,
                    maxIncrementalPagesOnResume: this.syncTuning.messageMaxIncrementalPagesOnResume,
                    forceSnapshotOfflineMs: this.syncTuning.messageForceSnapshotOfflineMs,
                },
            });

          const isCatchUpWork = decision.kind === 'incremental_batched' || decision.kind === 'tail_reset_latest_page';
          const canRefreshLiveTail = () => (this.sessionViewport.get(sessionId)?.isPinned ?? true)
              && this.isForeground && !this.pauseController.isPaused()
              && resolveSessionLiveConsumption(sessionId).isFullContentConsumer;
          const applyCatchUpDecision = () => applyMessageCatchUpDecision({
              decision,
              afterSeq,
              onIncrementalExhausted: () => canRefreshLiveTail()
                  ? 'tail_reset_latest_page' : 'defer_forward_loading',
              fetchNewerPage: async (cursor) => {
                  const expectedGap = readTranscriptGap(this.deferredTranscriptState, sessionId);
                  const result = await fetchAndApplyNewerMessages({
                      sessionId,
                      shouldContinue,
                      sessionEncryptionMode,
                      afterSeq: cursor,
                      // Deliberately the CONFIGURED page size on every platform, not the small
                      // web first-paint page. This loop is bounded by
                      // `messageMaxIncrementalPagesOnResume` (3), so the page size decides how
                      // large a background gap can be absorbed incrementally: 3 x 150 = 450
                      // messages, versus 3 x 12 = 36. Below that, a session that advanced while
                      // backgrounded falls to `onIncrementalExhausted` -> `tail_reset_latest_page`,
                      // which merges the latest page and records any omitted interval
                      // in the existing tail-discontinuity owner.
                      limit: this.getSessionMessagesPageSize(),
                      getSessionEncryption: (id) => this.encryption.getSessionEncryption(id),
                      isSessionKnown: (id) => this.isSessionKnownOnResolvedOwnerServer(id),
                      request: requestMessages,
                      sessionReceivedMessages: this.sessionReceivedMessages,
                      applyMessages: (sid, messages) => this.applyMessages(sid, messages),
                      onNormalizedMessages: (messages) => ingestWorkspaceMutationMessages(sessionId, messages),
                      onTaskLifecycleEvent: (event) => this.applySessionThinkingFromTaskLifecycle(sessionId, event),
                      onMessagesPage: (page) => {
                          this.updateSessionMessagesPaginationFromPage(sessionId, { scope: 'main' }, page, { allowHasMoreInference: true, direction: 'newer' });
                          this.deferredTranscriptState = acknowledgeTranscriptGap(this.deferredTranscriptState, sessionId, {
                              afterSeq: cursor, expectedGap, page,
                          });
                      },
                      ...this.getMessageDecryptBatchOptions(),
                      log,
                  });

                  return {
                      messagesCount: result.page.messages.length,
                      nextAfterSeq: result.page.nextAfterSeq ?? null,
                  };
              },
              fetchSnapshotLatestPage: async () => {
                  // Read at snapshot time, not decision time: the incremental-exhausted
                  // branch advanced the contiguous head with its newer pages first.
                  const prefixMaxSeqBeforeSnapshot = this.readSessionMessagesCatchUpAfterSeq(sessionId);
                  const expectedGap = readTranscriptGap(this.deferredTranscriptState, sessionId);
                  await fetchAndApplyMessages({
                      sessionId,
                      sessionEncryptionMode,
                      shouldContinue: () => {
                          if (!shouldContinue()) return false;
                          const canRefresh = canRefreshLiveTail();
                          if (!canRefresh) this.deferredForwardLoadingSessions.add(sessionId);
                          return canRefresh;
                      },
                      limit: this.getSessionMessagesPageSize(),
                      getSessionEncryption: (id) => this.encryption.getSessionEncryption(id),
                      isSessionKnown: (id) => this.isSessionKnownOnResolvedOwnerServer(id),
                      request: requestMessages,
                      sessionReceivedMessages: this.sessionReceivedMessages,
                      applyMessages: (sid, messages) => this.applyMessages(sid, messages),
                      onTaskLifecycleEvent: (event) => this.applySessionThinkingFromTaskLifecycle(sessionId, event),
                      markMessagesLoaded: (sid) => {
                          this.publishSessionMessagesHistoryStartCoverage(sid);
                          storage.getState().applyMessagesLoaded(sid);
                      },
                      onMessagesPage: (page) => {
                          this.updateSessionMessagesPaginationFromPage(sessionId, { scope: 'main' }, page, {
                              allowHasMoreInference: true,
                              deferHistoryStartCoverage: true,
                          });
                          this.openSessionTailDiscontinuityFromSnapshotPage(sessionId, prefixMaxSeqBeforeSnapshot, page);
                          this.deferredTranscriptState = acknowledgeTranscriptGap(this.deferredTranscriptState, sessionId, {
                              afterSeq: prefixMaxSeqBeforeSnapshot, expectedGap, page,
                          });
                      },
                      ...this.getMessageDecryptBatchOptions(),
                      log,
                  });
              },
              markLoaded: () => { if (shouldContinue()) storage.getState().applyMessagesLoaded(sessionId); },
              setDeferredForwardLoading: (deferred) => {
                  if (!shouldContinue()) return;
                  if (deferred) {
                      this.deferredForwardLoadingSessions.add(sessionId);
                  } else {
                      this.deferredForwardLoadingSessions.delete(sessionId);
                  }
              },
          });
          await applyCatchUpDecision();
          if (hasExplicitTailProbe) {
              this.explicitSessionTailProbeIds.delete(sessionId);
          }
          if (isCatchUpWork) {
              this.markSocketOfflineCatchUpConsumedForSession(sessionId, offlineForMs);
          }
      }

      private buildSessionMessagesPaginationKey(params: Readonly<{
          sessionId: string;
          scope: SessionMessagesScope;
          sidechainId?: string | null;
      }>): string {
          const sessionId = params.sessionId;
          if (params.scope === 'main') return `${sessionId}:main`;
          const sidechainId = typeof params.sidechainId === 'string' ? params.sidechainId.trim() : '';
          if (!sidechainId) {
              throw new Error('sidechainId is required for sidechain transcript paging');
          }
          return `${sessionId}:sidechain:${sidechainId}`;
      }

      private deleteSessionMessagesPaginationStateForSession(sessionId: string): void {
          if (this.sessionMessagesTailDiscontinuityBySessionId.has(sessionId)) {
              this.commitSessionTailDiscontinuity(sessionId, null);
          }
          const prefix = `${sessionId}:`;
          for (const key of this.sessionMessagesBeforeSeqByKey.keys()) {
              if (key.startsWith(prefix)) {
                  this.sessionMessagesBeforeSeqByKey.delete(key);
              }
          }
          for (const key of this.sessionMessagesHasMoreOlderByKey.keys()) {
              if (key.startsWith(prefix)) {
                  this.sessionMessagesHasMoreOlderByKey.delete(key);
              }
          }
          for (const key of this.sessionMessagesPaginationSupportedByKey.keys()) {
              if (key.startsWith(prefix)) {
                  this.sessionMessagesPaginationSupportedByKey.delete(key);
              }
          }
          this.directSessionLatestSnapshotPendingBySessionId.delete(sessionId);
          this.clearDirectSessionTailCursor(sessionId);
      }

      private getDirectSessionServerScope(sessionId: string): string | undefined {
          return resolvePreferredServerIdForSessionId(sessionId);
      }

      private getDirectSessionTailCursor(sessionId: string): string | null {
          const inMemory = this.directSessionTailStateBySessionId.get(sessionId);
          if (inMemory) return inMemory.cursor;

          const persisted = loadDirectSessionTailCursor(sessionId, this.getDirectSessionCursorScope(sessionId));
          if (persisted) {
              this.directSessionTailStateBySessionId.set(sessionId, {
                  cursor: persisted, requiresRefresh: false,
                  sourceKey: this.getDirectSessionTranscriptSourceKey(readDirectSessionLink(storage.getState().sessions[sessionId]?.metadata)),
              });
              return persisted;
          }
          return null;
      }

      private setDirectSessionTailCursor(sessionId: string, cursor: string | null): void {
          const normalized = typeof cursor === 'string' && cursor.trim().length > 0 ? cursor.trim() : null;
          const accepted = this.directSessionTailStateBySessionId.get(sessionId);
          // Tail growth keeps the accepted window alive for concurrent older
          // paging. Only discontinuity/reset replaces this owner record.
          if (accepted) accepted.cursor = normalized;
          else this.directSessionTailStateBySessionId.set(sessionId, {
              cursor: normalized, requiresRefresh: false,
              sourceKey: this.getDirectSessionTranscriptSourceKey(readDirectSessionLink(storage.getState().sessions[sessionId]?.metadata)),
          });
          saveDirectSessionTailCursor(sessionId, normalized, this.getDirectSessionCursorScope(sessionId));
      }

      private clearDirectSessionTailCursor(sessionId: string): void {
          this.directSessionTailStateBySessionId.delete(sessionId);
          saveDirectSessionTailCursor(sessionId, null, this.getDirectSessionCursorScope(sessionId));
      }

      private requireDirectSessionTranscriptRefresh(sessionId: string): void {
          this.directSessionLatestSnapshotPendingBySessionId.delete(sessionId);
          this.directSessionTailStateBySessionId.set(sessionId, {
              cursor: this.getDirectSessionTailCursor(sessionId),
              sourceKey: this.directSessionTailStateBySessionId.get(sessionId)?.sourceKey
                  ?? this.getDirectSessionTranscriptSourceKey(readDirectSessionLink(storage.getState().sessions[sessionId]?.metadata)),
              requiresRefresh: true,
          });
          this.deferredForwardLoadingSessions.add(sessionId);
      }

      private createServerScopeGuard(): () => boolean {
          const generation = this.serverScopeGeneration;
          return () => this.serverScopeGeneration === generation;
      }

      private getDirectSessionTranscriptSourceKey(link: DirectSessionLink | null): string | null {
          if (!link) return null;
          // Only transcript RPC routing identifies the source. Activity/backend-mode
          // metadata may change without retiring its accepted transcript window.
          return stableJsonStringify({ machineId: link.machineId, providerId: link.providerId,
              remoteSessionId: link.remoteSessionId, source: link.source });
      }

      private createSessionTranscriptSourceGuard(
          sessionId: string,
          link: DirectSessionLink | null = readDirectSessionLink(storage.getState().sessions[sessionId]?.metadata),
      ): () => boolean {
          const isServerScopeCurrent = this.createServerScopeGuard();
          const sourceKey = this.getDirectSessionTranscriptSourceKey(link);
          return () => isServerScopeCurrent()
              && this.getDirectSessionTranscriptSourceKey(readDirectSessionLink(storage.getState().sessions[sessionId]?.metadata)) === sourceKey;
      }

      private hasAcceptedDirectSessionSource(sessionId: string, link: DirectSessionLink): boolean {
          // Hydrate a warm direct cache, but never adopt an old persisted direct cursor
          // as authority for a currently accepted hosted transcript.
          if (!this.sessionReceivedMessages.has(sessionId)) this.getDirectSessionTailCursor(sessionId);
          return this.directSessionTailStateBySessionId.get(sessionId)?.sourceKey === this.getDirectSessionTranscriptSourceKey(link);
      }

      private isDirectSessionLiveTail(sessionId: string): boolean {
          return this.getSessionViewport(sessionId)?.isPinned !== false;
      }

      private recordDirectSessionSourcePage(sessionId: string, items: ReadonlyArray<DirectTranscriptRawMessageV1>): void {
          if (items.length === 0) return;
          const accepted = this.directSessionTailStateBySessionId.get(sessionId);
          if (accepted) accepted.lastSourceMessageIds = items.map((item) => item.id);
      }

      private readDirectSessionPrefixMessageIds(sessionId: string): readonly string[] {
          const accepted = this.directSessionTailStateBySessionId.get(sessionId)?.lastSourceMessageIds;
          if (accepted?.length) return accepted;
          // A warm cache from before raw-page receipts still has canonical source
          // identities. Never substitute tool IDs or internal rendered row IDs.
          const reducer = storage.getState().sessionMessages[sessionId]?.reducerState;
          if (!reducer) return [];
          const ids = new Set(reducer.messageIds.keys());
          for (const message of reducer.messages.values()) {
              if (message.realID) ids.add(message.realID);
          }
          return [...ids];
      }

      private readDirectSessionPageMaterializedIds(
          sessionId: string,
          items: ReadonlyArray<DirectTranscriptRawMessageV1>,
          changed: readonly string[],
      ): readonly string[] {
          const reducer = storage.getState().sessionMessages[sessionId]?.reducerState;
          const ids = new Set(changed);
          for (const item of items) {
              const id = reducer?.messageIds.get(item.id)
                  ?? (item.localId ? reducer?.localIds.get(item.localId) : undefined);
              if (id) ids.add(id);
          }
          return [...ids];
      }

      private async fetchDirectSessionMessages(
          sessionId: string,
          directSessionLink: ReturnType<typeof readDirectSessionLink> extends infer T ? Exclude<T, null> : never,
          options?: Readonly<{ mode: 'replace' | 'merge_latest' }>,
      ): Promise<void> {
          const isSourceCurrent = this.createSessionTranscriptSourceGuard(sessionId, directSessionLink);
          // Warm any persisted cursor before capturing the accepted source window. Cache
          // hydration is not a source change, while a later push or discontinuity is.
          const acceptedCursor = this.getDirectSessionTailCursor(sessionId);
          const acceptedWindow = this.directSessionTailStateBySessionId.get(sessionId);
          const prefixMessageIds = options?.mode === 'merge_latest' ? this.readDirectSessionPrefixMessageIds(sessionId) : [];
          const prefixMaterializedMessageIds = options?.mode === 'merge_latest'
              ? storage.getState().sessionMessages[sessionId]?.messageIdsOldestFirst ?? []
              : [];
          const shouldContinue = () => isSourceCurrent()
              && this.directSessionTailStateBySessionId.get(sessionId) === acceptedWindow
              && this.getDirectSessionTailCursor(sessionId) === acceptedCursor;
          const page = await machineDirectSessionTranscriptPage({
              machineId: directSessionLink.machineId,
              providerId: directSessionLink.providerId,
              remoteSessionId: directSessionLink.remoteSessionId,
              source: directSessionLink.source,
              direction: 'older',
          }, { serverId: this.getDirectSessionServerScope(sessionId) });
          if (!shouldContinue()) return;

          if (!page.ok) {
              throw new Error(page.error);
          }

          let tailCursor = page.tailCursor;
          if (typeof tailCursor !== 'string' || tailCursor.trim().length === 0) {
              const tail = await machineDirectSessionTranscriptReadAfter({
                  machineId: directSessionLink.machineId,
                  providerId: directSessionLink.providerId,
                  remoteSessionId: directSessionLink.remoteSessionId,
                  source: directSessionLink.source,
                  cursor: 'tail',
              }, { serverId: this.getDirectSessionServerScope(sessionId) });
              if (!shouldContinue()) return;
              if (!tail.ok) throw new Error(tail.error);
              tailCursor = tail.nextCursor;
          }

          // Keep the accepted transcript and cursors until every replacement read succeeds.
          if (options && !this.isDirectSessionLiveTail(sessionId)) {
              this.deferredForwardLoadingSessions.add(sessionId);
              return;
          }
          const normalizedMessages = normalizeDirectTranscriptMessages(page.items);
          if (options?.mode === 'replace') this.resetSessionTranscriptState(sessionId);
          let changedMessageIds: readonly string[] = [];
          if (normalizedMessages.length > 0) {
              changedMessageIds = this.applyMessages(sessionId, normalizedMessages, { notifyActivity: false }).changed;
          }
          if (options?.mode === 'merge_latest') {
              const previous = this.sessionMessagesTailDiscontinuityBySessionId.get(sessionId);
              this.commitSessionTailDiscontinuity(sessionId, openTailDiscontinuityFromOpaqueSnapshot({
                  prev: previous?.kind === 'opaque' ? previous : null,
                  prefixMessageIds,
                  prefixMaterializedMessageIds,
                  snapshotMessageIds: page.items.map((item) => item.id),
                  snapshotMaterializedMessageIds: this.readDirectSessionPageMaterializedIds(sessionId, page.items, changedMessageIds),
                  nextCursor: page.hasMore ? page.nextCursor ?? null : null,
              }));
          }
          this.setDirectSessionTailCursor(sessionId, tailCursor ?? null);
          this.directSessionTailStateBySessionId.set(sessionId, {
              cursor: this.getDirectSessionTailCursor(sessionId), requiresRefresh: false,
              sourceKey: this.getDirectSessionTranscriptSourceKey(directSessionLink),
              lastSourceMessageIds: page.items.length > 0 ? page.items.map((item) => item.id) : acceptedWindow?.lastSourceMessageIds,
          });
          this.directSessionLatestSnapshotPendingBySessionId.delete(sessionId);
          this.deferredForwardLoadingSessions.delete(sessionId);
          storage.getState().applyMessagesLoaded(sessionId);
      }

      private async catchUpDirectSessionMessages(
          sessionId: string,
          directSessionLink: ReturnType<typeof readDirectSessionLink> extends infer T ? Exclude<T, null> : never,
          options?: Readonly<{ allowAdjacentPage?: boolean }>,
      ): Promise<number> {
          if (!this.isDirectSessionLiveTail(sessionId) && options?.allowAdjacentPage !== true) {
              this.deferredForwardLoadingSessions.add(sessionId);
              return 0;
          }
          const replacesSource = !this.hasAcceptedDirectSessionSource(sessionId, directSessionLink);
          if (replacesSource || this.directSessionTailStateBySessionId.get(sessionId)?.requiresRefresh === true
              || (this.directSessionLatestSnapshotPendingBySessionId.has(sessionId) && this.isDirectSessionLiveTail(sessionId))) {
              this.deferredForwardLoadingSessions.add(sessionId);
              if (this.isDirectSessionLiveTail(sessionId)) {
                  await this.fetchDirectSessionMessages(
                      sessionId, directSessionLink,
                      replacesSource || this.directSessionTailStateBySessionId.get(sessionId)?.requiresRefresh === true
                          ? { mode: 'replace' }
                          : { mode: 'merge_latest' },
                  );
              }
              return 0;
          }
          const shouldContinue = this.createSessionTranscriptSourceGuard(sessionId, directSessionLink);
          const cursor = this.getDirectSessionTailCursor(sessionId) ?? 'tail';
          const acceptedWindow = this.directSessionTailStateBySessionId.get(sessionId);
          const tail = await machineDirectSessionTranscriptReadAfter({
              machineId: directSessionLink.machineId,
              providerId: directSessionLink.providerId,
              remoteSessionId: directSessionLink.remoteSessionId,
              source: directSessionLink.source,
              cursor,
          }, { serverId: this.getDirectSessionServerScope(sessionId) });
          // A push can replace the accepted window or advance its cursor while
          // this read is held. Neither response may overwrite that newer state.
          if (!shouldContinue()
              || this.directSessionTailStateBySessionId.get(sessionId) !== acceptedWindow
              || (this.getDirectSessionTailCursor(sessionId) ?? 'tail') !== cursor) return 0;

          if (!tail.ok) {
              throw new Error(tail.error);
          }

          const continuation = resolveDirectTranscriptContinuation(tail);
          if (continuation === 'source_discontinuity') {
              this.deferredForwardLoadingSessions.add(sessionId);
              // Missing reasons retain the released conservative reset semantics.
              this.requireDirectSessionTranscriptRefresh(sessionId);
              if (this.isDirectSessionLiveTail(sessionId)) {
                  await this.fetchDirectSessionMessages(
                      sessionId, directSessionLink, { mode: 'replace' },
                  );
              }
              return 0;
          }
          if (continuation === 'page_limit') {
              this.directSessionLatestSnapshotPendingBySessionId.add(sessionId);
              this.deferredForwardLoadingSessions.add(sessionId);
          }
          if (!this.isDirectSessionLiveTail(sessionId) && options?.allowAdjacentPage !== true) {
              this.deferredForwardLoadingSessions.add(sessionId);
              return 0;
          }

          const normalizedMessages = normalizeDirectTranscriptMessages(tail.items);
          if (normalizedMessages.length > 0) {
              this.applyMessages(sessionId, normalizedMessages, { notifyActivity: false });
          }
          this.setDirectSessionTailCursor(sessionId, tail.nextCursor ?? null);
          this.recordDirectSessionSourcePage(sessionId, tail.items);
          if (continuation === 'complete') this.deferredForwardLoadingSessions.delete(sessionId);
          return normalizedMessages.length;
      }

      private collectLoadedDirectSessionsForResume(): Array<{ sessionId: string; directSessionLink: DirectSessionLink }> {
          const state = storage.getState();
          const loadedDirectSessions: Array<{ sessionId: string; directSessionLink: DirectSessionLink }> = [];
          for (const [sessionId, messages] of Object.entries(state.sessionMessages)) {
              if (messages?.isLoaded !== true) continue;
              if (!resolveSessionLiveConsumption(sessionId).isFullContentConsumer) continue;
              const directSessionLink = readDirectSessionLink(state.sessions[sessionId]?.metadata);
              if (!directSessionLink) continue;
              loadedDirectSessions.push({ sessionId, directSessionLink });
          }
          return loadedDirectSessions;
      }

      private async catchUpLoadedDirectSessionsOnResume(): Promise<void> {
          const loadedDirectSessions = this.collectLoadedDirectSessionsForResume();
          if (loadedDirectSessions.length === 0) return;

          await runTasksWithLimit(
              loadedDirectSessions.map(({ sessionId, directSessionLink }) => async () => {
                  try {
                      await this.catchUpDirectSessionMessages(sessionId, directSessionLink);
                  } catch (error) {
                      syncReliabilityTelemetry.recordCritical('sync.directSession.resumeCatchUpFailed', {
                          sessionId,
                          message: error instanceof Error ? error.message : String(error),
                      });
                  }
              }),
              this.syncTuning.messageCatchUpConcurrencyLimit,
          );
      }

      private async applyDirectSessionTranscriptItems(
          sessionId: string,
          items: ReadonlyArray<DirectTranscriptRawMessageV1>,
          options?: Readonly<{
              nextCursor?: string | null;
          }>,
      ): Promise<void> {
          const session = storage.getState().sessions[sessionId] ?? null;
          if (!readDirectSessionLink(session?.metadata)) {
              return;
          }

          const normalizedMessages = normalizeDirectTranscriptMessages(items);
          if (normalizedMessages.length > 0) {
              const applied = this.applyMessages(sessionId, normalizedMessages, { notifyActivity: true });
              if (!applied.hasReadyEvent) {
                  const sessionMessages = storage.getState().sessionMessages[sessionId];
                  const changedMessages = applied.changed
                      .map((messageId) => sessionMessages?.messagesMap[messageId] ?? null)
                      .filter((message): message is Message => Boolean(message) && message.kind === 'agent-text');
                  if (changedMessages.length > 0) {
                      notifyActivityReady(sessionId, changedMessages);
                  }
              }
          }

          if (Object.prototype.hasOwnProperty.call(options ?? {}, 'nextCursor')) {
              this.setDirectSessionTailCursor(sessionId, options?.nextCursor ?? null);
          }
          this.recordDirectSessionSourcePage(sessionId, items);
      }

      private resolveDirectSessionTranscriptDeltaCursor(ephemeralUpdate: Readonly<{
          sessionId: string;
          fromCursor?: string | null;
          nextCursor?: string | null;
          tailCursor?: string | null;
      }>): string | null | undefined {
          const fromCursor = Object.prototype.hasOwnProperty.call(ephemeralUpdate, 'fromCursor')
              ? (
                  typeof ephemeralUpdate.fromCursor === 'string' && ephemeralUpdate.fromCursor.trim().length > 0
                      ? ephemeralUpdate.fromCursor
                      : null
              )
              : undefined;
          if (fromCursor === undefined) {
              return undefined;
          }
          if (fromCursor === null) {
              return undefined;
          }

          const currentCursor = this.getDirectSessionTailCursor(ephemeralUpdate.sessionId);
          if (currentCursor === null && fromCursor === 'tail') {
              if (typeof ephemeralUpdate.nextCursor === 'string' || ephemeralUpdate.nextCursor === null) {
                  return ephemeralUpdate.nextCursor;
              }
              if (typeof ephemeralUpdate.tailCursor === 'string' || ephemeralUpdate.tailCursor === null) {
                  return ephemeralUpdate.tailCursor;
              }
              return undefined;
          }
          if (currentCursor !== fromCursor) {
              return undefined;
          }

          if (typeof ephemeralUpdate.nextCursor === 'string' || ephemeralUpdate.nextCursor === null) {
              return ephemeralUpdate.nextCursor;
          }
          if (typeof ephemeralUpdate.tailCursor === 'string' || ephemeralUpdate.tailCursor === null) {
              return ephemeralUpdate.tailCursor;
          }
          return undefined;
      }

      private async handleDirectSessionTranscriptEphemeralUpdate(ephemeralUpdate: Readonly<{
          sessionId: string;
          items: ReadonlyArray<DirectTranscriptRawMessageV1>;
          fromCursor?: string | null;
          nextCursor?: string | null;
          tailCursor?: string | null;
          truncated?: boolean;
          truncationReason?: DirectTranscriptTruncationReason;
      }>): Promise<void> {
          const session = storage.getState().sessions[ephemeralUpdate.sessionId] ?? null;
          const directSessionLink = readDirectSessionLink(session?.metadata);
          if (!directSessionLink) {
              return;
          }

          const continuation = resolveDirectTranscriptContinuation(ephemeralUpdate);
          if (continuation === 'source_discontinuity') {
              this.requireDirectSessionTranscriptRefresh(ephemeralUpdate.sessionId);
          }
          if (!this.isDirectSessionLiveTail(ephemeralUpdate.sessionId)) {
              this.deferredForwardLoadingSessions.add(ephemeralUpdate.sessionId);
              return;
          }
          if (continuation === 'source_discontinuity' || this.directSessionTailStateBySessionId.get(ephemeralUpdate.sessionId)?.requiresRefresh === true
              || ((storage.getState().sessionMessages[ephemeralUpdate.sessionId]?.isLoaded === true
                  || (storage.getState().sessionMessages[ephemeralUpdate.sessionId]?.reducerState.messageIds.size ?? 0) > 0)
                  && !this.hasAcceptedDirectSessionSource(ephemeralUpdate.sessionId, directSessionLink))) {
              this.deferredForwardLoadingSessions.add(ephemeralUpdate.sessionId);
              await this.fetchDirectSessionMessages(ephemeralUpdate.sessionId, directSessionLink, { mode: 'replace' });
              return;
          }
          if (this.directSessionLatestSnapshotPendingBySessionId.has(ephemeralUpdate.sessionId)) {
              await this.catchUpDirectSessionMessages(ephemeralUpdate.sessionId, directSessionLink);
              return;
          }
          const resolvedCursor = this.resolveDirectSessionTranscriptDeltaCursor(ephemeralUpdate);
          const hasAnchoredFromCursor = typeof ephemeralUpdate.fromCursor === 'string'
              && ephemeralUpdate.fromCursor.trim().length > 0;
          if (hasAnchoredFromCursor && resolvedCursor === undefined) {
              this.deferredForwardLoadingSessions.add(ephemeralUpdate.sessionId);
              if (this.getDirectSessionTailCursor(ephemeralUpdate.sessionId) === null) {
                  await this.fetchDirectSessionMessages(ephemeralUpdate.sessionId, directSessionLink, { mode: 'replace' });
              } else {
                  await this.catchUpDirectSessionMessages(ephemeralUpdate.sessionId, directSessionLink);
              }
              return;
          }
          if (continuation === 'page_limit') {
              this.directSessionLatestSnapshotPendingBySessionId.add(ephemeralUpdate.sessionId);
              this.deferredForwardLoadingSessions.add(ephemeralUpdate.sessionId);
              if (typeof resolvedCursor !== 'string') {
                  await this.catchUpDirectSessionMessages(ephemeralUpdate.sessionId, directSessionLink);
                  return;
              }
              await this.applyDirectSessionTranscriptItems(ephemeralUpdate.sessionId, ephemeralUpdate.items, {
                  nextCursor: resolvedCursor,
              });
              return;
          }
          if (this.deferredForwardLoadingSessions.has(ephemeralUpdate.sessionId)) {
              await this.catchUpDirectSessionMessages(ephemeralUpdate.sessionId, directSessionLink);
              return;
          }

          await this.applyDirectSessionTranscriptItems(
              ephemeralUpdate.sessionId,
              ephemeralUpdate.items,
              resolvedCursor !== undefined ? { nextCursor: resolvedCursor } : undefined,
          );
      }

      public async fetchUserMessageHistoryPage(
          sessionId: string,
          options?: Readonly<{ beforeSeq?: number | null; limit?: number; turnProjection?: boolean }>,
      ): Promise<FetchUserMessageHistoryPageResult> {
          const normalizedSessionId = String(sessionId ?? '').trim();
          if (!normalizedSessionId) return { status: 'not_ready' };

          const session = storage.getState().sessions[normalizedSessionId] ?? null;
          const sessionEncryptionMode = session?.encryptionMode === 'plain' ? 'plain' : 'e2ee';
          return fetchUserMessageHistoryPage({
              sessionId: normalizedSessionId,
              sessionEncryptionMode,
              beforeSeq: options?.beforeSeq ?? null,
              limit: options?.limit ?? USER_MESSAGE_HISTORY_REMOTE_PAGE_SIZE,
              ...(options?.turnProjection === true ? { turnProjection: true } : {}),
              request: this.createSessionMessagesRequest(normalizedSessionId),
              getSessionEncryption: (id) => this.encryption.getSessionEncryption(id),
          });
      }

      public markSessionLiveTailIntent(sessionId: string): void {
          if (!sessionId) return;
          this.ensureSessionViewportHydrated();
          const hadDeferredForwardLoading = this.deferredForwardLoadingSessions.has(sessionId);
          this.sessionViewport.set(sessionId, {
              isPinned: true,
              offsetY: 0,
              anchor: null,
              lastUpdatedAt: Date.now(),
              source: 'default',
          });
          // Live-tail intent beats any stale persisted anchor across restarts
          // (mirrors messageCatchUpPolicy precedence): absence of a persisted
          // record IS the durable live-tail default.
          deletePersistedSessionViewport(sessionId, getActiveServerAccountScope());
          if (hadDeferredForwardLoading) {
              // Intent can arrive while the preceding deferred cycle publishes completion.
              // Preserve its required follow-up even before that cycle releases ownership.
              this.getOrCreateMessagesSync(sessionId).invalidate();
          }
      }

      public getSessionViewport(sessionId: string): SessionViewportSnapshot | null {
          if (!sessionId) return null;
          this.ensureSessionViewportHydrated();
          return this.sessionViewport.get(sessionId) ?? null;
      }

      /**
       * Hydrates persisted per-session viewport anchors (N2b.1) into the
       * in-memory map once per active server-account scope. The map stays the
       * hot path; persistence is write-through on capture and delete-through
       * on live-tail intent.
       */
      private ensureSessionViewportHydrated(): void {
          const scope = getActiveServerAccountScope();
          const storageKey = sessionViewportStorageKey(scope);
          if (this.sessionViewportHydratedStorageKey === storageKey) return;
          this.sessionViewportHydratedStorageKey = storageKey;
          const persisted = loadPersistedSessionViewports(scope);
          for (const [sessionId, record] of Object.entries(persisted)) {
              if (this.sessionViewport.has(sessionId)) continue;
              this.sessionViewport.set(sessionId, {
                  isPinned: record.isPinned,
                  offsetY: record.offsetY,
                  anchor: record.anchor
                      ? {
                          kind: record.anchor.kind,
                          messageId: record.anchor.messageId,
                          seq: record.anchor.seq,
                          itemId: record.anchor.itemId,
                          itemOffsetPx: record.anchor.itemOffsetPx,
                          capturedAtMs: record.anchor.capturedAtMs,
                      }
                      : null,
                  lastUpdatedAt: record.lastUpdatedAt,
                  source: 'observed',
              });
          }
      }

      /**
       * Rendered transcript message ids are runtime-local (reducer-allocated),
       * so the durable anchor identity is the server message id (`realID`)
       * plus the transcript `seq`. Accepts either a rendered id or a server id.
       */
      private resolveDurableSessionMessageIdentity(
          sessionId: string,
          messageId: string,
      ): Readonly<{ messageId: string; seq: number | null }> {
          const session = storage.getState().sessionMessages[sessionId];
          const messagesById = session?.messagesById ?? {};
          let message = messagesById[messageId] ?? null;
          if (!message) {
              for (const candidate of Object.values(messagesById)) {
                  if (candidate?.realID === messageId) {
                      message = candidate;
                      break;
                  }
              }
          }
          if (!message) return { messageId, seq: null };
          const realId = typeof message.realID === 'string' && message.realID.trim() ? message.realID.trim() : null;
          const seq = typeof message.seq === 'number' && Number.isFinite(message.seq) ? message.seq : null;
          return { messageId: realId ?? messageId, seq };
      }

      public hasDeferredNewerMessages(sessionId: string): boolean {
          return this.deferredForwardLoadingSessions.has(sessionId);
      }

      /**
       * Re-materialize edited rows in bounded groups without moving transcript pagination,
       * target-window selection, viewport anchors, or current task activity.
       */
      private async fetchStaleTranscriptRegion(
          sessionId: string,
          staleSnapshot: Readonly<{ minSeq: number | null; messageIds: readonly string[]; messageSeqs?: Readonly<Record<string, number>> }>,
      ): Promise<ReadonlySet<string>> {
          const staleMinSeq = staleSnapshot.minSeq;
          if (typeof staleMinSeq !== 'number' || !Number.isFinite(staleMinSeq) || staleMinSeq <= 0) {
              this.getOrCreateMessagesSync(sessionId).invalidateCoalesced();
              return new Set();
          }
          if (this.hasFetchedSessionsSnapshotForActiveServer && !this.isSessionKnownOnResolvedOwnerServer(sessionId)) {
              return new Set();
          }
          const requestMessages = this.createSessionMessagesRequest(sessionId);
          const session = storage.getState().sessions[sessionId] ?? null;
          const sessionEncryptionMode = session?.encryptionMode === 'plain' ? 'plain' : 'e2ee';
          const targets = staleSnapshot.messageIds.map((messageId) => ({
              messageId,
              seq: staleSnapshot.messageSeqs?.[messageId]
                  ?? this.resolveDurableSessionMessageIdentity(sessionId, messageId).seq
                  ?? staleMinSeq,
          }));
          try {
              return await fetchAndApplyTranscriptRepair({
                  sessionId,
                  shouldContinue: this.createSessionTranscriptSourceGuard(sessionId),
                  sessionEncryptionMode,
                  targets,
                  pageSize: this.getSessionMessagesPageSize(),
                  isMessageMaterialized: (id, localId) => {
                      const reducerState = storage.getState().sessionMessages[sessionId]?.reducerState;
                      if (reducerState?.messageIds.has(id)) return true;
                      const localMessageId = localId ? reducerState?.localIds.get(localId) : undefined;
                      return localMessageId !== undefined && reducerState?.messages.get(localMessageId)?.realID === id;
                  },
                  getSessionEncryption: (id) => this.encryption.getSessionEncryption(id),
                  isSessionKnown: (id) => this.isSessionKnownOnResolvedOwnerServer(id),
                  request: requestMessages,
                  sessionReceivedMessages: this.sessionReceivedMessages,
                  applyMessages: (sid, messages) => this.applyMessages(sid, messages, { notifyActivity: false }),
                  onNormalizedMessages: (messages) => ingestWorkspaceMutationMessages(sessionId, messages),
                  ...this.getMessageDecryptBatchOptions(),
                  log,
              });
          } catch (error) {
              console.error('Failed to refetch stale transcript region:', error);
          }
          return new Set();
      }

      private async repairDeferredStaleTranscriptRegion(
          sessionId: string,
          staleSnapshot: Readonly<{ minSeq: number | null; messageIds: readonly string[]; messageSeqs?: Readonly<Record<string, number>> }>,
      ): Promise<void> {
          const expectedMessageSeqs = readStaleTranscriptMessageSeqs(this.deferredTranscriptState, sessionId);
          const resolvedMessageIds = await this.fetchStaleTranscriptRegion(sessionId, staleSnapshot);
          if (!staleSnapshot.messageIds.every((messageId) => resolvedMessageIds.has(messageId))) return;
          this.deferredTranscriptState = acknowledgeStaleTranscriptRepair(
              this.deferredTranscriptState,
              sessionId,
              expectedMessageSeqs,
          );
      }

      private async repairSessionTranscriptRevision(
          repair: Readonly<{ sessionId: string; minSeq: number; messageIds: readonly string[]; messageSeqs?: Readonly<Record<string, number>> }>,
      ): Promise<void> {
          const resolvedMessageIds = await this.fetchStaleTranscriptRegion(repair.sessionId, {
              minSeq: repair.minSeq,
              messageIds: repair.messageIds,
              messageSeqs: repair.messageSeqs,
          });
          if (!repair.messageIds.every((messageId) => resolvedMessageIds.has(messageId))) {
              throw new Error('Durable transcript revision could not be materialized');
          }
      }

      private registerPushToken = async () => {
          log.log('registerPushToken');
          await registerPushTokenIfAvailable({ credentials: this.credentials, log, applySettings: this.applySettings });
    }

    private subscribeToUpdates = () => {
        // Subscribe to message updates
        apiSocket.onMessage('update', this.handleUpdate.bind(this));
        apiSocket.onMessage('ephemeral', this.handleEphemeralUpdate.bind(this));
        // Broadcast-safe session events are optional hints; ignore by default.
        apiSocket.onMessage('session', () => {});

	          apiSocket.onStatusChange((status) => {
	              this.socketStatus = status;
	              if (status === 'connected') {
	                  const shouldClosePostSubscriptionGap = this.postSubscriptionChangesCatchUpPending;
	                  this.postSubscriptionChangesCatchUpPending = false;
	                  if (this.lastSocketDisconnectedAtMs != null) {
	                      this.lastSocketOfflineDurationMs = Date.now() - this.lastSocketDisconnectedAtMs;
                          this.sessionDraftOfflineCatchUpPending = true;
                          this.socketOfflineCatchUpConsumedSessionIds.clear();
	                  }
	                  this.lastSocketDisconnectedAtMs = null;
	                  if (shouldClosePostSubscriptionGap) {
	                      this.requestChangesCatchUp();
	                  }
	                  return;
	              }
	              if (status === 'disconnected' || status === 'error') {
	                  if (this.lastSocketDisconnectedAtMs == null) {
	                      this.lastSocketDisconnectedAtMs = Date.now();
                          this.lastSocketOfflineDurationMs = null;
                          this.socketOfflineCatchUpConsumedSessionIds.clear();
	                  }
	              }
	          });

          // Subscribe to connection state changes
          apiSocket.onReconnected(() => {
              fireAndForget(this.resumeSync('socket-reconnect'), { tag: 'Sync.resumeSync.socket-reconnect' });
          });
      }

      /**
       * Eviction eligibility guard: sessions that must NEVER lose their transcript —
       * any mounted transcript surface (SessionView anywhere in the nav stack, detail
       * routes) plus every live full-content consumer (visible / SCM / explicit)
       * per the canonical resolveSessionLiveConsumption fan-out.
       */
      private readTranscriptRetentionProtectedSessionIds(): ReadonlySet<string> {
          const protectedIds = new Set(readMountedSessionTranscriptConsumerSessionIdsForRetention());
          for (const sessionId of Object.keys(storage.getState().sessionMessages)) {
              if (protectedIds.has(sessionId)) continue;
              const liveConsumption = resolveSessionLiveConsumption(sessionId);
              if (liveConsumption.isVisible || liveConsumption.isFullContentConsumer) {
                  protectedIds.add(sessionId);
              }
          }
          return protectedIds;
      }

      /**
       * Canonical transcript memory release for bounded retention: drops the store
       * entry entirely (which also clears the per-session derived caches through
       * clearSessionTranscriptDerivedCachesForSession) and resets sync-side per-session
       * transcript state, so re-opening runs the first-open page-limited load pipeline.
       */
      private evictSessionTranscript(sessionId: string): void {
          storage.getState().evictSessionMessages(sessionId);
          this.resetSessionTranscriptState(sessionId);
          syncPerformanceTelemetry.count('sync.sessions.transcript.evicted', { evicted: 1 });
      }

      private resetSessionTranscriptState(sessionId: string): void {
          storage.getState().resetSessionMessages(sessionId);

          this.sessionReceivedMessages.delete(sessionId);
          this.deleteSessionMessagesPaginationStateForSession(sessionId);
          this.deferredForwardLoadingSessions.delete(sessionId);
          this.explicitSessionTailProbeIds.delete(sessionId);
          this.deferredTranscriptState = clearDeferredTranscriptStateForSession(this.deferredTranscriptState, sessionId);

          if ((this.sessionMaterializedMaxSeqById[sessionId] ?? 0) !== 0) {
              this.sessionMaterializedMaxSeqById = { ...this.sessionMaterializedMaxSeqById, [sessionId]: 0 };
              this.sessionMaterializedMaxSeqDirty = true;
              this.scheduleSessionMaterializedMaxSeqFlush();
          }
      }

        private getOrCreateMessagesSync(sessionId: string): InvalidateSync {
            let ex = this.messagesSync.get(sessionId);
            if (!ex) {
                ex = new InvalidateSync(() => this.fetchMessages(sessionId), {
                    pause: this.pauseController,
                    backoff: {
                        minDelayMs: this.syncTuning.invalidateSyncBackoffMinDelayMs,
                        maxDelayMs: this.syncTuning.invalidateSyncBackoffMaxDelayMs,
                        maxFailureCount: 'infinite',
                    },
                });
                this.messagesSync.set(sessionId, ex);
            }
            return ex;
        }

    private flushChangesCursorNow(): void {
        // Changes cursors are synchronously persisted by decideChangesCursorCheckpoint.
        // Hidden/background lifecycle calls this as an idempotent safety hook.
    }

    private rememberBlockedChangesCursorLag(params: Readonly<{
        blockedCursor: string;
        blockedReason: string;
        safeAdvanceCursor: string | null;
        nowMs?: number;
    }>): void {
        this.safeCursorLagState = rememberBlockedCursorLag(this.safeCursorLagState, {
            blockedCursor: params.blockedCursor,
            blockedReason: params.blockedReason,
            safeAdvanceCursor: params.safeAdvanceCursor,
            nowMs: params.nowMs ?? Date.now(),
        });
    }

    private evaluateSafeCursorLagTripwireNow(nowMs: number = Date.now()): void {
        const evaluation = evaluateSafeCursorLagTripwire(this.safeCursorLagState, {
            nowMs,
            alertMs: this.syncTuning.safeCursorLagAlertMs,
        });
        this.safeCursorLagState = evaluation.state;
        if (!evaluation.event) return;
        syncReliabilityTelemetry.recordCritical('sync.cursor.safeCursorLagExceeded', {
            blockedCursor: evaluation.event.blockedCursor,
            blockedReason: evaluation.event.blockedReason,
            safeAdvanceCursor: evaluation.event.safeAdvanceCursor,
            lagMs: evaluation.event.lagMs,
            consecutiveOverThresholdTicks: evaluation.event.consecutiveOverThresholdTicks,
        });
    }

    private clearNativeInactiveCheckpointTimer(): void {
        if (!this.nativeInactiveCheckpointTimer) return;
        clearTimeout(this.nativeInactiveCheckpointTimer);
        this.nativeInactiveCheckpointTimer = null;
    }

    private flushBackgroundSyncCheckpointsNow(): void {
        try {
            this.flushPendingSettingsForCurrentScopeNow();
        } catch {
            // ignore
        }
        try {
            this.flushSessionMaterializedMaxSeq();
        } catch {
            // ignore
        }
        try {
            this.flushChangesCursorNow();
        } catch {
            // ignore
        }
    }

    private scheduleNativeInactiveCheckpoint(): void {
        this.clearNativeInactiveCheckpointTimer();
        const debounceMs = this.syncTuning.nativeInactiveCheckpointDebounceMs;
        const shouldContinue = this.createServerScopeGuard();
        if (debounceMs <= 0) {
            if (!this.isForeground) {
                if (!shouldContinue()) return;
                this.flushBackgroundSyncCheckpointsNow();
            }
            return;
        }
        this.nativeInactiveCheckpointTimer = setTimeout(() => {
            this.nativeInactiveCheckpointTimer = null;
            if (!this.isForeground) {
                if (!shouldContinue()) return;
                this.flushBackgroundSyncCheckpointsNow();
            }
        }, debounceMs);
    }

      private async resumeViaChanges(opts: {
          accountId: string;
          shouldContinue?: () => boolean;
          allowOfflineSnapshotRefresh?: boolean;
      }): Promise<ResumeViaChangesOutcome> {
          const CHANGES_PAGE_LIMIT = this.syncTuning.changesPageLimit;
          const afterCursor = this.changesCursor ?? '0';
          const shouldContinue = opts.shouldContinue ?? (() => true);
          const cursorScope = this.getChangesCursorScope();
          let aborted = false;
          // Only a *completed* refresh counts: a failed one must still be retried by the resume tail.
          const refreshedByCatchUp = { sessions: false, machines: false };
          const finish = (status: ResumeViaChangesOutcome['status']): ResumeViaChangesOutcome => ({
              status,
              refreshedByCatchUp: { ...refreshedByCatchUp },
          });

          const canWriteCursor = (): boolean => {
              if (shouldContinue()) {
                  return true;
              }
              aborted = true;
              return false;
          };

          const offlineForMs = this.readSocketOfflineDurationMs();
          const forceSnapshotRefresh = opts.allowOfflineSnapshotRefresh !== false
              && offlineForMs >= this.syncTuning.messageForceSnapshotOfflineMs;

          const catchUp = await runSocketReconnectCatchUpViaChanges({
              credentials: this.credentials,
              accountId: opts.accountId,
              afterCursor,
              changesPageLimit: CHANGES_PAGE_LIMIT,
              maxChangesPagesPerResume: this.syncTuning.changesMaxPagesPerResume,
              forceSnapshotRefresh,
                fetchChanges,
                fetchCurrentCursor: fetchCurrentChangesCursor,
                checkpointCursor: async (cursor, context) => {
                    if (!canWriteCursor()) {
                        return false;
                    }
                    const checkpoint = decideChangesCursorCheckpoint({
                        currentCursor: this.changesCursor,
                        approvedCursor: cursor,
                        shouldAdvance: true,
                        scope: cursorScope,
                    });
                    if (checkpoint.status === 'storage-write-failed') {
                        syncReliabilityTelemetry.recordCritical('sync.cursor.checkpointStorageWriteFailed', {
                            cursor,
                            reason: context.reason,
                        });
                        return false;
                    }
                    this.changesCursor = checkpoint.cursor;
                    this.safeCursorLagState = null;
                    syncReliabilityTelemetry.record('sync.cursor.checkpointAdvanced', {
                        cursor,
                        reason: context.reason,
                        changes: context.changes.length,
                    });
                    if (context.changes.length > 0) {
                        this.flushSessionMaterializedMaxSeq();
                        verifyChangesCursorMaterializationProofs({
                            changes: context.changes,
                            advancedCursor: cursor,
                            isSessionMessagesLoaded: (sessionId) => storage.getState().sessionMessages[sessionId]?.isLoaded === true,
                            // The in-memory map is the owner this scope's storage record was
                            // just flushed from, so re-reading and re-parsing the whole record
                            // per changes page would only reconstruct what we already hold —
                            // and would be the one reader of this fact that can go stale.
                            loadSessionMaterializedMaxSeqById: () => this.sessionMaterializedMaxSeqById,
                            telemetry: syncReliabilityTelemetry,
                        });
                    }
                    return true;
                },
                onCursorBlocked: ({ blockedCursor, blockedReason, safeAdvanceCursor, changes }) => {
                    this.rememberBlockedChangesCursorLag({
                        blockedCursor,
                        blockedReason,
                        safeAdvanceCursor,
                    });
                    const blockedChange = changes.find((change) => String(change.cursor) === blockedCursor);
                    syncReliabilityTelemetry.recordCritical('sync.cursor.blocked', {
                        blockedCursor,
                        blockedReason,
                        safeAdvanceCursor,
                        kind: blockedChange?.kind ?? null,
                        entityId: blockedChange?.entityId ?? null,
                    });
                    if (blockedReason === 'unsupported-kind') {
                        syncReliabilityTelemetry.recordCritical('sync.changes.unsupportedKind', {
                            cursor: blockedCursor,
                            kind: blockedChange?.kind ?? null,
                            entityId: blockedChange?.entityId ?? null,
                        });
                    }
                },
                onUnsupportedChanges: (unsupportedChanges) => {
                    for (const unsupportedChange of unsupportedChanges) {
                        syncReliabilityTelemetry.recordCritical('sync.changes.unsupportedKind', {
                            cursor: unsupportedChange.cursor,
                            kind: unsupportedChange.kind,
                            entityId: unsupportedChange.entityId,
                        });
                    }
                },
                onSnapshotBaseCursorFetchFailed: ({ trigger, fallbackCursor, error }) => {
                    syncReliabilityTelemetry.recordCritical('sync.cursor.snapshotBaseFetchFailed', {
                        trigger,
                        fallbackCursor,
                        error,
                    });
                },
                onCursorContractAnomaly: ({ reason, afterCursor: anomalyAfterCursor, offendingCursor, nextCursor }) => {
                    syncReliabilityTelemetry.recordCritical('sync.cursor.contractAnomaly', {
                        reason,
                        afterCursor: anomalyAfterCursor,
                        offendingCursor,
                        nextCursor,
                    });
                },
                snapshotRefresh: async () => {
                    await this.snapshotRefreshOnResume({ mode: 'long-offline', reason: 'snapshot-refresh' });
                },
                applyPlanned: async (planned) => {
                    return await applyPlannedChangeActions({
                        planned,
                        isSessionMessagesLoaded: (sessionId) => storage.getState().sessionMessages[sessionId]?.isLoaded === true,
                        shouldCatchUpSessionMessages: (sessionId) =>
                            resolveSessionLiveConsumption(sessionId).isFullContentConsumer,
                        getSessionMaterializedMaxSeq: (sessionId) => this.sessionMaterializedMaxSeqById[sessionId] ?? 0,
                        isSessionMessagesDeferred: (sessionId) => this.hasDeferredNewerMessages(sessionId),
                        invalidate: {
                            settings: () => this.settingsSync.invalidateAndAwait(),
                            profile: () => this.profileSync.invalidateAndAwait(),
                            machines: async () => {
                                await this.machinesSync.invalidateAndAwait();
                                refreshedByCatchUp.machines = true;
                            },
                            artifacts: () => this.artifactsSync.invalidateAndAwait(),
                            friends: () => this.friendsSync.invalidateAndAwait(),
                            friendRequests: () => this.friendRequestsSync.invalidateAndAwait(),
                            feed: () => this.feedSync.invalidateAndAwait(),
                            automations: () => this.automationsSync.invalidateAndAwait(),
                            pets: () => this.accountPetsSync.invalidateAndAwait(),
                            sessions: async ({ requiredHydrationSessionIds, prioritizeSessionIds }) => {
                                await this.fetchSessions({
                                    awaitSessionListHydration: true,
                                    requiredHydrationSessionIds,
                                    prioritizeSessionIds,
                                    hydrationTelemetrySource: 'changesCatchUp',
                                });
                                refreshedByCatchUp.sessions = true;
                            },
                        },
                        invalidateMessagesForSession: async (sessionId) => {
                            await this.getOrCreateMessagesSync(sessionId).invalidateAndAwait();
                        },
                        repairSessionTranscriptRevision: (repair) => this.repairSessionTranscriptRevision(repair),
                        invalidateScmStatusForSession: (sessionId) => scmStatusSync.invalidate(sessionId),
                        refreshSessionFolderAssignments: async (plan) => {
                            const serverId = String(getActiveServerSnapshot().serverId ?? '').trim();
                            if (!serverId) {
                                throw new Error('Cannot refresh session folder assignments without an active server');
                            }
                            const sessionIds = plan.mode === 'sessions'
                                ? plan.sessionIds
                                : Object.values(storage.getState().sessions)
                                    .filter((session) => !session.serverId || areServerProfileIdentifiersEquivalent(session.serverId, serverId))
                                    .map((session) => session.id);
                            await fetchAndApplySessionFolderAssignments({
                                credentials: this.credentials,
                                serverId,
                                sessionIds,
                            });
                        },
                        refreshSessionOrganization: async (plan) => {
                            const serverSnapshot = getActiveServerSnapshot();
                            const serverId = String(serverSnapshot.serverId ?? '').trim();
                            if (!serverId) {
                                throw new Error('Cannot refresh session organization without an active server');
                            }
                            await fetchAndApplySessionOrganizationSnapshot({
                                credentials: this.credentials,
                                serverId,
                                serverUrl: serverSnapshot.serverUrl,
                                request: {
                                    includeFolders: plan.includeFolders,
                                    includeTags: plan.includeTags,
                                    includeLabels: plan.includeLabels,
                                    includeAttentionStandings: true,
                                    includeAttentionReminderTimes: true,
                                    assignmentSessionIds: plan.assignmentSessionIds,
                                    folderIds: plan.folderIds,
                                    tagIds: plan.tagIds,
                                    orderScopes: plan.orderScopes,
                                },
                            });
                        },
                        convergePendingForSession: (sessionId) => this.fetchPendingMessages(sessionId),
                        materializeSessionDraft: async (address) => {
                            const scope = getActiveServerAccountScope();
                            if (!scope || !shouldContinue()) {
                                throw new Error('Session draft scope changed before materialization');
                            }
                            await materializeExactSessionDraft(scope, address);
                            if (
                                !shouldContinue()
                                || !areServerAccountScopesEqual(getActiveServerAccountScope(), scope)
                            ) {
                                throw new Error('Session draft scope changed during materialization');
                            }
                        },
                        concurrencyLimit: this.syncTuning.resumeConcurrencyLimit,
                    });
                },
            });

          if (aborted) {
              return finish('aborted');
          }
          if (catchUp.status === 'fallback') {
              return finish('fallback');
          }

          if (catchUp.shouldPersistCursor) {
              if (!canWriteCursor()) {
                  return finish('aborted');
              }
              const checkpoint = decideChangesCursorCheckpoint({
                  currentCursor: this.changesCursor,
                  approvedCursor: catchUp.nextCursor,
                  shouldAdvance: true,
                  scope: cursorScope,
              });
              if (checkpoint.status === 'storage-write-failed') {
                  return finish('fallback');
              }
              this.changesCursor = checkpoint.cursor;
              this.safeCursorLagState = null;
          }

          return finish('ok');
      }

    private invalidateSessionHydration(sessionId: string): void {
        const normalized = String(sessionId ?? '').trim();
        if (normalized) this.sessionHydrationEpochs.set(normalized, (this.sessionHydrationEpochs.get(normalized) ?? 0) + 1);
    }

    private hydrateSessionShellByIdFromSocket(
        sessionId: string,
        reason: string,
        sourceServerId: string | null,
        shouldContinue: () => boolean,
    ): void {
        const normalized = String(sessionId ?? '').trim();
        if (!normalized) return;
        const credentials = this.credentials;
        if (!credentials) {
            this.sessionsSync.invalidate();
            return;
        }
        const scopedServerId = sourceServerId ?? resolvePreferredServerIdForSessionId(normalized);
        const stagedSessionDataKeys = new Map(this.sessionDataKeys);
        const stagedSessionDataKeyEnvelopes = new Map(this.sessionDataKeyEnvelopes);
        const hydrationEpoch = this.sessionHydrationEpochs.get(normalized) ?? 0;
        const isCurrentHydration = () => shouldContinue() && (this.sessionHydrationEpochs.get(normalized) ?? 0) === hydrationEpoch;
        fireAndForget((async () => {
            const result = await fetchSessionByIdWithServerScope({
                sessionId: normalized,
                serverId: scopedServerId,
                activeCredentials: credentials,
                activeEncryption: this.encryption,
                sessionDataKeys: stagedSessionDataKeys,
                sessionDataKeyEnvelopes: stagedSessionDataKeyEnvelopes,
                activeRequest: (path, init) => apiSocket.request(path, init),
                getExistingSession: (targetSessionId) => storage.getState().sessions[targetSessionId] ?? null,
                applySessions: (sessions) => {
                    if (!isCurrentHydration()) return;
                    this.applySessions(sessions);
                },
                log,
                includeTurnsProjection: reason === 'socket-update-turn-projection',
            });
            if (!isCurrentHydration()) return;
            if (!result.ok) {
                log.log(`[Sync.socketHydrateSession] ${reason} failed for ${normalized}: ${result.errorCode ?? 'unknown'}`);
                this.sessionsSync.invalidate();
                return;
            }
            this.commitSessionDataKeyCacheEntry(
                normalized,
                stagedSessionDataKeys,
                stagedSessionDataKeyEnvelopes,
            );
            const hydratedServerId = String(result.session?.serverId ?? '').trim();
            const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
            if (!hydratedServerId || areServerProfileIdentifiersEquivalent(hydratedServerId, activeServerId)) {
                this.activeServerSessionIds.add(normalized);
            }
        })(), {
            tag: `Sync.socketHydrateSession.${reason}`,
            logToConsole: false,
            onError: (error) => {
                const message = error instanceof Error ? error.message : String(error);
                log.log(`[Sync.socketHydrateSession] ${reason} failed for ${normalized}: ${message}`);
                this.sessionsSync.invalidate();
            },
        });
    }

    private handleUpdate = async (update: unknown) => {
          const sourceServerId = String(getActiveServerSnapshot().serverId ?? '').trim() || null;
          const { shouldContinue } = createSyncGenerationGuard({
              getCurrentGeneration: () => this.serverScopeGeneration,
              capturedGeneration: this.serverScopeGeneration,
          });
          await handleSocketUpdate({
              update,
              encryption: this.encryption,
              getAccountEncryptionMode: async () => (await fetchAccountEncryptionMode(this.credentials, { retry: 'none' })).mode,
              settingsScope: this.pendingSettingsScope,
              getPendingSettings: () => this.pendingSettings,
              sourceServerId,
              shouldContinue,
              artifactDataKeys: this.artifactDataKeys,
              applySessions: (sessions) => this.applySessions(sessions),
              fetchSessions: () => {
                  fireAndForget(this.fetchSessions(), {
                      tag: 'Sync.handleUpdate.fetchSessions',
                      logToConsole: false,
                      onError: (error) => {
                          const message = error instanceof Error ? error.message : String(error);
                          log.log(`[Sync.handleUpdate.fetchSessions] background refresh failed: ${message}`);
                      },
                  });
              },
              hydrateSessionById: (sessionId, reason) => {
                  this.hydrateSessionShellByIdFromSocket(sessionId, reason, sourceServerId, shouldContinue);
              },
              onSessionTrashMayHaveChanged: () => this.scheduleTrashRefresh(),
              onSessionDeleted: (sessionId) => this.invalidateSessionHydration(sessionId),
              applyMessages: (sessionId, messages) => this.applyMessages(sessionId, messages),
                onSessionVisible: (sessionId) => this.onSessionVisible(sessionId),
                isSessionMessagesLoaded: (sessionId) => storage.getState().sessionMessages[sessionId]?.isLoaded === true,
                getSessionMaterializedMaxSeq: (sessionId) => this.sessionMaterializedMaxSeqById[sessionId] ?? 0,
              markSessionMaterializedMaxSeq: (sessionId, seq) => this.markSessionMaterializedMaxSeq(sessionId, seq),
              onMessageGapDetected: (sessionId, info) => this.recoverSessionMessageGap(sessionId, info),
              markSessionKnownRemoteSeq: (sessionId, seq) => this.markSessionKnownRemoteSeq(sessionId, seq),
              markSessionTranscriptDeferred: (sessionId, marker) => this.markSessionTranscriptDeferred(sessionId, marker),
              markSessionTranscriptStale: (sessionId, marker) => this.markSessionTranscriptStale(sessionId, marker),
              markSessionStateHydrationDeferred: (sessionId) => this.markSessionStateHydrationDeferred(sessionId),
              onReadyProjectionAdvance: (sessionId, seq) => this.notifyReadyProjectionAdvance(sessionId, seq),
              assumeUsers: (userIds) => this.assumeUsers(userIds),
              invalidateMachines: () => this.machinesSync.invalidate(),
              invalidateSessions: () => this.sessionsSync.invalidate(),
            invalidateArtifacts: () => this.artifactsSync.invalidate(),
            invalidateFriends: () => this.friendsSync.invalidate(),
            invalidateFriendRequests: () => this.friendRequestsSync.invalidate(),
            invalidateFeed: () => this.feedSync.invalidate(),
            invalidateAutomations: () => this.automationsSync.invalidate(),
            invalidateAutomationsCoalesced: () => this.automationsSync.invalidateCoalesced(),
            onTaskLifecycleEvent: (sessionId, event) => this.applySessionThinkingFromTaskLifecycle(sessionId, event),
            log,
        });
    }

    private flushActivityUpdates = (updates: Map<string, ApiEphemeralActivityUpdate>, options?: ActivityUpdateAccumulatorFlushOptions) => {
        flushActivityUpdatesEngine({
            updates,
            sourceServerId: options?.sourceServerId,
            applySessions: (sessions) => this.applySessions(sessions),
        });
    }

    private flushMachineActivityUpdates = (updates: Map<string, MachineActivityUpdate>, options?: { sourceServerId?: string | null }) => {
        flushMachineActivityUpdatesEngine({
            updates,
            sourceServerId: options?.sourceServerId,
            applyMachines: (machines, applyOptions) => storage.getState().applyMachines(machines, false, applyOptions),
        });
    }

    private handleEphemeralUpdate = (update: unknown) => {
        if (parseSessionDraftSocketWake(update)) {
            const capturedScope = getActiveServerAccountScope();
            if (!capturedScope) return;
            fireAndForget(materializeSessionDraftSocketWake({
                payload: update,
                capturedScope,
                readActiveScope: getActiveServerAccountScope,
                materializeExact: materializeExactSessionDraft,
            }), { tag: 'Sync.handleSessionDraftSocketWake' });
            return;
        }
        const sourceServerId = String(getActiveServerSnapshot().serverId ?? '').trim() || null;
        const { shouldContinue } = createSyncGenerationGuard({
            getCurrentGeneration: () => this.serverScopeGeneration,
            capturedGeneration: this.serverScopeGeneration,
        });
        const getSessionEncryption = this.encryption
            ? this.encryption.getSessionEncryption.bind(this.encryption)
            : (() => null);
        fireAndForget(handleEphemeralSocketUpdate({
            update,
            sourceServerId,
            shouldContinue,
            addActivityUpdate: (ephemeralUpdate) => {
                this.activityAccumulator.addUpdate(ephemeralUpdate, { shouldContinue, sourceServerId });
            },
            addMachineActivityUpdate: (machineUpdate) => {
                this.machineActivityAccumulator.addUpdate(machineUpdate, { shouldContinue, sourceServerId });
            },
            getSessionEncryption,
            getSession: (sessionId) => storage.getState().sessions[sessionId],
            applyMessages: (sessionId, messages) => this.applyMessages(sessionId, messages, { notifyActivity: true }),
            updateDirectSessionTranscript: (ephemeralUpdate) => this.handleDirectSessionTranscriptEphemeralUpdate(ephemeralUpdate),
            applyActionOperationRevision: async (ephemeralUpdate) => {
                if (!this.encryption || !shouldContinue()) return;
                const machineEncryption = this.encryption.getMachineEncryption(ephemeralUpdate.machineId);
                if (!machineEncryption) {
                    this.machinesSync.invalidate();
                    return;
                }
                if (machineEncryption.mode === 'plain' && (await fetchAccountEncryptionMode(this.credentials, { retry: 'none' })).mode !== 'plain') return;
                if (!shouldContinue()) return;
                const snapshot = openActionOperationRevisionEphemeral({
                    update: ephemeralUpdate,
                    machineKey: machineEncryption.mode === 'plain' ? null : this.encryption.getContentPrivateKey(),
                    machineMode: machineEncryption.mode,
                    accountId: this.serverID,
                });
                if (!snapshot || !shouldContinue()) return;
                actionOperationStore.merge(snapshot);
            },
        }), { tag: 'Sync.handleEphemeralUpdate' });
    }

    //
    // Apply store
    //

    private markSessionKnownRemoteSeq(sessionId: string, seq: number): void {
        this.deferredTranscriptState = markDeferredTranscriptRemoteSeq(this.deferredTranscriptState, sessionId, seq);
    }

    private markSessionTranscriptDeferred(sessionId: string, marker: DeferredTranscriptMarker): void {
        this.deferredTranscriptState = markTranscriptDeferred(this.deferredTranscriptState, sessionId, marker);
    }

    private markSessionTranscriptStale(sessionId: string, marker: DeferredTranscriptMarker): void {
        this.deferredTranscriptState = markTranscriptStale(this.deferredTranscriptState, sessionId, marker);
    }

    private markSessionStateHydrationDeferred(sessionId: string): void {
        this.deferredSessionStateHydrationState = markSessionStateHydrationDeferred(
            this.deferredSessionStateHydrationState,
            sessionId,
        );
    }

    /**
     * One "finished" notification per ready event, from whichever of its two signals arrives first:
     * the session's ready cursor (every session, open or not) or the event in a loaded transcript.
     */
    private claimReadyNotification(sessionId: string, seq: number | null): boolean {
        if (seq === null || !Number.isFinite(seq)) return true;
        const normalizedSeq = Math.trunc(seq);
        const notifiedSeq = this.readyNotifiedSeqBySessionId[sessionId];
        if (notifiedSeq !== undefined && notifiedSeq >= normalizedSeq) return false;
        this.readyNotifiedSeqBySessionId = {
            ...this.readyNotifiedSeqBySessionId,
            [sessionId]: normalizedSeq,
        };
        return true;
    }

    private notifyReadyProjectionAdvance(sessionId: string, seq: number): void {
        // A session whose transcript this app applies live is told from that transcript, with the reply.
        const sourceServerId = String(getActiveServerSnapshot().serverId ?? '').trim() || null;
        if (resolveSessionLiveConsumption(sessionId, sourceServerId).isFullContentConsumer) return;
        if (!this.claimReadyNotification(sessionId, seq)) return;
        notifyActivityReady(sessionId);
    }

    private applyMessages = (
        sessionId: string,
        messages: NormalizedMessage[],
        options?: { notifyActivity?: boolean }
    ) => {
        const result = storage.getState().applyMessages(sessionId, messages);
        const tailGap = this.sessionMessagesTailDiscontinuityBySessionId.get(sessionId);
        if (tailGap?.kind === 'opaque') {
            this.commitSessionTailDiscontinuity(sessionId, applyTailDiscontinuityOpaqueForwardPage({
                prev: tailGap,
                pageMaterializedMessageIds: result.changed,
            }));
        }
        let receivedCommittedUserLocalIds: Set<string> | null = null;
        for (const message of messages) {
            if (message.role === 'user' && typeof message.localId === 'string' && message.localId.length > 0) {
                (receivedCommittedUserLocalIds ??= new Set<string>()).add(message.localId);
            }
        }
        const committedUserLocalIds = receivedCommittedUserLocalIds;
        const receivedCommittedTwinOfServerPending = committedUserLocalIds !== null
            && (storage.getState().sessionPending[sessionId]?.messages ?? []).some((message) => (
                message.source === 'server_pending'
                && typeof message.localId === 'string'
                && committedUserLocalIds.has(message.localId)
            ));
        if (receivedCommittedTwinOfServerPending) {
            // Settlement publishes the committed message and the pending-state receipt separately.
            // If the receipt is lost, the committed twin cannot itself prove whether the durable row
            // was removed or intentionally retained. Ask the canonical pending snapshot owner rather
            // than leaving the last server-delivering projection visible until a page refresh. The
            // receipt can repeat a committed message already in this transcript, so store equality
            // is not evidence that the pending projection is current.
            fireAndForget(this.fetchPendingMessages(sessionId), {
                tag: 'Sync.applyMessages.fetchPendingMessages',
                logToConsole: false,
            });
        }
        const notifyActivity = options?.notifyActivity ?? true;
        if (notifyActivity) {
            let m: Message[] = [];
            for (let messageId of result.changed) {
                const message = storage.getState().sessionMessages[sessionId].messagesMap[messageId];
                if (message) {
                    m.push(message);
                }
            }
            const liveEffectMessages = m.filter((message) => (
                !isRecoveredHistoryTranscriptObservationProvenance(message.transcriptObservationProvenance)
            ));
            if (result.hasReadyEvent && this.claimReadyNotification(sessionId, result.latestReadyEventSeq)) {
                notifyActivityReady(sessionId, liveEffectMessages);
            }
        }
        return result;
    }

    private publishSessionMessagesHistoryStartCoverage(sessionId: string): void {
        const pagingKey = this.buildSessionMessagesPaginationKey({ sessionId, scope: 'main' });
        // Later tail snapshots merge into the cache and can reopen pagination without
        // removing its materialized start. Only the cache's clear paths revoke this fact.
        if (this.sessionMessagesHasMoreOlderByKey.get(pagingKey) === false) {
            storage.getState().markSessionMessagesHistoryStartLoaded(sessionId);
        }
    }

    private updateSessionMessagesPaginationFromPage(
        sessionId: string,
        chain: { scope: SessionMessagesScope; sidechainId?: string | null },
        page: {
            messages: Array<{ seq: number }>;
            hasMore?: boolean;
            nextBeforeSeq?: number | null;
            nextAfterSeq?: number | null;
        },
        options?: { allowHasMoreInference?: boolean; direction?: 'older' | 'newer'; deferHistoryStartCoverage?: boolean },
    ): void {
        const pagingKey = this.buildSessionMessagesPaginationKey({
            sessionId,
            scope: chain.scope,
            sidechainId: chain.sidechainId,
        });

        const prev: SessionMessagesPaginationState = {
            beforeSeq: this.sessionMessagesBeforeSeqByKey.get(pagingKey) ?? null,
            hasMoreOlder: this.sessionMessagesHasMoreOlderByKey.has(pagingKey)
                ? (this.sessionMessagesHasMoreOlderByKey.get(pagingKey) as boolean)
                : null,
            paginationSupported: this.sessionMessagesPaginationSupportedByKey.has(pagingKey)
                ? (this.sessionMessagesPaginationSupportedByKey.get(pagingKey) as boolean)
                : null,
        };

        const update = computeSessionMessagesPaginationUpdateFromPage({
            prev,
            page,
            pageSize: this.getSessionMessagesPageSize(),
            allowHasMoreInference: options?.allowHasMoreInference === true,
            direction: options?.direction ?? 'older',
        });

        if (chain.scope === 'main' && typeof update.maxSeq === 'number') {
            this.markSessionMaterializedMaxSeq(sessionId, update.maxSeq);
        }

        if (typeof update.next.beforeSeq === 'number') {
            this.sessionMessagesBeforeSeqByKey.set(pagingKey, update.next.beforeSeq);
        }

        if (update.next.hasMoreOlder == null) {
            this.sessionMessagesHasMoreOlderByKey.delete(pagingKey);
        } else {
            this.sessionMessagesHasMoreOlderByKey.set(pagingKey, update.next.hasMoreOlder);
        }

        if (chain.scope === 'main' && options?.direction !== 'newer' && options?.deferHistoryStartCoverage !== true) {
            // Snapshot callbacks run before decryption/application; their loaded callback
            // publishes coverage after materialization. Older pages reach here after apply,
            // including empty final pages that cannot trigger a message-store update.
            this.publishSessionMessagesHistoryStartCoverage(sessionId);
        }

        if (update.next.paginationSupported == null) {
            this.sessionMessagesPaginationSupportedByKey.delete(pagingKey);
        } else {
            this.sessionMessagesPaginationSupportedByKey.set(pagingKey, update.next.paginationSupported);
        }
    }

    private commitSessionTailDiscontinuity(
        sessionId: string,
        record: SessionMessagesTailDiscontinuity | null,
    ): void {
        if (record) {
            this.sessionMessagesTailDiscontinuityBySessionId.set(sessionId, record);
            // While a hole is open there IS more older content by construction (the hole
            // and the prefix), regardless of page-size inference on individual walk pages.
            if (record.kind === 'seq') {
                const pagingKey = this.buildSessionMessagesPaginationKey({ sessionId, scope: 'main' });
                this.sessionMessagesHasMoreOlderByKey.set(pagingKey, true);
            }
        } else {
            this.sessionMessagesTailDiscontinuityBySessionId.delete(sessionId);
        }
    }

    /**
     * Open (or extend) the tail-reset discontinuity from a snapshot latest page applied
     * over previously materialized content (C6/D2b fetch-then-merge). Without this, the
     * hole between the old prefix and the new island was unrepresentable: the monotone-min
     * older cursor kept paging below the prefix and the gap never filled (live defect
     * 2026-07-12).
     */
    private openSessionTailDiscontinuityFromSnapshotPage(
        sessionId: string,
        prefixMaxSeqBeforeSnapshot: number,
        page: { messages: Array<{ seq: number }> },
    ): void {
        if (!Array.isArray(page.messages) || page.messages.length === 0) return;
        let snapshotMinSeq = Number.POSITIVE_INFINITY;
        for (const message of page.messages) {
            if (typeof message.seq === 'number' && Number.isFinite(message.seq) && message.seq < snapshotMinSeq) {
                snapshotMinSeq = message.seq;
            }
        }
        if (!Number.isFinite(snapshotMinSeq)) return;
        const previous = this.sessionMessagesTailDiscontinuityBySessionId.get(sessionId);
        const prev = previous?.kind === 'seq' ? previous : null;
        const next = openTailDiscontinuityFromSnapshot({
            prev,
            prefixMaxSeq: prefixMaxSeqBeforeSnapshot,
            snapshotMinSeq,
        });
        if (next !== prev) {
            this.commitSessionTailDiscontinuity(sessionId, next);
        }
    }

    private applySessions = (sessions: (Omit<Session, "presence"> & {
        presence?: "online" | number;
    })[]) => {
        // When multi-server mode is enabled, we use `activeServerSessionIds` as a conservative
        // guard to avoid cross-server message fetches after the initial session snapshot. Ensure
        // that any newly-applied sessions (via socket updates, create flows, etc.) are treated as
        // "known" on the active server too, otherwise message fetches can be incorrectly skipped.
        for (const session of sessions) {
            if (session?.id) {
                this.activeServerSessionIds.add(session.id);
            }
        }
        storage.getState().applySessions(sessions);
    }

    private readSessionMessagesCatchUpAfterSeq(sessionId: string): number {
        const materializedMaxSeq = this.sessionMaterializedMaxSeqById[sessionId] ?? 0;
        const gap = readTranscriptGap(this.deferredTranscriptState, sessionId);
        return gap ? Math.min(materializedMaxSeq, gap.afterSeq) : materializedMaxSeq;
    }

    private recoverSessionMessageGap(
        sessionId: string,
        info: Readonly<{ prevMaterializedMaxSeq: number; messageSeq: number | null }>,
    ): void {
        this.deferredTranscriptState = markTranscriptGap(this.deferredTranscriptState, sessionId, {
            afterSeq: info.prevMaterializedMaxSeq,
            throughSeq: info.messageSeq,
        });
        // Retain a later cycle when this observation races an already-running page.
        this.getOrCreateMessagesSync(sessionId).invalidate();
    }

    private markSessionMaterializedMaxSeq(sessionId: string, seq: number): void {
        if (!sessionId) return;
        if (typeof seq !== 'number' || !Number.isFinite(seq) || seq < 0) return;
        const prev = this.sessionMaterializedMaxSeqById[sessionId] ?? 0;
        if (seq <= prev) return;
        this.sessionMaterializedMaxSeqById = { ...this.sessionMaterializedMaxSeqById, [sessionId]: seq };
        this.sessionMaterializedMaxSeqDirty = true;
        this.scheduleSessionMaterializedMaxSeqFlush();
    }

    private scheduleSessionMaterializedMaxSeqFlush(): void {
        if (this.sessionMaterializedMaxSeqFlushTimer) return;
        const scope = this.pendingSettingsScope;
        const generation = this.serverScopeGeneration;
        this.sessionMaterializedMaxSeqFlushTimer = setTimeout(() => {
            this.sessionMaterializedMaxSeqFlushTimer = null;
            if (
                this.serverScopeGeneration !== generation ||
                !areAccountSettingsScopesEqual(this.pendingSettingsScope, scope)
            ) {
                return;
            }
            this.flushSessionMaterializedMaxSeq();
        }, 2_000);
    }

    private flushSessionMaterializedMaxSeq(): void {
        this.flushSessionMaterializedMaxSeqForCurrentScopeNow();
    }

    private flushSessionMaterializedMaxSeqForCurrentScopeNow(): void {
        if (this.sessionMaterializedMaxSeqFlushTimer) {
            clearTimeout(this.sessionMaterializedMaxSeqFlushTimer);
            this.sessionMaterializedMaxSeqFlushTimer = null;
        }
        if (!this.sessionMaterializedMaxSeqDirty) return;
        this.sessionMaterializedMaxSeqDirty = false;
        if (!this.pendingSettingsScope) return;
        saveSessionMaterializedMaxSeqById(this.sessionMaterializedMaxSeqById, this.pendingSettingsScope);
    }
}

// Global singleton instance
export const sync = new Sync();

//
// Init sequence
//

let isInitialized = false;
export async function syncCreate(credentials: AuthCredentials) {
    if (isInitialized) {
        console.warn('Sync already initialized: ignoring');
        return;
    }
    isInitialized = true;
    await syncInit(credentials, false);
}

export async function syncRestore(credentials: AuthCredentials) {
    if (isInitialized) {
        console.warn('Sync already initialized: ignoring');
        return;
    }
    isInitialized = true;
    await syncInit(credentials, true);
}

export async function syncSwitchServer(credentials: AuthCredentials | null): Promise<void> {
    if (!credentials) {
        if (isInitialized) {
            sync.disconnectServer();
            isInitialized = false;
        }
        return;
    }

    if (!isInitialized) {
        await syncCreate(credentials);
        return;
    }

    await sync.switchServer(credentials);
}

async function syncInit(credentials: AuthCredentials, restore: boolean) {

    // Initialize sync engine
    const encryption = await createEncryptionFromAuthCredentials(credentials);

    // Initialize socket connection
    apiSocket.initialize({ endpoint: getActiveServerSnapshot().serverUrl, token: credentials.token }, encryption);

    // Wire socket status to storage
    apiSocket.onStatusChange((status) => {
        storage.getState().setSocketStatus(status);
    });
    apiSocket.onError((error) => {
        if (!error) {
            storage.getState().setSocketError(null);
            return;
        }
        const msg = error.message || 'Connection error';
        storage.getState().setSocketError(msg);

        // Prefer explicit status if provided by the socket error (depends on server implementation).
        const status = (error as any)?.data?.status;
        const statusNum = typeof status === 'number' ? status : null;
        const kind: 'auth' | 'config' | 'network' | 'server' | 'unknown' =
            statusNum === 401 || statusNum === 403 ? 'auth' : 'unknown';
        const retryable = kind !== 'auth';

        storage.getState().setSyncError({ message: msg, retryable, kind, at: Date.now() });
    });

    // Initialize sessions engine
    if (restore) {
        await sync.restore(credentials, encryption);
    } else {
        await sync.create(credentials, encryption);
    }
}
