import {
  AGY_ACCOUNT_ASSIGN_RPC_METHOD,
  AGY_ACCOUNT_SWITCH_CONFIRM_RPC_METHOD,
  AGY_DEFAULT_ACCOUNT_ID,
  AgyAccountAssignRequestV1Schema,
  AgyAccountAssignmentV1Schema,
  AgyAccountSwitchConfirmRequestV1Schema,
  type AgyAccountAssignResponseV1,
  type AgyAccountAssignmentV1,
  type AgyAccountSessionRequestV1,
  type AgyAccountSessionResponseV1,
  type AgyAccountSwitchConfirmResponseV1,
  type AgyAccountSwitchRequestV1,
  type AgyAccountSwitchStateV1,
} from '@piggercode/protocol';

import type { Metadata } from '@/api/types';
import type {
  NativeTerminalCliControl,
  NativeTerminalCliSpec,
  NativeTerminalCliSwitcher,
} from '@/terminal/nativeTerminal/runNativeTerminalSession';
import type { OwnTerminalPane } from '@/terminal/nativeTerminal/ownTerminalPane';
import { logger } from '@/ui/logger';

import { DEFAULT_CONNECTED_SERVICE_QUOTA_FETCH_TIMEOUT_MS } from '@/daemon/connectedServices/quotas/quotaFetchTimeout';
import type { AgyStateFields } from './agyNativeTerminal';
import { hasAgyLimitMenu, readAgyInputBox, readAgyLimitNotices } from './agyScreen';

/** How often the runner looks at agy's screen, input and state: how late it notices a quota notice or a draft. */
const TICK_MS = 1_000;
/** How often the daemon hears from the runner while nothing changes: how late a switch request reaches it. */
const SIGNAL_HEARTBEAT_MS = 5_000;
/**
 * A keystroke this recent may not be on screen yet, so a draft read just now could miss it: the switch waits.
 * Longer than the gap between a keystroke and the next capture (about one tick), short enough to never be noticed.
 */
const INPUT_QUIET_MS = 5_000;
/**
 * How long a separate login may stay in `agent_state === 'authenticating'` (`TrySilentAuth` / OAuth token refresh,
 * during which agy's `AuthModel` initially renders its login picker before the conversation input box is drawn)
 * before counting as signed out (`needs_sign_in`).
 */
export const AGY_SILENT_AUTH_GRACE_MS = 10_000;

/** What agy shows the runner, per process it started (`childEpoch` counts them from 1). */
type ChildState = {
  readonly epoch: number;
  readonly accountId: string;
  readonly homeDir: string | null;
  readonly accountEntry: string | null;
  started: boolean;
  /** agy showed its sign-in screen on this login: it never starts until someone signs it in. */
  needsSignIn: boolean;
  /** Settles when `needsSignIn` becomes true. */
  readonly signIn: Promise<void>;
  readonly markSignIn: () => void;
  fields: AgyStateFields | null;
  /** Has agy's state read right away; null until it is followed. */
  readState: (() => Promise<void>) | null;
  /** The conversation whose notices so far have been seen: one that shows in it from now on is new (`updateLatch`). */
  seenConversationId: string | null;
  seenNotices: Map<string, 'history' | 'refusal'>;
  /** agy's quota notice appeared on screen since this process started, and nothing was typed since. */
  latch: Readonly<{ atMs: number; inputAt: number; modelId: string | null; conversationId: string | null }> | null;
};

export type AgyChildHooks = Readonly<{
  /** Each new state agy writes. */
  onState: (fields: AgyStateFields) => void;
  /** Once the state is followed: how to have it read right away (`onState` gets what is new in it). */
  onFollowed?: (readState: () => Promise<void>) => void;
  /** agy showed its first state past initializing. */
  onStarted: () => void;
  /** agy showed its sign-in screen on a login other than the default one. */
  onAuthenticating: () => void;
}>;

/** What to start agy on, built by the provider (the launch plan is the one owner of agy's command line). */
export type AgyChildPlan = Readonly<{
  accountId: string;
  accountHomeDir: string | null;
  accountEntry?: string | null;
  conversationId: string | null;
  /** Typed into agy as the first prompt of the reopened conversation: the continuation after a limit. */
  firstPrompt: string | null;
  childEpoch: number;
  hooks: AgyChildHooks;
}>;

type PendingRequest = Readonly<{
  request: AgyAccountSwitchRequestV1;
  continuationPrompt: string | null;
  assignedAtMs?: number;
}>;

