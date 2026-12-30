
import type { DecryptedArtifact } from '../domains/artifacts/artifactTypes';
import type { Automation, AutomationRun } from '../domains/automations/automationTypes';
import type { FeedItem } from '../domains/social/feedTypes';
import type { RelationshipUpdatedEvent, UserProfile } from '../domains/social/friendTypes';
import type { LocalSettings } from '../domains/settings/localSettings';
import type { ReviewCommentDraft } from '../domains/input/reviewComments/reviewCommentTypes';
import type { PendingMessage, Session, Machine, ScmStatus, ScmWorkingSnapshot, DiscardedPendingMessage } from '../domains/state/storageTypes';
import type { ScmCommitSelectionPatch } from '../domains/state/storageTypes';
import type { NormalizedMessage } from '../typesRaw';
import type { Profile } from '../domains/profiles/profile';
import type { Settings } from '../domains/settings/settings';
import type { AccountSettingsSyncStatus } from '../domains/settings/accountSettingsSyncStatus';
import type { AccountSettingsScope } from '../domains/settings/scope/accountSettingsScope';
import type { ServerAccountScope } from '../domains/scope/serverAccountScope';
import type { SessionListViewItem } from '../domains/session/listing/sessionListViewData';
import type { SessionListRenderableSession } from '../domains/session/listing/sessionListRenderable';
import type { MachineDisplayRenderable } from '../domains/machines/machineDisplayRenderable';
import type { ApplyMachinesOptions } from './domains/machines';
import type { SessionListRenderableReplacementOptions } from './domains/sessionListRenderableStoreUpdate';
import type { SessionMessages } from './domains/messages';
import type { SessionPending } from './domains/pending';
import type { PetsDomain } from './domains/pets';
import type {
    EndpointConnectivitySnapshot,
    EndpointConnectivityStatus,
    NativeUpdateStatus,
    SocketStatus,
    SyncError,
} from './domains/realtime';
import type { SessionActionDraft } from '../domains/sessionActions/sessionActionDraftTypes';
import type { SessionOrganizationDomain } from './domains/sessionOrganization';

export interface SettingsDomainSlice {
    settings: Settings;
    settingsVersion: number | null;
    settingsScope: AccountSettingsScope | null;
    localSettings: LocalSettings;
    applySettings: (settings: Settings, version: number) => void;
    replaceSettings: (settings: Settings, version: number) => void;
    activateSettingsScope: (scope: AccountSettingsScope, legacyScopes?: readonly AccountSettingsScope[]) => void;
    clearSettingsScope: () => void;
    applySettingsForScope: (scope: AccountSettingsScope, settings: Settings, version: number) => void;
    replaceSettingsForScope: (scope: AccountSettingsScope, settings: Settings, version: number) => void;
    applySettingsLocal: (settings: Partial<Settings>) => void;
    applyLocalSettings: (settings: Partial<LocalSettings>) => void;
    /** Local settings merged with another desktop window's changes; not saved (`desktop/window/desktopLocalStateSync.ts`). */
    replaceLocalSettingsFromOtherWindow: (settings: LocalSettings) => void;
}

export interface ProfileDomainSlice {
    profile: Profile;
    profileScope: ServerAccountScope | null;
    profileIsCurrent: boolean;
    activateProfileScope: (scope: ServerAccountScope, legacyScopes?: readonly ServerAccountScope[]) => void;
    clearProfileScope: () => void;
    applyProfile: (profile: Profile) => void;
    applyProfileForScope: (scope: ServerAccountScope, profile: Profile) => void;
    noteProfileReadFailed: () => void;
}

export interface LegacySessionsSlice {
}

