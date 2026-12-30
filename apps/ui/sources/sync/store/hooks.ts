import React from 'react';
import { useShallow } from 'zustand/react/shallow';

import type {
  ScmWorkingSnapshot,
  ScmCommitSelectionPatch,
  Machine,
  Session,
} from '../domains/state/storageTypes';
import type { DecryptedArtifact } from '../domains/artifacts/artifactTypes';
import {
  collectOpenApprovalSessionIds,
} from '../domains/artifacts/approvalArtifacts';
import { sumModelCallOutputTokensSince } from '@/sync/reducer/reducer';
import type { LocalSettings } from '../domains/settings/localSettings';
import type { Message } from '../domains/messages/messageTypes';
import type { Settings } from '../domains/settings/settings';
import { settingsDefaults } from '../domains/settings/settings';
import type { SessionListViewItem } from '../domains/session/listing/sessionListViewData';
import { didSessionListPlacementProjectionDiverge } from '../domains/session/listing/placement/sessionListPlacementProjection';
import {
  type SessionListRenderableSession,
} from '../domains/session/listing/sessionListRenderable';
import { resolveSessionListCacheServerId } from '../domains/session/listing/sessionListPresentation';
import { resolveSessionWorkspacePath } from '../domains/session/resolveSessionWorkspacePath';
import {
  buildSessionOrganizationProjection,
  type SessionOrganizationProjection,
} from '../domains/session/organization';
import type { ReviewCommentDraft } from '../domains/input/reviewComments/reviewCommentTypes';
import { useApplyLocalSettings, useApplySettings } from './settingsWriters';
import type { StorageState } from './types';
import { createFriendRequestCountSelector } from './friendRequestCount';

import { getStorage } from '../domains/state/storageStore';
import { resolveVisibleMachinesForActiveServerFromState } from './domains/machines/resolveMachinesForActiveServerFromState';
import { isMachineVisibleForLaunchSelection } from '../domains/machines/identity/filterVisibleMachines';
import { isMachineAgentHost } from '../domains/machines/identity/machineAgentHost';
import { resolveServerIdForSessionIdFromLocalState } from '../runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache';
import { buildWorkspaceCacheKey, type WorkspaceScopeBase } from '../domains/workspaces/workspaceScope';
import { buildSessionFolderAssignmentKey } from '../domains/session/folders';
import { buildSessionRecentPathEntries } from '../domains/session/listing/sessionRecentPathEntries';
import { createProjectForSessionResolver, resolveProjectForSession } from '../runtime/orchestration/projectForSessionResolver';
import type { SessionRecentPathEntry } from '@/utils/sessions/recentPathEntries';
import { getMachineDisplayName, isMachineOnline } from '@/utils/sessions/machineUtils';
import {
  buildSessionRealtimeScmScopeFromSnapshot,
  getMountedSessionRealtimeScmConsumerScopeResetVersion,
  registerSessionRealtimeScmConsumerScope,
  subscribeMountedSessionRealtimeScmConsumerScopeResets,
} from '@/sync/runtime/sessionRealtimeScmConsumers';
import {
  compareTranscriptMessagesOldestFirst,
} from '../domains/messages/transcriptOrdering';
import { registerSessionTranscriptDerivedCacheClear } from '../runtime/sessionTranscriptDerivedCaches';
import type { MachineDisplayRenderable } from '../domains/machines/machineDisplayRenderable';
import type { AgentEvent } from '../typesRaw';

const EMPTY_OPEN_APPROVAL_SESSION_IDS: ReadonlyArray<string> = Object.freeze([]);

export type SessionAgentEventSource = Readonly<{
  event: AgentEvent;
  createdAtMs: number;
}>;

type SessionAgentEventSourceCacheEntry = Readonly<{
  sourceVersion: number;
  signature: string;
  events: ReadonlyArray<SessionAgentEventSource>;
}>;

const sessionAgentEventSourceCache = new Map<string, SessionAgentEventSourceCacheEntry>();

export function useSessions() {
  const snapshot = getStorage()(
    useShallow((state) => ({
      isDataReady: state.isDataReady,
      sessions: state.sessions,
    }))
  );

  return React.useMemo(() => {
    if (!snapshot.isDataReady) return null;
    return Object.values(snapshot.sessions);
  }, [snapshot.isDataReady, snapshot.sessions]);
}

export function useSessionsReady(): boolean {
  return getStorage()((state) => state.isDataReady);
}

/**
 * Derived here, in the selector zustand runs as its snapshot-equality check on every `setState`.
 *
 * That is affordable because the derivation is genuinely a *read* and it is skipped outright when
 * neither of its two source records moved:
 *
 *  - `createProjectForSessionResolver` computes the project key `addSession` would file a session
 *    under instead of registering it; the store's own `getProjectForSession` writes three `Map`s
 *    per path-bearing session, which is what made this selector a write.
 *  - the display resolver indexes the store's id-keyed machine record instead of rebuilding an
 *    index per session, so the walk allocates nothing.
 *  - `getStableSessionRecentPathEntries` returns the previous array whenever `sessions` and
 *    `machines` still hold the same object identities, and re-uses it when a rebuild produced the
 *    same entries — so a plain `Object.is` snapshot check is enough and no `useShallow` (which
 *    builds two entry `Map`s per publish) is involved.
 *
 * `hooks.useSessions.test.tsx` pins both counts — `addSession` calls and `Map` constructions — at
 * zero for an unrelated publish *and* for a publish that forces the full rebuild.
 *
 * A store-owned projection field was tried instead and removed: it bought nothing measurable on
 * device and cost a hand-maintained invariant — every machine or session field the display
 * resolver ever starts reading would have had to be added to a change gate, silently going stale
 * if it were not. Keying on whole-record identity has no such failure mode.
 *
 * `null` still means "not hydrated yet", which recent-path consumers read as "keep the last known
 * paths" rather than "there are none".
 */
export function useSessionRecentPathEntries(): SessionRecentPathEntry[] | null {
  return getStorage()((state) => (state.isDataReady ? getStableSessionRecentPathEntries(state) : null));
}

export function useSession(id: string): Session | null {
  return getStorage()(useShallow((state) => state.sessions[id] ?? null));
}

export function useSessionOrganizationProjection(serverId: string | null | undefined): SessionOrganizationProjection | null {
  const normalizedServerId = typeof serverId === 'string' && serverId.trim().length > 0 ? serverId.trim() : null;
  const snapshot = getStorage()(
    useShallow((state) => ({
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
    })),
  );

  return React.useMemo(() => {
    if (!normalizedServerId) return null;
    return buildSessionOrganizationProjection(snapshot, normalizedServerId);
  }, [normalizedServerId, snapshot]);
}

export function useSessionOrganizationPinnedSessionKeys(): readonly string[] {
  return getStorage()(
    useShallow((state) => Object.keys(state.sessionOrganizationPinsBySessionKey).sort()),
  );
}

export function useSessionServerId(sessionId: string): string | null {
  return getStorage()((state) => resolveServerIdForSessionIdFromLocalState({
    sessions: state.sessions as Record<string, { serverId?: unknown } | null>,
    sessionListViewDataByServerId: state.sessionListViewDataByServerId,
  }, sessionId));
}

