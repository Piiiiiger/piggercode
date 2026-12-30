import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { promisify } from 'node:util';

import {
  TERMINAL_ACCOUNT_ASSIGN_RPC_METHOD,
  TERMINAL_ACCOUNT_SWITCH_CONFIRM_RPC_METHOD,
  TerminalAccountAssignRequestV1Schema,
  TerminalAccountAssignmentV1Schema,
  TerminalAccountSwitchConfirmRequestV1Schema,
  type ConnectedServiceId,
  type TerminalAccountAssignResponseV1,
  type TerminalAccountAssignmentV1,
  type TerminalAccountSessionRequestV1,
  type TerminalAccountSessionResponseV1,
  type TerminalAccountSwitchConfirmResponseV1,
  type TerminalAccountSwitchRequestV1,
  type TerminalAccountSwitchStateV1,
  type TerminalRuntimeAccountSelectionV1,
} from '@piggercode/protocol';
import { AGENTS_CORE, type TerminalControlCapture } from '@piggercode/agents';

import type { Metadata } from '@/api/types';
import { DEFAULT_CONNECTED_SERVICE_QUOTA_FETCH_TIMEOUT_MS } from '@/daemon/connectedServices/quotas/quotaFetchTimeout';
import type { TerminalSwitchAgentId } from '@/daemon/connectedServices/terminalSwitch/terminalConnectedAccountBroker';
import type { NativeTerminalActivity } from './nativeTerminalActivityReporter';
import type { OwnTerminalPane } from './ownTerminalPane';
import type {
  NativeTerminalCliControl,
  NativeTerminalCliSpec,
  NativeTerminalCliSwitcher,
} from './runNativeTerminalSession';
import { logger } from '@/ui/logger';

const execFileAsync = promisify(execFile);

const TICK_MS = 1_000;
const SIGNAL_HEARTBEAT_MS = 5_000;
const INPUT_QUIET_MS = 5_000;

export const TERMINAL_NATIVE_ACCOUNT_ID = 'native' as const;

export type TerminalScreenInspection = Readonly<{
  /** `'empty'` when composer is visible, interactive, and holds no draft; `'draft'` when user text is present; `'unknown'` when blocked by dialog/overlay or unreadable. */
  composer: 'empty' | 'draft' | 'unknown';
  /** True when Claude's usage-limit modal is open on screen and must be dismissed before resuming. */
  limitDialogOpen?: boolean;
  /** True when Claude is waiting passively on its usage-limit reset countdown (not actively generating). */
  passiveLimitWait?: boolean;
  /** True when a non-limit dialog/chooser/slash-picker/queued-banner blocks switching even during R4b limit stall. */
  nonLimitOverlayOpen?: boolean;
  /**
   * Limit notice strings visible above the composer (used to latch `limitHit` for R4b); none for a CLI that tells of a
   * refused turn by itself (`onLimitHit`).
   */
  limitNotices: readonly string[];
}>;

export type TerminalChildHooks = Readonly<{
  onActivity: (activity: NativeTerminalActivity) => void;
  onStarted: () => void;
  onChildPid?: (pid: number | null) => void;
  /** The conversation the terminal shows; null while it shows another one whose id is not known yet. */
  onConversationId?: (conversationId: string | null) => void;
  /** When that conversation had a turn refused because the account has nothing left. */
  onLimitHit?: (atMs: number) => void;
}>;

export type TerminalChildPlan = Readonly<{
  selection: TerminalRuntimeAccountSelectionV1;
  preparedEnv: Record<string, string>;
  conversationId: string | null;
  firstPrompt: string | null;
  childEpoch: number;
  hooks: TerminalChildHooks;
  commitBeforeSpawn?: () => Promise<void>;
  /** True while the switcher still takes care of a child that does not start (it goes back by itself). */
  isSwitchInProgress?: () => boolean;
}>;

export type TerminalSessionSwitcherResult = Readonly<{
  switcher: NativeTerminalCliSwitcher;
  firstChildHooks: TerminalChildHooks;
}>;

/** A turn a limit cut off. */
type LimitMark = Readonly<{ atMs: number; inputAt: number; conversationId: string | null }>;

type ChildState = {
  readonly epoch: number;
  readonly selection: TerminalRuntimeAccountSelectionV1;
  started: boolean;
  childPid: number | null;
  activity: NativeTerminalActivity | null;
  conversationId: string | null;
  seededNotices: boolean;
  seenNotices: Set<string>;
  /** The turn a limit cut off, to go on with after a switch; gone once something is typed or another conversation shows. */
  latch: LimitMark | null;
  /** The refusal the CLI told of and the daemon has not heard of: it looks at the account, whatever the user did since. */
  untoldRefusal: LimitMark | null;
  /** The limit the open dialog is about is over, and nothing was typed: only a dialog that opens after it is news. */
  isLimitDialogSettled: boolean;
};