export interface SessionsDomainSlice {
    sessionArchiveOperations: import('../domains/session/listing/sessionArchiveState').SessionArchiveOperations;
    beginSessionArchive: (sessionId: string, serverId: string) => import('../domains/session/listing/sessionArchiveState').SessionArchiveOperation | null;
    finishSessionArchive: (operation: import('../domains/session/listing/sessionArchiveState').SessionArchiveOperation) => void;
    sessions: Record<string, Session>;
    sessionLocalStateScope: ServerAccountScope | null;
    sessionListRenderables: Record<string, SessionListRenderableSession>;
    /**
     * Ids this viewer has watched be deleted. Neither session map can answer "does this session
     * exist" — both are list-scoped caches that an ordinary refresh evicts from — so anything
     * holding a durable pointer to a session reads this rather than inferring gone-ness from a
     * cache miss. Written only by `deleteSession`. See `SessionsDomain` for the full note.
     */
    deletedSessionIds: Record<string, true>;
    sessionListRenderableDelta: SessionListRenderableDelta;
    sessionListViewData: SessionListViewItem[] | null;
    sessionListViewDataByServerId: Record<string, SessionListViewItem[] | null>;
    sessionScmStatus: Record<string, ScmStatus | null>;
    sessionLastViewed: Record<string, number>;
    sessionRepositoryTreeExpandedPathsBySessionId: Record<string, string[]>;
    reviewCommentsDraftsBySessionId: Record<string, ReviewCommentDraft[]>;
    reviewCommentsDraftsByWorkspaceCacheKey: Record<string, ReviewCommentDraft[]>;
    actionDraftsBySessionId: Record<string, SessionActionDraft[]>;
    isDataReady: boolean;
    activateSessionLocalStateScope: (scope: ServerAccountScope, legacyScopes?: readonly ServerAccountScope[]) => void;
    clearSessionLocalStateScope: () => void;
    applySessions: (sessions: (Omit<Session, 'presence'> & { presence?: 'online' | number })[]) => void;
    replaceSessionListRenderables: (
        sessions: SessionListRenderableSession[],
        options?: SessionListRenderableReplacementOptions,
    ) => void;
    mergeSessionListRenderables: (sessions: SessionListRenderableSession[]) => void;
    /** Omit the scope for active-server patches; explicit scopes are canonical server IDs. */
    applySessionListRenderablePatches: (
        patches: ReadonlyArray<Readonly<{
            sessionId: string;
            patch: Readonly<Partial<Omit<SessionListRenderableSession, 'id'>>>;
        }>>,
        serverId?: string | null,
    ) => void;
    applyScmStatus: (sessionId: string, status: ScmStatus | null) => void;
    getSessionRepositoryTreeExpandedPaths: (sessionId: string) => string[];
    setSessionRepositoryTreeExpandedPaths: (sessionId: string, paths: string[]) => void;
    upsertWorkspaceReviewCommentDraft: (workspaceCacheKey: string, draft: ReviewCommentDraft) => void;
    deleteWorkspaceReviewCommentDraft: (workspaceCacheKey: string, commentId: string) => void;
    clearWorkspaceReviewCommentDrafts: (workspaceCacheKey: string) => void;
    markSessionOptimisticThinking: (sessionId: string) => void;
    clearSessionOptimisticThinking: (sessionId: string) => void;
    markSessionResuming: (sessionId: string) => void;
    armSessionResumingFallback: (sessionId: string) => void;
    clearSessionResuming: (sessionId: string) => void;
    clearSessionThinkingGrace: (sessionId: string) => void;
    markSessionViewed: (sessionId: string) => void;
    deleteSession: (sessionId: string) => void;
}

export type SessionListRenderableDelta = Readonly<{
    revision: number;
    changedSessionIds: readonly string[];
    removedSessionIds: readonly string[];
    rebuiltSessionListViewData: boolean;
}>;

export interface MachinesDomainSlice {
    machines: Record<string, Machine>;
    machineDisplayById: Record<string, MachineDisplayRenderable>;
    /**
     * Server-scoped machine lists used for multi-server group/picker contexts.
     * Active server machines still live in `machines` (record) for fast lookup.
     */
    machineListByServerId: Record<string, Machine[] | null>;
    machineListStatusByServerId: Record<string, 'idle' | 'loading' | 'signedOut' | 'error'>;
    applyMachines: (machines: Machine[], replace?: boolean, options?: ApplyMachinesOptions) => void;
    replaceMachineDisplays: (machines: MachineDisplayRenderable[], options?: ApplyMachinesOptions) => void;
}