const emptyArray: unknown[] = [];
const emptyRecord: Record<string, any> = {};
const emptyReviewCommentDrafts: ReviewCommentDraft[] = [];

type SessionMessagesArrayCacheEntry = Readonly<{
  idsRef: readonly string[];
  messagesByIdRef: Record<string, Message>;
  messagesVersion: number;
  messages: readonly Message[];
}>;

const SESSION_MESSAGES_ARRAY_CACHE_MAX = 16;
const sessionMessagesArrayCache = new Map<string, SessionMessagesArrayCacheEntry>();

type UseSessionMessagesOptions = Readonly<{
  enabled?: boolean;
}>;

type SessionSubagentSourceMessagesCacheEntry = Readonly<{
  sourceVersion: number;
  signature: string;
  messages: readonly Message[];
}>;

const sessionSubagentSourceMessagesCache = new Map<string, SessionSubagentSourceMessagesCacheEntry>();

// These module-scoped caches can root a session's materialized Message objects
// outside the store. Register them with the canonical transcript-memory release
// seam so bounded-retention eviction and deleteSession free them together with
// the store entry.
registerSessionTranscriptDerivedCacheClear((sessionId) => {
  sessionAgentEventSourceCache.delete(sessionId);
  sessionMessagesArrayCache.delete(sessionId);
  sessionSubagentSourceMessagesCache.delete(sessionId);
});

export function useSessionMessages(
  sessionId: string,
  options?: UseSessionMessagesOptions,
): { messages: Message[]; isLoaded: boolean } {
  const enabled = options?.enabled !== false;

  // IMPORTANT:
  // Do not derive new arrays inside the Zustand selector. React 18 can call getSnapshot twice, and if the
  // selector allocates new references for unchanged store state it can trigger:
  // - "The result of getSnapshot should be cached…"
  // - "Maximum update depth exceeded"
  //
  // Subscribe to stable primitives instead (ids + version), then derive via useMemo.
  const { ids, isLoaded } = useSessionTranscriptIds(sessionId, enabled);
  const messagesById = useSessionMessagesById(sessionId, enabled);
  const version = useSessionMessagesVersion(sessionId, enabled);

  const messages = React.useMemo(() => {
    if (!enabled) {
      return emptyArray as any as Message[];
    }

    if (!Array.isArray(ids) || ids.length === 0) {
      if (messagesById && Object.keys(messagesById).length > 0) {
        const cached = sessionMessagesArrayCache.get(sessionId);
        if (
          cached &&
          cached.messagesVersion === version &&
          cached.idsRef === ids &&
          cached.messagesByIdRef === messagesById
        ) {
          sessionMessagesArrayCache.delete(sessionId);
          sessionMessagesArrayCache.set(sessionId, cached);
          return cached.messages as Message[];
        }

        const out = Object.values(messagesById).slice().sort(compareTranscriptMessagesOldestFirst);
        sessionMessagesArrayCache.delete(sessionId);
        sessionMessagesArrayCache.set(sessionId, {
          idsRef: ids,
          messagesByIdRef: messagesById,
          messagesVersion: version,
          messages: out,
        });
        while (sessionMessagesArrayCache.size > SESSION_MESSAGES_ARRAY_CACHE_MAX) {
          const oldestKey = sessionMessagesArrayCache.keys().next().value;
          if (typeof oldestKey !== 'string') break;
          sessionMessagesArrayCache.delete(oldestKey);
        }
        return out;
      }

      const cached = sessionMessagesArrayCache.get(sessionId);
      if (cached && !isLoaded) {
        sessionMessagesArrayCache.delete(sessionId);
        sessionMessagesArrayCache.set(sessionId, cached);
        return cached.messages as Message[];
      }

      if (cached && isLoaded) {
        sessionMessagesArrayCache.delete(sessionId);
      }

      return emptyArray as any as Message[];
    }

    const cached = sessionMessagesArrayCache.get(sessionId);
    if (
      cached &&
      cached.messagesVersion === version &&
      cached.idsRef === ids &&
      cached.messagesByIdRef === messagesById
    ) {
      sessionMessagesArrayCache.delete(sessionId);
      sessionMessagesArrayCache.set(sessionId, cached);
      return cached.messages as Message[];
    }

    const out: Message[] = [];
    for (const id of ids) {
      const m = messagesById[id];
      if (m) out.push(m);
    }

    sessionMessagesArrayCache.delete(sessionId);
    sessionMessagesArrayCache.set(sessionId, {
      idsRef: ids,
      messagesByIdRef: messagesById,
      messagesVersion: version,
      messages: out,
    });
    while (sessionMessagesArrayCache.size > SESSION_MESSAGES_ARRAY_CACHE_MAX) {
      const oldestKey = sessionMessagesArrayCache.keys().next().value;
      if (typeof oldestKey !== 'string') break;
      sessionMessagesArrayCache.delete(oldestKey);
    }

    return out;
  }, [enabled, ids, isLoaded, messagesById, sessionId, version]);

  return React.useMemo(() => ({ messages, isLoaded }), [isLoaded, messages]);
}

export function useSessionTranscriptIds(
  sessionId: string,
  enabled: boolean = true,
): { ids: string[]; isLoaded: boolean; hasRetainedContent: boolean } {
  const snapshot = getStorage()(
    useShallow((state) => {
      if (!enabled) {
        return {
          committedIds: emptyArray as any as string[],
          isLoaded: false,
          entryExists: false,
        };
      }
      const session = state.sessionMessages[sessionId];
      return {
        committedIds: session?.messageIdsOldestFirst ?? (emptyArray as any as string[]),
        isLoaded: session?.isLoaded ?? false,
        entryExists: session !== undefined,
      };
    })
  );
  return React.useMemo(
    () => ({
      ids: snapshot.committedIds as string[],
      isLoaded: snapshot.isLoaded,
      // Reset window: the entry still exists but has nothing materialized and the load has not
      // finished. `useSessionMessages` keeps serving its cached rows here (its `!isLoaded`
      // branch), so a consumer deciding whether the transcript has anything to show must ask
      // this rather than `ids.length`, which is 0 for the whole window.
      hasRetainedContent:
        snapshot.entryExists && !snapshot.isLoaded && snapshot.committedIds.length === 0,
    }),
    [snapshot],
  );
}

export function useSessionMessagesById(sessionId: string, enabled: boolean = true): Record<string, Message> {
  const snapshot = getStorage()(
    useShallow((state) => {
      if (!enabled) {
        return {
          committedIds: emptyArray as any as string[],
          committedMessagesById: emptyRecord as Record<string, Message>,
          messagesVersion: 0,
        };
      }
      const session = state.sessionMessages[sessionId];
      return {
        committedIds: session?.messageIdsOldestFirst ?? (emptyArray as any as string[]),
        committedMessagesById: session?.messagesById ?? (emptyRecord as Record<string, Message>),
        messagesVersion: session?.messagesVersion ?? 0,
      };
    })
  );
  return React.useMemo(() => snapshot.committedMessagesById, [snapshot.committedMessagesById, snapshot.messagesVersion]);
}