type PendingRequest = Readonly<{
  request: TerminalAccountSwitchRequestV1;
  continuationPrompt: string | null;
  assignedAtMs?: number;
}>;

type Verdict =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; waitingFor: NonNullable<TerminalAccountSwitchStateV1['waitingFor']> }>
  | Readonly<{ ok: false; needsConfirmation: true }>;

type BannerBase = Omit<TerminalAccountSwitchStateV1, 'v' | 'updatedAtMs' | 'handledAssignedAtMs'>;

function formatAccountId(selection: TerminalRuntimeAccountSelectionV1): string {
  return selection.kind === 'native' ? TERMINAL_NATIVE_ACCOUNT_ID : selection.profileId;
}

/**
 * Whether a CLI still runs a command for the user. Claude Code (2.1.357) and Codex (0.180.0) cut each one off from their
 * terminal (`setsid`). Their helpers, such as the MCP servers a new conversation starts again, stay in it. Rejects when
 * the processes cannot be listed.
 */
async function hasBackgroundCommand(pid: number, agentId: TerminalSwitchAgentId): Promise<boolean> {
  // Linux names a process's session; macOS, whose `ps` does not know it, the terminal itself.
  const place = process.platform === 'linux' ? 'sid=' : 'tty=';
  const { stdout } = await execFileAsync('ps', ['-Aww', '-o', `pid=,ppid=,stat=,${place},comm=`], { timeout: 1_500 });
  const processes = stdout.trim().split('\n').map((line) => {
    const [id, parent, state = '', terminal, ...name] = line.trim().split(/\s+/);
    return { id: Number(id), parent: Number(parent), hasEnded: state.startsWith('Z'), terminal, name: basename(name.join(' ')) };
  });
  const cli = processes.find((entry) => entry.id === pid);
  // What npm installs as Codex is a script, which runs the program itself as its child.
  const own = processes.filter((entry) => entry === cli || (entry.parent === pid && entry.name === agentId));
  return processes.some((entry) => (
    !entry.hasEnded && entry.terminal !== cli?.terminal && own.some((parent) => parent.id === entry.parent)
  ));
}

