import { randomUUID } from 'node:crypto';

import { AGENTS_CORE } from '@piggercode/agents';
import {
  type ConnectedServiceBindingsV1,
  type ConnectedServiceCredentialHealthStatusV1,
  type ConnectedServiceId,
  type ConnectedServiceMaterializationIdentityV1,
  type ConnectedServiceQuotaSnapshotV1,
  type FailureReason,
  type ProviderAccountUsageSnapshotV1,
  type TerminalAccountAssignmentV1,
  type TerminalAccountDecisionV1,
  type TerminalAccountLaunchRequestV1,
  type TerminalAccountLaunchResponseV1,
  type TerminalAccountSessionRequestV1,
  type TerminalAccountSessionResponseV1,
  type TerminalAccountSwitchReason,
  type TerminalRuntimeAccountSelectionV1,
  isConnectedServiceCredentialHealthStatusUsable,
  THIRD_PARTY_CONNECTED_SERVICE_ID,
} from '@piggercode/protocol';

import {
  buildConnectedServiceAuthGroupRuntimeStateFromMeters,
  projectProviderAccountUsageSnapshotToAuthGroupRuntimeState,
} from '@/daemon/connectedServices/accountGroups/quotas/projection';
import {
  DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
  selectConnectedServiceAuthGroupCandidate,
  type ConnectedServiceAuthGroupMemberRuntimeState,
  type ConnectedServiceAuthGroupPolicyV1,
} from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { agentConnectedServiceIds } from '@/daemon/connectedServices/agentConnectedServiceIds';
import {
  connectedServiceManagementDeniedError,
  type ConnectedServiceManagementDecision,
  type ConnectedServiceManagementDenialReason,
} from '@/daemon/connectedServices/management/connectedServiceManagement';
import { logger } from '@/ui/logger';

export const TERMINAL_QUOTA_FLOOR_PERCENT = 5;

const LIMIT_PROBE_MIN_INTERVAL_MS = 15_000;
const PREPARE_FAILURE_COOLDOWN_MS = 60_000;
const HOUR_MS = 3_600_000;
const SETTINGS_UNCONFIRMED = 'settings_unconfirmed' satisfies ConnectedServiceManagementDenialReason;

/**
 * The relay did not say which accounts there are, or whether this machine may use them. Nothing is known then, so
 * nothing is decided about a running session: it keeps its account and asks again with its next signals.
 */
class AccountsUnreadableError extends Error {}

export const TERMINAL_ACCOUNT_POLICY: ConnectedServiceAuthGroupPolicyV1 = {
  ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
  strategy: 'expiry_first',
  softSwitchRemainingPercent: TERMINAL_QUOTA_FLOOR_PERCENT,
};

export type TerminalSwitchAgentId = 'codex' | 'claude';

/**
 * The agents that never run on the machine's own CLI login (the owner's decision, 2026-12-14): every Codex and
 * Claude launch runs on one of the account's PiggerCode logins, or does not start.
 */
export function isTerminalSwitchAgentId(agentId: unknown): agentId is TerminalSwitchAgentId {
  return agentId === 'codex' || agentId === 'claude';
}

export type TerminalConnectedProfileSummary = Readonly<{
  profileId: string;
  status: ConnectedServiceCredentialHealthStatusV1;
  priority?: number;
  createdAtMs?: number;
}>;

export type StagedTerminalSwitch = Readonly<{
  requestId: string;
  sessionId: string;
  runnerPid: number;
  agentId: TerminalSwitchAgentId;
  target: TerminalRuntimeAccountSelectionV1;
  preparedEnv: Record<string, string>;
  releaseHold: (() => void) | null;
  cleanupOnFailure: (() => void) | null;
  cleanupOnExit: (() => void) | null;
  materializationIdentity: ConnectedServiceMaterializationIdentityV1 | null;
  createdAtMs: number;
}>;

export type PrepareTerminalTargetSwitchResult =
  | Readonly<{
      ok: true;
      preparedEnv: Record<string, string>;
      releaseHold: (() => void) | null;
      cleanupOnFailure: (() => void) | null;
      cleanupOnExit: (() => void) | null;
      materializationIdentity: ConnectedServiceMaterializationIdentityV1 | null;
    }>
  | Readonly<{
      ok: false;
      errorCode: string;
    }>;

/**
 * Which PiggerCode account a Codex or Claude launch uses. There is no choice of the machine's own CLI login: every
 * launch runs on one of the account's connected profiles, or does not start (the owner's decision, 2026-12-14).
 */
export type TerminalLaunchSelectionChoice =
  | Readonly<{ kind: 'use_existing_group' }>
  | Readonly<{ kind: 'profile'; serviceId: ConnectedServiceId; profileId: string; bindings: ConnectedServiceBindingsV1 }>
  | Readonly<{ kind: 'none'; reason: 'no_usable_account' | 'third_party_account_unavailable' }>
  /** This machine may not launch with subscription logins now; `decision` says why. */
  | Readonly<{
      kind: 'management_denied';
      serviceId: ConnectedServiceId;
      decision: Extract<ConnectedServiceManagementDecision, { allowed: false }>;
    }>;

const NO_USABLE_ACCOUNT_MESSAGE =
  'No PiggerCode subscription account can run this session right now: none is connected, or the account list could '
  + 'not be read. Add or reconnect one under Accounts & usage, or make an API-key account the default for this agent '
  + '(billed by use), then try again.';

/** Sending the conversation to another provider instead would be the person's choice, so nothing takes its place. */
const THIRD_PARTY_ACCOUNT_UNAVAILABLE_MESSAGE =
  'The third-party account this session is set to use cannot be used right now: it was removed, it needs its key again, '
  + 'or the account list could not be read. Check it under Accounts & usage, or choose another account for the session.';

const LAUNCH_REFUSALS = {
  no_usable_account: { message: NO_USABLE_ACCOUNT_MESSAGE, failureReason: { code: 'subscription_account_unavailable' } },
  third_party_account_unavailable: {
    message: THIRD_PARTY_ACCOUNT_UNAVAILABLE_MESSAGE,
    failureReason: { code: 'third_party_account_unavailable' },
  },
} as const satisfies Readonly<Record<string, Readonly<{ message: string; failureReason: FailureReason }>>>;

/** Why a launch cannot start, in English and as the reason the app says in its own language; null when it can. */
export function describeTerminalLaunchRefusal(
  choice: TerminalLaunchSelectionChoice,
): Readonly<{ message: string; failureReason: FailureReason }> | null {
  if (choice.kind === 'management_denied') {
    return connectedServiceManagementDeniedError(choice.serviceId, choice.decision);
  }
  return choice.kind === 'none' ? LAUNCH_REFUSALS[choice.reason] : null;
}

/** Whether bindings name a connected account (profile or pool) of one of the agent's own services. */
export function bindingsNameConnectedAccount(
  agentId: string,
  bindings: ConnectedServiceBindingsV1 | null | undefined,
): boolean {
  const supportedServiceIds = agentConnectedServiceIds(agentId);
  return Object.entries(bindings?.bindingsByServiceId ?? {})
    .some(([serviceId, binding]) => supportedServiceIds.has(serviceId) && binding?.source === 'connected');
}

/**
 * An assignment naming another provider's service cannot run this agent: it leaves the choice to automatic
 * selection, keeping its time.
 */
function normalizeAssignmentForAgent(
  agentId: TerminalSwitchAgentId,
  assignment: TerminalAccountAssignmentV1 | null | undefined,
): TerminalAccountAssignmentV1 | null {
  if (!assignment) return null;
  if (assignment.mode === 'profile' && !agentConnectedServiceIds(agentId).has(assignment.serviceId)) {
    return { v: 1, mode: 'auto', assignedAtMs: assignment.assignedAtMs };
  }
  return assignment;
}

type PendingSwitch = Readonly<{
  requestId: string;
  fromSelection: TerminalRuntimeAccountSelectionV1;
  toSelection: TerminalRuntimeAccountSelectionV1;
  reason: TerminalAccountSwitchReason;
  assignmentHandledAtMs?: number;
}>;