export function useSessionMessagesVersion(sessionId: string, enabled: boolean = true): number {
  return getStorage()(
    useShallow((state) => {
      if (!enabled) return 0;
      const session = state.sessionMessages[sessionId];
      return session?.messagesVersion ?? 0;
    })
  );
}

export function useSessionMetadata(sessionId: string): Session['metadata'] | null {
  return getStorage()((state) => state.sessions[sessionId]?.metadata ?? null);
}

export function useWorkspaceReviewCommentsDrafts(scope: WorkspaceScopeBase | null): ReviewCommentDraft[] {
  const cacheKey = React.useMemo(() => {
    if (!scope) return null;
    try {
      return buildWorkspaceCacheKey(scope);
    } catch {
      return null;
    }
  }, [scope]);

  return getStorage()(
    useShallow((state) => (cacheKey ? (state.reviewCommentsDraftsByWorkspaceCacheKey?.[cacheKey] ?? emptyReviewCommentDrafts) : emptyReviewCommentDrafts))
  );
}

/**
 * Output tokens the model generated since `sinceMs` (the running turn's start), or null before the
 * turn's first model call reported usage. Re-renders only when the total changes.
 */
export function useSessionTurnOutputTokens(sessionId: string, sinceMs: number | null): number | null {
  return getStorage()((state) => (
    sinceMs === null ? null : sumModelCallOutputTokensSince(state.sessionMessages[sessionId]?.reducerState, sinceMs)
  ));
}

export function useSettings(): Settings {
  return getStorage()(useShallow((state) => state.settings ?? settingsDefaults));
}

export function useSettingMutable<K extends keyof Settings>(
  name: K
): [Settings[K], (value: Settings[K]) => void] {
  const applySettings = useApplySettings();
  const setValue = React.useCallback(
    (value: Settings[K]) => {
      applySettings({ [name]: value } as Partial<Settings>);
    },
    [applySettings, name]
  );
  const value = useSetting(name);
  return [value, setValue];
}

export function useSetting<K extends keyof Settings>(name: K): Settings[K] {
  return getStorage()(useShallow((state) => state.settings?.[name] ?? settingsDefaults[name]));
}

export function useLocalSettings(): LocalSettings {
  return getStorage()(useShallow((state) => state.localSettings));
}

export function useAllMachines(): Machine[] {
  return getStorage()(
    useShallow((state) => {
      const machines = resolveVisibleMachinesForActiveServerFromState(
        state.isDataReady
          ? state
          : {
              ...state,
              machineListByServerId: {},
            }
      );
      if (machines.length > 0) {
        return machines;
      }
      return state.isDataReady ? machines : [];
    })
  );
}

function resolveFirstVisibleMachineId(state: StorageState): string | null {
  const machines = resolveVisibleMachinesForActiveServerFromState(
    state.isDataReady
      ? state
      : {
          ...state,
          machineListByServerId: {},
        }
  );
  const machineId = machines[0]?.id;
  return typeof machineId === 'string' && machineId.trim().length > 0 ? machineId.trim() : null;
}

function subscribeToNoMachineUpdates(): () => void {
  return () => undefined;
}

export function useFirstVisibleMachineId(enabled: boolean = true): string | null {
  const store = getStorage();
  const getSnapshot = React.useCallback(
    () => enabled ? resolveFirstVisibleMachineId(store.getState()) : null,
    [enabled, store],
  );
  return React.useSyncExternalStore(
    enabled ? store.subscribe : subscribeToNoMachineUpdates,
    getSnapshot,
    getSnapshot,
  );
}

type LaunchSelectionMachinesCache = Readonly<{
  signature: string;
  machines: Machine[];
}>;

let launchSelectionMachinesCache: LaunchSelectionMachinesCache | null = null;

function buildLaunchSelectionMachineSignature(machine: Machine): string {
  const metadata = machine.metadata;
  return [
    machine.id,
    String(machine.active === true),
    String(machine.activeAt ?? ''),
    String(machine.updatedAt ?? ''),
    String(isMachineOnline(machine)),
    String(machine.revokedAt ?? ''),
    String(machine.replacedByMachineId ?? ''),
    String(machine.daemonStateVersion ?? ''),
    String(metadata?.displayName ?? ''),
    String(metadata?.host ?? ''),
    String(metadata?.homeDir ?? ''),
    String(metadata?.platform ?? ''),
  ].join('|');
}

function buildLaunchSelectionMachinesSignature(machines: readonly Machine[]): string {
  return machines.map(buildLaunchSelectionMachineSignature).join('\n');
}

function getStableLaunchSelectionMachines(machines: Machine[]): Machine[] {
  const signature = buildLaunchSelectionMachinesSignature(machines);
  if (launchSelectionMachinesCache?.signature === signature) {
    return launchSelectionMachinesCache.machines;
  }

  launchSelectionMachinesCache = { signature, machines };
  return machines;
}

/** What the session explorer needs about each visible machine of the active server. */
export type SessionExplorerMachineSummary = Readonly<{
  machineId: string;
  label: string;
  homeDir: string | null;
  online: boolean;
  /** Salts the machine's capability cache, as the new-session flow does. */
  daemonStateVersion: number;
  /** False for a computer that runs no agents: it is browsed in the Files view, never offered for a session. */
  agentsHosted: boolean;
}>;

const EMPTY_SESSION_EXPLORER_MACHINES: ReadonlyArray<SessionExplorerMachineSummary> = Object.freeze([]);
let sessionExplorerMachinesCache: Readonly<{ signature: string; machines: ReadonlyArray<SessionExplorerMachineSummary> }> | null = null;

function selectSessionExplorerMachines(state: StorageState): ReadonlyArray<SessionExplorerMachineSummary> {
  if (!state.isDataReady) return EMPTY_SESSION_EXPLORER_MACHINES;
  const machines = resolveVisibleMachinesForActiveServerFromState(state).map((machine): SessionExplorerMachineSummary => ({
    machineId: machine.id,
    label: getMachineDisplayName(machine) ?? machine.id,
    homeDir: typeof machine.metadata?.homeDir === 'string' && machine.metadata.homeDir.trim() ? machine.metadata.homeDir : null,
    online: isMachineOnline(machine),
    daemonStateVersion: typeof machine.daemonStateVersion === 'number' ? machine.daemonStateVersion : 0,
    agentsHosted: isMachineAgentHost(machine),
  }));
  const signature = machines
    .map((machine) => [machine.machineId, machine.label, machine.homeDir ?? '', machine.online ? '1' : '0', machine.daemonStateVersion, machine.agentsHosted ? '1' : '0'].join('\u0000'))
    .join('\n');
  if (sessionExplorerMachinesCache?.signature === signature) return sessionExplorerMachinesCache.machines;
  sessionExplorerMachinesCache = { signature, machines };
  return machines;
}

/**
 * The active server's machines for the session explorer. Presence heartbeats do not re-render it;
 * a machine appearing, going on- or offline, or changing its name or home folder does.
 */
export function useSessionExplorerMachines(): ReadonlyArray<SessionExplorerMachineSummary> {
  return getStorage()(selectSessionExplorerMachines);
}