export interface MessagesDomainSlice {
    sessionMessages: Record<string, SessionMessages>;
    sessionMessagesHistoryStartLoaded: Record<string, true>;
    markSessionMessagesHistoryStartLoaded: (sessionId: string) => void;
    applyMessages: (sessionId: string, messages: NormalizedMessage[]) => {
        changed: string[];
        hasReadyEvent: boolean;
        latestReadyEventSeq: number | null;
        latestReadyEventAt: number | null;
    };
    applyMessagesLoaded: (sessionId: string) => void;
    resetSessionMessages: (sessionId: string) => void;
    evictSessionMessages: (sessionId: string) => void;
    isMutableToolCall: (sessionId: string, callId: string) => boolean;
}

export interface PendingDomainSlice {
    sessionPending: Record<string, SessionPending>;
    applyPendingSnapshot: (sessionId: string, snapshot: Readonly<{
        messages: PendingMessage[];
        discarded: DiscardedPendingMessage[];
    }>) => void;
    pruneServerPendingMessages: (sessionId: string) => void;
    upsertPendingMessage: (sessionId: string, message: PendingMessage) => void;
    removePendingMessage: (sessionId: string, pendingId: string) => void;
}

export interface RealtimeDomainSlice {
    socketStatus: SocketStatus;
    socketLastConnectedAt: number | null;
    socketLastDisconnectedAt: number | null;
    socketLastError: string | null;
    socketLastErrorAt: number | null;
    syncError: SyncError;
    accountSettingsSyncStatus: AccountSettingsSyncStatus;
    lastSyncAt: number | null;
    endpointStatus: EndpointConnectivityStatus;
    endpointReason: string | null;
    endpointAttempt: number;
    endpointNextRetryAt: number | null;
    endpointLastConnectedAt: number | null;
    endpointLastDisconnectedAt: number | null;
    endpointLastErrorMessage: string | null;
    isDataReady: boolean;
    nativeUpdateStatus: NativeUpdateStatus;
    setSocketStatus: (status: SocketStatus) => void;
    setSocketError: (message: string | null) => void;
    setSyncError: (error: SyncError) => void;
    clearSyncError: () => void;
    setAccountSettingsSyncStatus: (status: AccountSettingsSyncStatus) => void;
    resetAccountSettingsSyncStatus: () => void;
    setLastSyncAt: (ts: number) => void;
    applyNativeUpdateStatus: (status: NativeUpdateStatus) => void;
    setEndpointConnectivity: (snapshot: EndpointConnectivitySnapshot) => void;
}

export interface ArtifactsDomainSlice {
    artifacts: Record<string, DecryptedArtifact>;
    applyArtifacts: (artifacts: DecryptedArtifact[]) => void;
    addArtifact: (artifact: DecryptedArtifact) => void;
    updateArtifact: (artifact: DecryptedArtifact) => void;
    deleteArtifact: (artifactId: string) => void;
}

export interface AutomationsDomainSlice {
    automations: Record<string, Automation>;
    automationRunsByAutomationId: Record<string, AutomationRun[]>;
    applyAutomations: (automations: Automation[]) => void;
    setAutomationRuns: (automationId: string, runs: AutomationRun[]) => void;
}

