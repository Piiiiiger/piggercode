import { randomUUID } from 'node:crypto';

import {
  AGY_DEFAULT_ACCOUNT_ID,
  resolveAgyMeterWindowMs,
  resolveAgyRelevantMeterIds,
  type AgyAccountAssignmentV1,
  type AgyAccountDecisionV1,
  type AgyAccountSessionRequestV1,
  type AgyAccountSessionResponseV1,
  type AgyAccountSwitchReason,
  type AgyAccountUsageMeterV1,
  type AgyAccountUsageReportV1,
  type AgyAccountUsageV1,
  type AgyLaunchAccountRequestV1,
  type AgyLaunchAccountResponseV1,
  type AgyLoginUnavailableReason,
} from '@piggercode/protocol';

import {
  DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
  selectConnectedServiceAuthGroupCandidate,
  type ConnectedServiceAuthGroupMemberRuntimeState,
  type ConnectedServiceAuthGroupPolicyV1,
} from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { buildContinuationResumePrompt } from '@/daemon/connectedServices/continuation/continuationResumePrompt';
import type { AgyListedModel } from '@/backends/agy/models/listAgyModels';
import { logger } from '@/ui/logger';

import type { AgyAccountHome } from './agyAccountUsageOwner';
import type { AgyNamespaceSupport } from './agyAccountNamespace';
import type { AgyLoginModels, AgyModelOffer } from './agyLoginModels';
import { createAgyReadBackoff } from './agyReadBackoff';

/** D2: a login with less than this left in a window that matters is not picked while another one has more. */
export const AGY_QUOTA_FLOOR_PERCENT = 5;

/** A reset is read a little after its time, so a clock that runs behind does not read a window that has not reset yet. */
const RESET_READ_MARGIN_MS = 30_000;

const HOUR_MS = 3_600_000;

/** The policy agy logins are chosen by: `expiry_first` with the 5 % floor, everything else the pool default. */
export const AGY_ACCOUNT_POLICY: ConnectedServiceAuthGroupPolicyV1 = {
  ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
  strategy: 'expiry_first',
  softSwitchRemainingPercent: AGY_QUOTA_FLOOR_PERCENT,
};

type Login = Readonly<{
  accountId: string;
  homeDir: string | null;
  entry: string | null;
  unavailable: AgyLoginUnavailableReason | null;
}>;

type PendingSwitch = Readonly<{
  requestId: string;
  toAccountId: string;
  toAccountHomeDir: string | null;
  toAccountEntry: string | null;
  reason: AgyAccountSwitchReason;
  assignmentHandledAtMs?: number;
}>;

type SessionRecord = {
  accountId: string | null;
  accountEntry: string | null;
  childEpoch: number;
  /** The model agy shows: which of a login's limits count. */
  modelId: string | null;
  /** The model a login must offer to take the session over; null when any will do. */
  requestedModelId: string | null;
  assignment: AgyAccountAssignmentV1 | null;
  handledAssignedAtMs: number;
  /** When the runner's limit line was first seen with no later reading of the login's own quota yet. */
  limitHitSinceMs: number | null;
  /** The login's relevant numbers when the limit line was first judged: only different ones, or a read of agy, outweigh it. */
  hitMetersKey: string | null;
  switchTimes: number[];
  pending: PendingSwitch | null;
  allExhausted: boolean;
  /** What the banner said last for all exhausted, kept while a read of the logins is still to come. */
  earliestResetAtMs: number | null;
};

export type AgyAccountBroker = Readonly<{
  /** A new session asks which login to start agy on. */
  chooseLaunchAccount: (request: AgyLaunchAccountRequestV1) => Promise<AgyLaunchAccountResponseV1>;
  /** What a running session's runner tells and asks. */
  handleSession: (request: AgyAccountSessionRequestV1) => Promise<AgyAccountSessionResponseV1>;
  /** A running agy's usage report: filed under the login it runs on, unless a newer process of that runner reported. */
  recordUsage: (report: AgyAccountUsageReportV1) => Promise<void>;
  /** Login ids currently held by running sessions or in-flight launches, so a new login never reuses one still draining. */
  activeAccountIds: () => readonly string[];
  /** Why no session can start here now, known before one exists; null while a login can run one or agy itself signs in. */
  launchRefusal: () => Promise<'no_usable_login' | 'namespace_unavailable' | null>;
  /**
   * Whether a login a new session could start on offers the model (`planAgyModelRequest`). `not_offered` only when agy
   * listed the models of every one of them and none has it.
   */
  modelOffer: (requiredModelId: string) => Promise<AgyModelOffer>;
  /**
   * The models sessions on this machine can run: all that the usable logins offer, each once. `renew` asks agy on every
   * login again; else those with no list, or one at least `maxAgeMs` old, are asked. `complete` is false when a login
   * did not answer. Null when nothing is known.
   */
  listModels: (options: Readonly<{ renew: true } | { renew?: false; maxAgeMs: number }>) => Promise<Readonly<{
    models: readonly AgyListedModel[];
    observedAtMs: number;
    complete: boolean;
  }> | null>;
}>;

/**
 * The only decider of which agy login a session runs on, at launch and while it runs (plan r19, I1): ranks the
 * machine's logins with the pool's `selectConnectedServiceAuthGroupCandidate` (`expiry_first`, ordered by the
 * 5-hour window), for the model group of the session. The logins are synthetic pool members and their agy
 * readings quota snapshots. A session that asks for a model only goes to a login that offers it (`agyLoginModels.ts`):
 * on another one agy would start with its default model instead. It reads stale logins first (single-flight, with the
 * existing backoff), counts launches that have not reported yet against their login, and keeps each running session's
 * pending switch, hourly count and cooldowns. It starts nothing itself: the runner executes what it decides, when it
 * is safe.
 */