export function useLaunchSelectionMachines(): Machine[] {
  return getStorage()((state) => {
    const machines = resolveVisibleMachinesForActiveServerFromState(
      state.isDataReady
        ? state
        : {
            ...state,
            machineListByServerId: {},
          }
    );
    const visibleMachines = machines.length > 0
      ? machines
      : state.isDataReady
        ? machines
        : [];
    return getStableLaunchSelectionMachines(visibleMachines.filter(isMachineAgentHost));
  });
}

const EMPTY_MACHINE_DISPLAY_BY_ID: Record<string, MachineDisplayRenderable> = {};

export function useMachineDisplayById(): Record<string, MachineDisplayRenderable> {
  return getStorage()(useShallow((state) => state.machineDisplayById ?? EMPTY_MACHINE_DISPLAY_BY_ID));
}

const EMPTY_MACHINE_LIST_BY_SERVER_ID: Record<string, Machine[] | null> = {};

export function useMachineListByServerId(): Record<string, Machine[] | null> {
  const machineListByServerIdRaw = getStorage()(useShallow((state) => state.machineListByServerId));
  const machineListByServerId = machineListByServerIdRaw ?? EMPTY_MACHINE_LIST_BY_SERVER_ID;
  return React.useMemo(() => {
    let hasChanges = false;
    const nextByServerId: Record<string, Machine[] | null> = {};

    for (const [serverId, machines] of Object.entries(machineListByServerId)) {
      if (!Array.isArray(machines)) {
        nextByServerId[serverId] = machines;
        continue;
      }

      const visibleMachines = machines.filter(isMachineVisibleForLaunchSelection);
      if (visibleMachines.length !== machines.length) {
        hasChanges = true;
        nextByServerId[serverId] = visibleMachines;
        continue;
      }

      nextByServerId[serverId] = machines;
    }

    return hasChanges ? nextByServerId : machineListByServerId;
  }, [machineListByServerId]);
}

export function useMachineListStatusByServerId(): Record<string, 'idle' | 'loading' | 'signedOut' | 'error'> {
  return getStorage()(useShallow((state) => state.machineListStatusByServerId));
}

export function useMachine(machineId: string): Machine | null {
  return getStorage()(useShallow((state) => state.machines[machineId] ?? null));
}

type MachineCliDetectionTarget = Readonly<{
  daemonStateVersion: number;
  isOnline: boolean;
  /** False for a computer that runs no agents: its agent CLIs are neither probed nor shown. */
  agentsHosted: boolean;
}>;

type MachineCliDetectionTargetCacheEntry = Readonly<{
  signature: string;
  target: MachineCliDetectionTarget;
}>;

const machineCliDetectionTargetCache = new Map<string, MachineCliDetectionTargetCacheEntry>();

function getStableMachineCliDetectionTarget(machineId: string, machine: Machine | null): MachineCliDetectionTarget {
  const daemonStateVersion = machine?.daemonStateVersion ?? 0;
  const isOnline = machine ? isMachineOnline(machine) : false;
  const agentsHosted = isMachineAgentHost(machine);
  const signature = `${daemonStateVersion}:${isOnline ? 'online' : 'offline'}:${agentsHosted ? 'agents' : 'no-agents'}`;
  const cached = machineCliDetectionTargetCache.get(machineId);
  if (cached?.signature === signature) {
    return cached.target;
  }
  const target = { daemonStateVersion, isOnline, agentsHosted };
  machineCliDetectionTargetCache.set(machineId, { signature, target });
  return target;
}

export function useMachineCliDetectionTarget(machineId: string | null): MachineCliDetectionTarget {
  return getStorage()((state) => {
    const normalizedMachineId = String(machineId ?? '').trim();
    const machine = normalizedMachineId ? state.machines[normalizedMachineId] ?? null : null;
    return getStableMachineCliDetectionTarget(normalizedMachineId, machine);
  });
}

export function useSessionListViewData(): SessionListViewItem[] | null {
  return getStorage()((state) => getStableSessionListShellViewData(state.sessionListViewData));
}

const EMPTY_SESSION_LIST_VIEW_DATA_BY_SERVER_ID: Readonly<Record<string, SessionListViewItem[] | null>> = Object.freeze({});

function normalizeSelectedSessionListServerIds(serverIds: ReadonlyArray<string> | null | undefined): string[] {
  if (!Array.isArray(serverIds)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawServerId of serverIds) {
    const serverId = String(rawServerId ?? '').trim();
    if (!serverId || seen.has(serverId)) continue;
    seen.add(serverId);
    out.push(serverId);
  }
  return out;
}

export function useSessionListViewDataByServerId(
  serverIds?: ReadonlyArray<string>,
): Record<string, SessionListViewItem[] | null> {
  const hasExplicitServerSelection = Array.isArray(serverIds);
  const serverIdsKey = hasExplicitServerSelection ? serverIds.join('\u0001') : null;
  const selectedServerIds = React.useMemo(
    () => hasExplicitServerSelection ? normalizeSelectedSessionListServerIds(serverIds) : [],
    [hasExplicitServerSelection, serverIds, serverIdsKey],
  );

  return getStorage()((state) => {
    if (!hasExplicitServerSelection) {
      return getStableSessionListShellViewDataByServerId(state.sessionListViewDataByServerId);
    }
    if (selectedServerIds.length === 0) {
      return EMPTY_SESSION_LIST_VIEW_DATA_BY_SERVER_ID;
    }

    return getStableSelectedSessionListShellViewDataByServerId(
      state.sessionListViewDataByServerId,
      selectedServerIds,
    );
  });
}

type SessionListShellViewDataCache = Readonly<{
  source: SessionListViewItem[] | null;
  data: SessionListViewItem[] | null;
  /** Row signatures aligned with `data`, so a cached row is never read again. */
  signatures: ReadonlyArray<string> | null;
}>;

type SessionListShellViewDataByServerId = Record<string, SessionListViewItem[] | null>;

type SessionListShellViewDataByServerIdCache = Readonly<{
  source: SessionListShellViewDataByServerId;
  entries: ReadonlyArray<readonly [string, SessionListViewItem[] | null]>;
  dataByServerId: SessionListShellViewDataByServerId;
}>;

type SelectedSessionListShellViewDataByServerIdCache = Readonly<{
  source: SessionListShellViewDataByServerId;
  entries: ReadonlyArray<readonly [string, SessionListViewItem[] | null]>;
  dataByServerId: SessionListShellViewDataByServerId;
}>;

let sessionListShellViewDataCache: SessionListShellViewDataCache | null = null;
let sessionListShellViewDataByServerIdCache: SessionListShellViewDataByServerIdCache | null = null;
const sessionListShellViewDataPerServerCache = new Map<string, SessionListShellViewDataCache>();
const selectedSessionListShellViewDataByServerIdCache = new Map<string, SelectedSessionListShellViewDataByServerIdCache>();

type SessionListShellViewDataReconciliation = Readonly<{
  equivalent: boolean;
  signatures: ReadonlyArray<string> | null;
}>;

/**
 * Reconcile a pushed session list against the cached one, carrying row signatures forward.
 *
 * A push rebuilds the array but carries every row it did not change by identity, so a row whose
 * object survived inherits its cached signature and only genuinely new row objects are signed.
 * A display-equivalent changed session is additionally compared through the canonical placement
 * projection so freshness-window changes still reach the visible-list scheduler. Carried rows are
 * never read again, which the probes in `hooks.useSessions.test.tsx` pin. Signing the whole array
 * to compare one string cost O(all rows) for a push that changed one session.
 */
