import {
  TERMINAL_ACCOUNT_ASSIGN_RPC_METHOD,
  TERMINAL_ACCOUNT_SWITCH_CONFIRM_RPC_METHOD,
  type TerminalAccountSessionRequestV1,
  type TerminalAccountSessionResponseV1,
  type TerminalRuntimeAccountSelectionV1,
} from '@piggercode/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fakeServerSession } from './nativeTerminalSession.testkit';
import type { OwnTerminalPane } from './ownTerminalPane';
import type { NativeTerminalCliControl, NativeTerminalCliSpec } from './runNativeTerminalSession';
import {
  createTerminalConnectedAccountSwitcher,
  type TerminalChildPlan,
  type TerminalScreenInspection,
} from './terminalConnectedAccountSwitcher';

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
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
      typeLine: async () => true,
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
      typeLine: async () => true,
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
      typeLine: async () => true,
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
    let captureReads = 0;
    const clock = { now: 1_800_000_000_000 };
    const pane: OwnTerminalPane = {
      readScreen: async () => '› draft text',
      readCapture: async () => {
        captureReads += 1;
        return { text: '› draft text', styledText: '› draft text', hostKind: 'tmux', capturedAtMs: clock.now };
      },
      typeLine: async () => true,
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
      readLastInputAt: async () => 0,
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
    const afterFirst = captureReads;
    clock.now += 500;
    await new Promise((r) => setTimeout(r, 30));
    expect(captureReads - afterFirst).toBe(1);
  });
});