export function createAgyAccountBroker(params: Readonly<{
  readUsage: () => Promise<readonly AgyAccountUsageV1[]>;
  recordUsage: (report: AgyAccountUsageReportV1) => Promise<void>;
  /** Starts agy once on a login to read its limits; true when it reported them. */
  refreshUsage: (accountId: string) => Promise<boolean>;
  /** Which models each login offers. */
  models: AgyLoginModels;
  listHomes: () => Promise<readonly AgyAccountHome[]>;
  isLoginComplete: (homeDir: string) => Promise<boolean>;
  namespaceSupport: () => Promise<AgyNamespaceSupport>;
  /**
   * Whether a login has left this machine's list (agyAccountUsageOwner `isGone`). The default login is gone once
   * the real home joined the list: then nothing falls back to it.
   */
  isLoginGone: (accountId: string, accountEntry?: string) => Promise<boolean>;
  /** How old a reading may be and still stand for the login (the pool's quota freshness). */
  quotaFreshnessMs: number;
  now?: () => number;
  newRequestId?: () => string;
  policy?: ConnectedServiceAuthGroupPolicyV1;
}>): AgyAccountBroker {
  const now = params.now ?? Date.now;
  const newRequestId = params.newRequestId ?? randomUUID;
  const policy = params.policy ?? AGY_ACCOUNT_POLICY;
  const { models } = params;
  const sessions = new Map<string, SessionRecord>();
  /** Launches that chose a login and have not reported from it yet. */
  const claims = new Map<string, Readonly<{ accountId: string; atMs: number }>>();
  const instanceKey = (accountId: string, entry: string | null): string => `${accountId}\0${entry ?? ''}`;
  const cooldownStartedAtMs = new Map<string, number>();
  /** Logins whose agy showed its sign-in screen, and when: left out until a reading taken after that is stored. */
  const needsSignIn = new Map<string, number>();
  /** When agy last reported a login's limits to a read of ours (not a session's own report). */
  const probedAt = new Map<string, number>();
  const probeBackoff = createAgyReadBackoff(now);

  /** A launch's claim ends when its session reports from the login it claimed, not from another one. */
  const releaseClaim = (runnerKey: string, accountId: string): void => {
    if (claims.get(runnerKey)?.accountId === accountId) claims.delete(runnerKey);
  };

  const session = (runnerKey: string): SessionRecord => {
    let record = sessions.get(runnerKey);
    if (!record) {
      record = {
        accountId: null, accountEntry: null, childEpoch: 0, modelId: null, requestedModelId: null, assignment: null, handledAssignedAtMs: 0, limitHitSinceMs: null, hitMetersKey: null, switchTimes: [], pending: null, allExhausted: false, earliestResetAtMs: null,
      };
      sessions.set(runnerKey, record);
    }
    return record;
  };

  const resolveLogins = async (): Promise<readonly Login[]> => {
    const readings = await params.readUsage();
    const homes = new Map((await params.listHomes()).map((home) => [home.accountId, home]));
    const added = readings.filter((reading) => reading.accountId !== AGY_DEFAULT_ACCOUNT_ID);
    const namespace = added.length > 0 ? await params.namespaceSupport() : null;
    return await Promise.all(readings.map(async (reading): Promise<Login> => {
      if (reading.accountId === AGY_DEFAULT_ACCOUNT_ID) {
        return { accountId: reading.accountId, homeDir: null, entry: null, unavailable: null };
      }
      const home = homes.get(reading.accountId) ?? null;
      const homeDir = home?.homeDir ?? null;
      const entry = home?.entry ?? null;
      if (!homeDir) return { accountId: reading.accountId, homeDir, entry, unavailable: 'login_incomplete' };
      const exactKey = instanceKey(reading.accountId, entry);
      const untaggedKey = instanceKey(reading.accountId, null);
      const legacyEntry = entry === null;
      const markedAt = needsSignIn.get(exactKey) ?? (legacyEntry ? needsSignIn.get(untaggedKey) : undefined);
      if (markedAt !== undefined) {
        if (reading.observedAtMs === null || reading.observedAtMs <= markedAt) {
          return { accountId: reading.accountId, homeDir, entry, unavailable: 'needs_sign_in' };
        }
        // Read again since: agy reported limits for it, so it is signed in.
        needsSignIn.delete(exactKey);
        if (legacyEntry) needsSignIn.delete(untaggedKey);
      }
      if (namespace && !namespace.ok) {
        logger.infoFile('[agy-accounts] A login cannot be used: the namespace is unavailable', { accountId: reading.accountId, reason: namespace.reason });
        return { accountId: reading.accountId, homeDir, entry, unavailable: 'namespace_unavailable' };
      }
      return { accountId: reading.accountId, homeDir, entry, unavailable: (await params.isLoginComplete(homeDir)) ? null : 'login_incomplete' };
    }));
  };

  const relevantMeters = (reading: AgyAccountUsageV1, modelId: string | null): AgyAccountUsageMeterV1[] => {
    const ids = new Set(resolveAgyRelevantMeterIds(modelId));
    return reading.meters.filter((meter) => ids.has(meter.meterId));
  };

  /**
   * A reading stands for its login while it is recent and no relevant window has reset since it was taken. An
   * exhausted window cannot recover before its reset, so a login out of quota keeps its reading until then.
   */
  const isStale = (reading: AgyAccountUsageV1, modelId: string | null): boolean => {
    const observedAtMs = reading.observedAtMs;
    if (observedAtMs === null) return true;
    const at = now();
    if (observedAtMs > at) return true;
    const meters = relevantMeters(reading, modelId);
    if (meters.some((meter) => meter.resetAtMs !== null && meter.resetAtMs > observedAtMs && meter.resetAtMs + RESET_READ_MARGIN_MS <= at)) {
      return true;
    }
    const outUntilReset = meters.some((meter) => (
      meter.remainingFraction <= 0 && meter.resetAtMs !== null && meter.resetAtMs + RESET_READ_MARGIN_MS > at
    ));
    return !outUntilReset && at - observedAtMs >= params.quotaFreshnessMs;
  };

  /** Reads a login with agy, once at a time per login, and not again until its backoff ends. */
  const probe = async (accountId: string): Promise<void> => {
    if (probeBackoff.isResting(accountId)) return;
    if (await params.refreshUsage(accountId)) {
      probedAt.set(accountId, now());
      probeBackoff.worked(accountId);
      return;
    }
    probeBackoff.failed(accountId);
  };

  const readFresh = async (modelId: string | null, accountIds: readonly string[]): Promise<readonly AgyAccountUsageV1[]> => {
    const readings = await params.readUsage();
    const stale = readings.filter((reading) => accountIds.includes(reading.accountId) && isStale(reading, modelId));
    if (stale.length === 0) return readings;
    await Promise.all(stale.map((reading) => probe(reading.accountId)));
    return await params.readUsage();
  };

  /**
   * Asks agy what must be known to tell which of these logins offer the model: on those with no list yet and, while no
   * list has it, on those whose list is old too (a plan may have changed since).
   */
  const readOffers = async (logins: readonly Login[], requiredModelId: string): Promise<void> => {
    const isKnownOffered = logins.some((login) => models.offer(login, requiredModelId) === 'offered');
    await models.read(logins, isKnownOffered ? {} : { maxAgeMs: params.quotaFreshnessMs });
  };

  type ModelNeed = Readonly<{
    requiredModelId: string;
    /** The session need not move at all: then only to a login known to offer the model. */
    onlyKnown?: boolean;
    /** The session's own login when it is used up: that it offers the model is no reason to wait for it. */
    exhaustedAccountId?: string;
  }>;

  /**
   * The logins a session that asks for a model can use: those known to offer it; while there is none to go to, also
   * those agy did not answer on. Null when every login is known to lack it: then the model decides nothing, and agy
   * itself says it is not available.
   */
  const loginsForModel = (logins: readonly Login[], need: ModelNeed): readonly Login[] | null => {
    const offers = new Map(logins.map((login) => [login.accountId, models.offer(login, need.requiredModelId)]));
    const offered = logins.filter((login) => offers.get(login.accountId) === 'offered');
    if (need.onlyKnown) return offered;
    if (offered.some((login) => need.exhaustedAccountId !== login.accountId)) return offered;
    const possible = logins.filter((login) => offers.get(login.accountId) !== 'not_offered');
    return possible.length > 0 ? possible : null;
  };

  const claimsOn = (accountId: string, exceptRunnerKey?: string): number => {
    let count = 0;
    for (const [runnerKey, claim] of claims) {
      if (now() - claim.atMs >= params.quotaFreshnessMs) {
        claims.delete(runnerKey);
      } else if (claim.accountId === accountId && runnerKey !== exceptRunnerKey) {
        count += 1;
      }
    }
    return count;
  };

  /** The login's reading as a pool quota snapshot for the session's model group; null when nothing of it is known. */
  const toMemberState = (
    reading: AgyAccountUsageV1,
    modelId: string | null,
    claimed: number,
  ): ConnectedServiceAuthGroupMemberRuntimeState => {
    const meters = isStale(reading, modelId) ? [] : relevantMeters(reading, modelId);
    if (meters.length === 0) return {};
    // Each launch still on its way to this login is assumed to use up to the floor.
    const snapshots = meters.map((meter) => {
      const remainingPct = meter.remainingFraction * 100;
      return {
        meterId: meter.meterId,
        limitCategory: 'usage_limit' as const,
        remainingPct: remainingPct > 0 ? Math.max(remainingPct - claimed * AGY_QUOTA_FLOOR_PERCENT, 0.01) : 0,
        resetAtMs: meter.resetAtMs,
        providerLimitId: null,
        windowDurationMs: resolveAgyMeterWindowMs(meter.meterId),
      };
    });
    const lowest = snapshots.reduce((a, b) => (b.remainingPct < a.remainingPct ? b : a));
    return {
      quotaSnapshot: {
        // Staleness was decided above, by this owner: the pool's own freshness check must not second-guess it.
        capturedAtMs: now(),
        effectiveMeterId: lowest.meterId,
        effectiveRemainingPercent: lowest.remainingPct,
        meters: snapshots,
        exhausted: lowest.remainingPct <= 0,
      },
    };
  };

  type Ranking = Readonly<{
    selected: Readonly<{ accountId: string; remainingPercent: number | null }> | null;
    /** The logins the choice was made from, and those that cannot be used. */
    logins: readonly Login[];
    readings: readonly AgyAccountUsageV1[];
    /** The model a session asks for left only logins that offer it, or may. */
    isLimitedByModel: boolean;
  }>;

  const rank = async (input: Readonly<{
    modelId: string | null;
    /** Set when the session asks for a model. */
    need?: ModelNeed | null;
    currentAccountId: string | null;
    exceptRunnerKey?: string;
    probeStale: boolean;
    /** Counts the chosen login against this runner in the same step as the choice, so no other choice sees it unclaimed. */
    claimFor?: string;
  }>): Promise<Ranking> => {
    const logins = await resolveLogins();
    // A login that needs signing in is never read on its own: it returns through signing in or the refresh button.
    const usable = logins.filter((login) => login.unavailable === null);
    const didProbe = input.probeStale && usable.length > 1;
    const need = input.need ?? null;
    // With one login to choose from, nothing a read could show changes the choice, so nothing waits for one. The
    // models come first: the limits of a login that lacks the one asked for do not matter.
    if (didProbe && need) await readOffers(usable, need.requiredModelId);
    const readings = didProbe
      ? await readFresh(input.modelId, ((need && loginsForModel(usable, need)) ?? usable).map((login) => login.accountId))
      : await params.readUsage();
    // A login removed or replaced under the same name between `resolveLogins` and `readings` must neither be chosen nor
    // pair its old path/instance with a replacement's quota.
    const afterHomes = new Map((await params.listHomes()).map((home) => [home.accountId, home]));
    const defaultGone = logins.some((login) => login.accountId === AGY_DEFAULT_ACCOUNT_ID)
      ? await params.isLoginGone(AGY_DEFAULT_ACCOUNT_ID)
      : false;
    const listedIds = new Set(readings.map((reading) => reading.accountId));
    const stillSameLogin = (login: Login): boolean => {
      if (!listedIds.has(login.accountId)) return false;
      if (login.accountId === AGY_DEFAULT_ACCOUNT_ID) return !defaultGone;
      const after = afterHomes.get(login.accountId);
      return Boolean(after && after.homeDir === login.homeDir && (after.entry ?? null) === login.entry);
    };
    // From here to the claim there is no wait.
    const present = usable.filter(stillSameLogin);
    const forModel = need ? loginsForModel(present, need) : null;
    const currentUsable = forModel ?? present;
    const currentLogins = logins.filter((login) => login.unavailable !== null || currentUsable.includes(login));
    const priorityById = new Map(readings.map((reading) => [reading.accountId, reading.priority ?? 0]));
    const members = currentUsable.map((login, index) => {
      const priority = priorityById.get(login.accountId) ?? 0;
      return {
        profileId: login.accountId,
        priority: priority === 0 ? 0 : -priority,
        createdAtMs: index,
        enabled: true,
      };
    });
    const states = new Map(readings
      .filter((reading) => currentUsable.some((login) => login.accountId === reading.accountId))
      .map((reading) => [reading.accountId, toMemberState(reading, input.modelId, claimsOn(reading.accountId, input.exceptRunnerKey))]));
    const selection = selectConnectedServiceAuthGroupCandidate({
      nowMs: now(),
      quotaFreshnessMs: params.quotaFreshnessMs,
      activeProfileId: input.currentAccountId,
      policy,
      members,
      memberStatesByProfileId: states,
      preferenceWindow: 'shortest',
      orderByPriorityFirst: true,
      // A login that failed to start rests for the pool's cooldown (kept out here: fresh quota evidence would clear
      // a cooldown in the member state). Cooldown belongs to that login instance, not a replacement under the same name.
      unavailableProfileIds: new Set(
        currentUsable
          .filter((login) => {
            const at = cooldownStartedAtMs.get(instanceKey(login.accountId, login.entry))
              ?? cooldownStartedAtMs.get(instanceKey(login.accountId, null));
            return at !== undefined && now() - at < policy.cooldownMs;
          })
          .map((login) => login.accountId),
      ),
    });
    const selected = selection.selected;
    if (selected && input.claimFor) claims.set(input.claimFor, { accountId: selected.profileId, atMs: now() });
    return {
      selected: selected ? { accountId: selected.profileId, remainingPercent: selected.leastLimitedScore } : null,
      logins: currentLogins,
      readings,
      isLimitedByModel: forModel !== null,
    };
  };

  /** When each login could run the model again: the last reset among its exhausted windows (a login with no known reset is left out). */
  const recoveries = (
    logins: readonly Login[],
    readings: readonly AgyAccountUsageV1[],
    modelId: string | null,
  ): ReadonlyArray<Readonly<{ accountId: string; atMs: number; priority: number }>> => readings.flatMap((reading) => {
    // Only a login that can be chosen: one that joined after the logins were listed has no folder here yet.
    if (!logins.some((login) => login.accountId === reading.accountId && login.unavailable === null)) return [];
    const exhausted = relevantMeters(reading, modelId).filter((meter) => meter.remainingFraction <= 0);
    if (exhausted.length === 0 || exhausted.some((meter) => meter.resetAtMs === null)) return [];
    return [{
      accountId: reading.accountId,
      atMs: Math.max(...exhausted.map((meter) => meter.resetAtMs ?? 0)),
      priority: reading.priority ?? 0,
    }];
  });

  const earliest = (found: ReturnType<typeof recoveries>): Readonly<{ accountId: string; atMs: number; priority: number }> | null => (
    found.length === 0 ? null : found.reduce((a, b) => (b.atMs < a.atMs || (b.atMs === a.atMs && b.priority > a.priority) ? b : a))
  );

  const isLoginCoolingDown = (login: Login): boolean => {
    const at = cooldownStartedAtMs.get(instanceKey(login.accountId, login.entry))
      ?? cooldownStartedAtMs.get(instanceKey(login.accountId, null));
    return at !== undefined && now() - at < policy.cooldownMs;
  };

  const inspectLoginQuota = (
    login: Login,
    readings: readonly AgyAccountUsageV1[],
    modelId: string | null,
    exceptRunnerKey?: string,
  ): Readonly<{ kind: 'healthy' | 'low' | 'exhausted' | 'unknown'; remainingPercent: number | null }> => {
    const reading = readings.find((candidate) => candidate.accountId === login.accountId) ?? null;
    const state = reading ? toMemberState(reading, modelId, claimsOn(login.accountId, exceptRunnerKey)) : {};
    if (!state.quotaSnapshot) return { kind: 'unknown', remainingPercent: null };
    if (state.quotaSnapshot.exhausted) return { kind: 'exhausted', remainingPercent: 0 };
    const rem = state.quotaSnapshot.effectiveRemainingPercent;
    if (typeof rem !== 'number') return { kind: 'unknown', remainingPercent: null };
    if (rem < AGY_QUOTA_FLOOR_PERCENT) {
      return { kind: 'low', remainingPercent: rem };
    }
    return { kind: 'healthy', remainingPercent: rem };
  };

  const pickAssignedFromRanking = (
    assignedId: string,
    ranking: Ranking,
    modelId: string | null,
    exceptRunnerKey: string | undefined,
    requireHealthyFloor: boolean,
  ): Login | null => {
    const login = ranking.logins.find((candidate) => candidate.accountId === assignedId && candidate.unavailable === null) ?? null;
    if (!login || isLoginCoolingDown(login)) return null;
    const quota = inspectLoginQuota(login, ranking.readings, modelId, exceptRunnerKey);
    if (quota.kind === 'healthy' || quota.kind === 'unknown') return login;
    if (quota.kind === 'low' && !requireHealthyFloor) {
      const betterAlternativeExists = ranking.selected !== null
        && ranking.selected.accountId !== assignedId
        && ranking.selected.remainingPercent !== null
        && ranking.selected.remainingPercent > AGY_QUOTA_FLOOR_PERCENT;
      if (!betterAlternativeExists) return login;
    }
    return null;
  };

  /** The login to start on when none can run the model now and none says when it could again. */
  const lastResort = async (ranking: Ranking): Promise<string | null> => {
    const defaultLogin = (await params.isLoginGone(AGY_DEFAULT_ACCOUNT_ID)) ? null : AGY_DEFAULT_ACCOUNT_ID;
    if (!ranking.isLimitedByModel) return defaultLogin;
    const candidates = ranking.logins.filter((login) => login.unavailable === null).map((login) => login.accountId);
    if (defaultLogin !== null && candidates.includes(defaultLogin)) return defaultLogin;
    const priorityOf = (accountId: string): number => ranking.readings.find((reading) => reading.accountId === accountId)?.priority ?? 0;
    return candidates.reduce<string | null>((best, id) => (best === null || priorityOf(id) > priorityOf(best) ? id : best), null);
  };

  const refusalOf = (logins: readonly Login[]) => (
    logins.some((login) => login.unavailable === 'namespace_unavailable') ? 'namespace_unavailable' : 'no_usable_login'
  );

  const chooseLaunchAccount = async (request: AgyLaunchAccountRequestV1): Promise<AgyLaunchAccountResponseV1> => {
    const requiredModelId = request.requestedModelId ?? null;
    const ranking = await rank({
      modelId: request.modelId,
      need: requiredModelId ? { requiredModelId } : null,
      currentAccountId: null,
      exceptRunnerKey: request.runnerKey,
      probeStale: true,
      claimFor: request.runnerKey,
    });
    if (requiredModelId && !ranking.isLimitedByModel) {
      logger.infoFile('[agy-accounts] No login offers the model a session asks for: agy starts with its default', { requiredModelId });
    }
    const unavailable = ranking.logins
      .filter((login) => login.unavailable !== null)
      .map((login) => ({ accountId: login.accountId, reason: login.unavailable! }));
    const assignedLogin = request.assignment?.mode === 'account'
      ? pickAssignedFromRanking(request.assignment.accountId, ranking, request.modelId, request.runnerKey, false)
      : null;
    // Nothing can run the model right now: the login that recovers first (a session there waits at agy's limit
    // screen and the banner says when), else the default login, while the real home has a login of its own.
    const accountId = assignedLogin?.accountId
      ?? ranking.selected?.accountId
      ?? earliest(recoveries(ranking.logins, ranking.readings, request.modelId))?.accountId
      ?? await lastResort(ranking);
    if (accountId === null) {
      claims.delete(request.runnerKey);
      // Starting agy on the real home now would run a login the person may have removed.
      return { ok: false, errorCode: refusalOf(ranking.logins) };
    }
    claims.set(request.runnerKey, { accountId, atMs: now() });
    const chosenLogin = ranking.logins.find((login) => login.accountId === accountId);
    return {
      ok: true,
      accountId,
      accountHomeDir: chosenLogin?.homeDir ?? null,
      ...(chosenLogin?.entry ? { accountEntry: chosenLogin.entry } : {}),
      unavailable,
    };
  };

  type Assessment = Readonly<{
    /**
     * `unknown`: the login's quota for the model is not known (no reading yet, or one that could not be renewed).
     * `removed`: the login left the machine's list, so the session moves whatever its quota.
     * `manual`: the user assigned a different healthy login to this conversation.
     * `priority`: a higher-priority login has healthy quota (> 5 %) while this auto-assigned session runs on a lower-priority login.
     */
    status: 'ok' | 'low' | 'exhausted' | 'unknown' | 'removed' | 'manual' | 'priority';
    ranking: Ranking | null;
    target: Readonly<{ accountId: string; homeDir: string | null; entry: string | null }> | null;
    assignmentHandledAtMs?: number;
  }>;

  const shouldProbeHigherPriorityReading = (reading: AgyAccountUsageV1 | undefined, modelId: string | null): boolean => {
    if (!reading || reading.observedAtMs === null) return true;
    const at = now();
    const meters = relevantMeters(reading, modelId);
    if (meters.length === 0) return false;
    if (meters.some((meter) => meter.resetAtMs !== null && meter.resetAtMs > reading.observedAtMs! && meter.resetAtMs + RESET_READ_MARGIN_MS <= at)) {
      return true;
    }
    return isStale(reading, modelId) && meters.every((meter) => meter.remainingFraction * 100 > AGY_QUOTA_FLOOR_PERCENT);
  };

  /** How the session's login stands and, when it should leave it, where to. */
  const assess = async (
    record: SessionRecord,
    input: Readonly<{ runnerKey: string; limitHit: boolean; probeStale: boolean; claimFor?: string; commitHandledAssignment?: boolean }>,
  ): Promise<Assessment> => {
    const accountId = record.accountId ?? AGY_DEFAULT_ACCOUNT_ID;
    const assignment = record.assignment;
    const isFreshManual = assignment !== null && assignment.assignedAtMs > record.handledAssignedAtMs;
    const { requestedModelId } = record;
    const need: ModelNeed | null = requestedModelId ? { requiredModelId: requestedModelId } : null;
    if (await params.isLoginGone(accountId, record.accountEntry ?? undefined)) {
      // Removed, or the real home's own login after the real home joined the list: the session moves at idle to the
      // best login there is, and stays where it is while there is none. The hourly cap does not hold it there: once
      // it moved, its login is a listed one, and a target that fails to start rests for the cooldown.
      // From what is known: a session waiting to leave starts no read of agy (D8: no timed starts).
      const ranking = await rank({
        modelId: record.modelId,
        need,
        currentAccountId: null,
        probeStale: false,
        exceptRunnerKey: input.runnerKey,
        ...(input.claimFor ? { claimFor: input.claimFor } : {}),
      });
      const preferredAssigned = assignment?.mode === 'account' && assignment.accountId !== accountId
        ? pickAssignedFromRanking(assignment.accountId, ranking, record.modelId, input.runnerKey, false)
        : null;
      const login = preferredAssigned
        ?? (ranking.selected ? ranking.logins.find((candidate) => candidate.accountId === ranking.selected!.accountId) ?? null : null);
      if (login && input.claimFor) claims.set(input.claimFor, { accountId: login.accountId, atMs: now() });
      return {
        status: 'removed',
        ranking,
        target: login ? { accountId: login.accountId, homeDir: login.homeDir, entry: login.entry } : null,
        ...(isFreshManual && assignment ? { assignmentHandledAtMs: assignment.assignedAtMs } : {}),
      };
    }

    let readings = await params.readUsage();
    let reading = readings.find((candidate) => candidate.accountId === accountId) ?? null;
    // The session's own login is read with agy only to confirm a limit (the line, or a window at 0) or to find
    // out when a used-up login recovered: never because an idle session's reading got old (no timed starts, D8),
    // and never on a machine with a single login, where no read could change what happens.
    const confirmsLimit = input.limitHit || record.allExhausted
      || (reading !== null && relevantMeters(reading, record.modelId).some((meter) => meter.remainingFraction <= 0));
    if (input.probeStale && confirmsLimit && reading !== null
      && (await resolveLogins()).filter((login) => login.unavailable === null).length > 1) {
      // A limit line is confirmed by one read of agy after it, whatever the age of the stored reading.
      if (input.limitHit && (probedAt.get(accountId) ?? 0) <= (record.limitHitSinceMs ?? 0)) await probe(accountId);
      readings = await readFresh(record.modelId, [accountId]);
      reading = readings.find((candidate) => candidate.accountId === accountId) ?? null;
    }
    const meters = reading && !isStale(reading, record.modelId) ? relevantMeters(reading, record.modelId) : [];
    // The limit line counts as exhausted until the login's quota shows room again: in a read of agy made after the
    // line, or in different numbers. A session repeating the same numbers every minute proves nothing.
    const metersKey = JSON.stringify(meters.map((meter) => [meter.meterId, meter.remainingFraction, meter.resetAtMs]));
    if (input.limitHit && record.hitMetersKey === null && meters.length > 0) record.hitMetersKey = metersKey;
    const since = record.limitHitSinceMs;
    const readAfterHit = since !== null && (
      (probedAt.get(accountId) ?? 0) > since || (record.hitMetersKey !== null && metersKey !== record.hitMetersKey)
    ) && reading?.observedAtMs != null && reading.observedAtMs > since;
    const hitStands = input.limitHit && !(readAfterHit && meters.length > 0 && meters.every((meter) => meter.remainingFraction > 0));
    const exhausted = hitStands || meters.some((meter) => meter.remainingFraction <= 0);
    const low = !exhausted && meters.some((meter) => meter.remainingFraction * 100 < AGY_QUOTA_FLOOR_PERCENT);
    const currentHealthy = !exhausted && !low;

    const currentPriority = reading?.priority ?? 0;
    const withinHourlyCap = record.switchTimes.filter((at) => now() - at < HOUR_MS).length < policy.maxSwitchesPerSessionHour;

    if (isFreshManual && assignment) {
      if (assignment.mode === 'account' && assignment.accountId !== accountId) {
        const manualRanking = await rank({
          modelId: record.modelId,
          need,
          currentAccountId: accountId,
          probeStale: input.probeStale,
          exceptRunnerKey: input.runnerKey,
        });
        const manualTarget = pickAssignedFromRanking(
          assignment.accountId,
          manualRanking,
          record.modelId,
          input.runnerKey,
          currentHealthy,
        );
        if (manualTarget) {
          if (input.claimFor) claims.set(input.claimFor, { accountId: manualTarget.accountId, atMs: now() });
          return {
            status: 'manual',
            ranking: manualRanking,
            target: { accountId: manualTarget.accountId, homeDir: manualTarget.homeDir, entry: manualTarget.entry },
            assignmentHandledAtMs: assignment.assignedAtMs,
          };
        }
      } else if (assignment.mode === 'auto') {
        const autoRanking = await rank({
          modelId: record.modelId,
          need: need && { ...need, onlyKnown: true },
          currentAccountId: accountId,
          probeStale: input.probeStale,
          exceptRunnerKey: input.runnerKey,
        });
        const selectedId = autoRanking.selected?.accountId ?? null;
        const selectedPrio = selectedId
          ? (autoRanking.readings.find((r) => r.accountId === selectedId)?.priority ?? 0)
          : currentPriority;
        if (
          selectedId !== null
          && selectedPrio > currentPriority
          && autoRanking.selected!.remainingPercent !== null
          && autoRanking.selected!.remainingPercent > AGY_QUOTA_FLOOR_PERCENT
        ) {
          const autoTarget = autoRanking.logins.find((c) => c.accountId === selectedId && c.unavailable === null) ?? null;
          if (autoTarget) {
            if (input.claimFor) claims.set(input.claimFor, { accountId: autoTarget.accountId, atMs: now() });
            return {
              status: 'manual',
              ranking: autoRanking,
              target: { accountId: autoTarget.accountId, homeDir: autoTarget.homeDir, entry: autoTarget.entry },
              assignmentHandledAtMs: assignment.assignedAtMs,
            };
          }
        }
      }
      if (input.commitHandledAssignment) {
        record.handledAssignedAtMs = Math.max(record.handledAssignedAtMs, assignment.assignedAtMs);
      }
    }

    if (
      currentHealthy
      && !record.allExhausted
      && (!assignment || assignment.mode === 'auto')
      && withinHourlyCap
      && readings.some((r) => r.accountId !== accountId && (r.priority ?? 0) > currentPriority)
    ) {
      const readingsById = new Map(readings.map((r) => [r.accountId, r]));
      const preferred = (await resolveLogins()).filter((login) => (
        login.unavailable === null
        && login.accountId !== accountId
        && !isLoginCoolingDown(login)
        && (readingsById.get(login.accountId)?.priority ?? 0) > currentPriority
      ));
      if (need && input.probeStale) await models.read(preferred);
      const higherLogins = need
        ? preferred.filter((login) => models.offer(login, need.requiredModelId) === 'offered')
        : preferred;
      if (higherLogins.length > 0) {
        if (input.probeStale) {
          const toProbe = higherLogins
            .filter((login) => shouldProbeHigherPriorityReading(readingsById.get(login.accountId), record.modelId))
            .map((login) => login.accountId);
          if (toProbe.length > 0) {
            await Promise.all(toProbe.map((id) => probe(id)));
          }
        }
        const prioRanking = await rank({
          modelId: record.modelId,
          need: need && { ...need, onlyKnown: true },
          currentAccountId: accountId,
          probeStale: false,
          exceptRunnerKey: input.runnerKey,
        });
        const selectedId = prioRanking.selected?.accountId ?? null;
        const selectedPrio = selectedId
          ? (prioRanking.readings.find((r) => r.accountId === selectedId)?.priority ?? 0)
          : currentPriority;
        if (
          selectedId !== null
          && selectedPrio > currentPriority
          && prioRanking.selected!.remainingPercent !== null
          && prioRanking.selected!.remainingPercent > AGY_QUOTA_FLOOR_PERCENT
        ) {
          const prioTarget = prioRanking.logins.find((c) => c.accountId === selectedId && c.unavailable === null) ?? null;
          if (prioTarget) {
            if (input.claimFor) claims.set(input.claimFor, { accountId: prioTarget.accountId, atMs: now() });
            return {
              status: 'priority',
              ranking: prioRanking,
              target: { accountId: prioTarget.accountId, homeDir: prioTarget.homeDir, entry: prioTarget.entry },
            };
          }
        }
      }
    }

    if (!exhausted && meters.length === 0) return { status: 'unknown', ranking: null, target: null };
    if (!exhausted && !low) return { status: 'ok', ranking: null, target: null };
    if (!withinHourlyCap) {
      return { status: exhausted ? 'exhausted' : 'low', ranking: null, target: null };
    }
    const ranking = await rank({
      modelId: record.modelId,
      need: need && (exhausted ? { ...need, exhaustedAccountId: accountId } : need),
      currentAccountId: accountId,
      probeStale: input.probeStale,
      // A runner asking again or reporting a heartbeat does not count its own claim against the target it claimed.
      exceptRunnerKey: input.runnerKey,
    });
    const recoveredAssigned = assignment?.mode === 'account' && assignment.accountId !== accountId
      ? pickAssignedFromRanking(assignment.accountId, ranking, record.modelId, input.runnerKey, true)
      : null;
    const selectedPriority = ranking.selected
      ? (ranking.readings.find((r) => r.accountId === ranking.selected!.accountId)?.priority ?? 0)
      : currentPriority;
    const adequate = recoveredAssigned !== null || (ranking.selected !== null
      && (exhausted || (
        selectedPriority >= currentPriority
        && ranking.selected.remainingPercent !== null
        && ranking.selected.remainingPercent > AGY_QUOTA_FLOOR_PERCENT
      )));
    const login = recoveredAssigned
      ?? (adequate && ranking.selected ? ranking.logins.find((candidate) => candidate.accountId === ranking.selected!.accountId) ?? null : null);
    if (login && input.claimFor) claims.set(input.claimFor, { accountId: login.accountId, atMs: now() });
    return {
      status: exhausted ? 'exhausted' : 'low',
      ranking,
      target: login ? { accountId: login.accountId, homeDir: login.homeDir, entry: login.entry } : null,
      ...(isFreshManual && assignment ? { assignmentHandledAtMs: assignment.assignedAtMs } : {}),
    };
  };

  const reasonForStatus = (status: Assessment['status']): AgyAccountSwitchReason => (
    status === 'exhausted' || status === 'removed' || status === 'manual' || status === 'priority' ? status : 'low'
  );

  const withHandledAt = <T extends AgyAccountDecisionV1>(decision: T, record: SessionRecord): T => (
    record.handledAssignedAtMs > 0
      ? { ...decision, handledAssignedAtMs: record.handledAssignedAtMs }
      : decision
  );

  const handleSignals = async (request: Extract<AgyAccountSessionRequestV1, { kind: 'signals' }>): Promise<AgyAccountDecisionV1> => {
    const record = session(request.runnerKey);
    if (typeof request.handledAssignedAtMs === 'number') {
      record.handledAssignedAtMs = Math.max(record.handledAssignedAtMs, request.handledAssignedAtMs);
    }
    if (request.assignment) {
      if (!record.assignment || request.assignment.assignedAtMs >= record.assignment.assignedAtMs) {
        record.assignment = request.assignment;
      }
    }
    if (request.childEpoch < record.childEpoch) {
      return withHandledAt({ action: 'none' }, record);
    }
    record.childEpoch = request.childEpoch;
    record.accountEntry = request.accountEntry ?? (record.accountId === request.accountId ? record.accountEntry : null);
    record.accountId = request.accountId;
    record.modelId = request.modelId;
    record.requestedModelId = request.requestedModelId ?? null;
    releaseClaim(request.runnerKey, request.accountId);
    if (request.limitHit) record.limitHitSinceMs ??= now();
    else {
      record.limitHitSinceMs = null;
      record.hitMetersKey = null;
    }

    const assessment = await assess(record, {
      runnerKey: request.runnerKey,
      limitHit: request.limitHit,
      probeStale: true,
      commitHandledAssignment: true,
    });
    if (assessment.status === 'unknown') {
      // Nothing new is known: what was said stays said.
      return withHandledAt(
        record.allExhausted
          ? { action: 'all_exhausted', earliestResetAtMs: record.earliestResetAtMs }
          : { action: 'none' },
        record,
      );
    }
    if (assessment.status === 'ok') {
      record.pending = null;
      if (!record.allExhausted) return withHandledAt({ action: 'none' }, record);
      record.allExhausted = false;
      record.earliestResetAtMs = null;
      return withHandledAt({
        action: 'recovered',
        continuationPrompt: buildContinuationResumePrompt({ resumePromptMode: 'standard', recoveryKind: 'usage_limit' }),
      }, record);
    }
    if (assessment.target) {
      record.allExhausted = false;
      record.earliestResetAtMs = null;
      const reason = reasonForStatus(assessment.status);
      // The same request while its target (id, path and instance) and reason stand, so a runner that waits keeps one id to confirm.
      const pending: PendingSwitch = record.pending?.toAccountId === assessment.target.accountId
        && record.pending.toAccountHomeDir === assessment.target.homeDir
        && record.pending.toAccountEntry === assessment.target.entry
        && record.pending.reason === reason
        ? {
          ...record.pending,
          ...(assessment.assignmentHandledAtMs !== undefined ? { assignmentHandledAtMs: assessment.assignmentHandledAtMs } : {}),
        }
        : {
          requestId: newRequestId(),
          toAccountId: assessment.target.accountId,
          toAccountHomeDir: assessment.target.homeDir,
          toAccountEntry: assessment.target.entry,
          reason,
          ...(assessment.assignmentHandledAtMs !== undefined ? { assignmentHandledAtMs: assessment.assignmentHandledAtMs } : {}),
        };
      record.pending = pending;
      return withHandledAt({
        action: 'switch',
        request: {
          requestId: pending.requestId,
          toAccountId: pending.toAccountId,
          toAccountHomeDir: assessment.target.homeDir,
          ...(assessment.target.entry ? { toAccountEntry: assessment.target.entry } : {}),
          reason,
        },
        // A removed, manually-selected, or priority-restored login cut nothing off: its session moves with nothing to continue.
        ...(reason === 'removed' || reason === 'manual' || reason === 'priority'
          ? {}
          : { continuationPrompt: buildContinuationResumePrompt({ resumePromptMode: 'standard', recoveryKind: 'usage_limit' }) }),
      }, record);
    }
    if (assessment.assignmentHandledAtMs !== undefined) {
      record.handledAssignedAtMs = Math.max(record.handledAssignedAtMs, assessment.assignmentHandledAtMs);
    }
    record.pending = null;
    if (assessment.status === 'exhausted' && assessment.ranking) {
      record.allExhausted = true;
      record.earliestResetAtMs = earliest(recoveries(assessment.ranking.logins, assessment.ranking.readings, record.modelId))?.atMs
        ?? record.earliestResetAtMs;
      return withHandledAt({
        action: 'all_exhausted',
        earliestResetAtMs: record.earliestResetAtMs,
      }, record);
    }
    return withHandledAt({ action: 'none' }, record);
  };

  const handleConfirm = async (runnerKey: string, requestId: string): Promise<boolean> => {
    const record = sessions.get(runnerKey);
    const pending = record?.pending;
    if (!record || !pending || pending.requestId !== requestId) return false;
    // Decided again from what is known now (no new reads): the source may have recovered or been removed, or the target run out.
    const assessment = await assess(record, {
      runnerKey,
      limitHit: record.limitHitSinceMs !== null,
      probeStale: false,
      claimFor: runnerKey,
    });
    if (
      assessment.target?.accountId !== pending.toAccountId
      || assessment.target.homeDir !== pending.toAccountHomeDir
      || assessment.target.entry !== pending.toAccountEntry
      || reasonForStatus(assessment.status) !== pending.reason
    ) {
      record.pending = null;
      claims.delete(runnerKey);
      return false;
    }
    return true;
  };

  const handleResult = async (request: Extract<AgyAccountSessionRequestV1, { kind: 'result' }>): Promise<boolean> => {
    const record = sessions.get(request.runnerKey);
    if (!record) return false;
    const pending = record.pending;
    if (pending?.requestId === request.requestId) {
      if (request.outcome === 'switched') {
        if (pending.reason !== 'manual') {
          record.switchTimes = [...record.switchTimes.filter((at) => now() - at < HOUR_MS), now()];
        }
        record.accountId = pending.toAccountId;
        record.accountEntry = null;
      } else if (request.outcome === 'target_failed') {
        cooldownStartedAtMs.set(instanceKey(pending.toAccountId, pending.toAccountEntry), now());
      }
      if (
        pending.assignmentHandledAtMs !== undefined
        && (request.outcome === 'switched' || request.outcome === 'target_failed' || request.outcome === 'source_failed')
      ) {
        record.handledAssignedAtMs = Math.max(record.handledAssignedAtMs, pending.assignmentHandledAtMs);
      }
      record.pending = null;
    }
    if (request.outcome !== 'switched') claims.delete(request.runnerKey);
    if (request.outcome !== 'target_failed') return false;
    return await params.isLoginGone(record.accountId ?? AGY_DEFAULT_ACCOUNT_ID, record.accountEntry ?? undefined);
  };

  const usableLogins = async (): Promise<readonly Login[]> => (
    (await resolveLogins()).filter((login) => login.unavailable === null)
  );

  return {
    chooseLaunchAccount,
    launchRefusal: async () => {
      const logins = await resolveLogins();
      return logins.some((login) => login.unavailable === null) || !(await params.isLoginGone(AGY_DEFAULT_ACCOUNT_ID))
        ? null
        : refusalOf(logins);
    },
    modelOffer: async (requiredModelId) => {
      const logins = await usableLogins();
      // A single login that was never asked is the only one there is: nothing waits for its answer.
      if (logins.length > 1 || logins.some((login) => models.known(login) !== null)) await readOffers(logins, requiredModelId);
      const offers = logins.map((login) => models.offer(login, requiredModelId));
      if (offers.includes('offered')) return 'offered';
      return offers.length > 0 && offers.every((offer) => offer === 'not_offered') ? 'not_offered' : 'unknown';
    },
    listModels: async (options) => {
      const logins = await usableLogins();
      await models.read(logins, options.renew ? { force: true } : { maxAgeMs: options.maxAgeMs });
      const lists = logins.map((login) => models.known(login));
      const answered = lists.filter((list) => list !== null);
      if (answered.length === 0) return null;
      return {
        models: [...new Map(answered.flatMap((list) => list.models).map((model) => [model.id, model])).values()],
        observedAtMs: Math.max(...answered.map((list) => list.readAtMs)),
        complete: lists.every((list) => list !== null && !list.renewFailed),
      };
    },
    activeAccountIds: () => {
      const active = new Set<string>();
      for (const record of sessions.values()) {
        if (record.accountId) active.add(record.accountId);
      }
      for (const [runnerKey, claim] of claims) {
        if (now() - claim.atMs >= params.quotaFreshnessMs) claims.delete(runnerKey);
        else active.add(claim.accountId);
      }
      return [...active];
    },
    recordUsage: async (report) => {
      if (report.runnerKey && report.childEpoch) {
        // Only a runner the daemon already heard from has an epoch to compare: a report after `ended` starts nothing.
        const record = sessions.get(report.runnerKey);
        if (!record) {
          await params.recordUsage(report);
          return;
        }
        // A late reading from an agy process that was replaced: dropped, so it never lands after a newer one.
        if (report.childEpoch < record.childEpoch) return;
        record.childEpoch = report.childEpoch;
        if (report.accountId) releaseClaim(report.runnerKey, report.accountId);
      }
      await params.recordUsage(report);
    },
    handleSession: async (request) => {
      switch (request.kind) {
        case 'signals':
          return { ok: true, decision: await handleSignals(request) };
        case 'confirm':
          return { ok: true, valid: await handleConfirm(request.runnerKey, request.requestId) };
        case 'result': {
          const sourceRemoved = await handleResult(request);
          return { ok: true, ...(sourceRemoved ? { sourceRemoved: true } : {}) };
        }
        case 'login_unusable': {
          // Never bind an untagged report from an older runner to whichever replacement currently occupies `accountId`.
          const entry = request.accountEntry ?? sessions.get(request.runnerKey)?.accountEntry ?? null;
          needsSignIn.set(instanceKey(request.accountId, entry), now());
          return { ok: true };
        }
        case 'ended':
          sessions.delete(request.runnerKey);
          claims.delete(request.runnerKey);
          return { ok: true };
      }
    },
  };
}