function reconcileSessionListShellViewData(
  cached: SessionListShellViewDataCache | null,
  next: SessionListViewItem[] | null,
): SessionListShellViewDataReconciliation {
  const previousData = cached?.data ?? null;
  const previousSignatures = cached?.signatures ?? null;
  if (!next) {
    return { equivalent: cached != null && previousData === null, signatures: null };
  }

  const signatures = new Array<string>(next.length);
  let equivalent = cached != null
    && previousData != null
    && previousSignatures != null
    && previousData.length === next.length;
  for (let index = 0; index < next.length; index += 1) {
    const nextItem = next[index];
    const previousSignature = previousSignatures?.[index];
    if (previousSignature != null && previousData?.[index] === nextItem) {
      signatures[index] = previousSignature;
      continue;
    }
    const signature = buildSessionListShellViewItemSignature(nextItem);
    signatures[index] = signature;
    if (equivalent && signature !== previousSignature) {
      equivalent = false;
      continue;
    }
    const previousItem = previousData?.[index];
    if (
      equivalent
      && previousItem?.type === 'session'
      && nextItem.type === 'session'
      && didSessionListPlacementProjectionDiverge({
        previous: previousItem.session,
        next: nextItem.session,
        nowMs: Date.now(),
      })
    ) {
      equivalent = false;
    }
  }
  return { equivalent, signatures };
}

export function buildSessionListShellViewItemSignature(item: SessionListViewItem): string {
  if (item.type === 'header') {
    return [
      'h',
      item.headerKind ?? '',
      item.groupKey ?? '',
      item.workspaceKey ?? '',
      item.renderWorkspaceKey ?? '',
      item.folderId ?? '',
      item.parentFolderId ?? '',
      item.depth ?? '',
      item.sessionCount ?? '',
      item.seedSessionId ?? '',
      item.serverId ?? '',
      item.serverName ?? '',
      item.title,
      item.subtitle ?? '',
      buildSessionListWorkspaceSignature(item.workspace),
      item.workspaceScopeHint?.serverId ?? '',
      item.workspaceScopeHint?.machineId ?? '',
      item.workspaceScopeHint?.rootPath ?? '',
      item.machine?.id ?? '',
    ].join('\u0001');
  }

  const metadata = item.session.metadata;
  const readState = metadata?.readStateV1;
  const issue = item.session.lastRuntimeIssue;
  return [
    's',
    item.serverId ?? '',
    item.serverName ?? '',
    item.session.id,
    item.section ?? '',
    item.groupKey ?? '',
    item.groupKind ?? '',
    item.folderId ?? '',
    item.folderDepth ?? '',
    item.pinned === true ? '1' : '0',
    item.attentionPromotionReason ?? '',
    item.workingPlacementReason ?? '',
    item.variant ?? '',
    buildSessionListWorkspaceSignature(item.workspace),
    item.session.meaningfulActivityAt ?? '',
    item.session.active === true ? '1' : '0',
    item.session.archivedAt ?? '',
    item.session.keepVisibleWhenInactive === true ? '1' : '0',
    item.session.archiving === true ? '1' : '0',
    item.session.pendingCount ?? '',
    item.session.pendingBlockedCount ?? '',
    metadata?.name ?? '',
    metadata?.summaryText ?? '',
    metadata?.path ?? '',
    metadata?.homeDir ?? '',
    metadata?.host ?? '',
    metadata?.machineId ?? '',
    metadata?.flavor ?? '',
    metadata?.directSessionV1?.providerId ?? '',
    metadata?.hiddenSystemSession === true ? '1' : '0',
    readState?.sessionSeq ?? '',
    readState?.pendingActivityAt ?? '',
    item.session.thinking === true ? '1' : '0',
    item.session.presence,
    item.session.latestTurnStatus ?? '',
    item.session.latestTurnStatusObservedAt ?? '',
    issue?.v ?? '',
    issue?.scope ?? '',
    issue?.status ?? '',
    issue?.occurredAt ?? '',
    item.session.latestReadyEventSeq ?? '',
    item.session.latestReadyEventAt ?? '',
    item.session.optimisticThinkingAt != null ? '1' : '0',
    item.session.thinkingGraceUntil != null ? '1' : '0',
    item.session.hasPendingPermissionRequests === true ? '1' : '0',
    item.session.hasPendingUserActionRequests === true ? '1' : '0',
    item.session.pendingRequestObservedAt ?? '',
    item.session.hasUnreadMessages === true ? '1' : '0',
    item.session.metadataUnavailable === true ? '1' : '0',
  ].join('\u0001');
}

function buildSessionListWorkspaceSignature(workspace: SessionListViewItem['workspace']): string {
  if (!workspace) return '';
  if (workspace.t === 'workspaceRef') {
    return ['workspaceRef', workspace.serverId ?? '', workspace.workspaceRefId].join('\u0003');
  }
  return ['workspaceScope', workspace.serverId ?? '', workspace.machineId ?? '', workspace.rootPath].join('\u0003');
}

type SessionRecentPathEntriesCache = Readonly<{
  sessions: unknown;
  machines: unknown;
  entries: SessionRecentPathEntry[];
}>;

let sessionRecentPathEntriesCache: SessionRecentPathEntriesCache | null = null;

/**
 * The recent-path projection, derived at most once per change to the two records it reads.
 *
 * The identity check is the whole gate — not a list of fields the projection is believed to care
 * about. `applySessions` and `applyMachines` replace the record they write, so a moved input is
 * always a new object; an unrelated publish keeps both identities and costs one comparison.
 */
function getStableSessionRecentPathEntries(state: {
  sessions: Record<string, Session>;
  machines: Record<string, Machine>;
}): SessionRecentPathEntry[] {
  const cached = sessionRecentPathEntriesCache;
  if (cached && cached.sessions === state.sessions && cached.machines === state.machines) {
    return cached.entries;
  }

  const next = buildSessionRecentPathEntries({
    sessions: state.sessions,
    machines: state.machines,
    getProjectForSession: createProjectForSessionResolver(state.sessions),
  });
  // A rebuild that produced the same rows must not re-render every recent-path consumer.
  const entries = cached && hasSameSessionRecentPathEntries(cached.entries, next) ? cached.entries : next;
  sessionRecentPathEntriesCache = { sessions: state.sessions, machines: state.machines, entries };
  return entries;
}

function hasSameSessionRecentPathEntries(
  previous: readonly SessionRecentPathEntry[],
  next: readonly SessionRecentPathEntry[],
): boolean {
  if (previous.length !== next.length) return false;
  for (let index = 0; index < next.length; index += 1) {
    if (previous[index] !== next[index]) return false;
  }
  return true;
}

function getStableSessionListShellViewData(data: SessionListViewItem[] | null): SessionListViewItem[] | null {
  const cached = sessionListShellViewDataCache;
  if (cached?.source === data) {
    return cached.data;
  }
  const reconciliation = reconcileSessionListShellViewData(cached, data);
  if (cached && reconciliation.equivalent) {
    sessionListShellViewDataCache = { ...cached, source: data };
    return cached.data;
  }
  sessionListShellViewDataCache = { source: data, data, signatures: reconciliation.signatures };
  return data;
}