type SessionRecord = {
  sessionId: string;
  runnerPid: number;
  agentId: TerminalSwitchAgentId;
  childEpoch: number;
  currentSelection: TerminalRuntimeAccountSelectionV1;
  lastCommittedSelection: TerminalRuntimeAccountSelectionV1;
  recoverySelection: TerminalRuntimeAccountSelectionV1 | null;
  assignment: TerminalAccountAssignmentV1 | null;
  handledAssignedAtMs: number;
  lastLimitProbeAtMs: number;
  hitProfileKey: string | null;
  hitMetersKey: string | null;
  switchTimes: number[];
  pending: PendingSwitch | null;
  allExhausted: boolean;
  earliestResetAtMs: number | null;
  targetCooldownUntilMs: Map<string, number>;
};

export type TerminalConnectedAccountBroker = Readonly<{
  chooseLaunchSelection: (input: Readonly<{
    agentId: TerminalSwitchAgentId;
    sessionKey: string;
    assignment?: TerminalAccountAssignmentV1 | null;
    explicitBindings?: ConnectedServiceBindingsV1 | null;
  }>) => Promise<TerminalLaunchSelectionChoice>;
  /**
   * The account an automatic launch would run on now, for reading what it offers (models, commands) before one
   * starts. It reads the quotas already known and claims nothing, so asking never moves a later launch; the launch
   * itself chooses again.
   */
  previewLaunchSelection: (agentId: TerminalSwitchAgentId) => Promise<TerminalLaunchSelectionChoice>;
  /** The same choice for a launch the daemon does not start itself (`POST /terminal-account/launch`). */
  handleLaunch: (request: TerminalAccountLaunchRequestV1) => Promise<TerminalAccountLaunchResponseV1>;
  handleSession: (request: TerminalAccountSessionRequestV1) => Promise<TerminalAccountSessionResponseV1>;
  hasSession: (sessionId: string) => boolean;
  notifyProfileDeleted: (serviceId: ConnectedServiceId, profileId: string) => void;
}>;

type LaunchAccountPreview = TerminalConnectedAccountBroker['previewLaunchSelection'];

let processLaunchAccountPreview: LaunchAccountPreview | null = null;

/** The daemon installs its broker's preview; a session process has none, because it already runs on its account. */
export function setProcessLaunchAccountPreview(preview: LaunchAccountPreview | null): void {
  processLaunchAccountPreview = preview;
}

/** The preview for code that runs in whichever process serves it (capability probes). */
export function getProcessLaunchAccountPreview(): LaunchAccountPreview | null {
  return processLaunchAccountPreview;
}

function selectionKey(selection: TerminalRuntimeAccountSelectionV1): string {
  return selection.kind === 'native' ? 'native' : `profile:${selection.serviceId}:${selection.profileId}`;
}

function selectionsEqual(a: TerminalRuntimeAccountSelectionV1, b: TerminalRuntimeAccountSelectionV1): boolean {
  return selectionKey(a) === selectionKey(b);
}

/** Whether a conversation runs at a third party: only its person moves it to another account, nothing automatic does. */
function runsAtThirdParty(selection: Readonly<{ kind: 'native' | 'profile'; serviceId?: string }>): boolean {
  return selection.kind === 'profile' && selection.serviceId === THIRD_PARTY_CONNECTED_SERVICE_ID;
}

type ProfileSelection = Extract<TerminalRuntimeAccountSelectionV1, { kind: 'profile' }>;

function profileSelection(serviceId: ConnectedServiceId, profileId: string): ProfileSelection {
  return { kind: 'profile', serviceId, profileId };
}

function firstBoundProfile(
  entries: readonly (readonly [string, ConnectedServiceBindingsV1['bindingsByServiceId'][ConnectedServiceId]])[],
): ProfileSelection | null {
  for (const [serviceId, binding] of entries) {
    if (binding?.source !== 'connected' || binding.selection !== 'profile' || !binding.profileId) continue;
    return profileSelection(serviceId as ConnectedServiceId, binding.profileId);
  }
  return null;
}

export function buildConcreteConnectedServiceBindingsForSelection(
  agentId: TerminalSwitchAgentId,
  selection: TerminalRuntimeAccountSelectionV1,
): ConnectedServiceBindingsV1 {
  const primaryServiceId = AGENTS_CORE[agentId].connectedServices.subscriptionServiceId;
  if (selection.kind === 'native') {
    return {
      v: 1,
      bindingsByServiceId: {
        [primaryServiceId]: { source: 'native' },
      },
    };
  }
  return {
    v: 1,
    bindingsByServiceId: {
      [selection.serviceId]: {
        source: 'connected',
        selection: 'profile',
        profileId: selection.profileId,
      },
    },
  };
}