export function createTerminalConnectedAccountSwitcher(params: Readonly<{
  agentId: TerminalSwitchAgentId;
  cwd: string;
  runnerPid?: number;
  initialSelection: TerminalRuntimeAccountSelectionV1;
  initialConversationId: string | null;
  initialAssignment?: TerminalAccountAssignmentV1 | null;
  pane: OwnTerminalPane | null;
  inspectScreen: (capture: TerminalControlCapture) => TerminalScreenInspection;
  /**
   * The CLI draws its input box before it has read its login and the conversation (Codex). One that shows it when the
   * time to start is over is only slow and counts as started: with a login that does not work it quits, or asks to sign in.
   */
  drawsInputBoxFirst?: boolean;
  doesTranscriptExist: (selection: TerminalRuntimeAccountSelectionV1, conversationId: string | null, env?: NodeJS.ProcessEnv) => boolean;
  /** Whether this agent requires a conversationId before automatic quota failover (`true` for Codex, `false` when Claude pre-assigns `--session-id`). */
  requireConversationForAutoSwitch: boolean;
  sendToDaemon: (request: TerminalAccountSessionRequestV1) => Promise<TerminalAccountSessionResponseV1 | Readonly<{ error: string }>>;
  buildChild: (plan: TerminalChildPlan) => NativeTerminalCliSpec | Promise<NativeTerminalCliSpec>;
  hasChildSubprocesses?: (pid: number) => Promise<boolean>;
  now?: () => number;
  tickMs?: number;
  startupMs?: number;
}>): TerminalSessionSwitcherResult {
  const now = params.now ?? Date.now;
  const runnerPid = params.runnerPid ?? process.pid;
  const primaryServiceId: ConnectedServiceId = AGENTS_CORE[params.agentId].connectedServices.subscriptionServiceId;
  const startupMs = params.startupMs ?? DEFAULT_CONNECTED_SERVICE_QUOTA_FETCH_TIMEOUT_MS;

  let control: NativeTerminalCliControl | null = null;
  let stopped = false;
  let switching = false;
  let request: PendingRequest | null = null;
  let stopRemovedPending = false;
  let stopRemovedRequestId: string | null = null;
  const confirmed = new Set<string>();
  let lastSignalsKey: string | null = null;
  let lastSignalsAt = 0;
  let currentAssignment: TerminalAccountAssignmentV1 | null = params.initialAssignment ?? null;
  let handledAssignedAtMs = params.initialAssignment?.assignedAtMs ?? 0;
  let wakeTick: () => void = () => undefined;

  const newChild = (
    selection: TerminalRuntimeAccountSelectionV1,
    epoch: number,
    conversationId: string | null,
  ): ChildState => ({
    epoch,
    selection,
    started: false,
    childPid: null,
    activity: null,
    conversationId,
    seededNotices: false,
    seenNotices: new Set(),
    latch: null,
    untoldRefusal: null,
    isLimitDialogSettled: false,
  });

  let child = newChild(params.initialSelection, 1, params.initialConversationId);

  let banner: BannerBase = { state: 'none' };
  let bannerKey: string | null = null;
  let writes: Promise<void> = Promise.resolve();

  const write = (update: (metadata: Metadata) => Metadata): void => {
    const target = control?.session;
    if (!target) return;
    writes = writes
      .then(() => target.updateMetadata(update))
      .catch((error: unknown) => {
        logger.infoFile(`[${params.agentId}-terminal] Could not update terminal account metadata`, error instanceof Error ? error.message : String(error));
      });
  };

  const publish = (next: BannerBase): void => {
    banner = next;
    const serviceId = next.serviceId ?? (child.selection.kind === 'profile' ? child.selection.serviceId : primaryServiceId);
    const payloadBase: BannerBase = next.state === 'none' ? next : { ...next, serviceId };
    const key = JSON.stringify({ ...payloadBase, handledAssignedAtMs });
    if (key === bannerKey) return;
    const first = bannerKey === null;
    bannerKey = key;
    if (first && payloadBase.state === 'none' && handledAssignedAtMs <= 0) return;
    const state: TerminalAccountSwitchStateV1 = {
      v: 1,
      ...payloadBase,
      ...(handledAssignedAtMs > 0 ? { handledAssignedAtMs } : {}),
      updatedAtMs: now(),
    };
    write((metadata) => ({ ...metadata, terminalAccountSwitchV1: state }));
  };

  const publishCurrent = (): void => publish(banner);

  const hooksFor = (state: ChildState): TerminalChildHooks => ({
    onActivity: (activity) => {
      if (child !== state) return;
      state.activity = activity;
    },
    onStarted: () => {
      if (child !== state) return;
      if (state.started) return;
      state.started = true;
      publishCurrent();
    },
    onChildPid: (pid) => {
      if (child !== state) return;
      state.childPid = pid;
    },
    onConversationId: (conversationId) => {
      if (child !== state) return;
      state.conversationId = conversationId;
    },
    onLimitHit: (atMs) => {
      if (child !== state) return;
      state.latch = { atMs, inputAt: atMs, conversationId: state.conversationId };
      state.untoldRefusal = state.latch;
    },
  });

  const readPaneCapture = async (): Promise<TerminalControlCapture | null> => {
    if (!params.pane) return null;
    if (params.pane.readCapture) {
      return await params.pane.readCapture().catch(() => null);
    }
    const screen = await params.pane.readScreen().catch(() => null);
    if (screen === null) return null;
    return {
      text: screen,
      styledText: screen,
      hostKind: 'tmux',
      capturedAtMs: now(),
    };
  };

  let processCheckFailure: string | null = null;
  const hasBackgroundWork = async (pid: number): Promise<boolean> => {
    try {
      const hasIt = await (params.hasChildSubprocesses?.(pid) ?? hasBackgroundCommand(pid, params.agentId));
      processCheckFailure = null;
      return hasIt;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message !== processCheckFailure) logger.infoFile(`[${params.agentId}-terminal] Could not look for background commands: the user is asked`, message);
      processCheckFailure = message;
      return true;
    }
  };

  const isSlowStart = async (cli: Readonly<{ isRunning: () => boolean }>): Promise<boolean> => {
    if (!params.drawsInputBoxFirst) return false;
    const capture = await readPaneCapture();
    return cli.isRunning() && capture !== null && params.inspectScreen(capture).composer !== 'unknown';
  };

  const updateLatch = (
    state: ChildState,
    inspection: TerminalScreenInspection | null,
    lastInputAt: number | null,
  ): void => {
    if (inspection) {
      const atFirstIdle = !state.seededNotices && (state.activity?.kind === 'idle' || inspection.composer === 'empty');
      for (const notice of inspection.limitNotices) {
        if (state.seenNotices.has(notice)) continue;
        state.seenNotices.add(notice);
        if (state.seededNotices) {
          state.latch = {
            atMs: now(),
            inputAt: lastInputAt ?? Math.floor(now() / 1000) * 1000,
            conversationId: state.conversationId,
          };
        }
      }
      if (!inspection.limitDialogOpen) {
        state.isLimitDialogSettled = false;
      } else if (!state.isLimitDialogSettled) {
        state.latch ??= {
          atMs: now(),
          inputAt: lastInputAt ?? Math.floor(now() / 1000) * 1000,
          conversationId: state.conversationId,
        };
      }
      if (atFirstIdle) state.seededNotices = true;
    }
    const latch = state.latch;
    if (!latch) return;
    const typedSince = lastInputAt !== null && lastInputAt > latch.inputAt;
    if (typedSince || state.conversationId !== latch.conversationId) {
      state.latch = null;
    }
  };

  type PaneSample = Readonly<{ lastInputAt: number | null; inspection: TerminalScreenInspection | null }>;

  const checkSafe = async (
    reason: TerminalAccountSwitchRequestV1['reason'],
    requestId?: string,
    sample?: PaneSample,
  ): Promise<Verdict> => {
    const activity = child.activity;
    const isLimitStall = reason === 'exhausted' && child.latch !== null;
    if (!isLimitStall && (!activity || activity.kind !== 'idle')) {
      return { ok: false, waitingFor: 'idle' };
    }
    if (activity?.kind === 'working' && !isLimitStall) {
      return { ok: false, waitingFor: 'idle' };
    }
    if (
      params.requireConversationForAutoSwitch
      && !child.conversationId
      && reason !== 'removed'
      && reason !== 'manual'
    ) {
      return { ok: false, waitingFor: 'conversation' };
    }
    const inputAt = sample !== undefined
      ? sample.lastInputAt
      : (control ? await control.readLastInputAt().catch(() => null) : null);
    if (inputAt === null) return { ok: false, waitingFor: 'unknown_input' };
    if (inputAt > 0 && now() - inputAt < INPUT_QUIET_MS) return { ok: false, waitingFor: 'input' };

    let inspection: TerminalScreenInspection | null;
    if (sample !== undefined) {
      inspection = sample.inspection;
      if (!inspection) return { ok: false, waitingFor: 'unknown_input' };
    } else {
      const capture = await readPaneCapture();
      if (!capture) return { ok: false, waitingFor: 'unknown_input' };
      inspection = params.inspectScreen(capture);
      updateLatch(child, inspection, inputAt);
    }

    if (activity?.kind === 'working' && !inspection.passiveLimitWait) {
      return { ok: false, waitingFor: 'idle' };
    }
    if (inspection.limitDialogOpen) {
      return { ok: false, waitingFor: 'limit_dialog' };
    }
    if (inspection.composer === 'draft') {
      return { ok: false, waitingFor: 'draft' };
    }
    if (isLimitStall) {
      if (inspection.nonLimitOverlayOpen || inspection.composer === 'unknown') {
        return { ok: false, waitingFor: 'unknown_input' };
      }
    } else if (inspection.composer !== 'empty') {
      return { ok: false, waitingFor: 'unknown_input' };
    }

    const backgroundShell = activity?.kind === 'idle' && activity.background === true;
    const backgroundChildren = child.childPid !== null
      ? await hasBackgroundWork(child.childPid)
      : false;
    if ((backgroundShell || backgroundChildren) && (!requestId || !confirmed.has(requestId))) {
      return { ok: false, needsConfirmation: true };
    }
    return { ok: true };
  };

  const publishWaiting = (pending: PendingRequest, verdict: Exclude<Verdict, { ok: true }>): void => {
    const common = {
      fromAccountId: formatAccountId(child.selection),
      toAccountId: formatAccountId(pending.request.toSelection),
      reason: pending.request.reason,
    };
    publish('needsConfirmation' in verdict
      ? { state: 'needs_confirmation', ...common, requestId: pending.request.requestId }
      : { state: 'waiting', ...common, waitingFor: verdict.waitingFor });
  };

  type PreparedStartOutcome =
    | Readonly<{ kind: 'prepare_failed'; errorCode: string }>
    | Readonly<{ kind: 'not_safe'; verdict: Exclude<Verdict, { ok: true }> }>
    | Readonly<{ kind: 'ended' }>
    | Readonly<{ kind: 'replace_failed' }>
    | Readonly<{ kind: 'running'; started: boolean; settle: () => void }>;

  const startPreparedOn = async (input: Readonly<{
    cli: NativeTerminalCliControl;
    sessionId: string;
    requestId: string;
    target: TerminalRuntimeAccountSelectionV1;
    isRollback: boolean;
    reason: TerminalAccountSwitchRequestV1['reason'];
    conversationId: string | null;
    transcriptExists: boolean;
    firstPrompt: string | null;
    epoch: number;
  }>): Promise<PreparedStartOutcome> => {
    const prepared = await params.sendToDaemon({
      kind: 'prepare_switch',
      sessionId: input.sessionId,
      runnerPid,
      agentId: params.agentId,
      requestId: input.requestId,
      ...(input.isRollback ? { isRollback: true, toSelection: input.target } : {}),
      conversationId: input.conversationId,
      transcriptExists: input.transcriptExists,
      cwd: params.cwd,
    });

    if (stopped) {
      return { kind: 'prepare_failed', errorCode: 'stopped' };
    }
    if ('error' in prepared) {
      return { kind: 'prepare_failed', errorCode: prepared.error };
    }
    if (!prepared.ok) {
      if (typeof prepared.handledAssignedAtMs === 'number') {
        handledAssignedAtMs = Math.max(handledAssignedAtMs, prepared.handledAssignedAtMs);
      }
      return { kind: 'prepare_failed', errorCode: prepared.errorCode };
    }

    const abort = async (): Promise<void> => {
      await params.sendToDaemon({
        kind: 'abort_switch',
        sessionId: input.sessionId,
        runnerPid,
        requestId: input.requestId,
      }).catch(() => undefined);
    };

    // The next CLI takes settings of the account along (the subagent limit): a change that is still being fetched goes with it.
    await input.cli.session.whenAccountSettingsSynced?.();
    if (!input.isRollback) {
      const safe = await checkSafe(input.reason, input.requestId);
      // The account was prepared for `input.conversationId`: the terminal may show another conversation by now.
      const recheck: Verdict = safe.ok && child.conversationId !== input.conversationId
        ? { ok: false, waitingFor: 'conversation' }
        : safe;
      if (!recheck.ok) {
        await abort();
        return { kind: 'not_safe', verdict: recheck };
      }
    }

    const previous = child;
    const state = newChild(input.target, input.epoch, input.conversationId);
    child = state;
    let committed = false;

    let spec: NativeTerminalCliSpec;
    try {
      spec = await params.buildChild({
        selection: input.target,
        preparedEnv: prepared.preparedEnv ?? {},
        conversationId: input.conversationId,
        firstPrompt: input.firstPrompt,
        childEpoch: input.epoch,
        hooks: hooksFor(state),
        isSwitchInProgress: () => switching,
        commitBeforeSpawn: async () => {
          const commitReply = await params.sendToDaemon({
            kind: 'commit_switch',
            sessionId: input.sessionId,
            runnerPid,
            requestId: input.requestId,
          });
          if ('error' in commitReply || !commitReply.ok) {
            throw new Error(`commit_switch_failed:${'error' in commitReply ? commitReply.error : commitReply.errorCode}`);
          }
          committed = true;
        },
      });
    } catch (error) {
      // The program can be gone for a moment, as during an update. Nothing was stopped: the CLI that runs goes on.
      logger.infoFile(`[${params.agentId}-terminal] Could not plan the start of the next CLI`, error instanceof Error ? error.message : String(error));
      child = previous;
      await abort();
      return { kind: 'replace_failed' };
    }

    const result = await input.cli.replace(spec);
    if (result.kind !== 'running') {
      if (!committed) await abort();
      if (result.kind === 'failed') {
        child = previous;
        return { kind: 'replace_failed' };
      }
      return { kind: 'ended' };
    }

    let timer: NodeJS.Timeout | null = null;
    const deadline = new Promise<'time over'>((resolve) => {
      timer = setTimeout(() => resolve('time over'), startupMs);
      timer.unref?.();
    });
    const outcome = await Promise.race([result.cli.started, deadline]);
    if (timer) clearTimeout(timer);
    const started = outcome === 'time over' ? await isSlowStart(result.cli) : outcome;
    return { kind: 'running', started, settle: result.cli.settle };
  };

  const execute = async (pending: PendingRequest): Promise<void> => {
    const cli = control;
    if (!cli || switching || stopped) return;
    switching = true;

    const sessionId = cli.session.sessionId;
    const sourceSelection = child.selection;
    const sourceEpoch = child.epoch;
    const targetSelection = pending.request.toSelection;
    const { requestId, reason } = pending.request;
    const executingAssignedAtMs = reason === 'manual'
      ? (pending.assignedAtMs ?? currentAssignment?.assignedAtMs ?? 0)
      : 0;
    let settle: (() => void) | null = null;

    try {
      const conversationId = child.conversationId;
      const transcriptExists = params.doesTranscriptExist(sourceSelection, conversationId);
      const cutOff = reason !== 'manual' && reason !== 'removed' && transcriptExists && child.latch !== null;

      const first = await startPreparedOn({
        cli,
        sessionId,
        requestId,
        target: targetSelection,
        isRollback: false,
        reason,
        conversationId,
        transcriptExists,
        firstPrompt: cutOff ? pending.continuationPrompt : null,
        epoch: sourceEpoch + 1,
      });

      if (first.kind === 'not_safe') {
        publishWaiting(pending, first.verdict);
        return;
      }
      if (first.kind === 'prepare_failed' || first.kind === 'replace_failed') {
        request = null;
        // The CLI that runs goes on. What the user chose is seen to with that; what the daemon chose is tried again.
        if (first.kind === 'replace_failed') handledAssignedAtMs = Math.max(handledAssignedAtMs, executingAssignedAtMs);
        if (executingAssignedAtMs > 0 && handledAssignedAtMs >= executingAssignedAtMs) {
          // The user's choice does not come again by itself.
          publish({
            state: 'failed',
            fromAccountId: formatAccountId(sourceSelection),
            toAccountId: formatAccountId(targetSelection),
            reason,
            failure: 'target_start_failed',
          });
        } else {
          publishCurrent();
        }
        if (first.kind === 'prepare_failed') return;
      }
      if (first.kind === 'ended' || first.kind === 'replace_failed') {
        request = null;
        await params.sendToDaemon({
          kind: 'result',
          sessionId,
          runnerPid,
          requestId,
          outcome: 'abandoned',
        }).catch(() => undefined);
        return;
      }

      settle = first.settle;
      if (!first.started && cli.isEnding()) {
        await params.sendToDaemon({
          kind: 'result',
          sessionId,
          runnerPid,
          requestId,
          outcome: 'abandoned',
        }).catch(() => undefined);
        return;
      }

      if (first.started) {
        request = null;
        confirmed.clear();
        if (executingAssignedAtMs > 0) {
          handledAssignedAtMs = Math.max(handledAssignedAtMs, executingAssignedAtMs);
        }
        const reported = await params.sendToDaemon({
          kind: 'result',
          sessionId,
          runnerPid,
          requestId,
          outcome: 'switched',
        }).catch(() => null);
        if (reported && !('error' in reported) && typeof reported.handledAssignedAtMs === 'number') {
          handledAssignedAtMs = Math.max(handledAssignedAtMs, reported.handledAssignedAtMs);
        }
        publish({
          state: 'switched',
          fromAccountId: formatAccountId(sourceSelection),
          toAccountId: formatAccountId(targetSelection),
          reason,
        });
        return;
      }

      // Target failed to start: report `target_failed` to place target into cooldown and obtain broker-verified recovery target,
      // then execute 2-phase `prepare_switch` -> `commit_switch` rollback!
      if (executingAssignedAtMs > 0) {
        handledAssignedAtMs = Math.max(handledAssignedAtMs, executingAssignedAtMs);
      }
      const failReply = await params.sendToDaemon({
        kind: 'result',
        sessionId,
        runnerPid,
        requestId,
        outcome: 'target_failed',
      }).catch(() => null);

      const recoverySelection = failReply && !('error' in failReply) && failReply.ok
        ? failReply.recoverySelection ?? null
        : null;
      const sourceRemoved = Boolean(
        reason === 'removed' || (failReply && !('error' in failReply) && failReply.ok && failReply.sourceRemoved === true),
      );
      if (failReply && !('error' in failReply) && typeof failReply.handledAssignedAtMs === 'number') {
        handledAssignedAtMs = Math.max(handledAssignedAtMs, failReply.handledAssignedAtMs);
      }
      const effectiveReason = sourceRemoved ? 'removed' : reason;

      if (!recoverySelection) {
        request = null;
        confirmed.clear();
        publish({
          state: 'failed',
          fromAccountId: formatAccountId(sourceSelection),
          toAccountId: formatAccountId(targetSelection),
          reason: effectiveReason,
          failure: sourceRemoved ? 'no_usable_account' : 'source_start_failed',
        });
        await params.sendToDaemon({
          kind: 'result',
          sessionId,
          runnerPid,
          requestId,
          outcome: 'source_failed',
        }).catch(() => undefined);
        return;
      }

      const back = await startPreparedOn({
        cli,
        sessionId,
        requestId: `${requestId}:rollback`,
        target: recoverySelection,
        isRollback: true,
        reason: effectiveReason,
        conversationId,
        transcriptExists,
        firstPrompt: null,
        epoch: sourceEpoch + 2,
      });

      request = null;
      confirmed.clear();
      if (back.kind === 'ended' || cli.isEnding()) return;
      if (back.kind !== 'running') {
        publish({
          state: 'failed',
          fromAccountId: formatAccountId(sourceSelection),
          toAccountId: formatAccountId(targetSelection),
          reason: effectiveReason,
          failure: 'source_start_failed',
        });
        return;
      }

      settle = back.settle;
      if (back.started) {
        if (sourceRemoved) {
          publish({
            state: 'switched',
            fromAccountId: formatAccountId(sourceSelection),
            toAccountId: formatAccountId(recoverySelection),
            reason: 'removed',
          });
        } else {
          publish({
            state: 'failed',
            fromAccountId: formatAccountId(sourceSelection),
            toAccountId: formatAccountId(targetSelection),
            reason: effectiveReason,
            failure: 'target_start_failed',
          });
        }
      } else {
        publish({
          state: 'failed',
          fromAccountId: formatAccountId(sourceSelection),
          toAccountId: formatAccountId(targetSelection),
          reason: effectiveReason,
          failure: 'source_start_failed',
        });
      }
    } catch (error) {
      logger.infoFile(`[${params.agentId}-terminal] Terminal account switch failed`, error instanceof Error ? error.message : String(error));
    } finally {
      settle?.();
      switching = false;
      lastSignalsKey = null;
    }
  };

  const publishStopRemovedWaiting = (reqId: string, verdict: Exclude<Verdict, { ok: true }>): void => {
    if ('needsConfirmation' in verdict) {
      publish({
        state: 'needs_confirmation',
        fromAccountId: formatAccountId(child.selection),
        reason: 'removed',
        requestId: reqId,
      });
    } else {
      publish({
        state: 'waiting',
        fromAccountId: formatAccountId(child.selection),
        reason: 'removed',
        waitingFor: verdict.waitingFor,
      });
    }
  };

  const attempt = async (sample?: PaneSample): Promise<void> => {
    if (stopRemovedPending) {
      const reqId = stopRemovedRequestId ?? `stop-removed:${now()}`;
      stopRemovedRequestId = reqId;
      const preliminary = await checkSafe('removed', reqId, sample);
      if (!preliminary.ok) {
        publishStopRemovedWaiting(reqId, preliminary);
        return;
      }
      await writes;
      const targetChild = child;
      if (stopped || !stopRemovedPending) return;
      const freshCheck = await checkSafe('removed', reqId);
      if (!freshCheck.ok) {
        publishStopRemovedWaiting(reqId, freshCheck);
        return;
      }
      if (stopped || child !== targetChild || !stopRemovedPending) return;
      stopRemovedPending = false;
      stopRemovedRequestId = null;
      confirmed.clear();
      publish({
        state: 'failed',
        fromAccountId: formatAccountId(targetChild.selection),
        reason: 'removed',
        failure: 'no_usable_account',
      });
      await Promise.race([
        writes,
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 50);
          timer.unref?.();
        }),
      ]);
      if (stopped || child !== targetChild) return;
      await control?.stopSession?.();
      return;
    }

    const pending = request;
    if (!pending) return;
    const verdict = await checkSafe(pending.request.reason, pending.request.requestId, sample);
    if (!verdict.ok) {
      publishWaiting(pending, verdict);
      return;
    }
    await execute(pending);
  };

  const typeContinuation = async (prompt: string): Promise<void> => {
    const state = child;
    const cli = control;
    if (!cli || !params.pane) return;
    const inputAt = await cli.readLastInputAt().catch(() => null);
    const capture = await readPaneCapture();
    if (inputAt === null || !capture || child !== state || stopped) return;
    const inspection = params.inspectScreen(capture);
    updateLatch(state, inspection, inputAt);
    if (!state.latch || state.activity?.kind !== 'idle' || state.activity.background === true) return;
    if (inputAt > 0 && now() - inputAt < INPUT_QUIET_MS) return;
    if (inspection.composer !== 'empty' || inspection.limitDialogOpen) return;
    state.latch = null;
    const entered = await params.pane.typeLine(prompt);
    if (!entered.success) logger.infoFile(`[${params.agentId}-terminal] Could not enter the continuation`, entered.reason);
  };

  const syncAssignmentFromMetadata = (cli: NativeTerminalCliControl): void => {
    const snapshot = cli.session.getMetadataSnapshot?.();
    if (!snapshot) return;
    const parsedAssign = TerminalAccountAssignmentV1Schema.safeParse(snapshot.terminalAccountAssignmentV1);
    if (parsedAssign.success && (!currentAssignment || parsedAssign.data.assignedAtMs > currentAssignment.assignedAtMs)) {
      currentAssignment = parsedAssign.data;
    }
    const persistedHandled = snapshot.terminalAccountSwitchV1?.handledAssignedAtMs;
    if (typeof persistedHandled === 'number' && Number.isFinite(persistedHandled) && persistedHandled > handledAssignedAtMs) {
      handledAssignedAtMs = Math.trunc(persistedHandled);
    }
  };

  /** The daemon's answer to what it was told: `toldLatch`, with the terminal as in `sample`. */
  const onDecision = async (
    decision: NonNullable<Extract<TerminalAccountSessionResponseV1, { ok: true }>['decision']>,
    signaledAssignedAtMs: number,
    sample: PaneSample,
    toldLatch: LimitMark | null,
  ): Promise<void> => {
    const handledAdvanced = typeof decision.handledAssignedAtMs === 'number' && decision.handledAssignedAtMs > handledAssignedAtMs;
    if (handledAdvanced) {
      handledAssignedAtMs = decision.handledAssignedAtMs!;
    }
    switch (decision.action) {
      case 'none':
        request = null;
        stopRemovedPending = false;
        if (banner.state === 'waiting' || banner.state === 'needs_confirmation' || banner.state === 'all_exhausted') {
          publish({ state: 'none' });
        } else if (handledAdvanced) {
          publishCurrent();
        }
        return;
      case 'recovered':
        request = null;
        stopRemovedPending = false;
        publish({ state: 'none' });
        if (decision.continuationPrompt) {
          await typeContinuation(decision.continuationPrompt);
        } else if (child.latch === toldLatch) {
          // The account goes on by hand: this limit is done with, but not a turn that was refused meanwhile.
          child.latch = null;
          child.isLimitDialogSettled = sample.inspection?.limitDialogOpen === true;
        }
        return;
      case 'all_exhausted':
        request = null;
        stopRemovedPending = false;
        publish({
          state: 'all_exhausted',
          fromAccountId: formatAccountId(child.selection),
          earliestResetAtMs: decision.earliestResetAtMs ?? null,
        });
        return;
      case 'stop_removed':
        request = null;
        stopRemovedPending = true;
        stopRemovedRequestId ??= `stop-removed:${now()}`;
        await attempt();
        return;
      case 'switch':
        if (!decision.request) return;
        stopRemovedPending = false;
        stopRemovedRequestId = null;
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
    if (!cli || switching || stopped || !state.started || !cli.current().isRunning()) return;
    syncAssignmentFromMetadata(cli);
    const lastInputAt = await cli.readLastInputAt().catch(() => null);
    const capture = await readPaneCapture();
    if (stopped || child !== state || switching) return;
    const inspection = capture ? params.inspectScreen(capture) : null;
    updateLatch(state, inspection, lastInputAt);

    const { latch: toldLatch, untoldRefusal: toldRefusal } = state;
    const transcriptExists = params.doesTranscriptExist(state.selection, state.conversationId);
    const signals: TerminalAccountSessionRequestV1 = {
      kind: 'signals',
      sessionId: cli.session.sessionId,
      runnerPid,
      agentId: params.agentId,
      childEpoch: state.epoch,
      currentSelection: state.selection,
      conversationId: state.conversationId,
      transcriptExists,
      limitHit: toldLatch !== null || toldRefusal !== null,
      ...(currentAssignment ? { assignment: currentAssignment } : {}),
      handledAssignedAtMs,
    };

    const sample: PaneSample = { lastInputAt, inspection };
    const key = JSON.stringify(signals);
    if (key === lastSignalsKey && now() - lastSignalsAt < SIGNAL_HEARTBEAT_MS) {
      if (request || stopRemovedPending) await attempt(sample);
      return;
    }
    lastSignalsKey = key;
    lastSignalsAt = now();
    const response = await params.sendToDaemon(signals);
    if (stopped || child !== state || switching) return;
    if ('error' in response || !response.ok) return;
    // One that came while the daemon answered is still to be told.
    if (state.untoldRefusal === toldRefusal) state.untoldRefusal = null;
    await onDecision(response.decision ?? { action: 'none' }, signals.assignment?.assignedAtMs ?? 0, sample, toldLatch);
  };

  const confirmRpc = async (raw: unknown): Promise<TerminalAccountSwitchConfirmResponseV1> => {
    if (!params.pane) return { ok: false, reason: 'not_supported' };
    const parsed = TerminalAccountSwitchConfirmRequestV1Schema.safeParse(raw);
    const activeRequestId = request?.request.requestId ?? (stopRemovedPending ? stopRemovedRequestId : null);
    if (!activeRequestId || !parsed.success) return { ok: false, reason: 'no_request' };
    if (activeRequestId !== parsed.data.requestId) return { ok: false, reason: 'stale_request' };
    confirmed.add(parsed.data.requestId);
    wakeTick();
    return { ok: true };
  };

  const assignRpc = async (raw: unknown): Promise<TerminalAccountAssignResponseV1> => {
    if (!params.pane) return { ok: false, reason: 'not_supported' };
    const parsed = TerminalAccountAssignRequestV1Schema.safeParse(raw);
    if (!parsed.success) return { ok: false, reason: 'invalid_request' };
    const nextAssignment = parsed.data.assignment;
    if (currentAssignment && nextAssignment.assignedAtMs < currentAssignment.assignedAtMs) {
      return { ok: false, reason: 'stale_assignment' };
    }
    currentAssignment = nextAssignment;
    write((metadata) => {
      const prev = TerminalAccountAssignmentV1Schema.safeParse(metadata.terminalAccountAssignmentV1);
      if (prev.success && prev.data.assignedAtMs > nextAssignment.assignedAtMs) return metadata;
      return { ...metadata, terminalAccountAssignmentV1: nextAssignment };
    });
    lastSignalsKey = null;
    wakeTick();
    return { ok: true };
  };

  const switcher: NativeTerminalCliSwitcher = {
    start: (cli) => {
      control = cli;
      syncAssignmentFromMetadata(cli);
      cli.session.rpcHandlerManager.registerHandler(TERMINAL_ACCOUNT_SWITCH_CONFIRM_RPC_METHOD, confirmRpc);
      cli.session.rpcHandlerManager.registerHandler(TERMINAL_ACCOUNT_ASSIGN_RPC_METHOD, assignRpc);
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
            logger.infoFile(`[${params.agentId}-terminal] Could not monitor terminal account state`, error instanceof Error ? error.message : String(error));
          })
          .finally(() => {
            tickInFlight = false;
            if (stopped) return;
            if (wakeRequested) {
              wakeRequested = false;
              wakeTick();
            } else {
              scheduleNext(params.tickMs ?? TICK_MS);
            }
          });
      };
      scheduleNext(params.tickMs ?? TICK_MS);
      return async () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        void params.sendToDaemon({
          kind: 'ended',
          sessionId: cli.session.sessionId,
          runnerPid,
        }).catch(() => undefined);
        await writes;
      };
    },
  };

  return { switcher, firstChildHooks: hooksFor(child) };
}