function getStableSessionListShellViewDataForServer(
  serverId: string,
  data: SessionListViewItem[] | null,
): SessionListViewItem[] | null {
  const cached = sessionListShellViewDataPerServerCache.get(serverId) ?? null;
  if (cached?.source === data) {
    return cached.data;
  }
  const reconciliation = reconcileSessionListShellViewData(cached, data);
  if (cached && reconciliation.equivalent) {
    sessionListShellViewDataPerServerCache.set(serverId, { ...cached, source: data });
    return cached.data;
  }
  sessionListShellViewDataPerServerCache.set(serverId, { source: data, data, signatures: reconciliation.signatures });
  return data;
}

function getSortedSessionListShellViewDataByServerIdEntries(
  dataByServerId: SessionListShellViewDataByServerId,
): Array<readonly [string, SessionListViewItem[] | null]> {
  return Object.entries(dataByServerId).sort(([left], [right]) => left.localeCompare(right));
}

function areSessionListShellViewDataByServerIdEntriesReferenceEqual(
  left: ReadonlyArray<readonly [string, SessionListViewItem[] | null]>,
  right: ReadonlyArray<readonly [string, SessionListViewItem[] | null]>,
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index][0] !== right[index][0] || left[index][1] !== right[index][1]) {
      return false;
    }
  }
  return true;
}

function getStableSessionListShellViewDataByServerId(
  dataByServerId: SessionListShellViewDataByServerId,
): SessionListShellViewDataByServerId {
  const cached = sessionListShellViewDataByServerIdCache;
  if (cached?.source === dataByServerId) {
    return cached.dataByServerId;
  }
  const entries = getSortedSessionListShellViewDataByServerIdEntries(dataByServerId);
  if (cached && areSessionListShellViewDataByServerIdEntriesReferenceEqual(cached.entries, entries)) {
    sessionListShellViewDataByServerIdCache = { ...cached, source: dataByServerId, entries };
    return cached.dataByServerId;
  }
  // Each server reconciles against its own cache, so an unchanged server contributes its previous
  // stable array by identity. When every server does, the map itself is unchanged and the cached
  // object is kept — no combined signature of every server's rows is needed to decide that.
  const next: Record<string, SessionListViewItem[] | null> = {};
  let equivalent = cached != null && Object.keys(cached.dataByServerId).length === entries.length;
  for (const [serverId, data] of entries) {
    const stable = getStableSessionListShellViewDataForServer(serverId, data);
    next[serverId] = stable;
    if (equivalent && cached!.dataByServerId[serverId] !== stable) equivalent = false;
  }
  if (cached && equivalent) {
    sessionListShellViewDataByServerIdCache = { ...cached, source: dataByServerId, entries };
    return cached.dataByServerId;
  }
  sessionListShellViewDataByServerIdCache = {
    source: dataByServerId,
    entries,
    dataByServerId: next,
  };
  return next;
}

function getStableSelectedSessionListShellViewDataByServerId(
  dataByServerId: SessionListShellViewDataByServerId,
  selectedServerIds: ReadonlyArray<string>,
): SessionListShellViewDataByServerId {
  const selectedServerIdsKey = selectedServerIds.join('\u0001');
  const cached = selectedSessionListShellViewDataByServerIdCache.get(selectedServerIdsKey);
  if (cached?.source === dataByServerId) {
    return cached.dataByServerId;
  }

  const selectedDataByServerId: SessionListShellViewDataByServerId = {};
  let hasSelectedData = false;
  for (const serverId of selectedServerIds) {
    const cachedServerId = resolveSessionListCacheServerId(dataByServerId, serverId);
    if (!cachedServerId || Object.prototype.hasOwnProperty.call(selectedDataByServerId, cachedServerId)) continue;
    selectedDataByServerId[cachedServerId] = dataByServerId[cachedServerId] ?? null;
    hasSelectedData = true;
  }

  if (!hasSelectedData) {
    return EMPTY_SESSION_LIST_VIEW_DATA_BY_SERVER_ID;
  }

  const entries = getSortedSessionListShellViewDataByServerIdEntries(selectedDataByServerId);
  if (cached && areSessionListShellViewDataByServerIdEntriesReferenceEqual(cached.entries, entries)) {
    selectedSessionListShellViewDataByServerIdCache.set(selectedServerIdsKey, {
      ...cached,
      source: dataByServerId,
      entries,
    });
    return cached.dataByServerId;
  }

  const stableSelectedDataByServerId = getStableSessionListShellViewDataByServerId(selectedDataByServerId);
  selectedSessionListShellViewDataByServerIdCache.set(selectedServerIdsKey, {
    source: dataByServerId,
    entries,
    dataByServerId: stableSelectedDataByServerId,
  });
  return stableSelectedDataByServerId;
}

const sortedValuesByUpdatedAtDescendingCache = new WeakMap<object, readonly { updatedAt: number }[]>();

function sortValuesByUpdatedAtDescending<T extends { updatedAt: number }>(values: Record<string, T>): T[] {
  const cached = sortedValuesByUpdatedAtDescendingCache.get(values) as T[] | undefined;
  if (cached) return cached;
  const sorted = Object.values(values).sort((a, b) => b.updatedAt - a.updatedAt);
  sortedValuesByUpdatedAtDescendingCache.set(values, sorted);
  return sorted;
}

export function useAllSessions(): Session[] {
  return getStorage()(
    useShallow((state) => {
      if (!state.isDataReady) return [];
      return sortValuesByUpdatedAtDescending(state.sessions);
    })
  );
}

export function useAllSessionListRenderables(): SessionListRenderableSession[] {
  return getStorage()(
    useShallow((state) => {
      if (!state.isDataReady) return [];
      return sortValuesByUpdatedAtDescending(state.sessionListRenderables);
    })
  );
}

export function useLocalSettingMutable<K extends keyof LocalSettings>(
  name: K
): [LocalSettings[K], (value: LocalSettings[K]) => void] {
  const applyLocalSettings = useApplyLocalSettings();
  const setValue = React.useCallback(
    (value: LocalSettings[K]) => {
      applyLocalSettings({ [name]: value } as Partial<LocalSettings>);
    },
    [applyLocalSettings, name]
  );
  const value = useLocalSetting(name);
  return [value, setValue];
}

export function useProjectForSession(sessionId: string | null) {
  return getStorage()(
    useShallow((state) => (sessionId ? state.getProjectForSession(sessionId) : null))
  );
}

/**
 * The session's own recorded path, falling back to the path of the project it is filed under.
 *
 * The fallback is resolved only when it can be reached, and through the pure resolver rather than
 * the store's `getProjectForSession`. Both halves of that matter:
 *
 *  - the store's `getProjectForSession` reads *by writing* — it calls `projectManager.addSession`,
 *    which re-sets `sessionToProject` and rescans the project's session list on every call — and
 *    this selector is what zustand runs as its snapshot-equality check, so it re-executes for every
 *    mounted consumer on every publish. A transcript mounts one consumer per row wrapper
 *    (`useTranscriptSessionCommon`) and a streaming session publishes continuously, so one write
 *    per evaluation multiplies by rows x publishes;
 *  - in the branch that used to pay for it the fallback is redundant anyway. `addSession` files a
 *    path-bearing session under `metadata.path`, so the project path it would return is the trimmed
 *    session path that already outranks it. Only a session with no usable path of its own can take
 *    the fallback, and that is exactly the case the pure resolver forwards to the manager's
 *    surviving mapping.
 */