type Verdict =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; waitingFor: NonNullable<AgyAccountSwitchStateV1['waitingFor']> }>
  | Readonly<{ ok: false; needsConfirmation: true }>;

type BannerBase = Omit<AgyAccountSwitchStateV1, 'v' | 'updatedAtMs' | 'sudoUnavailable' | 'handledAssignedAtMs'>;

export type AgySessionSwitcher = Readonly<{
  switcher: NativeTerminalCliSwitcher;
  /** What the first agy process reports into; later processes are built by `buildChild` with their own. */
  firstChildHooks: AgyChildHooks;
}>;

/**
 * The runner's side of moving a running agy session to another login (plan r19, UA3). The daemon decides: this
 * reports what agy shows (its conversation and model, a quota notice on screen, whether it is idle) and does
 * what the daemon asks, only when it is safe: agy idle with nothing running in the background (unless the user
 * confirmed that), nothing typed recently or sitting in the input box, and the conversation known. Right before
 * stopping agy it asks the daemon again whether the request still stands. A login that does not start goes
 * into cooldown and the source login starts again on the same conversation; the app's banner is
 * `agyAccountSwitchV1` in the session metadata.
 */
export function createAgySessionSwitcher(params: Readonly<{
  runnerKey: string;
  /** The model the session was started with, until agy says which it shows. */
  launchModelId: string | null;
  /** The model every agy of this session is asked for, which its login must offer (`planAgyModelRequest`). */
  requestedModelId: string | null;
  initialAccount: Readonly<{ accountId: string; homeDir: string | null; entry?: string | null }>;
  /** What the first agy was started to open, kept for starting it again on another login. */
  initialConversationId: string | null;
  initialFirstPrompt: string | null;
  initialAssignment?: AgyAccountAssignmentV1 | null;
  /**
   * Asks the daemon for a login again (the one that needs signing in is left out of its answer); null when none can
   * be had and there is nothing to fall back to.
   */
  chooseAccount: (modelId: string | null) => Promise<Readonly<{ accountId: string; homeDir: string | null; entry?: string | null }> | null>;
  /**
   * What a session falls back to when no pick starts: the real home's own login, or null once the real home joined
   * the logins (agyHomeAdoption.ts), when falling back could run a login the person removed.
   */
  fallbackAccount: Readonly<{ accountId: string; homeDir: string | null; entry?: string | null }> | null;
  /** Local check whether a source login left the list while a switch was running, even when the daemon cannot answer. */
  isAccountGone?: (account: Readonly<{ accountId: string; entry?: string | null }>) => Promise<boolean>;
  sendToDaemon: (request: AgyAccountSessionRequestV1) => Promise<AgyAccountSessionResponseV1 | Readonly<{ error: string }>>;
  /** The terminal's own pane; null when the runner is not in tmux (then nothing is ever safe to switch). */
  pane: OwnTerminalPane | null;
  buildChild: (plan: AgyChildPlan) => NativeTerminalCliSpec | Promise<NativeTerminalCliSpec>;
  now?: () => number;
  tickMs?: number;
  /** How long a started agy has to show its first state (default: the quota fetch deadline). */
  startupMs?: number;
  /** How long `authenticating` may run once observed before counting as signed out (default: `AGY_SILENT_AUTH_GRACE_MS`). */
  authenticatingGraceMs?: number;
}>): AgySessionSwitcher {
  const now = params.now ?? Date.now;
  let control: NativeTerminalCliControl | null = null;
  let stopped = false;
  let switching = false;
  let request: PendingRequest | null = null;
  const confirmed = new Set<string>();
  let lastSignals: string | null = null;
  let lastSignalsAt = 0;
  let signalFailure: string | null = null;
  let currentAssignment: AgyAccountAssignmentV1 | null = params.initialAssignment ?? null;
  let handledAssignedAtMs = params.initialAssignment?.assignedAtMs ?? 0;
  let wakeTick: () => void = () => undefined;
  const tickMs = params.tickMs ?? TICK_MS;

  const newChild = (accountId: string, homeDir: string | null, accountEntry: string | null, epoch: number): ChildState => {
    let markSignIn: () => void = () => undefined;
    const signIn = new Promise<void>((resolve) => {
      markSignIn = resolve;
    });
    return {
      epoch, accountId, homeDir, accountEntry, started: false, needsSignIn: false, signIn, markSignIn,
      fields: null, readState: null, seenConversationId: null, seenNotices: new Map(), latch: null,
    };
  };
  let child = newChild(params.initialAccount.accountId, params.initialAccount.homeDir, params.initialAccount.entry ?? null, 1);

  // The app's banner. Writes go one after another; the same banner is not written twice.
  let banner: BannerBase = { state: 'none' };
  let bannerKey: string | null = null;
  let writes: Promise<void> = Promise.resolve();
  const write = (update: (metadata: Metadata) => Metadata): void => {
    const target = control?.session;
    if (!target) return;
    writes = writes
      .then(() => target.updateMetadata(update))
      .catch((error: unknown) => {
        logger.infoFile('[agy-terminal] Could not record the agy login on the session', error instanceof Error ? error.message : String(error));
      });
  };
  const publish = (next: BannerBase): void => {
    banner = next;
    const sudoUnavailable = child.accountId !== AGY_DEFAULT_ACCOUNT_ID;
    const key = JSON.stringify({ ...next, sudoUnavailable, handledAssignedAtMs });
    if (key === bannerKey) return;
    const first = bannerKey === null;
    bannerKey = key;
    // Nothing to say on a session that never left the default login and has no handled assignment marker.
    if (first && next.state === 'none' && !sudoUnavailable && handledAssignedAtMs <= 0) return;
    const state: AgyAccountSwitchStateV1 = {
      v: 1,
      ...next,
      ...(sudoUnavailable ? { sudoUnavailable: true } : {}),
      ...(handledAssignedAtMs > 0 ? { handledAssignedAtMs } : {}),
      updatedAtMs: now(),
    };
    write((metadata) => ({ ...metadata, agyAccountSwitchV1: state }));
  };
  const publishCurrent = (): void => publish(banner);

  const hooksFor = (state: ChildState): AgyChildHooks => ({
    onState: (fields) => {
      if (child !== state) return;
      state.fields = fields;
    },
    onFollowed: (readState) => {
      state.readState = readState;
    },
    onStarted: () => {
      if (child !== state) return;
      state.started = true;
      write((metadata) => ({ ...metadata, agyAccountId: state.accountId }));
      publishCurrent();
    },
    onAuthenticating: () => {
      if (child !== state) return;
      state.needsSignIn = true;
      state.markSignIn();
      // A switch in progress sees it through `startOn`; otherwise this is the session's own first agy.
      if (!switching) void recoverFromSignIn(state);
    },
  });

  const modelId = (state: ChildState): string | null => {
    const launch = params.launchModelId?.trim() ?? '';
    return state.fields?.modelId ?? (launch && launch !== 'default' ? launch : null);
  };

  type PaneSample = Readonly<{ lastInputAt: number | null; screen: string | null }>;

  /**
   * The quota notice latch (D5): set by a notice new on screen, cleared by anything typed after it. A reopened
   * conversation shows its old notices, so what is on screen when agy first shows a conversation, started with it or gone
   * to (`/resume`), is only remembered. After that a notice is new, even from a turn too short for any state to show it
   * working; and always under agy's quota menu, which only a new refusal opens, such as that of a first turn.
   */
  const updateLatch = (state: ChildState, { lastInputAt, screen }: PaneSample): void => {
    const fields = state.fields;
    if (!fields) return;
    const hasMenu = screen !== null && hasAgyLimitMenu(screen);
    if (screen !== null) {
      const { conversationId } = fields;
      const isNew = (conversationId !== null && conversationId === state.seenConversationId) || hasMenu;
      // While agy names no conversation, as before the end of a first turn or on the way to another one, the next look
      // tells which one a notice is from: agy (1.6.3) draws it a moment before its menu.
      const notices = conversationId !== null || hasMenu ? readAgyLimitNotices(screen) : [];
      for (const notice of notices) {
        const seenAs = state.seenNotices.get(notice);
        // A look just before the menu takes a refusal for history.
        if (seenAs === 'refusal' || (seenAs === 'history' && !hasMenu)) continue;
        state.seenNotices.set(notice, isNew ? 'refusal' : 'history');
        if (isNew) {
          state.latch = { atMs: now(), inputAt: lastInputAt ?? Math.floor(now() / 1000) * 1000, modelId: fields.modelId, conversationId: fields.conversationId };
        }
      }
      if (fields.activity) state.seenConversationId = conversationId;
    }
    if (!state.latch) return;
    // A refusal can be on the screen before agy's state names its conversation, which nobody leaves under the menu.
    if (state.latch.conversationId === null || hasMenu) state.latch = { ...state.latch, conversationId: fields.conversationId };
    const latch = state.latch;
    // Input strictly after the one seen when the notice appeared (tmux keeps a client's last input to the second).
    const typedSince = lastInputAt !== null && lastInputAt > latch.inputAt;
    if (typedSince || fields.conversationId !== latch.conversationId || fields.modelId !== latch.modelId) state.latch = null;
  };

  /**
   * The last input and what is on the screen, then agy's state: agy (1.6.3) writes that it goes to another conversation
   * before it draws it, so a state read after the screen does not take the history of that one for the last one's.
   */
  const readPane = async (state: ChildState): Promise<PaneSample> => {
    const lastInputAt = control ? await control.readLastInputAt().catch(() => null) : null;
    const screen = params.pane ? await params.pane.readScreen().catch(() => null) : null;
    await state.readState?.();
    return { lastInputAt, screen };
  };

  const checkSafe = async (pending: PendingRequest, given?: PaneSample): Promise<Verdict> => {
    const sample = given ?? await readPane(child);
    // The latch is judged on what was just read, so what a caller does with it next is not stale.
    if (!given) updateLatch(child, sample);
    const fields = child.fields;
    const activity = fields?.activity;
    if (!fields || !activity || activity.kind !== 'idle') return { ok: false, waitingFor: 'idle' };
    if (!fields.conversationId && pending.request.reason !== 'removed' && pending.request.reason !== 'manual') {
      return { ok: false, waitingFor: 'conversation' };
    }
    const { lastInputAt: inputAt, screen } = sample;
    if (inputAt === null) return { ok: false, waitingFor: 'unknown_input' };
    if (inputAt > 0 && now() - inputAt < INPUT_QUIET_MS) return { ok: false, waitingFor: 'input' };
    const box = screen === null ? 'unknown' : readAgyInputBox(screen);
    if (box === 'unknown') return { ok: false, waitingFor: 'unknown_input' };
    if (box === 'draft') return { ok: false, waitingFor: 'draft' };
    if (activity.background === true && !confirmed.has(pending.request.requestId)) return { ok: false, needsConfirmation: true };
    return { ok: true };
  };

  const publishWaiting = (pending: PendingRequest, verdict: Exclude<Verdict, { ok: true }>): void => {
    const common = {
      fromAccountId: child.accountId,
      toAccountId: pending.request.toAccountId,
      reason: pending.request.reason,
    };
    publish('needsConfirmation' in verdict
      ? { state: 'needs_confirmation', ...common, requestId: pending.request.requestId }
      : { state: 'waiting', ...common, waitingFor: verdict.waitingFor });
  };

  const report = async (
    outcome: Extract<AgyAccountSessionRequestV1, { kind: 'result' }>['outcome'],
    requestId: string,
  ): Promise<boolean> => {
    const reply = await params.sendToDaemon({ kind: 'result', runnerKey: params.runnerKey, requestId, outcome }).catch(() => null);
    return Boolean(reply && 'ok' in reply && reply.ok && reply.sourceRemoved === true);
  };

  /** The first state of agy on a login has this long, as a read of a login's limits does (the quota fetch deadline). */
  const startupMs = params.startupMs ?? DEFAULT_CONNECTED_SERVICE_QUOTA_FETCH_TIMEOUT_MS;
  const authenticatingGraceMs = params.authenticatingGraceMs ?? AGY_SILENT_AUTH_GRACE_MS;

  type Started = Readonly<
    | { kind: 'ended' }
    | { kind: 'failed' }
    | { kind: 'running'; started: boolean; needsSignIn: boolean; settle: () => void }
  >;

  /**
   * Starts agy on `accountId` for the conversation; `started` is true when it showed its first state past
   * initializing. A login that sits on the sign-in screen, or has shown nothing for `startupMs`, did not start
   * (`bounded: false` for a login there is nothing to fall back from).
   */
  const startOn = async (
    cli: NativeTerminalCliControl,
    target: Readonly<{ accountId: string; homeDir: string | null; entry?: string | null }>,
    conversationId: string | null,
    firstPrompt: string | null,
    epoch: number,
    bounded: boolean,
  ): Promise<Started> => {
    const previous = child;
    const state = newChild(target.accountId, target.homeDir, target.entry ?? null, epoch);
    child = state;
    let spec: NativeTerminalCliSpec;
    try {
      spec = await params.buildChild({
        accountId: target.accountId,
        accountHomeDir: target.homeDir,
        ...(target.entry ? { accountEntry: target.entry } : {}),
        conversationId,
        firstPrompt,
        childEpoch: epoch,
        hooks: hooksFor(state),
      });
    } catch (error) {
      // The program can be gone for a moment, as during an update. Nothing was stopped: the agy that runs goes on.
      logger.infoFile('[agy-terminal] Could not plan the start of the next agy', error instanceof Error ? error.message : String(error));
      child = previous;
      return { kind: 'failed' };
    }
    const result = await cli.replace(spec);
    if (result.kind !== 'running') {
      // Nothing was stopped or started on `failed`: what ran before still does.
      if (result.kind === 'failed') child = previous;
      return { kind: result.kind };
    }
    let timer: NodeJS.Timeout | null = null;
    const deadline = bounded
      ? new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          if (state.fields?.agentState === 'authenticating') {
            // Once agy reached `authenticating`, `followAgyConversation` owns the silent-auth grace window;
            // keep one outer safety ceiling only when no follower resolves `started` or `signIn`.
            timer = setTimeout(() => resolve(false), authenticatingGraceMs + 2_000);
            timer.unref?.();
            return;
          }
          resolve(false);
        }, startupMs);
        timer.unref?.();
      })
      : new Promise<boolean>(() => undefined);
    // A login that needs signing in sits on agy's sign-in screen and never exits: that is a failed start too.
    const started = await Promise.race([result.cli.started, state.signIn.then(() => false), deadline]);
    if (timer) clearTimeout(timer);
    return { kind: 'running', started, needsSignIn: state.needsSignIn, settle: result.cli.settle };
  };

  const reportUnusable = async (accountId: string, accountEntry?: string | null): Promise<void> => {
    await params.sendToDaemon({
      kind: 'login_unusable',
      runnerKey: params.runnerKey,
      accountId,
      ...(accountEntry ? { accountEntry } : {}),
      reason: 'needs_sign_in',
    }).catch(() => undefined);
  };

  /**
   * The session's first agy (or one started after a failed one) landed on a login that needs signing in: the
   * daemon leaves that login out, and agy starts again on its next pick, or the fallback login. A pick that fails
   * to start for any other reason is followed by the fallback login too. With no fallback login, agy stays where it
   * is, on its own screen.
   */
  const recoverFromSignIn = async (bad: ChildState): Promise<void> => {
    const cli = control;
    if (!cli || switching || stopped || bad.started) return;
    switching = true;
    let settle: (() => void) | null = null;
    try {
      let failed = bad;
      let useFallback = false;
      for (;;) {
        if (failed.started) return;
        if (failed.needsSignIn) await reportUnusable(failed.accountId, failed.accountEntry);
        if (cli.isEnding() || failed.started) return;
        const picked = useFallback ? null : await params.chooseAccount(modelId(failed));
        if (cli.isEnding() || failed.started) return;
        const next = picked && picked.accountId !== failed.accountId ? picked : params.fallbackAccount;
        if (!next) return;
        const isFallback = next === params.fallbackAccount;
        const result = await startOn(cli, next, params.initialConversationId, params.initialFirstPrompt, failed.epoch + 1, !isFallback);
        if (result.kind !== 'running') return;
        settle = result.settle;
        if (result.started || isFallback) return;
        if (cli.isEnding()) return;
        failed = child;
        useFallback = !result.needsSignIn;
      }
    } catch (error) {
      logger.infoFile('[agy-terminal] Starting agy on another login failed', error instanceof Error ? error.message : String(error));
    } finally {
      settle?.();
      switching = false;
      lastSignals = null;
    }
  };

  const execute = async (pending: PendingRequest): Promise<void> => {
    const cli = control;
    if (!cli || switching || stopped) return;
    switching = true;
    const source = { accountId: child.accountId, homeDir: child.homeDir, entry: child.accountEntry };
    const sourceEpoch = child.epoch;
    const target = {
      accountId: pending.request.toAccountId,
      homeDir: pending.request.toAccountHomeDir,
      entry: pending.request.toAccountEntry ?? null,
    };
    const { requestId } = pending.request;
    const executingAssignedAtMs = pending.request.reason === 'manual'
      ? (pending.assignedAtMs ?? currentAssignment?.assignedAtMs ?? 0)
      : 0;
    let settle: (() => void) | null = null;
    try {
      // Last look: the daemon may have changed its mind while agy was busy, and so may agy's screen.
      const confirm = await params.sendToDaemon({ kind: 'confirm', runnerKey: params.runnerKey, requestId });
      if (stopped || 'error' in confirm || !confirm.ok || confirm.valid !== true) {
        request = null;
        return;
      }
      const verdict = await checkSafe(pending);
      if (!verdict.ok) {
        publishWaiting(pending, verdict);
        return;
      }
      const conversationId = child.fields?.conversationId ?? null;
      if (!conversationId && pending.request.reason !== 'removed' && pending.request.reason !== 'manual') return;
      // Only a turn the limit cut off, and nothing typed since, gets the continuation (judged by the look above).
      const cutOff = pending.request.reason !== 'manual'
        && pending.request.reason !== 'removed'
        && conversationId !== null
        && child.latch !== null;
      const first = await startOn(cli, target, conversationId, cutOff ? pending.continuationPrompt : null, sourceEpoch + 1, true);
      if (first.kind !== 'running') {
        // Stopped by the user, or the replacement could not be prepared: nothing about the target's login.
        request = null;
        if (first.kind === 'failed' && executingAssignedAtMs > 0) {
          // The agy that runs goes on. What the user chose is seen to with that; what the daemon chose is tried again.
          handledAssignedAtMs = Math.max(handledAssignedAtMs, executingAssignedAtMs);
          publish({
            state: 'failed',
            fromAccountId: source.accountId,
            toAccountId: target.accountId,
            reason: pending.request.reason,
            failure: 'target_start_failed',
          });
        }
        await report('abandoned', requestId);
        return;
      }
      settle = first.settle;
      if (!first.started && cli.isEnding()) {
        await report('abandoned', requestId);
        return;
      }
      if (first.started) {
        request = null;
        confirmed.clear();
        if (executingAssignedAtMs > 0) {
          handledAssignedAtMs = Math.max(handledAssignedAtMs, executingAssignedAtMs);
        }
        publish({ state: 'switched', fromAccountId: source.accountId, toAccountId: target.accountId, reason: pending.request.reason });
        await report('switched', requestId);
        return;
      }
      // The target did not start: its login rests for a while. When the source was removed (originally or while the
      // switch ran), never start it again: ask the daemon for another usable login instead, and fail closed if none is left.
      if (executingAssignedAtMs > 0) {
        handledAssignedAtMs = Math.max(handledAssignedAtMs, executingAssignedAtMs);
      }
      const daemonSaidRemoved = await report('target_failed', requestId);
      if (first.needsSignIn) await reportUnusable(target.accountId, target.entry);
      const removed = pending.request.reason === 'removed'
        || daemonSaidRemoved
        || ((await params.isAccountGone?.(source).catch(() => false)) === true);
      const effectiveReason = removed ? 'removed' : pending.request.reason;
      const fallback = removed ? await params.chooseAccount(modelId(child)) : source;
      if (!fallback) {
        request = null;
        confirmed.clear();
        publish({
          state: 'failed',
          fromAccountId: source.accountId,
          toAccountId: target.accountId,
          reason: effectiveReason,
          failure: 'source_start_failed',
        });
        await report('source_failed', requestId);
        return;
      }
      const back = await startOn(cli, fallback, conversationId, null, sourceEpoch + 2, true);
      if (back.kind === 'ended' || cli.isEnding()) return;
      if (back.kind === 'failed') {
        request = null;
        publish({ state: 'failed', fromAccountId: source.accountId, reason: effectiveReason, failure: 'source_start_failed' });
        await report('source_failed', requestId);
        return;
      }
      settle = back.settle;
      request = null;
      confirmed.clear();
      if (back.started) {
        if (removed) {
          publish({ state: 'switched', fromAccountId: source.accountId, toAccountId: fallback.accountId, reason: 'removed' });
        } else {
          publish({
            state: 'failed',
            fromAccountId: source.accountId,
            toAccountId: target.accountId,
            reason: effectiveReason,
            failure: 'target_start_failed',
          });
        }
      } else {
        if (removed && back.needsSignIn) await reportUnusable(fallback.accountId, fallback.entry ?? null);
        publish({ state: 'failed', fromAccountId: source.accountId, reason: effectiveReason, failure: 'source_start_failed' });
        await report('source_failed', requestId);
      }
    } catch (error) {
      logger.infoFile('[agy-terminal] Switching the agy login failed', error instanceof Error ? error.message : String(error));
    } finally {
      // The session was held for the replacement: from here the CLI that runs (or that failed) is the session's.
      settle?.();
      switching = false;
      lastSignals = null;
    }
  };

  const attempt = async (sample?: PaneSample): Promise<void> => {
    const pending = request;
    if (!pending) return;
    const verdict = await checkSafe(pending, sample);
    if (!verdict.ok) {
      publishWaiting(pending, verdict);
      return;
    }
    await execute(pending);
  };

  /**
   * Types the continuation once, into an empty input box of an idle agy, when the turn was cut off by the limit
   * and nothing was typed since. Everything is read again right before typing, and again after closing agy's quota menu:
   * the daemon's answer may have taken seconds.
   */
  const typeContinuation = async (prompt: string): Promise<void> => {
    const state = child;
    const pane = params.pane;
    if (!control || !pane) return;
    /** The screen, when the continuation may go into it now. */
    const readReadyScreen = async (): Promise<string | null> => {
      const sample = await readPane(state);
      const { lastInputAt: inputAt, screen } = sample;
      if (inputAt === null || screen === null || child !== state || stopped) return null;
      updateLatch(state, sample);
      const activity = state.fields?.activity;
      if (!state.latch || activity?.kind !== 'idle' || activity.background === true) return null;
      if (inputAt > 0 && now() - inputAt < INPUT_QUIET_MS) return null;
      return readAgyInputBox(screen) === 'empty' ? screen : null;
    };
    let screen = await readReadyScreen();
    if (screen !== null && hasAgyLimitMenu(screen)) {
      await pane.pressEscape();
      await new Promise((resolve) => setTimeout(resolve, tickMs));
      screen = await readReadyScreen();
      if (screen !== null && hasAgyLimitMenu(screen)) {
        logger.infoFile('[agy-terminal] The quota menu of agy stayed open: the continuation was not typed');
        return;
      }
    }
    if (screen === null) return;
    state.latch = null;
    const entered = await pane.typeLine(prompt);
    if (!entered.success) logger.infoFile('[agy-terminal] Could not type the continuation into agy', entered.reason);
  };

  const syncAssignmentFromMetadata = (cli: NativeTerminalCliControl): void => {
    const snapshot = cli.session.getMetadataSnapshot?.();
    if (!snapshot) return;
    const parsedAssign = AgyAccountAssignmentV1Schema.safeParse(snapshot.agyAccountAssignmentV1);
    if (parsedAssign.success && (!currentAssignment || parsedAssign.data.assignedAtMs > currentAssignment.assignedAtMs)) {
      currentAssignment = parsedAssign.data;
    }
    const persistedHandled = snapshot.agyAccountSwitchV1?.handledAssignedAtMs;
    if (typeof persistedHandled === 'number' && Number.isFinite(persistedHandled) && persistedHandled > handledAssignedAtMs) {
      handledAssignedAtMs = Math.trunc(persistedHandled);
    }
  };

  const onDecision = async (
    decision: NonNullable<Extract<AgyAccountSessionResponseV1, { ok: true }>['decision']>,
    signaledAssignedAtMs = 0,
    sample?: PaneSample,
  ): Promise<void> => {
    const handledAdvanced = typeof decision.handledAssignedAtMs === 'number' && decision.handledAssignedAtMs > handledAssignedAtMs;
    if (handledAdvanced) {
      handledAssignedAtMs = decision.handledAssignedAtMs!;
    }
    switch (decision.action) {
      case 'none':
        request = null;
        if (banner.state === 'waiting' || banner.state === 'needs_confirmation' || banner.state === 'all_exhausted') {
          publish({ state: 'none' });
        } else if (handledAdvanced) {
          publishCurrent();
        }
        return;
      case 'recovered':
        request = null;
        publish({ state: 'none' });
        if (decision.continuationPrompt) await typeContinuation(decision.continuationPrompt);
        // The account goes on by hand: this limit is done with. (Nothing looks at the screen while the daemon answers.)
        else child.latch = null;
        return;
      case 'all_exhausted':
        request = null;
        publish({ state: 'all_exhausted', fromAccountId: child.accountId, earliestResetAtMs: decision.earliestResetAtMs ?? null });
        return;
      case 'switch':
        if (!decision.request) return;
        if (request?.request.requestId !== decision.request.requestId) confirmed.clear();
        request = {
          request: decision.request,
          continuationPrompt: decision.continuationPrompt ?? null,
          ...(decision.request.reason === 'manual' && signaledAssignedAtMs > 0 ? { assignedAtMs: signaledAssignedAtMs } : {}),
        };
        await attempt(sample);
        return;
    }
  };

  const tick = async (): Promise<void> => {
    const cli = control;
    const state = child;
    if (!cli || switching || stopped || !state.started || !state.fields || !cli.current().isRunning()) return;
    syncAssignmentFromMetadata(cli);
    const sample = await readPane(state);
    if (stopped || child !== state || switching) return;
    updateLatch(state, sample);
    const signals: AgyAccountSessionRequestV1 = {
      kind: 'signals',
      runnerKey: params.runnerKey,
      accountId: state.accountId,
      ...(state.accountEntry ? { accountEntry: state.accountEntry } : {}),
      childEpoch: state.epoch,
      modelId: modelId(state),
      ...(params.requestedModelId ? { requestedModelId: params.requestedModelId } : {}),
      conversationId: state.fields.conversationId,
      limitHit: state.latch !== null,
      ...(currentAssignment ? { assignment: currentAssignment } : {}),
      ...(handledAssignedAtMs > 0 ? { handledAssignedAtMs } : {}),
    };
    const key = JSON.stringify(signals);
    if (key === lastSignals && now() - lastSignalsAt < SIGNAL_HEARTBEAT_MS) {
      // Nothing new for the daemon; a request that waits is looked at again using the sample just read.
      if (request) await attempt(sample);
      return;
    }
    lastSignals = key;
    lastSignalsAt = now();
    const response = await params.sendToDaemon(signals);
    if (stopped || child !== state || switching) return;
    if ('error' in response || !response.ok) {
      // Once per run of failures, not once per try.
      const reason = 'error' in response ? response.error : response.errorCode;
      if (signalFailure !== reason) logger.infoFile('[agy-terminal] The daemon did not answer the agy login signals', reason);
      signalFailure = reason;
      return;
    }
    signalFailure = null;
    await onDecision(response.decision ?? { action: 'none' }, signals.assignment?.assignedAtMs ?? 0, sample);
  };

  const confirmRpc = async (raw: unknown): Promise<AgyAccountSwitchConfirmResponseV1> => {
    if (!params.pane) return { ok: false, reason: 'not_supported' };
    const parsed = AgyAccountSwitchConfirmRequestV1Schema.safeParse(raw);
    if (!request || !parsed.success) return { ok: false, reason: 'no_request' };
    if (request.request.requestId !== parsed.data.requestId) return { ok: false, reason: 'stale_request' };
    confirmed.add(parsed.data.requestId);
    wakeTick();
    return { ok: true };
  };

  const assignRpc = async (raw: unknown): Promise<AgyAccountAssignResponseV1> => {
    if (!params.pane) return { ok: false, reason: 'not_supported' };
    const parsed = AgyAccountAssignRequestV1Schema.safeParse(raw);
    if (!parsed.success) return { ok: false, reason: 'invalid_request' };
    const nextAssignment = parsed.data.assignment;
    if (currentAssignment && nextAssignment.assignedAtMs < currentAssignment.assignedAtMs) {
      return { ok: false, reason: 'stale_assignment' };
    }
    currentAssignment = nextAssignment;
    write((metadata) => {
      const prev = AgyAccountAssignmentV1Schema.safeParse(metadata.agyAccountAssignmentV1);
      if (prev.success && prev.data.assignedAtMs > nextAssignment.assignedAtMs) return metadata;
      return { ...metadata, agyAccountAssignmentV1: nextAssignment };
    });
    lastSignals = null;
    wakeTick();
    return { ok: true };
  };

  const switcher: NativeTerminalCliSwitcher = {
    start: (cli) => {
      control = cli;
      syncAssignmentFromMetadata(cli);
      cli.session.rpcHandlerManager.registerHandler(AGY_ACCOUNT_SWITCH_CONFIRM_RPC_METHOD, confirmRpc);
      cli.session.rpcHandlerManager.registerHandler(AGY_ACCOUNT_ASSIGN_RPC_METHOD, assignRpc);
      let timer: NodeJS.Timeout | null = null;
      let tickInFlight = false;
      let wakeRequested = false;
      const scheduleNext = (delayMs: number): void => {
        if (stopped) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          wakeTick();
        }, delayMs);
        timer.unref?.();
      };
      wakeTick = () => {
        if (stopped) return;
        if (tickInFlight) {
          wakeRequested = true;
          return;
        }
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        tickInFlight = true;
        void tick()
          .catch((error: unknown) => {
            logger.infoFile('[agy-terminal] Could not look after the agy login', error instanceof Error ? error.message : String(error));
          })
          .finally(() => {
            tickInFlight = false;
            if (stopped) return;
            if (wakeRequested) {
              wakeRequested = false;
              wakeTick();
            } else {
              scheduleNext(tickMs);
            }
          });
      };
      scheduleNext(tickMs);
      return async () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        // The daemon forgets this session's request and its claim. Not waited for: a stop must not depend on it.
        void params.sendToDaemon({ kind: 'ended', runnerKey: params.runnerKey }).catch(() => undefined);
        // An exchange with the daemon that is still on its way is not waited for either; it sees `stopped`.
        await writes;
      };
    },
  };

  return { switcher, firstChildHooks: hooksFor(child) };
}
