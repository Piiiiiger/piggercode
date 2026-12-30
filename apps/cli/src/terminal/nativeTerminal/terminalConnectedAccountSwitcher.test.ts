import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  TERMINAL_ACCOUNT_ASSIGN_RPC_METHOD,
  TERMINAL_ACCOUNT_SWITCH_CONFIRM_RPC_METHOD,
  type TerminalAccountSessionRequestV1,
  type TerminalAccountSessionResponseV1,
  type TerminalRuntimeAccountSelectionV1,
} from '@piggercode/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDeferred } from '@/testkit/async/deferred';
import { spawnDetachedTestProcess } from '@/testkit/process/spawn';

import { fakeServerSession } from './nativeTerminalSession.testkit';
import type { OwnTerminalPane } from './ownTerminalPane';
import type { NativeTerminalCliControl, NativeTerminalCliSpec } from './runNativeTerminalSession';
import {
  createTerminalConnectedAccountSwitcher,
  type TerminalChildHooks,
  type TerminalChildPlan,
  type TerminalScreenInspection,
} from './terminalConnectedAccountSwitcher';

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(stops.splice(0).map((stop) => stop()));
});

const PROFILE_A: TerminalRuntimeAccountSelectionV1 = {
  kind: 'profile',
  serviceId: 'openai-codex',
  profileId: 'p-a',
};
const PROFILE_B: TerminalRuntimeAccountSelectionV1 = {
  kind: 'profile',
  serviceId: 'openai-codex',
  profileId: 'p-b',
};