export function useSessionWorkspacePath(sessionId: string | null): string | null {
  return getStorage()((state) => {
    if (!sessionId) return null;
    const sessionPath = resolveSessionWorkspacePath({
      sessionPath: state.sessions[sessionId]?.metadata?.path ?? null,
    });
    if (sessionPath !== null) return sessionPath;
    return resolveSessionWorkspacePath({
      projectPath: resolveProjectForSession(state.sessions, sessionId)?.key?.path ?? null,
    });
  });
}

export function useSessionRpcAvailabilityState(sessionId: string | null): Readonly<{
  sessionExists: boolean;
  sessionRpcAvailable: boolean;
}> {
  return getStorage()(
    useShallow((state) => {
      const session = sessionId ? state.sessions[sessionId] ?? null : null;
      const sessionExists = Boolean(session);
      return {
        sessionExists,
        sessionRpcAvailable: sessionExists && session?.active !== false,
      };
    })
  );
}

export function useProjectSessions(projectId: string | null) {
  return getStorage()(useShallow((state) => (projectId ? state.getProjectSessions(projectId) : [])));
}

export function useSessionProjectScmStatus(sessionId: string | null) {
  return getStorage()(
    useShallow((state) => (sessionId ? state.getSessionProjectScmStatus(sessionId) : null))
  );
}

export function useSessionProjectScmSnapshot(sessionId: string | null): ScmWorkingSnapshot | null {
  return getStorage()(
    useShallow((state) => (sessionId ? state.getSessionProjectScmSnapshot(sessionId) : null))
  );
}

export function useSessionRealtimeScmTranscriptConsumer(
  sessionId: string | null,
  snapshot: ScmWorkingSnapshot | null,
): void {
  const mountedScmConsumerResetVersion = React.useSyncExternalStore(
    subscribeMountedSessionRealtimeScmConsumerScopeResets,
    getMountedSessionRealtimeScmConsumerScopeResetVersion,
    getMountedSessionRealtimeScmConsumerScopeResetVersion,
  );

  React.useEffect(() => {
    if (!sessionId) return undefined;
    const scope = snapshot
      ? buildSessionRealtimeScmScopeFromSnapshot(getStorage().getState(), sessionId, snapshot) ?? { sessionId }
      : { sessionId };
    return registerSessionRealtimeScmConsumerScope(scope);
  }, [mountedScmConsumerResetVersion, sessionId, snapshot]);
}

export function useSessionProjectScmSnapshotError(
  sessionId: string | null
): import('../runtime/orchestration/projectManager').ProjectScmSnapshotError | null {
  return getStorage()(
    useShallow((state) => (sessionId ? state.getSessionProjectScmSnapshotError(sessionId) : null))
  );
}

export function useSessionProjectScmTouchedPaths(sessionId: string | null): string[] {
  return getStorage()(
    useShallow((state) => (sessionId ? state.getSessionProjectScmTouchedPaths(sessionId) : []))
  );
}

export function useSessionProjectScmCommitSelectionPaths(sessionId: string | null): string[] {
  return getStorage()(
    useShallow((state) => (sessionId ? state.getSessionProjectScmCommitSelectionPaths(sessionId) : []))
  );
}

export function useSessionProjectScmCommitSelectionPatches(sessionId: string | null): ScmCommitSelectionPatch[] {
  return getStorage()(
    useShallow((state) => (sessionId ? state.getSessionProjectScmCommitSelectionPatches(sessionId) : []))
  );
}

export function useSessionProjectScmOperationLog(sessionId: string | null) {
  return getStorage()(
    useShallow((state) => (sessionId ? state.getSessionProjectScmOperationLog(sessionId) : []))
  );
}

export function useSessionProjectScmInFlightOperation(sessionId: string | null) {
  return getStorage()(
    useShallow((state) => (sessionId ? state.getSessionProjectScmInFlightOperation(sessionId) : null))
  );
}

export function useSessionRepositoryTreeExpandedPaths(sessionId: string | null): string[] {
  return getStorage()(
    useShallow((state) => (sessionId ? state.getSessionRepositoryTreeExpandedPaths(sessionId) : emptyArray as string[]))
  );
}

export function useLocalSetting<K extends keyof LocalSettings>(name: K): LocalSettings[K] {
  return getStorage()(useShallow((state) => state.localSettings[name]));
}