export function createTerminalConnectedAccountBroker(deps: Readonly<{
  /** The accounts of a service, as read in the last few seconds; `fresh` asks the relay now. Rejects when it does not answer. */
  listProfiles: (
    serviceId: ConnectedServiceId,
    options?: Readonly<{ fresh: boolean }>,
  ) => Promise<readonly TerminalConnectedProfileSummary[]>;
  /** Whether this machine may launch with the service's logins now (`ConnectedServiceManagement.decideLaunch`). */
  decideLaunch?: (serviceId: ConnectedServiceId) => Promise<ConnectedServiceManagementDecision> | ConnectedServiceManagementDecision;
  readQuotaSnapshot: (serviceId: ConnectedServiceId, profileId: string, nowMs: number) => ConnectedServiceQuotaSnapshotV1 | null;
  readAccountUsageSnapshot?: (serviceId: ConnectedServiceId, profileId: string) => ProviderAccountUsageSnapshotV1 | null;
  probeProfileQuotas: (serviceId: ConnectedServiceId, profileIds: readonly string[]) => Promise<void>;
  prepareTargetSwitch: (input: Readonly<{
    sessionId: string;
    runnerPid: number;
    agentId: TerminalSwitchAgentId;
    target: TerminalRuntimeAccountSelectionV1;
    conversationId: string | null;
    cwd: string;
  }>) => Promise<PrepareTerminalTargetSwitchResult>;
  commitTargetSwitch: (input: Readonly<{
    sessionId: string;
    runnerPid: number;
    agentId: TerminalSwitchAgentId;
    target: TerminalRuntimeAccountSelectionV1;
    staged: StagedTerminalSwitch;
  }>) => Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; errorCode: string }>>;
  /** What a turn the limit cut off is gone on with (`usageLimitContinuation`). */
  continuation: () => Readonly<{ continuationPrompt?: string }>;
  quotaFreshnessMs: number;
  now?: () => number;
  newRequestId?: () => string;
  policy?: ConnectedServiceAuthGroupPolicyV1;
}>): TerminalConnectedAccountBroker {
  const now = deps.now ?? Date.now;
  const newRequestId = deps.newRequestId ?? randomUUID;
  const policy = deps.policy ?? TERMINAL_ACCOUNT_POLICY;

  const sessions = new Map<string, SessionRecord>();
  const stagedBySessionId = new Map<string, StagedTerminalSwitch>();
  const claims = new Map<string, Readonly<{ key: string; atMs: number }>>();
  const globalCooldownStartedAtMs = new Map<string, number>();
  const deletedProfileKeys = new Set<string>();
  /** Sessions whose last request found the accounts unreadable: an outage is logged once for each. */
  const undecidedSessionIds = new Set<string>();

  const profileKey = (serviceId: ConnectedServiceId, profileId: string): string => `${serviceId}\0${profileId}`;

  const abortStagedForSession = (sessionId: string): void => {
    const existing = stagedBySessionId.get(sessionId);
    if (!existing) return;
    stagedBySessionId.delete(sessionId);
    existing.releaseHold?.();
    existing.cleanupOnFailure?.();
  };

  const claimsOnProfile = (serviceId: ConnectedServiceId, profileId: string, exceptSessionKey?: string): number => {
    const targetKey = `profile:${serviceId}:${profileId}`;
    let count = 0;
    for (const [sessionKey, claim] of claims) {
      if (now() - claim.atMs >= deps.quotaFreshnessMs) {
        claims.delete(sessionKey);
      } else if (claim.key === targetKey && sessionKey !== exceptSessionKey) {
        count += 1;
      }
    }
    return count;
  };

  const isSnapshotStale = (snapshot: ConnectedServiceQuotaSnapshotV1 | null): boolean => {
    if (!snapshot) return true;
    const at = now();
    if (snapshot.fetchedAt > at) return true;
    const built = buildConnectedServiceAuthGroupRuntimeStateFromMeters({
      capturedAtMs: snapshot.fetchedAt,
      meters: snapshot.meters,
    });
    const meters = built.quotaSnapshot?.meters ?? [];
    const resetPassed = meters.some((meter) => (
      typeof meter.resetAtMs === 'number' && meter.resetAtMs > snapshot.fetchedAt && meter.resetAtMs + 30_000 <= at
    ));
    if (resetPassed) return true;
    const freshness = snapshot.staleAfterMs > 0
      ? Math.min(snapshot.staleAfterMs, deps.quotaFreshnessMs)
      : deps.quotaFreshnessMs;
    if (at - snapshot.fetchedAt >= freshness) {
      const exhaustedUntilFutureReset = meters.some((meter) => (
        typeof meter.remainingPct === 'number'
        && meter.remainingPct <= 0
        && typeof meter.resetAtMs === 'number'
        && meter.resetAtMs + 30_000 > at
      ));
      return !exhaustedUntilFutureReset;
    }
    return false;
  };

  const higherPriorityProbeBackoff = new Map<string, Readonly<{ atMs: number; delayMs: number }>>();
  const shouldProbeHigherPriorityProfile = (serviceId: ConnectedServiceId, profileId: string): boolean => {
    const at = now();
    const key = profileKey(serviceId, profileId);
    const backoff = higherPriorityProbeBackoff.get(key);
    if (backoff && at - backoff.atMs < backoff.delayMs) return false;
    const snapshot = deps.readQuotaSnapshot(serviceId, profileId, at);
    if (!snapshot) return true;
    const built = buildConnectedServiceAuthGroupRuntimeStateFromMeters({
      capturedAtMs: snapshot.fetchedAt,
      meters: snapshot.meters,
    });
    const meters = built.quotaSnapshot?.meters ?? [];
    if (meters.length === 0) return false;
    if (meters.some((meter) => typeof meter.resetAtMs === 'number' && meter.resetAtMs > snapshot.fetchedAt && meter.resetAtMs + 30_000 <= at)) {
      return true;
    }
    return isSnapshotStale(snapshot)
      && meters.every((meter) => typeof meter.remainingPct === 'number' && meter.remainingPct > TERMINAL_QUOTA_FLOOR_PERCENT);
  };

  const toMemberState = (
    serviceId: ConnectedServiceId,
    profileId: string,
    exceptSessionKey?: string,
  ): ConnectedServiceAuthGroupMemberRuntimeState => {
    const raw = deps.readQuotaSnapshot(serviceId, profileId, now());
    let baseState: ConnectedServiceAuthGroupMemberRuntimeState | null = null;
    if (raw && !isSnapshotStale(raw) && raw.meters.length > 0) {
      baseState = buildConnectedServiceAuthGroupRuntimeStateFromMeters({
        capturedAtMs: now(),
        meters: raw.meters,
      });
    } else if (deps.readAccountUsageSnapshot) {
      const usage = deps.readAccountUsageSnapshot(serviceId, profileId);
      if (usage && usage.fetchedAtMs <= now() && now() - usage.fetchedAtMs < deps.quotaFreshnessMs) {
        const projected = projectProviderAccountUsageSnapshotToAuthGroupRuntimeState(usage);
        if (projected?.quotaSnapshot) {
          baseState = {
            ...projected,
            quotaSnapshot: {
              ...projected.quotaSnapshot,
              capturedAtMs: now(),
            },
          };
        }
      }
    }
    const baseMeters = baseState?.quotaSnapshot?.meters ?? [];
    if (!baseState?.quotaSnapshot || baseMeters.length === 0) return {};
    const claimed = claimsOnProfile(serviceId, profileId, exceptSessionKey);
    const adjustedMeters = baseMeters.map((meter) => {
      const rem = meter.remainingPct;
      if (typeof rem !== 'number' || !Number.isFinite(rem)) return meter;
      const adjusted = rem > 0 ? Math.max(rem - claimed * TERMINAL_QUOTA_FLOOR_PERCENT, 0.01) : 0;
      return {
        ...meter,
        remainingPct: adjusted,
        windowDurationMs: meter.windowDurationMs ?? (/week|7d/i.test(meter.meterId) ? 7 * 24 * HOUR_MS : 5 * HOUR_MS),
      };
    });
    const numericMeters = adjustedMeters.filter((m): m is typeof m & { remainingPct: number } => typeof m.remainingPct === 'number');
    if (numericMeters.length === 0) return {};
    const lowest = numericMeters.reduce((a, b) => (b.remainingPct < a.remainingPct ? b : a));
    return {
      ...baseState,
      quotaSnapshot: {
        ...baseState.quotaSnapshot,
        capturedAtMs: now(),
        effectiveMeterId: lowest.meterId,
        effectiveRemainingPercent: lowest.remainingPct,
        meters: adjustedMeters,
        exhausted: lowest.remainingPct <= 0,
      },
    };
  };

  const isCoolingDown = (
    serviceId: ConnectedServiceId,
    profileId: string,
    sessionRecord?: SessionRecord | null,
  ): boolean => {
    const key = profileKey(serviceId, profileId);
    const globalAt = globalCooldownStartedAtMs.get(key);
    if (globalAt !== undefined && now() - globalAt < policy.cooldownMs) return true;
    const sessionUntil = sessionRecord?.targetCooldownUntilMs.get(`profile:${serviceId}:${profileId}`);
    return sessionUntil !== undefined && now() < sessionUntil;
  };

  type RankedProfiles = Readonly<{
    serviceId: ConnectedServiceId;
    allProfiles: readonly TerminalConnectedProfileSummary[];
    usableProfiles: readonly TerminalConnectedProfileSummary[];
    selected: Readonly<{ profileId: string; remainingPercent: number | null }> | null;
    earliestResetProfileId: string | null;
    earliestResetAtMs: number | null;
  }>;

  /** Where an unreadable list decides nothing: for a running session, and for why a start is refused. */
  const listProfiles: typeof deps.listProfiles = async (serviceId, options) => {
    try {
      return await deps.listProfiles(serviceId, options);
    } catch (error) {
      throw new AccountsUnreadableError(error instanceof Error ? error.message : String(error));
    }
  };

  /** For a start: it has no account to keep, and what one service cannot list may still be found at another. */
  const listProfilesForStart: typeof deps.listProfiles = async (serviceId, options) => {
    try {
      return await deps.listProfiles(serviceId, options);
    } catch (error) {
      logger.warn(
        `[terminal accounts] The ${serviceId} accounts could not be read; the start goes on without them`,
        error instanceof Error ? error.message : String(error),
      );
      return [];
    }
  };

  const mayLaunch = async (serviceId: ConnectedServiceId): Promise<boolean> => {
    const decision = await deps.decideLaunch?.(serviceId);
    if (decision && !decision.allowed && decision.reason === SETTINGS_UNCONFIRMED) {
      throw new AccountsUnreadableError(SETTINGS_UNCONFIRMED);
    }
    return decision?.allowed ?? true;
  };

  const rankProfiles = async (input: Readonly<{
    serviceId: ConnectedServiceId;
    activeProfileId: string | null;
    exceptSessionKey?: string;
    probeStale: boolean;
    sessionRecord?: SessionRecord | null;
    /** A start, which has just been allowed: deciding again could answer differently. */
    forStart?: Readonly<{ freshList: boolean }>;
  }>): Promise<RankedProfiles> => {
    if (!input.forStart && !(await mayLaunch(input.serviceId))) {
      return {
        serviceId: input.serviceId,
        allProfiles: [],
        usableProfiles: [],
        selected: null,
        earliestResetProfileId: null,
        earliestResetAtMs: null,
      };
    }
    const readList = input.forStart ? listProfilesForStart : listProfiles;
    const listed = await readList(input.serviceId, { fresh: input.forStart?.freshList === true });
    for (const item of listed) {
      deletedProfileKeys.delete(profileKey(input.serviceId, item.profileId));
    }
    const isUsable = (item: TerminalConnectedProfileSummary): boolean =>
      isConnectedServiceCredentialHealthStatusUsable(item.status)
      && !deletedProfileKeys.has(profileKey(input.serviceId, item.profileId));
    const usable = listed.filter(isUsable);

    if (input.probeStale && usable.length > 0) {
      const staleIds = usable
        .map((item) => item.profileId)
        .filter((profileId) => isSnapshotStale(deps.readQuotaSnapshot(input.serviceId, profileId, now())));
      if (staleIds.length > 0) {
        await deps.probeProfileQuotas(input.serviceId, staleIds).catch(() => undefined);
      }
    }

    const afterListed = await readList(input.serviceId);
    const afterById = new Map(afterListed.filter(isUsable).map((item) => [item.profileId, item]));
    const stillUsable = usable.flatMap((item) => afterById.get(item.profileId) ?? []);
    // Where the last renewal failed, the next may fail as well: such an account only comes when there is no other.
    const inOrder = stillUsable.filter((item) => item.status !== 'refresh_failed_retryable');
    const currentUsable = inOrder.length > 0 ? inOrder : stillUsable;

    const members = currentUsable.map((item, index) => {
      const priority = item.priority ?? 0;
      return {
        profileId: item.profileId,
        priority: priority === 0 ? 0 : -priority,
        createdAtMs: item.createdAtMs ?? index,
        enabled: true,
      };
    });
    const states = new Map(
      currentUsable.map((item) => [item.profileId, toMemberState(input.serviceId, item.profileId, input.exceptSessionKey)]),
    );
    const unavailableProfileIds = new Set(
      currentUsable
        .filter((item) => isCoolingDown(input.serviceId, item.profileId, input.sessionRecord))
        .map((item) => item.profileId),
    );

    const selection = selectConnectedServiceAuthGroupCandidate({
      nowMs: now(),
      quotaFreshnessMs: deps.quotaFreshnessMs,
      activeProfileId: input.activeProfileId,
      policy,
      members,
      memberStatesByProfileId: states,
      preferenceWindow: 'shortest',
      orderByPriorityFirst: true,
      unavailableProfileIds,
    });

    let earliestResetProfileId: string | null = null;
    let earliestResetAtMs: number | null = null;
    let earliestResetPriority = -Infinity;
    for (const item of currentUsable) {
      const snapshot = states.get(item.profileId)?.quotaSnapshot;
      if (!snapshot || !snapshot.exhausted) continue;
      const exhaustedMeters = (snapshot.meters ?? []).filter((m) => typeof m.remainingPct === 'number' && m.remainingPct <= 0);
      if (exhaustedMeters.length === 0 || exhaustedMeters.some((m) => m.resetAtMs === null)) continue;
      const resetAt = Math.max(...exhaustedMeters.map((m) => m.resetAtMs ?? 0));
      const prio = item.priority ?? 0;
      if (
        earliestResetAtMs === null
        || resetAt < earliestResetAtMs
        || (resetAt === earliestResetAtMs && prio > earliestResetPriority)
      ) {
        earliestResetAtMs = resetAt;
        earliestResetProfileId = item.profileId;
        earliestResetPriority = prio;
      }
    }

    return {
      serviceId: input.serviceId,
      allProfiles: afterListed,
      usableProfiles: currentUsable,
      selected: selection.selected
        ? { profileId: selection.selected.profileId, remainingPercent: selection.selected.leastLimitedScore }
        : null,
      earliestResetProfileId,
      earliestResetAtMs,
    };
  };

  const inspectProfileQuota = (
    serviceId: ConnectedServiceId,
    profileId: string,
    exceptSessionKey?: string,
  ): Readonly<{ kind: 'healthy' | 'low' | 'exhausted' | 'unknown'; remainingPercent: number | null }> => {
    const state = toMemberState(serviceId, profileId, exceptSessionKey);
    if (!state.quotaSnapshot) return { kind: 'unknown', remainingPercent: null };
    if (state.quotaSnapshot.exhausted) return { kind: 'exhausted', remainingPercent: 0 };
    const rem = state.quotaSnapshot.effectiveRemainingPercent;
    if (typeof rem !== 'number') return { kind: 'unknown', remainingPercent: null };
    if (rem < TERMINAL_QUOTA_FLOOR_PERCENT) {
      return { kind: 'low', remainingPercent: rem };
    }
    return { kind: 'healthy', remainingPercent: rem };
  };

  const pickPreferredProfile = (params: Readonly<{
    preferredProfileId: string;
    ranked: RankedProfiles;
    exceptSessionKey?: string;
    requireHealthyFloor: boolean;
    sessionRecord?: SessionRecord | null;
  }>): string | null => {
    const exists = params.ranked.usableProfiles.some((p) => p.profileId === params.preferredProfileId);
    if (!exists || isCoolingDown(params.ranked.serviceId, params.preferredProfileId, params.sessionRecord)) {
      return null;
    }
    const quota = inspectProfileQuota(params.ranked.serviceId, params.preferredProfileId, params.exceptSessionKey);
    if (quota.kind === 'healthy' || quota.kind === 'unknown') return params.preferredProfileId;
    if (quota.kind === 'low' && !params.requireHealthyFloor) {
      const betterExists = params.ranked.selected !== null
        && params.ranked.selected.profileId !== params.preferredProfileId
        && params.ranked.selected.remainingPercent !== null
        && params.ranked.selected.remainingPercent > TERMINAL_QUOTA_FLOOR_PERCENT;
      if (!betterExists) return params.preferredProfileId;
    }
    return null;
  };

  const selectLaunchAccount = async (
    input: Parameters<TerminalConnectedAccountBroker['chooseLaunchSelection']>[0],
    options: Readonly<{ preview: boolean }>,
  ): Promise<TerminalLaunchSelectionChoice> => {
    /** The person only reads that no account can be used; what the accounts were at that moment is kept here. */
    const refused = (
      choice: Extract<TerminalLaunchSelectionChoice, { kind: 'none' | 'management_denied' }>,
      serviceId: ConnectedServiceId,
      profiles: readonly TerminalConnectedProfileSummary[] | null,
    ): TerminalLaunchSelectionChoice => {
      if (!options.preview) {
        logger.warn('[terminal accounts] A start was refused: no account may run it', {
          agentId: input.agentId,
          sessionKey: input.sessionKey,
          serviceId,
          reason: choice.kind === 'none' ? choice.reason : choice.decision.reason,
          accounts: profiles?.map(({ profileId, status }) => ({ profileId, status })) ?? null,
        });
      }
      return choice;
    };
    const primaryServiceId = AGENTS_CORE[input.agentId].connectedServices.subscriptionServiceId;
    const assignment = normalizeAssignmentForAgent(input.agentId, input.assignment);
    // A start often follows right after its account was added, so it does not go by the list kept from before.
    const freshList = !options.preview;
    // Only connected choices of this agent's own services count. A service left unbound, or another provider's
    // account, leaves the choice to automatic selection.
    const supportedServiceIds = agentConnectedServiceIds(input.agentId);
    const explicitEntries = Object.entries(input.explicitBindings?.bindingsByServiceId ?? {})
      .filter(([serviceId, binding]) => supportedServiceIds.has(serviceId) && binding?.source === 'connected');
    if (!assignment && explicitEntries.some(([, b]) => b?.source === 'connected' && b.selection === 'group')) {
      return { kind: 'use_existing_group' };
    }

    // The account the start names: the one assigned to the session, or the one bound to it when nothing is assigned.
    const named = assignment
      ? (assignment.mode === 'profile' ? profileSelection(assignment.serviceId, assignment.profileId) : null)
      : firstBoundProfile(explicitEntries);
    if (named && named.serviceId !== primaryServiceId) {
      // An account paid by its key.
      const profiles = await listProfilesForStart(named.serviceId, { fresh: freshList });
      if (profiles.some((p) => p.profileId === named.profileId && isConnectedServiceCredentialHealthStatusUsable(p.status))) {
        return { ...named, bindings: buildConcreteConnectedServiceBindingsForSelection(input.agentId, named) };
      }
      if (runsAtThirdParty(named)) {
        return refused({ kind: 'none', reason: 'third_party_account_unavailable' }, named.serviceId, profiles);
      }
    }
    const preferredProfileId = named?.serviceId === primaryServiceId ? named.profileId : null;

    // Decided once for this launch: a second read of the settings could answer differently.
    const decision = deps.decideLaunch ? await deps.decideLaunch(primaryServiceId) : null;
    if (decision && !decision.allowed) {
      // Without any account, that is what is missing first, whichever machine may use one. A list that cannot be
      // read does not say so.
      const accounts = await listProfiles(primaryServiceId, { fresh: freshList }).catch(() => null);
      return refused(accounts?.length === 0
        ? { kind: 'none', reason: 'no_usable_account' }
        : { kind: 'management_denied', serviceId: primaryServiceId, decision }, primaryServiceId, accounts);
    }

    const ranked = await rankProfiles({
      serviceId: primaryServiceId,
      activeProfileId: preferredProfileId,
      exceptSessionKey: input.sessionKey,
      probeStale: !options.preview,
      forStart: { freshList },
    });

    const chosenProfileId = (preferredProfileId
      ? pickPreferredProfile({
          preferredProfileId,
          ranked,
          exceptSessionKey: input.sessionKey,
          requireHealthyFloor: false,
        })
      : null)
      ?? ranked.selected?.profileId
      ?? ranked.earliestResetProfileId
      ?? (preferredProfileId && ranked.usableProfiles.some((p) => p.profileId === preferredProfileId) ? preferredProfileId : null)
      ?? ranked.usableProfiles[0]?.profileId
      ?? null;

    if (chosenProfileId) {
      const sel: TerminalRuntimeAccountSelectionV1 = {
        kind: 'profile',
        serviceId: primaryServiceId,
        profileId: chosenProfileId,
      };
      if (!options.preview) claims.set(input.sessionKey, { key: selectionKey(sel), atMs: now() });
      return {
        kind: 'profile',
        serviceId: primaryServiceId,
        profileId: chosenProfileId,
        bindings: buildConcreteConnectedServiceBindingsForSelection(input.agentId, sel),
      };
    }

    // No connected account can run it (none added, or all need reconnecting): the launch fails rather than
    // running on the machine's own CLI login.
    return refused({ kind: 'none', reason: 'no_usable_account' }, primaryServiceId, ranked.allProfiles);
  };

  const chooseLaunchSelection: TerminalConnectedAccountBroker['chooseLaunchSelection'] = (input) =>
    selectLaunchAccount(input, { preview: false });
  const previewLaunchSelection: TerminalConnectedAccountBroker['previewLaunchSelection'] = (agentId) =>
    selectLaunchAccount({ agentId, sessionKey: 'preview' }, { preview: true });

  const getOrCreateSession = (
    sessionId: string,
    runnerPid: number,
    agentId: TerminalSwitchAgentId,
    currentSelection: TerminalRuntimeAccountSelectionV1,
  ): SessionRecord => {
    let record = sessions.get(sessionId);
    if (!record) {
      record = {
        sessionId,
        runnerPid,
        agentId,
        childEpoch: 0,
        currentSelection,
        lastCommittedSelection: currentSelection,
        recoverySelection: null,
        assignment: null,
        handledAssignedAtMs: 0,
        lastLimitProbeAtMs: 0,
        hitProfileKey: null,
        hitMetersKey: null,
        switchTimes: [],
        pending: null,
        allExhausted: false,
        earliestResetAtMs: null,
        targetCooldownUntilMs: new Map(),
      };
      sessions.set(sessionId, record);
    }
    return record;
  };

  const metersSignature = (serviceId: ConnectedServiceId, profileId: string): string => {
    const raw = deps.readQuotaSnapshot(serviceId, profileId, now());
    if (raw && raw.meters.length > 0) {
      return JSON.stringify([raw.fetchedAt, raw.meters.map((m) => [m.meterId, m.remainingPct ?? null, m.used ?? null])]);
    }
    const usage = deps.readAccountUsageSnapshot?.(serviceId, profileId) ?? null;
    if (usage) {
      const projected = projectProviderAccountUsageSnapshotToAuthGroupRuntimeState(usage);
      return JSON.stringify([
        usage.fetchedAtMs,
        (projected?.quotaSnapshot?.meters ?? []).map((m) => [m.meterId, m.remainingPct ?? null]),
      ]);
    }
    return 'none';
  };

  const isSelectionCurrentlyUsable = async (
    selection: TerminalRuntimeAccountSelectionV1,
    record: SessionRecord,
  ): Promise<boolean> => {
    // The machine's own CLI login is never a target: not for a switch, nor to roll a failed one back.
    if (selection.kind === 'native') return false;
    if (!(await mayLaunch(selection.serviceId))) return false;
    if (deletedProfileKeys.has(profileKey(selection.serviceId, selection.profileId))) return false;
    if (isCoolingDown(selection.serviceId, selection.profileId, record)) return false;
    const profiles = await listProfiles(selection.serviceId);
    return profiles.some((p) => p.profileId === selection.profileId && isConnectedServiceCredentialHealthStatusUsable(p.status));
  };

  const handleSignals = async (
    request: Extract<TerminalAccountSessionRequestV1, { kind: 'signals' }>,
  ): Promise<TerminalAccountDecisionV1> => {
    const record = getOrCreateSession(request.sessionId, request.runnerPid, request.agentId, request.currentSelection);
    if (typeof request.handledAssignedAtMs === 'number') {
      record.handledAssignedAtMs = Math.max(record.handledAssignedAtMs, request.handledAssignedAtMs);
    }
    const requestAssignment = normalizeAssignmentForAgent(record.agentId, request.assignment);
    if (requestAssignment) {
      if (!record.assignment || requestAssignment.assignedAtMs >= record.assignment.assignedAtMs) {
        record.assignment = requestAssignment;
      }
    }
    if (request.childEpoch < record.childEpoch) {
      return { action: 'none', handledAssignedAtMs: record.handledAssignedAtMs };
    }
    record.childEpoch = request.childEpoch;
    record.runnerPid = request.runnerPid;
    record.currentSelection = request.currentSelection;
    if (claims.get(request.sessionId)?.key === selectionKey(request.currentSelection)) {
      claims.delete(request.sessionId);
    }

    const primaryServiceId = AGENTS_CORE[record.agentId].connectedServices.subscriptionServiceId;
    const assignment = record.assignment;
    const isFreshManual = assignment !== null && assignment.assignedAtMs > record.handledAssignedAtMs;

    const makeSwitchDecision = (
      toSelection: TerminalRuntimeAccountSelectionV1,
      reason: TerminalAccountSwitchReason,
      assignmentHandledAtMs?: number,
    ): TerminalAccountDecisionV1 => {
      record.allExhausted = false;
      record.earliestResetAtMs = null;
      const pending: PendingSwitch =
        record.pending
        && selectionsEqual(record.pending.toSelection, toSelection)
        && record.pending.reason === reason
          ? {
              ...record.pending,
              fromSelection: record.currentSelection,
              ...(assignmentHandledAtMs !== undefined ? { assignmentHandledAtMs } : {}),
            }
          : {
              requestId: newRequestId(),
              fromSelection: record.currentSelection,
              toSelection,
              reason,
              ...(assignmentHandledAtMs !== undefined ? { assignmentHandledAtMs } : {}),
            };
      record.pending = pending;
      return {
        action: 'switch',
        request: {
          requestId: pending.requestId,
          toSelection: pending.toSelection,
          reason,
        },
        ...(reason === 'exhausted' || reason === 'low' ? deps.continuation() : {}),
        handledAssignedAtMs: record.handledAssignedAtMs,
      };
    };

    const stopForRemovedAccount = (): TerminalAccountDecisionV1 => {
      record.pending = null;
      if (isFreshManual) {
        record.handledAssignedAtMs = Math.max(record.handledAssignedAtMs, assignment.assignedAtMs);
      }
      return { action: 'stop_removed', handledAssignedAtMs: record.handledAssignedAtMs };
    };

    // 1. Check if current connected profile was deleted or revoked (`reason: 'removed'`).
    if (record.currentSelection.kind === 'profile') {
      const curService = record.currentSelection.serviceId;
      const curProfile = record.currentSelection.profileId;
      const listed = await listProfiles(curService);
      const found = listed.find((p) => p.profileId === curProfile);
      const isGone = deletedProfileKeys.has(profileKey(curService, curProfile))
        || !isConnectedServiceCredentialHealthStatusUsable(found?.status);
      if (isGone && runsAtThirdParty(record.currentSelection)) {
        const chosen = isFreshManual && assignment.mode === 'profile'
          ? profileSelection(assignment.serviceId, assignment.profileId)
          : null;
        if (chosen && await isSelectionCurrentlyUsable(chosen, record)) {
          return makeSwitchDecision(chosen, 'removed', assignment?.assignedAtMs);
        }
        return stopForRemovedAccount();
      }
      if (isGone) {
        const ranked = await rankProfiles({
          serviceId: primaryServiceId,
          activeProfileId: null,
          exceptSessionKey: record.sessionId,
          probeStale: false,
          sessionRecord: record,
        });
        const preferredAssigned = assignment?.mode === 'profile'
          && assignment.serviceId === primaryServiceId
          && assignment.profileId !== curProfile
          ? pickPreferredProfile({
              preferredProfileId: assignment.profileId,
              ranked,
              exceptSessionKey: record.sessionId,
              requireHealthyFloor: false,
              sessionRecord: record,
            })
          : null;
        const nextProfileId = preferredAssigned
          ?? ranked.selected?.profileId
          ?? ranked.earliestResetProfileId
          ?? ranked.usableProfiles[0]?.profileId
          ?? null;
        if (nextProfileId) {
          return makeSwitchDecision(
            { kind: 'profile', serviceId: primaryServiceId, profileId: nextProfileId },
            'removed',
            isFreshManual && assignment ? assignment.assignedAtMs : undefined,
          );
        }
        // No usable connected profile remains: the session stops rather than running on the machine's own CLI login.
        return stopForRemovedAccount();
      }
    }

    // 2. R4b: debounced quota probe on screen limitHit for connected subscription profile.
    const activeSelKey = selectionKey(record.currentSelection);
    if (
      request.limitHit
      && record.currentSelection.kind === 'profile'
      && record.currentSelection.serviceId === primaryServiceId
    ) {
      if (record.hitProfileKey !== activeSelKey) {
        record.hitProfileKey = activeSelKey;
        record.hitMetersKey = metersSignature(primaryServiceId, record.currentSelection.profileId);
      }
      if (now() - record.lastLimitProbeAtMs >= LIMIT_PROBE_MIN_INTERVAL_MS) {
        record.lastLimitProbeAtMs = now();
        await deps.probeProfileQuotas(primaryServiceId, [record.currentSelection.profileId]).catch(() => undefined);
      }
    } else {
      record.hitProfileKey = null;
      record.hitMetersKey = null;
    }

    const baseQuota =
      record.currentSelection.kind === 'profile' && record.currentSelection.serviceId === primaryServiceId
        ? inspectProfileQuota(primaryServiceId, record.currentSelection.profileId, record.sessionId)
        : { kind: 'healthy' as const, remainingPercent: null };
    const hitStands = Boolean(
      request.limitHit
      && record.currentSelection.kind === 'profile'
      && record.currentSelection.serviceId === primaryServiceId
      && record.hitProfileKey === activeSelKey
      && (
        baseQuota.kind === 'exhausted'
        || baseQuota.kind === 'unknown'
        || metersSignature(primaryServiceId, record.currentSelection.profileId) === record.hitMetersKey
      ),
    );
    const currentQuota = hitStands
      ? { kind: 'exhausted' as const, remainingPercent: 0 }
      : baseQuota;
    const currentHealthy = currentQuota.kind === 'healthy' || currentQuota.kind === 'unknown';

    // 3. Fresh manual assignment handling (`assignedAtMs > handledAssignedAtMs`).
    if (isFreshManual && assignment) {
      if (assignment.mode === 'profile') {
        const targetSel: TerminalRuntimeAccountSelectionV1 = {
          kind: 'profile',
          serviceId: assignment.serviceId,
          profileId: assignment.profileId,
        };
        if (selectionsEqual(record.currentSelection, targetSel)) {
          record.handledAssignedAtMs = Math.max(record.handledAssignedAtMs, assignment.assignedAtMs);
        } else if (assignment.serviceId !== primaryServiceId) {
          if (await isSelectionCurrentlyUsable(targetSel, record)) {
            return makeSwitchDecision(targetSel, 'manual', assignment.assignedAtMs);
          }
          record.handledAssignedAtMs = Math.max(record.handledAssignedAtMs, assignment.assignedAtMs);
        } else {
          const ranked = await rankProfiles({
            serviceId: primaryServiceId,
            activeProfileId: record.currentSelection.kind === 'profile' ? record.currentSelection.profileId : null,
            exceptSessionKey: record.sessionId,
            probeStale: true,
            sessionRecord: record,
          });
          const picked = pickPreferredProfile({
            preferredProfileId: assignment.profileId,
            ranked,
            exceptSessionKey: record.sessionId,
            requireHealthyFloor: currentHealthy,
            sessionRecord: record,
          });
          if (picked) {
            return makeSwitchDecision(
              { kind: 'profile', serviceId: primaryServiceId, profileId: picked },
              'manual',
              assignment.assignedAtMs,
            );
          }
          record.handledAssignedAtMs = Math.max(record.handledAssignedAtMs, assignment.assignedAtMs);
        }
      } else if (assignment.mode === 'auto') {
        if (record.currentSelection.kind === 'native') {
          const ranked = await rankProfiles({
            serviceId: primaryServiceId,
            activeProfileId: null,
            exceptSessionKey: record.sessionId,
            probeStale: true,
            sessionRecord: record,
          });
          const best = ranked.selected?.profileId ?? ranked.earliestResetProfileId ?? null;
          if (best) {
            return makeSwitchDecision(
              { kind: 'profile', serviceId: primaryServiceId, profileId: best },
              'manual',
              assignment.assignedAtMs,
            );
          }
        } else if (record.currentSelection.serviceId === primaryServiceId) {
          const autoCurProfileId = record.currentSelection.profileId;
          const ranked = await rankProfiles({
            serviceId: primaryServiceId,
            activeProfileId: autoCurProfileId,
            exceptSessionKey: record.sessionId,
            probeStale: true,
            sessionRecord: record,
          });
          const curPrio = ranked.allProfiles.find((p) => p.profileId === autoCurProfileId)?.priority ?? 0;
          const selId = ranked.selected?.profileId ?? null;
          const selPrio = selId
            ? (ranked.usableProfiles.find((p) => p.profileId === selId)?.priority ?? 0)
            : curPrio;
          if (
            selId !== null
            && selPrio > curPrio
            && ranked.selected!.remainingPercent !== null
            && ranked.selected!.remainingPercent > TERMINAL_QUOTA_FLOOR_PERCENT
          ) {
            return makeSwitchDecision(
              { kind: 'profile', serviceId: primaryServiceId, profileId: selId },
              'manual',
              assignment.assignedAtMs,
            );
          }
        }
        record.handledAssignedAtMs = Math.max(record.handledAssignedAtMs, assignment.assignedAtMs);
      }
    }

    // 4. Health & automatic quota/priority failover for connected subscription profiles.
    if (record.currentSelection.kind !== 'profile' || record.currentSelection.serviceId !== primaryServiceId) {
      record.pending = null;
      return { action: 'none', handledAssignedAtMs: record.handledAssignedAtMs };
    }

    const exhausted = currentQuota.kind === 'exhausted';
    const withinHourlyCap = record.switchTimes.filter((at) => now() - at < HOUR_MS).length < policy.maxSwitchesPerSessionHour;

    if (
      currentHealthy
      && !record.allExhausted
      && (!assignment || assignment.mode === 'auto')
      && withinHourlyCap
    ) {
      const listed = await listProfiles(primaryServiceId);
      const curProfileId = record.currentSelection.profileId;
      const curPrio = listed.find((p) => p.profileId === curProfileId)?.priority ?? 0;
      const higherUsableIds = listed
        .filter((p) => (
          p.profileId !== curProfileId
          // A session that runs well stays off a login whose last renewal failed.
          && p.status === 'connected'
          && !deletedProfileKeys.has(profileKey(primaryServiceId, p.profileId))
          && !isCoolingDown(primaryServiceId, p.profileId, record)
          && (p.priority ?? 0) > curPrio
        ))
        .map((p) => p.profileId);
      if (higherUsableIds.length > 0) {
        const probeIds = higherUsableIds.filter((id) => shouldProbeHigherPriorityProfile(primaryServiceId, id));
        if (probeIds.length > 0) {
          const beforeFetchedAt = new Map(
            probeIds.map((id) => [id, deps.readQuotaSnapshot(primaryServiceId, id, now())?.fetchedAt ?? null]),
          );
          await deps.probeProfileQuotas(primaryServiceId, probeIds).catch(() => undefined);
          const finishedAt = now();
          for (const id of probeIds) {
            const key = profileKey(primaryServiceId, id);
            const afterFetched = deps.readQuotaSnapshot(primaryServiceId, id, finishedAt)?.fetchedAt ?? null;
            if (afterFetched !== null && afterFetched !== beforeFetchedAt.get(id)) {
              higherPriorityProbeBackoff.delete(key);
            } else {
              const prev = higherPriorityProbeBackoff.get(key);
              higherPriorityProbeBackoff.set(key, {
                atMs: finishedAt,
                delayMs: Math.min((prev?.delayMs ?? 15_000) * 2, 600_000),
              });
            }
          }
        }
        const prioRanked = await rankProfiles({
          serviceId: primaryServiceId,
          activeProfileId: curProfileId,
          exceptSessionKey: record.sessionId,
          probeStale: false,
          sessionRecord: record,
        });
        const selId = prioRanked.selected?.profileId ?? null;
        const selPrio = selId
          ? (prioRanked.usableProfiles.find((p) => p.profileId === selId)?.priority ?? 0)
          : curPrio;
        if (
          selId !== null
          && selPrio > curPrio
          && prioRanked.selected!.remainingPercent !== null
          && prioRanked.selected!.remainingPercent > TERMINAL_QUOTA_FLOOR_PERCENT
        ) {
          return makeSwitchDecision(
            { kind: 'profile', serviceId: primaryServiceId, profileId: selId },
            'priority',
          );
        }
      }
    }

    if (currentQuota.kind === 'unknown') {
      return record.allExhausted
        ? { action: 'all_exhausted', earliestResetAtMs: record.earliestResetAtMs, handledAssignedAtMs: record.handledAssignedAtMs }
        : { action: 'none', handledAssignedAtMs: record.handledAssignedAtMs };
    }
    if (currentQuota.kind === 'healthy') {
      record.pending = null;
      if (!record.allExhausted) {
        return { action: 'none', handledAssignedAtMs: record.handledAssignedAtMs };
      }
      record.allExhausted = false;
      record.earliestResetAtMs = null;
      return {
        action: 'recovered',
        ...deps.continuation(),
        handledAssignedAtMs: record.handledAssignedAtMs,
      };
    }

    if (!withinHourlyCap) {
      record.pending = null;
      return { action: 'none', handledAssignedAtMs: record.handledAssignedAtMs };
    }

    const activeCurProfileId = record.currentSelection.profileId;
    const ranked = await rankProfiles({
      serviceId: primaryServiceId,
      activeProfileId: activeCurProfileId,
      exceptSessionKey: record.sessionId,
      probeStale: true,
      sessionRecord: record,
    });
    const currentPriority = ranked.allProfiles.find((p) => p.profileId === activeCurProfileId)?.priority ?? 0;
    const selectedPriority = ranked.selected
      ? (ranked.usableProfiles.find((p) => p.profileId === ranked.selected!.profileId)?.priority ?? 0)
      : currentPriority;
    const recoveredAssigned =
      assignment?.mode === 'profile'
      && assignment.serviceId === primaryServiceId
      && assignment.profileId !== record.currentSelection.profileId
        ? pickPreferredProfile({
            preferredProfileId: assignment.profileId,
            ranked,
            exceptSessionKey: record.sessionId,
            requireHealthyFloor: true,
            sessionRecord: record,
          })
        : null;
    const adequateSelected =
      ranked.selected !== null
      && ranked.selected.profileId !== record.currentSelection.profileId
      && (exhausted || (
        selectedPriority >= currentPriority
        && ranked.selected.remainingPercent !== null
        && ranked.selected.remainingPercent > TERMINAL_QUOTA_FLOOR_PERCENT
      ))
        ? ranked.selected.profileId
        : null;
    const targetProfileId = recoveredAssigned ?? adequateSelected;
    if (targetProfileId) {
      return makeSwitchDecision(
        { kind: 'profile', serviceId: primaryServiceId, profileId: targetProfileId },
        exhausted ? 'exhausted' : 'low',
      );
    }

    record.pending = null;
    if (exhausted) {
      record.allExhausted = true;
      record.earliestResetAtMs = ranked.earliestResetAtMs ?? record.earliestResetAtMs;
      return {
        action: 'all_exhausted',
        earliestResetAtMs: record.earliestResetAtMs,
        handledAssignedAtMs: record.handledAssignedAtMs,
      };
    }
    return { action: 'none', handledAssignedAtMs: record.handledAssignedAtMs };
  };

  const handlePrepareSwitch = async (
    request: Extract<TerminalAccountSessionRequestV1, { kind: 'prepare_switch' }>,
  ): Promise<TerminalAccountSessionResponseV1> => {
    abortStagedForSession(request.sessionId);
    const record = sessions.get(request.sessionId);
    if (!record) return { ok: false, errorCode: 'session_not_tracked' };

    let target: TerminalRuntimeAccountSelectionV1 | null = null;
    let pendingForFailure: PendingSwitch | null = null;

    if (request.isRollback === true) {
      const requested = request.toSelection ?? record.recoverySelection;
      if (!requested || !record.recoverySelection || !selectionsEqual(requested, record.recoverySelection)) {
        return { ok: false, errorCode: 'invalid_rollback_target', handledAssignedAtMs: record.handledAssignedAtMs };
      }
      target = requested;
    } else {
      const pending = record.pending;
      if (!pending || pending.requestId !== request.requestId) {
        return { ok: false, errorCode: 'stale_switch_request', handledAssignedAtMs: record.handledAssignedAtMs };
      }
      if (!(await isSelectionCurrentlyUsable(pending.toSelection, record))) {
        if (pending.assignmentHandledAtMs !== undefined) {
          record.handledAssignedAtMs = Math.max(record.handledAssignedAtMs, pending.assignmentHandledAtMs);
        }
        record.pending = null;
        return { ok: false, errorCode: 'target_no_longer_usable', handledAssignedAtMs: record.handledAssignedAtMs };
      }
      target = pending.toSelection;
      pendingForFailure = pending;
    }

    const prepared = await deps.prepareTargetSwitch({
      sessionId: request.sessionId,
      runnerPid: request.runnerPid,
      agentId: request.agentId,
      target,
      conversationId: request.transcriptExists ? request.conversationId : null,
      cwd: request.cwd,
    });

    if (!prepared.ok) {
      // The relay went away after the check above.
      if (prepared.errorCode === SETTINGS_UNCONFIRMED) throw new AccountsUnreadableError(prepared.errorCode);
      record.targetCooldownUntilMs.set(selectionKey(target), now() + PREPARE_FAILURE_COOLDOWN_MS);
      if (pendingForFailure?.assignmentHandledAtMs !== undefined) {
        record.handledAssignedAtMs = Math.max(record.handledAssignedAtMs, pendingForFailure.assignmentHandledAtMs);
      }
      if (pendingForFailure) record.pending = null;
      return {
        ok: false,
        errorCode: prepared.errorCode,
        handledAssignedAtMs: record.handledAssignedAtMs,
      };
    }

    if (target.kind === 'profile') {
      claims.set(request.sessionId, { key: selectionKey(target), atMs: now() });
    }
    const staged: StagedTerminalSwitch = {
      requestId: request.requestId,
      sessionId: request.sessionId,
      runnerPid: request.runnerPid,
      agentId: request.agentId,
      target,
      preparedEnv: prepared.preparedEnv,
      releaseHold: prepared.releaseHold,
      cleanupOnFailure: prepared.cleanupOnFailure,
      cleanupOnExit: prepared.cleanupOnExit,
      materializationIdentity: prepared.materializationIdentity,
      createdAtMs: now(),
    };
    stagedBySessionId.set(request.sessionId, staged);
    return {
      ok: true,
      preparedEnv: staged.preparedEnv,
      targetSelection: target,
      handledAssignedAtMs: record.handledAssignedAtMs,
    };
  };

  const handleCommitSwitch = async (
    request: Extract<TerminalAccountSessionRequestV1, { kind: 'commit_switch' }>,
  ): Promise<TerminalAccountSessionResponseV1> => {
    const staged = stagedBySessionId.get(request.sessionId);
    const record = sessions.get(request.sessionId);
    if (!staged || staged.requestId !== request.requestId || !record) {
      return { ok: false, errorCode: 'no_staged_switch', handledAssignedAtMs: record?.handledAssignedAtMs };
    }
    stagedBySessionId.delete(request.sessionId);
    const committed = await deps.commitTargetSwitch({
      sessionId: request.sessionId,
      runnerPid: request.runnerPid,
      agentId: staged.agentId,
      target: staged.target,
      staged,
    });
    if (!committed.ok) {
      staged.releaseHold?.();
      staged.cleanupOnFailure?.();
      return { ok: false, errorCode: committed.errorCode, handledAssignedAtMs: record.handledAssignedAtMs };
    }
    record.lastCommittedSelection = staged.target;
    return {
      ok: true,
      targetSelection: staged.target,
      handledAssignedAtMs: record.handledAssignedAtMs,
    };
  };

  const handleResult = async (
    request: Extract<TerminalAccountSessionRequestV1, { kind: 'result' }>,
  ): Promise<TerminalAccountSessionResponseV1> => {
    abortStagedForSession(request.sessionId);
    const record = sessions.get(request.sessionId);
    if (!record) return { ok: true };
    const pending = record.pending?.requestId === request.requestId ? record.pending : null;

    if (request.outcome === 'switched') {
      if (pending) {
        if (pending.reason !== 'manual') {
          record.switchTimes = [...record.switchTimes.filter((at) => now() - at < HOUR_MS), now()];
        }
        record.currentSelection = pending.toSelection;
        if (pending.assignmentHandledAtMs !== undefined) {
          record.handledAssignedAtMs = Math.max(record.handledAssignedAtMs, pending.assignmentHandledAtMs);
        }
        record.pending = null;
      }
      record.recoverySelection = null;
      return { ok: true, handledAssignedAtMs: record.handledAssignedAtMs };
    }

    claims.delete(request.sessionId);
    if (pending?.assignmentHandledAtMs !== undefined && request.outcome !== 'abandoned') {
      record.handledAssignedAtMs = Math.max(record.handledAssignedAtMs, pending.assignmentHandledAtMs);
    }

    if (request.outcome === 'target_failed' && pending) {
      if (pending.toSelection.kind === 'profile') {
        globalCooldownStartedAtMs.set(profileKey(pending.toSelection.serviceId, pending.toSelection.profileId), now());
      }
      record.targetCooldownUntilMs.set(selectionKey(pending.toSelection), now() + policy.cooldownMs);
      const sourceSelection = pending.fromSelection;
      record.pending = null;
      const sourceStillUsable = await isSelectionCurrentlyUsable(sourceSelection, record);
      if (sourceStillUsable && pending.reason !== 'removed') {
        record.recoverySelection = sourceSelection;
        return {
          ok: true,
          recoverySelection: sourceSelection,
          sourceRemoved: false,
          handledAssignedAtMs: record.handledAssignedAtMs,
        };
      }
      if (runsAtThirdParty(sourceSelection)) {
        record.recoverySelection = null;
        return { ok: true, recoverySelection: null, sourceRemoved: true, handledAssignedAtMs: record.handledAssignedAtMs };
      }
      // The source cannot run it again (removed, unusable, or the machine's own CLI login): pick another connected
      // profile, or none.
      const primaryServiceId = AGENTS_CORE[record.agentId].connectedServices.subscriptionServiceId;
      const ranked = await rankProfiles({
        serviceId: primaryServiceId,
        activeProfileId: null,
        exceptSessionKey: record.sessionId,
        probeStale: false,
        sessionRecord: record,
      });
      // Never the target that just failed, nor another account cooling down after a failed start.
      const fallbackProfileId = [
        ranked.selected?.profileId,
        ranked.earliestResetProfileId,
        ...ranked.usableProfiles.map((profile) => profile.profileId),
      ].find((profileId): profileId is string => (
        typeof profileId === 'string' && !isCoolingDown(primaryServiceId, profileId, record)
      )) ?? null;
      const recovery: TerminalRuntimeAccountSelectionV1 | null = fallbackProfileId
        ? { kind: 'profile', serviceId: primaryServiceId, profileId: fallbackProfileId }
        : null;
      record.recoverySelection = recovery;
      return {
        ok: true,
        recoverySelection: recovery,
        sourceRemoved: !sourceStillUsable || pending.reason === 'removed',
        handledAssignedAtMs: record.handledAssignedAtMs,
      };
    }

    if (pending) record.pending = null;
    record.recoverySelection = null;
    return { ok: true, handledAssignedAtMs: record.handledAssignedAtMs };
  };

  const handleLaunch: TerminalConnectedAccountBroker['handleLaunch'] = async (request) => {
    const choice = await chooseLaunchSelection({
      agentId: request.agentId,
      sessionKey: request.launchKey,
      assignment: request.assignment ?? null,
    });
    if (choice.kind === 'profile') return { ok: true, bindings: choice.bindings };
    if (choice.kind === 'management_denied') {
      return {
        ok: false,
        errorCode: choice.decision.reason,
        errorMessage: connectedServiceManagementDeniedError(choice.serviceId, choice.decision).message,
      };
    }
    // `none` (no explicit bindings reach here, so never `use_existing_group`).
    const reason = choice.kind === 'none' ? choice.reason : 'no_usable_account';
    return { ok: false, errorCode: reason, errorMessage: LAUNCH_REFUSALS[reason].message };
  };

  const answerSession: TerminalConnectedAccountBroker['handleSession'] = async (request) => {
    switch (request.kind) {
      case 'signals':
        return { ok: true, decision: await handleSignals(request) };
      case 'prepare_switch':
        return await handlePrepareSwitch(request);
      case 'commit_switch':
        return await handleCommitSwitch(request);
      case 'abort_switch':
        abortStagedForSession(request.sessionId);
        return { ok: true, handledAssignedAtMs: sessions.get(request.sessionId)?.handledAssignedAtMs };
      case 'result':
        return await handleResult(request);
      case 'ended':
        abortStagedForSession(request.sessionId);
        sessions.delete(request.sessionId);
        claims.delete(request.sessionId);
        return { ok: true };
    }
  };

  return {
    chooseLaunchSelection,
    previewLaunchSelection,
    handleLaunch,
    hasSession: (sessionId) => sessions.has(sessionId),
    notifyProfileDeleted: (serviceId, profileId) => {
      deletedProfileKeys.add(profileKey(serviceId, profileId));
    },
    handleSession: async (request) => {
      try {
        const answer = await answerSession(request);
        undecidedSessionIds.delete(request.sessionId);
        return answer;
      } catch (error) {
        if (!(error instanceof AccountsUnreadableError)) throw error;
        if (!undecidedSessionIds.has(request.sessionId)) {
          undecidedSessionIds.add(request.sessionId);
          logger.warn(
            `[terminal accounts] Session ${request.sessionId} keeps its account: the relay did not say which accounts there are`,
            error.message,
          );
        }
        return { ok: false, errorCode: 'accounts_unreadable' };
      }
    },
  };
}