export interface ProjectDomainSlice {
    getProjectForSession: (sessionId: string) => import('../runtime/orchestration/projectManager').Project | null;
    getProjectSessions: (projectId: string) => string[];
    getSessionProjectScmStatus: (sessionId: string) => ScmStatus | null;
    updateSessionProjectScmStatus: (sessionId: string, status: ScmStatus | null) => void;
    getSessionProjectScmSnapshot: (sessionId: string) => ScmWorkingSnapshot | null;
    getSessionProjectScmSnapshotError: (sessionId: string) => import('../runtime/orchestration/projectManager').ProjectScmSnapshotError | null;
    updateSessionProjectScmSnapshot: (sessionId: string, snapshot: ScmWorkingSnapshot | null) => void;
    updateSessionProjectScmSnapshotError: (
        sessionId: string,
        error: import('../runtime/orchestration/projectManager').ProjectScmSnapshotError | null
    ) => void;
    publishSessionProjectScmSnapshots: (
        publishes: ReadonlyArray<Readonly<{
            sessionId: string;
            snapshot: ScmWorkingSnapshot;
            status: ScmStatus | null;
        }>>,
    ) => void;
    getSessionProjectScmTouchedPaths: (sessionId: string) => string[];
    markSessionProjectScmTouchedPaths: (sessionId: string, paths: string[]) => void;
    pruneSessionProjectScmTouchedPaths: (sessionId: string, activePaths: Set<string>) => void;
    getSessionProjectScmCommitSelectionPaths: (sessionId: string) => string[];
    markSessionProjectScmCommitSelectionPaths: (sessionId: string, paths: string[]) => void;
    unmarkSessionProjectScmCommitSelectionPaths: (sessionId: string, paths: string[]) => void;
    clearSessionProjectScmCommitSelectionPaths: (sessionId: string) => void;
    pruneSessionProjectScmCommitSelectionPaths: (sessionId: string, activePaths: Set<string>) => void;
    getSessionProjectScmCommitSelectionPatches: (sessionId: string) => ScmCommitSelectionPatch[];
    upsertSessionProjectScmCommitSelectionPatch: (sessionId: string, patchSelection: ScmCommitSelectionPatch) => void;
    removeSessionProjectScmCommitSelectionPatch: (sessionId: string, path: string) => void;
    clearSessionProjectScmCommitSelectionPatches: (sessionId: string) => void;
    pruneSessionProjectScmCommitSelectionPatches: (sessionId: string, activePaths: Set<string>) => void;
    getSessionProjectScmOperationLog: (sessionId: string) => import('../runtime/orchestration/projectManager').ScmProjectOperationLogEntry[];
    appendSessionProjectScmOperation: (
        sessionId: string,
        entry: Omit<import('../runtime/orchestration/projectManager').ScmProjectOperationLogEntry, 'id' | 'sessionId'>,
    ) => void;
    getSessionProjectScmInFlightOperation: (sessionId: string) => import('../runtime/orchestration/projectManager').ScmProjectInFlightOperation | null;
    beginSessionProjectScmOperation: (
        sessionId: string,
        operation: import('../runtime/orchestration/projectManager').ScmProjectOperationKind,
    ) => import('../runtime/orchestration/projectManager').BeginScmProjectOperationResult;
    finishSessionProjectScmOperation: (sessionId: string, operationId: string) => boolean;
}

export interface FriendsDomainSlice {
    friends: Record<string, UserProfile>;
    users: Record<string, UserProfile | null>;
    friendsLoaded: boolean;
    applyFriends: (friends: UserProfile[]) => void;
    applyRelationshipUpdate: (event: RelationshipUpdatedEvent) => void;
    applyUsers: (users: Record<string, UserProfile | null>) => void;
    assumeUsers: (userIds: string[]) => Promise<void>;
}

export interface FeedDomainSlice {
    feedItems: FeedItem[];
    feedHead: string | null;
    feedTail: string | null;
    feedLoaded: boolean;
    applyFeedItems: (items: FeedItem[]) => void;
}

export interface BootstrapSlice {
    applyReady: () => void;
}

export type StorageState = SettingsDomainSlice
    & ProfileDomainSlice
    & LegacySessionsSlice
    & SessionsDomainSlice
    & SessionOrganizationDomain
    & MachinesDomainSlice
    & MessagesDomainSlice
    & PendingDomainSlice
    & RealtimeDomainSlice
    & ArtifactsDomainSlice
    & AutomationsDomainSlice
    & PetsDomain
    & ProjectDomainSlice
    & FriendsDomainSlice
    & FeedDomainSlice
    & BootstrapSlice;