function normalizeSessionLocalSettingScopeId(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function buildSessionLastMobileSurfaceStorageKey(
  sessionId: string | null | undefined,
  serverId?: string | null,
): string | null {
  const normalizedSessionId = normalizeSessionLocalSettingScopeId(sessionId);
  if (!normalizedSessionId) return null;

  const normalizedServerId = normalizeSessionLocalSettingScopeId(serverId);
  if (!normalizedServerId) return normalizedSessionId;
  return buildSessionFolderAssignmentKey(normalizedServerId, normalizedSessionId);
}

function buildSessionLastMobileSurfaceLookupKeys(params: Readonly<{
  sessionId: string | null | undefined;
  explicitServerId?: string | null;
  resolvedServerId?: string | null;
}>): readonly string[] {
  const normalizedSessionId = normalizeSessionLocalSettingScopeId(params.sessionId);
  if (!normalizedSessionId) return emptyArray as string[];

  const keys: string[] = [];
  for (const candidateServerId of [params.explicitServerId, params.resolvedServerId]) {
    const scopedKey = buildSessionLastMobileSurfaceStorageKey(normalizedSessionId, candidateServerId);
    if (scopedKey && !keys.includes(scopedKey)) {
      keys.push(scopedKey);
    }
  }
  if (!keys.includes(normalizedSessionId)) {
    keys.push(normalizedSessionId);
  }
  return keys;
}

export function readSessionLastMobileSurfaceFromMap(
  values: LocalSettings['sessionLastMobileSurfaceBySessionId'] | null | undefined,
  params: Readonly<{
    sessionId: string | null | undefined;
    explicitServerId?: string | null;
    resolvedServerId?: string | null;
  }>,
): LocalSettings['sessionLastMobileSurfaceBySessionId'][string] | null {
  const keys = buildSessionLastMobileSurfaceLookupKeys(params);
  const current = values ?? {};
  for (const key of keys) {
    const value = current[key];
    if (typeof value === 'string') return value;
  }
  return null;
}

function resolvePreferredSessionLastMobileSurfaceStorageKey(
  state: Pick<StorageState, 'sessions' | 'sessionListViewDataByServerId'>,
  sessionId: string | null | undefined,
  explicitServerId?: string | null,
): string | null {
  const normalizedSessionId = normalizeSessionLocalSettingScopeId(sessionId);
  if (!normalizedSessionId) return null;

  const resolvedServerId = normalizeSessionLocalSettingScopeId(explicitServerId)
    ?? resolveServerIdForSessionIdFromLocalState({
      sessions: state.sessions as Record<string, { serverId?: unknown } | null>,
      sessionListViewDataByServerId: state.sessionListViewDataByServerId,
    }, normalizedSessionId);
  return buildSessionLastMobileSurfaceStorageKey(normalizedSessionId, resolvedServerId);
}

export function useSessionLastMobileSurface(
  sessionId: string | null,
  explicitServerId?: string | null,
): LocalSettings['sessionLastMobileSurfaceBySessionId'][string] | null {
  return getStorage()(useShallow((state) => {
    const normalizedSessionId = normalizeSessionLocalSettingScopeId(sessionId);
    if (!normalizedSessionId) return null;
    const resolvedServerId = normalizeSessionLocalSettingScopeId(explicitServerId)
      ?? resolveServerIdForSessionIdFromLocalState({
        sessions: state.sessions as Record<string, { serverId?: unknown } | null>,
        sessionListViewDataByServerId: state.sessionListViewDataByServerId,
      }, normalizedSessionId);
    return readSessionLastMobileSurfaceFromMap(
      state.localSettings.sessionLastMobileSurfaceBySessionId,
      {
        sessionId: normalizedSessionId,
        explicitServerId,
        resolvedServerId,
      },
    );
  }));
}

export function usePersistSessionLastMobileSurface(): (
  sessionId: string,
  surface: LocalSettings['sessionLastMobileSurfaceBySessionId'][string],
  serverId?: string | null,
) => void {
  const applyLocalSettings = useApplyLocalSettings();
  return React.useCallback((sessionId, surface, serverId) => {
    const state = getStorage().getState();
    const current = state.localSettings.sessionLastMobileSurfaceBySessionId ?? {};
    const nextKey = resolvePreferredSessionLastMobileSurfaceStorageKey(state, sessionId, serverId);
    if (!nextKey) return;
    if (current[nextKey] === surface) return;
    applyLocalSettings({
      sessionLastMobileSurfaceBySessionId: {
        ...current,
        [nextKey]: surface,
      },
    });
  }, [applyLocalSettings]);
}

// Artifact hooks
export function useArtifacts(): DecryptedArtifact[] {
  return getStorage()(
    useShallow((state) => {
      if (!state.isDataReady) return [];
      // Filter out draft artifacts from the main list
      return Object.values(state.artifacts)
        .filter((artifact) => !artifact.draft)
        .sort((a, b) => b.updatedAt - a.updatedAt);
    })
  );
}

function collectOpenApprovalSessionIdListFromArtifacts(
  artifacts: Readonly<Record<string, DecryptedArtifact>>,
): ReadonlyArray<string> {
  const visibleArtifacts: DecryptedArtifact[] = [];
  for (const artifact of Object.values(artifacts)) {
    if (artifact.draft === true) continue;
    visibleArtifacts.push(artifact);
  }
  const ids = collectOpenApprovalSessionIds(visibleArtifacts);
  return ids.size === 0
    ? EMPTY_OPEN_APPROVAL_SESSION_IDS
    : Array.from(ids).sort();
}

export function useOpenApprovalSessionIds(): ReadonlyArray<string> {
  const selectorRef = React.useRef<((state: StorageState) => ReadonlyArray<string>) | null>(null);
  if (!selectorRef.current) {
    let previousIsDataReady: boolean | null = null;
    let previousArtifacts: StorageState['artifacts'] | null = null;
    let previousIds: ReadonlyArray<string> = EMPTY_OPEN_APPROVAL_SESSION_IDS;

    selectorRef.current = (state) => {
      if (state.isDataReady === previousIsDataReady && state.artifacts === previousArtifacts) {
        return previousIds;
      }

      previousIsDataReady = state.isDataReady;
      previousArtifacts = state.artifacts;
      previousIds = state.isDataReady
        ? collectOpenApprovalSessionIdListFromArtifacts(state.artifacts)
        : EMPTY_OPEN_APPROVAL_SESSION_IDS;
      return previousIds;
    };
  }

  return getStorage()(useShallow(selectorRef.current));
}

export function useArtifact(artifactId: string): DecryptedArtifact | null {
  return getStorage()(useShallow((state) => state.artifacts[artifactId] ?? null));
}

export function useSocketStatus() {
  return getStorage()(
    useShallow((state) => ({
      status: state.socketStatus,
      lastConnectedAt: state.socketLastConnectedAt,
      lastDisconnectedAt: state.socketLastDisconnectedAt,
      lastError: state.socketLastError,
      lastErrorAt: state.socketLastErrorAt,
    }))
  );
}

export function useEndpointConnectivity() {
  return getStorage()(
    useShallow((state) => ({
      status: state.endpointStatus,
      reason: state.endpointReason,
      attempt: state.endpointAttempt,
      nextRetryAt: state.endpointNextRetryAt,
      lastConnectedAt: state.endpointLastConnectedAt,
      lastDisconnectedAt: state.endpointLastDisconnectedAt,
      lastErrorMessage: state.endpointLastErrorMessage,
    }))
  );
}

export function useSyncError() {
  return getStorage()(useShallow((state) => state.syncError));
}

export function useAccountSettingsSyncStatus() {
  return getStorage()(useShallow((state) => state.accountSettingsSyncStatus));
}

export function useLastSyncAt() {
  return getStorage()(useShallow((state) => state.lastSyncAt));
}

export function useIsDataReady(): boolean {
  return getStorage()(useShallow((state) => state.isDataReady));
}

export function useProfile() {
  return getStorage()(useShallow((state) => state.profile));
}

/** Whether the account's logins and settings are what the relay last said, not only what this device remembers. */
export function useAccountDataIsCurrent(): boolean {
  return getStorage()((state) => state.profileIsCurrent && state.accountSettingsSyncStatus.state === 'synced');
}

export function useActiveServerAccountScope() {
  return getStorage()(useShallow((state) => state.profileScope ?? null));
}

export function useFriendRequests() {
  return getStorage()(
    useShallow((state) => {
      // Filter friends to get pending requests (where status is 'pending')
      return Object.values(state.friends).filter((friend) => friend.status === 'pending');
    })
  );
}

const selectFriendRequestCount = createFriendRequestCountSelector();

export function useFriendRequestCount(): number {
  return getStorage()(selectFriendRequestCount);
}

export function useAcceptedFriends() {
  return getStorage()(
    useShallow((state) => {
      return Object.values(state.friends).filter((friend) => friend.status === 'friend');
    })
  );
}

export function useFeedItems() {
  return getStorage()(useShallow((state) => state.feedItems));
}
export function useFeedLoaded() {
  return getStorage()((state) => state.feedLoaded);
}
export function useFriendsLoaded() {
  return getStorage()((state) => state.friendsLoaded);
}

export function useUser(userId: string | undefined) {
  return getStorage()(useShallow((state) => (userId ? state.users[userId] : undefined)));
}

export function useRequestedFriends() {
  return getStorage()(
    useShallow((state) => {
      // Filter friends to get sent requests (where status is 'requested')
      return Object.values(state.friends).filter((friend) => friend.status === 'requested');
    })
  );
}