describe('createTerminalConnectedAccountSwitcher', () => {
  it('runs 2-phase prepare_switch + commit_switch on forward switch and target_start_failed rollback', async () => {
    const server = fakeServerSession();
    const requests: TerminalAccountSessionRequestV1[] = [];
    const plans: TerminalChildPlan[] = [];
    let inspection: TerminalScreenInspection = { composer: 'empty', limitNotices: [] };
    const outcomes: Array<'fail' | 'ok'> = ['fail', 'ok'];
    let replaceIndex = 0;

    let signalsReply: TerminalAccountSessionResponseV1 = {
      ok: true,
      decision: {
        action: 'switch',
        request: { requestId: 'req-1', toSelection: PROFILE_B, reason: 'low' },
        continuationPrompt: 'Continue where you left off.',
      },
    };

    const pane: OwnTerminalPane = {
      readScreen: async () => '› ',
      readCapture: async () => ({ text: '› ', styledText: '› ', hostKind: 'tmux', capturedAtMs: 1000 }),
      typeLine: async () => ({ success: true }),
      pressEscape: async () => true,
      clear: async () => true,
    };

    const control: NativeTerminalCliControl = {
      session: server.session,
      current: () => ({
        exited: new Promise(() => undefined),
        started: Promise.resolve(true),
        isRunning: () => true,
        settle: () => undefined,
      }),
      replace: vi.fn(async (spec: NativeTerminalCliSpec) => {
        await spec.beforeStart?.();
        await spec.beforeSpawn?.();
        const plan = plans[plans.length - 1]!;
        const outcome = outcomes[replaceIndex] ?? 'ok';
        replaceIndex += 1;
        if (outcome === 'ok') {
          plan.hooks.onStarted();
          plan.hooks.onActivity({ kind: 'idle' });
        }
        return {
          kind: 'running' as const,
          cli: {
            exited: new Promise<number>(() => undefined),
            started: Promise.resolve(outcome === 'ok'),
            isRunning: () => true,
            settle: () => undefined,
          },
        };
      }),
      readLastInputAt: async () => 0,
      isEnding: () => false,
    };

    const { switcher, firstChildHooks } = createTerminalConnectedAccountSwitcher({
      agentId: 'codex',
      cwd: '/repo',
      runnerPid: 4242,
      initialSelection: PROFILE_A,
      initialConversationId: 'thread-1',
      pane,
      inspectScreen: () => inspection,
      doesTranscriptExist: () => true,
      requireConversationForAutoSwitch: true,
      hasChildSubprocesses: async () => false,
      sendToDaemon: async (req) => {
        requests.push(req);
        if (req.kind === 'signals') return signalsReply;
        if (req.kind === 'prepare_switch') {
          return {
            ok: true,
            preparedEnv: {
              CODEX_HOME: req.isRollback ? '/homes/p-a' : '/homes/p-b',
            },
          };
        }
        if (req.kind === 'commit_switch') return { ok: true };
        if (req.kind === 'result' && req.outcome === 'target_failed') {
          signalsReply = { ok: true, decision: { action: 'none' } };
          return {
            ok: true,
            recoverySelection: PROFILE_A,
            sourceRemoved: false,
          };
        }
        return { ok: true };
      },
      buildChild: (plan) => {
        plans.push(plan);
        return {
          cli: { command: 'codex', args: [] },
          env: plan.preparedEnv,
          beforeSpawn: plan.commitBeforeSpawn,
          follow: () => async () => undefined,
        };
      },
      now: () => 1_800_000_000_000,
      tickMs: 5,
      startupMs: 30,
    });

    stops.push(switcher.start(control));
    firstChildHooks.onActivity({ kind: 'idle' });
    firstChildHooks.onStarted();

    await vi.waitFor(() => {
      expect(server.metadata().terminalAccountSwitchV1).toMatchObject({
        state: 'failed',
        fromAccountId: 'p-a',
        toAccountId: 'p-b',
        failure: 'target_start_failed',
      });
    });

    // Both forward switch (`req-1`) and rollback (`req-1:rollback`) ran prepare_switch -> commit_switch!
    const kindsAndIds = requests
      .filter((r) => r.kind === 'prepare_switch' || r.kind === 'commit_switch' || r.kind === 'result')
      .map((r) => `${r.kind}:${'requestId' in r ? r.requestId : ''}`);
    expect(kindsAndIds).toEqual([
      'prepare_switch:req-1',
      'commit_switch:req-1',
      'result:req-1',
      'prepare_switch:req-1:rollback',
      'commit_switch:req-1:rollback',
    ]);
    expect(plans.map((p) => p.preparedEnv.CODEX_HOME)).toEqual(['/homes/p-b', '/homes/p-a']);
    void inspection;
  });

  it('waits on limit_dialog and background subprocesses until confirmed, and handles assign RPC + stop_removed', async () => {
    const server = fakeServerSession();
    let inspection: TerminalScreenInspection = {
      composer: 'empty',
      limitDialogOpen: true,
      limitNotices: ['Hit limit'],
    };
    let hasBg = true;
    let signalsReply: TerminalAccountSessionResponseV1 = {
      ok: true,
      decision: {
        action: 'switch',
        request: { requestId: 'req-bg', toSelection: PROFILE_B, reason: 'exhausted' },
      },
    };

    const pane: OwnTerminalPane = {
      readScreen: async () => '› ',
      readCapture: async () => ({ text: '› ', styledText: '› ', hostKind: 'tmux', capturedAtMs: 1000 }),
      typeLine: async () => ({ success: true }),
      pressEscape: async () => true,
      clear: async () => true,
    };

    const control: NativeTerminalCliControl = {
      session: server.session,
      current: () => ({
        exited: new Promise(() => undefined),
        started: Promise.resolve(true),
        isRunning: () => true,
        settle: () => undefined,
      }),
      replace: vi.fn(async (spec: NativeTerminalCliSpec) => {
        await spec.beforeSpawn?.();
        return {
          kind: 'running' as const,
          cli: {
            exited: new Promise<number>(() => undefined),
            started: Promise.resolve(true),
            isRunning: () => true,
            settle: () => undefined,
          },
        };
      }),
      readLastInputAt: async () => 0,
      isEnding: () => false,
    };

    const { switcher, firstChildHooks } = createTerminalConnectedAccountSwitcher({
      agentId: 'claude',
      cwd: '/repo',
      runnerPid: 5151,
      initialSelection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'c-a' },
      initialConversationId: 'claude-1',
      pane,
      inspectScreen: () => inspection,
      doesTranscriptExist: () => true,
      requireConversationForAutoSwitch: false,
      hasChildSubprocesses: async () => hasBg,
      sendToDaemon: async (req) => {
        if (req.kind === 'signals') return signalsReply;
        if (req.kind === 'prepare_switch') return { ok: true, preparedEnv: { CLAUDE_CONFIG_DIR: '/homes/c-b' } };
        if (req.kind === 'commit_switch') return { ok: true };
        if (req.kind === 'result') {
          signalsReply = { ok: true, decision: { action: 'stop_removed', handledAssignedAtMs: 700 } };
        }
        return { ok: true };
      },
      buildChild: (plan) => {
        setTimeout(() => {
          plan.hooks.onActivity({ kind: 'idle' });
          plan.hooks.onStarted();
        }, 0);
        return {
          cli: { command: 'claude', args: [] },
          env: plan.preparedEnv,
          beforeSpawn: plan.commitBeforeSpawn,
          follow: () => async () => undefined,
        };
      },
      now: () => 1_800_000_000_000,
      tickMs: 5,
      startupMs: 50,
    });

    stops.push(switcher.start(control));
    firstChildHooks.onChildPid?.(9999);
    firstChildHooks.onActivity({ kind: 'waiting', on: 'question' });
    firstChildHooks.onStarted();

    // 1. Waits on limit_dialog while usageLimitDialogVisible is true.
    await vi.waitFor(() => {
      expect(server.metadata().terminalAccountSwitchV1).toMatchObject({
        state: 'waiting',
        waitingFor: 'limit_dialog',
      });
    });

    // 2. User dismisses limit_dialog -> waits on needs_confirmation because `hasChildSubprocesses` is true!
    inspection = { composer: 'empty', limitDialogOpen: false, limitNotices: ['Hit limit'] };
    await vi.waitFor(() => {
      expect(server.metadata().terminalAccountSwitchV1).toMatchObject({
        state: 'needs_confirmation',
        requestId: 'req-bg',
      });
    });

    // 3. User confirms via RPC -> switches!
    const confirmHandler = server.handlers.get(TERMINAL_ACCOUNT_SWITCH_CONFIRM_RPC_METHOD)!;
    expect(await confirmHandler({ requestId: 'req-bg' })).toEqual({ ok: true });
    hasBg = false;

    const assignHandler = server.handlers.get(TERMINAL_ACCOUNT_ASSIGN_RPC_METHOD)!;
    expect(await assignHandler({
      assignment: { v: 1, mode: 'auto', assignedAtMs: 700 },
    })).toEqual({ ok: true });

    // 4. Subsequent `stop_removed` publishes `no_usable_account` without spawning native.
    await vi.waitFor(() => {
      expect(server.metadata().terminalAccountSwitchV1).toMatchObject({
        state: 'failed',
        reason: 'removed',
        failure: 'no_usable_account',
      });
    });
  });

  it('terminates session on stop_removed (after D9 confirmation) and preserves newer mid-switch manual assignment', async () => {
    const server = fakeServerSession();
    const stopSessionSpy = vi.fn();
    let hasBg = true;
    const seenSignals: Extract<TerminalAccountSessionRequestV1, { kind: 'signals' }>[] = [];
    let startBResolve!: () => void;
    const startBGate = new Promise<void>((resolve) => {
      startBResolve = resolve;
    });

    const pane: OwnTerminalPane = {
      readScreen: async () => '› ',
      readCapture: async () => ({ text: '› ', styledText: '› ', hostKind: 'tmux', capturedAtMs: 1000 }),
      typeLine: async () => ({ success: true }),
      pressEscape: async () => true,
      clear: async () => true,
    };

    const control: NativeTerminalCliControl = {
      session: server.session,
      current: () => ({
        exited: new Promise<number>(() => undefined),
        started: Promise.resolve(true),
        isRunning: () => true,
        settle: () => undefined,
      }),
      replace: async (spec: NativeTerminalCliSpec) => {
        await spec.beforeStart?.();
        await spec.beforeSpawn?.();
        let resolveStarted!: (v: boolean) => void;
        const started = new Promise<boolean>((r) => {
          resolveStarted = r;
        });
        spec.follow({
          session: server.session,
          childPid: 8001,
          reportActivity: () => undefined,
          reportStarted: () => resolveStarted(true),
        });
        return {
          kind: 'running',
          cli: {
            exited: new Promise<number>(() => undefined),
            started,
            isRunning: () => true,
            settle: () => undefined,
          },
        };
      },
      isEnding: () => false,
      readLastInputAt: async () => 0,
      stopSession: stopSessionSpy,
    };

    let mode: 'switch_b' | 'stop_removed' = 'switch_b';
    const { switcher, firstChildHooks } = createTerminalConnectedAccountSwitcher({
      agentId: 'codex',
      cwd: '/repo',
      runnerPid: 6161,
      initialSelection: PROFILE_A,
      initialConversationId: 'thread-race',
      pane,
      inspectScreen: () => ({ composer: 'empty', limitNotices: [] }),
      doesTranscriptExist: () => true,
      requireConversationForAutoSwitch: true,
      hasChildSubprocesses: async () => hasBg,
      sendToDaemon: async (req) => {
        if (req.kind === 'signals') {
          seenSignals.push(req);
          if (mode === 'stop_removed') {
            return { ok: true, decision: { action: 'stop_removed', handledAssignedAtMs: req.handledAssignedAtMs } };
          }
          if (req.assignment && (req.handledAssignedAtMs ?? 0) < req.assignment.assignedAtMs) {
            return {
              ok: true,
              decision: {
                action: 'switch',
                request: { requestId: `req-${req.assignment.assignedAtMs}`, toSelection: PROFILE_B, reason: 'manual' },
              },
            };
          }
          return { ok: true, decision: { action: 'none', handledAssignedAtMs: req.handledAssignedAtMs } };
        }
        if (req.kind === 'prepare_switch') return { ok: true, preparedEnv: { CODEX_HOME: '/homes/p-b' } };
        if (req.kind === 'commit_switch') return { ok: true };
        return { ok: true };
      },
      buildChild: (plan) => ({
        cli: { command: 'codex', args: [] },
        env: plan.preparedEnv,
        beforeSpawn: plan.commitBeforeSpawn,
        follow: ({ childPid, reportStarted }) => {
          plan.hooks.onChildPid?.(childPid);
          void startBGate.then(() => {
            plan.hooks.onActivity({ kind: 'idle' });
            plan.hooks.onStarted();
            reportStarted();
          });
          return async () => undefined;
        },
      }),
      now: () => 1_800_000_000_000,
      tickMs: 5,
      startupMs: 500,
    });

    stops.push(switcher.start(control));
    firstChildHooks.onChildPid?.(7000);
    firstChildHooks.onActivity({ kind: 'idle' });
    firstChildHooks.onStarted();

    const assignHandler = server.handlers.get(TERMINAL_ACCOUNT_ASSIGN_RPC_METHOD)!;
    const confirmHandler = server.handlers.get(TERMINAL_ACCOUNT_SWITCH_CONFIRM_RPC_METHOD)!;

    // 1. User assigns B (t=1000) while `hasBg = false` so B starts replacing immediately, then clicks C (t=2000) mid-startup!
    hasBg = false;
    await assignHandler({
      assignment: { v: 1, mode: 'profile', serviceId: 'openai-codex', profileId: 'p-b', assignedAtMs: 1000 },
    });
    await vi.waitFor(() => {
      expect(seenSignals.some((s) => s.assignment?.assignedAtMs === 1000)).toBe(true);
    });
    // Mid-switch: user clicks native (t=2000) BEFORE B finishes starting!
    await assignHandler({
      assignment: { v: 1, mode: 'native', assignedAtMs: 2000 },
    });
    startBResolve();

    // Verify post-B signals did NOT advance handledAssignedAtMs to 2000 prematurely!
    await vi.waitFor(() => {
      expect(
        seenSignals.some((s) => s.assignment?.assignedAtMs === 2000 && (s.handledAssignedAtMs ?? 0) === 1000),
      ).toBe(true);
    });

    // 2. Now trigger `stop_removed` with D9 background child (`hasBg = true`) -> asks confirmation, then calls `stopSession`!
    hasBg = true;
    mode = 'stop_removed';
    await assignHandler({
      assignment: { v: 1, mode: 'auto', assignedAtMs: 3000 },
    });
    await vi.waitFor(() => {
      expect(server.metadata().terminalAccountSwitchV1).toMatchObject({
        state: 'needs_confirmation',
        reason: 'removed',
      });
    });
    const stopReqId = (server.metadata().terminalAccountSwitchV1 as { requestId: string }).requestId;
    expect(stopSessionSpy).not.toHaveBeenCalled();

    expect(await confirmHandler({ requestId: stopReqId })).toEqual({ ok: true });
    await vi.waitFor(() => {
      expect(stopSessionSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('captures the terminal pane once per tick while a switch request waits on a draft', async () => {
    const server = fakeServerSession();
    let [ticks, captureReads] = [0, 0];
    const clock = { now: 1_800_000_000_000 };
    const pane: OwnTerminalPane = {
      readScreen: async () => '› draft text',
      readCapture: async () => {
        captureReads += 1;
        return { text: '› draft text', styledText: '› draft text', hostKind: 'tmux', capturedAtMs: clock.now };
      },
      typeLine: async () => ({ success: true }),
      pressEscape: async () => true,
      clear: async () => true,
    };
    const control: NativeTerminalCliControl = {
      session: server.session,
      current: () => ({
        exited: new Promise(() => undefined),
        started: Promise.resolve(true),
        isRunning: () => true,
        settle: () => undefined,
      }),
      replace: vi.fn() as unknown as NativeTerminalCliControl['replace'],
      readLastInputAt: async () => {
        ticks += 1;
        return 0;
      },
      isEnding: () => false,
    };
    const { switcher, firstChildHooks } = createTerminalConnectedAccountSwitcher({
      agentId: 'codex',
      cwd: '/repo',
      runnerPid: 4243,
      initialSelection: PROFILE_A,
      initialConversationId: 'conv-dedup',
      pane,
      inspectScreen: () => ({ composer: 'draft', limitNotices: [] }),
      doesTranscriptExist: () => true,
      requireConversationForAutoSwitch: true,
      sendToDaemon: async () => ({
        ok: true,
        decision: {
          action: 'switch',
          request: { requestId: 'req-dedup', toSelection: PROFILE_B, reason: 'low' },
        },
      }),
      buildChild: () => {
        throw new Error('should not switch while composer holds a draft');
      },
      now: () => clock.now,
      tickMs: 20,
    });

    stops.push(switcher.start(control));
    firstChildHooks.onActivity({ kind: 'idle' });
    firstChildHooks.onStarted();

    await vi.waitFor(() => {
      expect(server.metadata().terminalAccountSwitchV1).toMatchObject({ state: 'waiting', waitingFor: 'draft' });
    });
    clock.now += 500;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(captureReads).toBe(ticks);
  });
});

describe('the conversation a switch goes on with', () => {
  const NOW = 1_800_000_000_000;
  const NO_SWITCH: TerminalAccountSessionResponseV1 = { ok: true, decision: { action: 'none' } };
  /** The limit is over, and the account wants nothing typed. */
  const RECOVERED: TerminalAccountSessionResponseV1 = { ok: true, decision: { action: 'recovered' } };
  const toAccountB = (
    reason: 'low' | 'exhausted' | 'manual',
    continuationPrompt?: string,
  ): TerminalAccountSessionResponseV1 => ({
    ok: true,
    decision: {
      action: 'switch',
      request: { requestId: `req-${reason}`, toSelection: PROFILE_B, reason },
      ...(continuationPrompt ? { continuationPrompt } : {}),
    },
  });

  /** A Codex terminal on account A, idle, with nobody typing: the daemon and the CLI processes are the fakes. */
  function codexOnAccountA(options: Readonly<{
    conversationId: string | null;
    daemon: (request: TerminalAccountSessionRequestV1, hooks: TerminalChildHooks) => TerminalAccountSessionResponseV1;
    /** Whether the new Codex says that it runs; one that does not still shows its input box, unless it asks to sign in. */
    childStarts?: boolean;
    asksToSignIn?: () => boolean;
    /** The CLI's process, for what it runs in the background. */
    pid?: number;
    /** When something was last typed in the terminal. */
    lastInputAt?: () => number;
    /** The session client's word that no change of the account's settings is still on its way. */
    accountSettingsSynced?: () => Promise<void>;
    /** What else the screen shows. */
    screen?: () => Partial<TerminalScreenInspection>;
    /** When the user chose account B. */
    chosenAtMs?: number;
    /** Whether the start of the next CLI, the how-manieth it is, can be planned at all. */
    canPlan?: (nth: number) => boolean;
    now?: () => number;
  }>) {
    const server = fakeServerSession();
    const { chosenAtMs } = options;
    if (chosenAtMs !== undefined) {
      void server.session.updateMetadata((metadata) => ({
        ...metadata,
        terminalAccountAssignmentV1: { v: 1, mode: 'profile', serviceId: 'openai-codex', profileId: 'p-b', assignedAtMs: chosenAtMs },
      }));
    }
    if (options.accountSettingsSynced) Object.assign(server.session, { whenAccountSettingsSynced: options.accountSettingsSynced });
    const requests: TerminalAccountSessionRequestV1[] = [];
    const plans: TerminalChildPlan[] = [];
    const typed: string[] = [];
    const childStarts = options.childStarts ?? true;
    const cliOf = (started: boolean) => ({
      exited: new Promise<number>(() => undefined),
      started: started ? Promise.resolve(true) : new Promise<boolean>(() => undefined),
      isRunning: () => true,
      settle: () => undefined,
    });
    const { switcher, firstChildHooks } = createTerminalConnectedAccountSwitcher({
      agentId: 'codex',
      cwd: '/repo',
      runnerPid: 4244,
      initialSelection: PROFILE_A,
      initialConversationId: options.conversationId,
      pane: {
        readScreen: async () => '› ',
        readCapture: async () => ({ text: '› ', styledText: '› ', hostKind: 'tmux', capturedAtMs: 1000 }),
        typeLine: async (text) => {
          typed.push(text);
          return { success: true };
        },
        pressEscape: async () => true,
        clear: async () => true,
      },
      inspectScreen: () => ({ composer: options.asksToSignIn?.() ? 'unknown' : 'empty', limitNotices: [], ...options.screen?.() }),
      drawsInputBoxFirst: true,
      doesTranscriptExist: (_selection, conversationId) => conversationId !== null,
      requireConversationForAutoSwitch: true,
      ...(options.pid === undefined ? { hasChildSubprocesses: async () => false } : {}),
      sendToDaemon: async (request) => {
        requests.push(request);
        return options.daemon(request, firstChildHooks);
      },
      buildChild: (plan) => {
        plans.push(plan);
        if (options.canPlan?.(plans.length) === false) throw new Error('The program is gone.');
        return {
          cli: { command: 'codex', args: [] },
          env: plan.preparedEnv,
          beforeSpawn: plan.commitBeforeSpawn,
          follow: () => async () => undefined,
        };
      },
      now: options.now ?? (() => NOW),
      tickMs: 5,
      startupMs: 30,
    });
    stops.push(switcher.start({
      session: server.session,
      current: () => cliOf(true),
      replace: async (spec) => {
        await spec.beforeSpawn?.();
        const plan = plans.at(-1)!;
        if (childStarts) {
          plan.hooks.onStarted();
          plan.hooks.onActivity({ kind: 'idle' });
        }
        return { kind: 'running', cli: cliOf(childStarts) };
      },
      readLastInputAt: async () => options.lastInputAt?.() ?? 0,
      isEnding: () => false,
    }));
    firstChildHooks.onChildPid?.(options.pid ?? null);
    firstChildHooks.onActivity({ kind: 'idle' });
    firstChildHooks.onStarted();
    const banner = () => server.metadata().terminalAccountSwitchV1;
    const signals = () => requests.filter((request) => request.kind === 'signals');
    return { requests, signals, plans, typed, firstChildHooks, banner };
  }

  it('prepares again when the terminal moved to another conversation meanwhile', async () => {
    let prepared = 0;
    let switched = false;
    const { requests, plans } = codexOnAccountA({
      conversationId: 'thread-1',
      daemon: (request, hooks) => {
        if (request.kind === 'signals') return switched ? NO_SWITCH : toAccountB('low');
        if (request.kind === 'prepare_switch') {
          prepared += 1;
          // The user starts a new conversation while the daemon prepares the account.
          if (prepared === 1) hooks.onConversationId?.('thread-2');
          return { ok: true, preparedEnv: {} };
        }
        if (request.kind === 'result') switched = true;
        return { ok: true };
      },
    });

    await vi.waitFor(() => expect(switched).toBe(true));
    expect(plans.map((plan) => plan.conversationId)).toEqual(['thread-2']);
    expect(requests.flatMap((request) => (request.kind === 'signals'
      ? []
      : [request.kind === 'prepare_switch' ? `prepare ${request.conversationId}` : request.kind]))).toEqual([
      'prepare thread-1',
      'abort_switch',
      'prepare thread-2',
      'commit_switch',
      'result',
    ]);
  });

  it('plans the next child only with the account\'s newest settings, and looks at the terminal again after the wait', async () => {
    const settings = createDeferred<void>();
    const order: string[] = [];
    let typedAt = 0;
    const { plans, banner, requests } = codexOnAccountA({
      conversationId: 'thread-1',
      lastInputAt: () => typedAt,
      accountSettingsSynced: async () => {
        order.push('settings asked');
        await settings.promise;
        order.push('settings there');
      },
      daemon: (request) => {
        order.push(request.kind);
        if (request.kind === 'signals') return plans.length === 0 ? toAccountB('low') : NO_SWITCH;
        return request.kind === 'prepare_switch' ? { ok: true, preparedEnv: {} } : { ok: true };
      },
    });

    await vi.waitFor(() => expect(order).toContain('settings asked'));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(plans).toEqual([]);
    // The user types while the settings are still on their way: the switch waits for them again.
    typedAt = NOW;
    settings.resolve();
    await vi.waitFor(() => expect(banner()).toMatchObject({ state: 'waiting', waitingFor: 'input' }));
    expect(plans).toEqual([]);
    expect(requests.map((request) => request.kind)).toContain('abort_switch');

    typedAt = NOW - 60_000;
    await vi.waitFor(() => expect(banner()).toMatchObject({ state: 'switched', toAccountId: 'p-b' }));
    expect(order.slice(0, order.indexOf('settings asked') + 1).filter((step) => step !== 'signals')).toEqual(['prepare_switch', 'settings asked']);
  });

  // Without a terminal of its own, as here, only Linux tells a process that left the CLI's.
  it.runIf(process.platform === 'linux').each([
    { installed: 'as a program', start: (codex: string) => `exec ${codex}` },
    { installed: 'by npm, as a script that runs the program', start: (codex: string) => `${codex}; true` },
  ])('asks about a command left running in the background, not about a helper of a CLI installed $installed', async ({ start }) => {
    const bin = await mkdtemp(join(tmpdir(), 'codex-program-'));
    stops.push(() => rm(bin, { recursive: true, force: true }));
    await symlink('/bin/sh', join(bin, 'codex'));
    // Claude Code and Codex start a command cut off from their terminal, their MCP servers in it.
    const cli = spawnDetachedTestProcess('sh', ['-c', start(join(bin, 'codex'))], { stdio: ['pipe', 'ignore', 'ignore'] });
    stops.push(async () => void process.kill(-cli.pid!, 'SIGKILL'));
    const enter = (line: string) => new Promise((resolve) => {
      cli.stdin!.write(`${line}\n`);
      setTimeout(resolve, 150);
    });
    // The first turn starts one before anybody has looked at the CLI.
    await enter('sleep 301 & setsid sleep 302 & command=$!');
    const { requests, firstChildHooks, banner } = codexOnAccountA({
      conversationId: 'thread-1',
      pid: cli.pid,
      daemon: (request) => {
        if (request.kind === 'signals') return request.limitHit ? toAccountB('exhausted') : NO_SWITCH;
        return request.kind === 'prepare_switch' ? { ok: true, preparedEnv: {} } : { ok: true };
      },
    });
    await vi.waitFor(() => expect(requests).not.toEqual([]));

    // Codex starts its MCP servers again for each new conversation.
    await enter('sleep 301 &');
    firstChildHooks.onLimitHit?.(NOW);
    await vi.waitFor(() => expect(banner()).toMatchObject({ state: 'needs_confirmation' }));
    // One started by `npx` goes by another command line once it runs.
    await enter('sleep 303 & kill $command');
    await vi.waitFor(() => expect(banner()).toMatchObject({ state: 'switched', toAccountId: 'p-b' }));
  });

  it('asks when it cannot tell what the CLI runs in the background', async () => {
    const noCommands = await mkdtemp(join(tmpdir(), 'no-commands-'));
    stops.push(() => rm(noCommands, { recursive: true, force: true }));
    vi.stubEnv('PATH', noCommands);
    const { requests, banner } = codexOnAccountA({
      conversationId: 'thread-1',
      pid: process.pid,
      daemon: (request) => (request.kind === 'signals' ? toAccountB('low') : { ok: true }),
    });

    await vi.waitFor(() => expect(banner()).toMatchObject({ state: 'needs_confirmation' }));
    expect(requests.map((request) => request.kind)).not.toContain('prepare_switch');
  });

  it('waits while the terminal shows a conversation that is not found yet', async () => {
    const { plans, firstChildHooks, banner } = codexOnAccountA({
      conversationId: 'thread-1',
      daemon: (request) => (request.kind === 'signals' && plans.length === 0 ? toAccountB('low') : NO_SWITCH),
    });
    firstChildHooks.onConversationId?.(null);

    await vi.waitFor(() => expect(banner()).toMatchObject({ state: 'waiting', waitingFor: 'conversation' }));
    expect(plans).toEqual([]);

    firstChildHooks.onConversationId?.('thread-2');
    await vi.waitFor(() => expect(plans.map((plan) => plan.conversationId)).toEqual(['thread-2']));
  });

  it('goes on with the conversation the CLI had a turn refused in, unless the user does something since', async () => {
    let typedAt = NOW - 1_000;
    const { requests, firstChildHooks } = codexOnAccountA({
      conversationId: 'thread-1',
      lastInputAt: () => typedAt,
      daemon: () => NO_SWITCH,
    });
    const lastSignals = () => requests.filter((request) => request.kind === 'signals').at(-1);
    firstChildHooks.onConversationId?.('thread-2');
    firstChildHooks.onLimitHit?.(NOW);
    await vi.waitFor(() => expect(lastSignals()).toMatchObject({ limitHit: true, conversationId: 'thread-2' }));

    firstChildHooks.onConversationId?.('thread-3');
    await vi.waitFor(() => expect(lastSignals()).toMatchObject({ limitHit: false, conversationId: 'thread-3' }));

    firstChildHooks.onLimitHit?.(NOW);
    await vi.waitFor(() => expect(lastSignals()).toMatchObject({ limitHit: true, conversationId: 'thread-3' }));
    typedAt = NOW + 1_000;
    await vi.waitFor(() => expect(lastSignals()).toMatchObject({ limitHit: false, conversationId: 'thread-3' }));
  });

  it('has the account looked at also when the user did something before the refusal was read, and does not go on then', async () => {
    const { requests, plans, firstChildHooks } = codexOnAccountA({
      conversationId: 'thread-1',
      // Such as scrolling through what Codex said, or opening a conversation another terminal just had refused.
      lastInputAt: () => NOW - 10_000,
      daemon: (request) => {
        if (request.kind === 'signals') return request.limitHit ? toAccountB('exhausted', 'Continue.') : NO_SWITCH;
        return request.kind === 'prepare_switch' ? { ok: true, preparedEnv: {} } : { ok: true };
      },
    });
    await vi.waitFor(() => expect(requests).not.toHaveLength(0));
    firstChildHooks.onLimitHit?.(NOW - 11_000);
    await vi.waitFor(() => expect(plans).toHaveLength(1));
    expect(plans[0]).toMatchObject({ conversationId: 'thread-1', firstPrompt: null });
    expect(requests.filter((request) => request.kind === 'signals' && request.limitHit)).toHaveLength(1);
  });

  it('is done with a limit that is over when the account wants nothing typed, but not with a turn refused meanwhile', async () => {
    let clock = NOW;
    let isRefusedMeanwhile = true;
    const { signals, typed, firstChildHooks } = codexOnAccountA({
      conversationId: 'thread-1',
      now: () => clock,
      daemon: (request, hooks) => {
        if (request.kind !== 'signals' || !request.limitHit) return NO_SWITCH;
        if (isRefusedMeanwhile) hooks.onLimitHit?.(NOW + 1);
        isRefusedMeanwhile = false;
        return RECOVERED;
      },
    });
    const limitSignals = () => signals().filter((request) => request.kind === 'signals' && request.limitHit);
    await vi.waitFor(() => expect(signals()).not.toHaveLength(0));
    firstChildHooks.onLimitHit?.(NOW);
    await vi.waitFor(() => expect(limitSignals()).toHaveLength(1));
    clock += 6_000;
    await vi.waitFor(() => expect(limitSignals()).toHaveLength(2));
    await vi.waitFor(() => expect(signals().at(-1)).toMatchObject({ limitHit: false }));
    expect(typed).toEqual([]);
  });

  it('tells of a turn refused while the daemon answers about the last one, whatever the user typed since', async () => {
    let clock = NOW;
    let typedAt = 0;
    let answers = 0;
    const { signals, firstChildHooks } = codexOnAccountA({
      conversationId: 'thread-1',
      now: () => clock,
      lastInputAt: () => typedAt,
      daemon: (request, hooks) => {
        if (request.kind === 'signals' && request.limitHit) {
          answers += 1;
          if (answers === 1) {
            hooks.onLimitHit?.(NOW + 1);
            typedAt = NOW + 2_000;
          }
        }
        return NO_SWITCH;
      },
    });
    await vi.waitFor(() => expect(signals()).not.toHaveLength(0));
    firstChildHooks.onLimitHit?.(NOW);
    await vi.waitFor(() => expect(answers).toBe(1));
    clock += 6_000;
    await vi.waitFor(() => expect(answers).toBe(2));
    await vi.waitFor(() => expect(signals().at(-1)).toMatchObject({ limitHit: false }));
  });

  it('takes the limit dialog that stays open after the limit for nothing new, but one that opens again', async () => {
    let clock = NOW;
    let limitDialogOpen = true;
    const { signals } = codexOnAccountA({
      conversationId: 'thread-1',
      now: () => clock,
      screen: () => ({ limitDialogOpen }),
      daemon: (request) => (request.kind === 'signals' && request.limitHit ? RECOVERED : NO_SWITCH),
    });
    const limitSignals = () => signals().filter((request) => request.kind === 'signals' && request.limitHit);
    const someLooks = () => new Promise((resolve) => setTimeout(resolve, 50));
    await vi.waitFor(() => expect(limitSignals()).toHaveLength(1));
    await vi.waitFor(() => expect(signals().at(-1)).toMatchObject({ limitHit: false }));
    clock += 6_000;
    await someLooks();
    expect(limitSignals()).toHaveLength(1);

    limitDialogOpen = false;
    await someLooks();
    limitDialogOpen = true;
    await vi.waitFor(() => expect(limitSignals()).toHaveLength(2));
  });

  it('stays with an account whose Codex still reads a long conversation when the time to start is over', async () => {
    const { plans, requests, banner } = codexOnAccountA({
      conversationId: 'thread-1',
      childStarts: false,
      daemon: (request) => (request.kind === 'signals' && plans.length === 0 ? toAccountB('low') : NO_SWITCH),
    });

    await vi.waitFor(() => expect(banner()).toMatchObject({ state: 'switched', toAccountId: 'p-b' }));
    expect(plans).toHaveLength(1);
    expect(requests.filter((request) => request.kind === 'result')).toMatchObject([{ outcome: 'switched' }]);
  });

  it('says that it could not switch once the daemon gives up on the account the user chose, not while that may still work', async () => {
    const shownBefore: unknown[] = [];
    const { plans, banner } = codexOnAccountA({
      conversationId: 'thread-1',
      chosenAtMs: 100,
      daemon: (request) => {
        if (request.kind === 'signals') return shownBefore.length < 2 ? toAccountB('manual') : NO_SWITCH;
        if (request.kind !== 'prepare_switch') return { ok: true };
        shownBefore.push(banner()?.state);
        // The relay is away for a moment; then the account turns out not to work on this machine.
        return shownBefore.length === 1
          ? { ok: false, errorCode: 'accounts_unreadable' }
          : { ok: false, errorCode: 'Claude Code is too old.', handledAssignedAtMs: 100 };
      },
    });

    await vi.waitFor(() => expect(banner()).toMatchObject({
      state: 'failed', failure: 'target_start_failed', reason: 'manual', fromAccountId: 'p-a', toAccountId: 'p-b', handledAssignedAtMs: 100,
    }));
    expect(shownBefore).toHaveLength(2);
    expect(shownBefore).not.toContain('failed');
    expect(plans).toEqual([]);
  });

  it('says that it could not switch when no CLI can be started on the account the user chose, and does not try again', async () => {
    const { requests, plans, banner } = codexOnAccountA({
      conversationId: 'thread-1',
      chosenAtMs: 100,
      canPlan: () => false,
      // The daemon asks for what the user chose until it is told that this has been seen to.
      daemon: (request) => {
        if (request.kind === 'signals') return (request.handledAssignedAtMs ?? 0) < 100 ? toAccountB('manual') : NO_SWITCH;
        return request.kind === 'prepare_switch' ? { ok: true, preparedEnv: {} } : { ok: true };
      },
    });

    await vi.waitFor(() => expect(requests.at(-1)).toMatchObject({ kind: 'signals', handledAssignedAtMs: 100 }));
    expect(banner()).toMatchObject({
      state: 'failed', failure: 'target_start_failed', reason: 'manual', fromAccountId: 'p-a', toAccountId: 'p-b', handledAssignedAtMs: 100,
    });
    expect(plans).toHaveLength(1);
  });

  it('keeps the CLI that runs when the next one cannot be started, and tries again', async () => {
    let switched = false;
    const { requests, banner } = codexOnAccountA({
      conversationId: 'thread-1',
      canPlan: (nth) => nth > 1,
      daemon: (request) => {
        if (request.kind === 'result') switched = request.outcome === 'switched';
        if (request.kind === 'signals') return switched ? NO_SWITCH : toAccountB('low');
        return request.kind === 'prepare_switch' ? { ok: true, preparedEnv: {} } : { ok: true };
      },
    });

    await vi.waitFor(() => expect(banner()).toMatchObject({ state: 'switched', toAccountId: 'p-b' }));
    expect(requests.flatMap((request) => (request.kind === 'signals' ? [] : [request.kind === 'result' ? request.outcome : request.kind])))
      .toEqual(['prepare_switch', 'abort_switch', 'abandoned', 'prepare_switch', 'commit_switch', 'switched']);
  });

  it('tells a child that does not start whether the switcher is still taking care of it', async () => {
    let duringSwitch: boolean | undefined;
    const { plans, banner } = codexOnAccountA({
      conversationId: 'thread-1',
      childStarts: false,
      asksToSignIn: () => plans.length > 0,
      daemon: (request) => {
        if (request.kind === 'signals' && plans.length === 0) return toAccountB('low');
        // The other account did not start, and there is no account to go back to.
        if (request.kind === 'result') duringSwitch ??= plans[0]!.isSwitchInProgress?.();
        return NO_SWITCH;
      },
    });

    await vi.waitFor(() => expect(banner()).toMatchObject({ state: 'failed', failure: 'source_start_failed' }));
    expect(duringSwitch).toBe(true);
    await vi.waitFor(() => expect(plans[0]!.isSwitchInProgress?.()).toBe(false));
  });
});
