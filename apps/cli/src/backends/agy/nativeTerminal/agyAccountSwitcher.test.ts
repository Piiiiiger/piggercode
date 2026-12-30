import {
  AGY_ACCOUNT_ASSIGN_RPC_METHOD,
  type AgyAccountSessionRequestV1,
  type AgyAccountSessionResponseV1,
} from '@piggercode/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fakeServerSession } from '@/terminal/nativeTerminal/nativeTerminalSession.testkit';
import type { OwnTerminalPane } from '@/terminal/nativeTerminal/ownTerminalPane';
import type { NativeTerminalCliControl, NativeTerminalCliSpec } from '@/terminal/nativeTerminal/runNativeTerminalSession';

import { createAgySessionSwitcher, type AgyChildPlan } from './agyAccountSwitcher';
import type { AgyStateFields } from './agyNativeTerminal';

const ESC = '\u001b';
const RULE = '─'.repeat(100);
const EMPTY_BOX = [`header`, RULE, `${ESC}[94m>${ESC}[39m ${ESC}[90mAuto mode: edits & safe commands auto-approved`, `${ESC}[90m${RULE}`, '? for shortcuts'].join('\n');
const DRAFT_BOX = [`header`, RULE, `${ESC}[94m>${ESC}[39m half a message`, `${ESC}[90m${RULE}`, '? for shortcuts'].join('\n');
/** agy prints its notice above the input box; the id counts up through a conversation's refusals. */
const withNotice = (box: string, ...steps: number[]): string => box.replace('header', ['header', ...(steps.length > 0 ? steps : [1]).flatMap((step) => [
  '⚠ You\'ve reached your Google AI Pro quota limit. Resets 5:34 AM.',
  `Error ID: 6f1c2a9e-1b2c-4d5e-8f90-0a1b2c3d4e5f-${step}`,
  '',
])].join('\n'));
/** With the notice agy opens a menu under the input box, which gets what is typed until it is closed. */
const withMenu = (box: string): string => box.replace('? for shortcuts', ['Quota limit reached  (Google AI Pro)', '', '> Switch model', '  Not now'].join('\n'));
const CONTINUE = 'Usage limits are lifted. Continue where you left off.';
const CONVERSATION = '6f1c2a9e-1b2c-4d5e-8f90-0a1b2c3d4e5f';

const IDLE: AgyStateFields = { conversationId: CONVERSATION, modelId: null, activity: { kind: 'idle' }, agentState: 'idle' };
const WORKING: AgyStateFields = { conversationId: CONVERSATION, modelId: null, activity: { kind: 'working' }, agentState: 'working' };

const SWITCH_TO_B: AgyAccountSessionResponseV1 = {
  ok: true,
  decision: {
    action: 'switch',
    request: { requestId: 'r1', toAccountId: 'b', toAccountHomeDir: '/logins/b', reason: 'exhausted' },
    continuationPrompt: CONTINUE,
  },
};

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()));
});

/** The runner around the switcher: the session, the terminal's pane, the daemon, and agy processes that start or fail. */
function harness(options: Readonly<{
  account?: string;
  requestedModelId?: string;
  /** The conversation the first agy opens; null for a new one. */
  opens?: string | null;
  pane?: 'present' | 'none';
  /** Whether each replacement agy shows its first state, in order. */
  startsOk?: readonly boolean[];
  /** What each replacement agy does, in order: starts, never starts, or shows its sign-in screen. */
  outcomes?: ReadonlyArray<'ok' | 'fail' | 'auth' | 'wedged' | 'prep'>;
  /** Whether there is an agy to start at all, for the how-manieth start; `daemonAsks` is what the daemon asks for until told that it is done. */
  canPlan?: (nth: number) => boolean;
  daemonAsks?: (request: AgyAccountSessionRequestV1) => AgyAccountSessionResponseV1;
  /** The login the daemon picks when asked again. */
  next?: Readonly<{ accountId: string; homeDir: string | null }> | null;
  /** What the session falls back to; null once the real home joined the logins. */
  fallback?: Readonly<{ accountId: string; homeDir: string | null }> | null;
  /** Whether the source login was removed while a quota switch target was starting. */
  sourceRemovedDuringSwitch?: boolean;
}> = {}) {
  const server = fakeServerSession();
  const clock = { now: 1_800_000_000_000 };
  const requests: AgyAccountSessionRequestV1[] = [];
  const daemon = { signals: { ok: true, decision: { action: 'none' } } as AgyAccountSessionResponseV1, confirmValid: true };
  const screen = { text: EMPTY_BOX };
  const typed: string[] = [];
  /** What Escape does to agy, and how often it was pressed. */
  const escape = { act: () => undefined as void, presses: 0 };
  const pane: OwnTerminalPane | null = options.pane === 'none' ? null : {
    readScreen: async () => screen.text,
    typeLine: async (text) => {
      typed.push(text);
      return { success: true };
    },
    pressEscape: async () => {
      escape.presses += 1;
      escape.act();
      return true;
    },
    clear: async () => true,
  };
  const input = { lastInputAt: 0 as number | null };
  const ending = { value: false };
  const plans: AgyChildPlan[] = [];
  const settles: Array<ReturnType<typeof vi.fn>> = [];
  let replacements = 0;
  const control: NativeTerminalCliControl = {
    session: server.session,
    current: () => ({ exited: new Promise(() => undefined), started: Promise.resolve(true), isRunning: () => true, settle: () => undefined }),
    replace: vi.fn(async (_spec: NativeTerminalCliSpec) => {
      const plan = plans[plans.length - 1]!;
      const outcome = options.outcomes?.[replacements] ?? ((options.startsOk ?? [true])[replacements] ?? true ? 'ok' : 'fail');
      const ok = outcome === 'ok';
      replacements += 1;
      if (outcome === 'prep') return { kind: 'failed' as const };
      if (outcome === 'auth') plan.hooks.onAuthenticating();
      if (ok) {
        plan.hooks.onStarted();
        plan.hooks.onState(IDLE);
      }
      const settle = vi.fn();
      settles.push(settle);
      return {
        kind: 'running' as const,
        cli: {
          exited: new Promise<number>(() => undefined),
          // On its sign-in screen agy never exits and never shows a ready state.
          started: outcome === 'auth' || outcome === 'wedged' ? new Promise<boolean>(() => undefined) : Promise.resolve(ok),
          isRunning: () => true,
          settle,
        },
      };
    }),
    readLastInputAt: async () => input.lastInputAt,
    isEnding: () => ending.value,
  };
  const { switcher, firstChildHooks } = createAgySessionSwitcher({
    runnerKey: 'runner-1',
    launchModelId: null,
    requestedModelId: options.requestedModelId ?? null,
    initialAccount: { accountId: options.account ?? 'default', homeDir: options.account && options.account !== 'default' ? `/logins/${options.account}` : null },
    initialConversationId: options.opens === undefined ? 'resume-1' : options.opens,
    initialFirstPrompt: 'first prompt',
    chooseAccount: async () => (options.next === undefined ? { accountId: 'default', homeDir: null } : options.next),
    fallbackAccount: options.fallback === undefined ? { accountId: 'default', homeDir: null } : options.fallback,
    sendToDaemon: async (request) => {
      requests.push(request);
      if (request.kind === 'signals') return options.daemonAsks?.(request) ?? daemon.signals;
      if (request.kind === 'confirm') return { ok: true, valid: daemon.confirmValid };
      // Once told how it went, the daemon has nothing more to ask.
      if (request.kind === 'result') {
        daemon.signals = { ok: true, decision: { action: 'none' } };
        if (request.outcome === 'target_failed' && options.sourceRemovedDuringSwitch) {
          return { ok: true, sourceRemoved: true };
        }
      }
      return { ok: true };
    },
    pane,
    buildChild: (plan) => {
      plans.push(plan);
      if (options.canPlan?.(plans.length) === false) throw new Error('agy is gone.');
      return { cli: { command: 'agy', args: [] }, env: {}, follow: () => async () => undefined };
    },
    now: () => clock.now,
    tickMs: 5,
    startupMs: 40,
  });
  stops.push(switcher.start(control));
  return {
    server,
    clock,
    requests,
    daemon,
    screen,
    typed,
    escape,
    input,
    ending,
    plans,
    settles,
    control,
    firstChildHooks,
    /** agy on the first login showed its state. */
    state: (fields: AgyStateFields) => firstChildHooks.onState(fields),
    started: () => firstChildHooks.onStarted(),
    banner: () => server.metadata().agyAccountSwitchV1,
    signals: () => requests.filter((request) => request.kind === 'signals'),
    kinds: () => requests.map((request) => request.kind),
    replaced: () => (control.replace as ReturnType<typeof vi.fn>).mock.calls.length,
  };
}

describe('the agy login on the session', () => {
  it('records the login agy runs on once it started, and says sudo is unavailable on a login other than the default', async () => {
    const onDefault = harness();
    onDefault.started();
    await vi.waitFor(() => expect(onDefault.server.metadata().agyAccountId).toBe('default'));
    expect(onDefault.banner()).toBeUndefined();

    const onB = harness({ account: 'b' });
    expect(onB.server.metadata().agyAccountId).toBeUndefined();
    onB.started();
    await vi.waitFor(() => expect(onB.server.metadata().agyAccountId).toBe('b'));
    expect(onB.banner()).toMatchObject({ v: 1, state: 'none', sudoUnavailable: true });
  });

  it('tells the daemon what agy shows: the login, the process, the conversation and the model it was started with', async () => {
    const h = harness({ account: 'b' });
    h.started();
    h.state(IDLE);
    await vi.waitFor(() => expect(h.signals()).not.toHaveLength(0));
    expect(h.signals()[0]).toEqual({
      kind: 'signals',
      runnerKey: 'runner-1',
      accountId: 'b',
      childEpoch: 1,
      modelId: null,
      conversationId: CONVERSATION,
      limitHit: false,
    });
  });

  it('tells the daemon which model a login must offer for the session to move there', async () => {
    const h = harness({ account: 'b', requestedModelId: 'gemini-4-neon-high' });
    h.started();
    h.state({ ...IDLE, modelId: 'Gemini Neon (High)' });
    await vi.waitFor(() => expect(h.signals()).not.toHaveLength(0));
    expect(h.signals()[0]).toMatchObject({ modelId: 'Gemini Neon (High)', requestedModelId: 'gemini-4-neon-high' });
  });

  it('says nothing to the daemon before agy showed a state it can read', async () => {
    const h = harness();
    h.started();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(h.requests).toEqual([]);
  });
});

describe('when a switch is safe', () => {
  async function waiting(h: ReturnType<typeof harness>) {
    h.daemon.signals = SWITCH_TO_B;
    h.started();
    await vi.waitFor(() => expect(h.banner()).toBeDefined());
  }

  type Harness = ReturnType<typeof harness>;
  it.each<[string, (h: Harness) => void, string]>([
    ['agy is working', (h) => h.state(WORKING), 'idle'],
    ['agy waits for a confirmation', (h) => h.state({ ...IDLE, activity: { kind: 'waiting', on: 'permission' } }), 'idle'],
    ['the conversation is not known', (h) => h.state({ ...IDLE, conversationId: null }), 'conversation'],
    ['someone typed a moment ago', (h) => { h.state(IDLE); h.input.lastInputAt = h.clock.now - 1_000; }, 'input'],
    ['the input box holds a draft', (h) => { h.state(IDLE); h.screen.text = DRAFT_BOX; }, 'draft'],
    ['typing cannot be read', (h) => { h.state(IDLE); h.input.lastInputAt = null; }, 'unknown_input'],
    ['no input box is on screen', (h) => { h.state(IDLE); h.screen.text = 'Run this command?'; }, 'unknown_input'],
  ])('waits, and says what for, when %s', async (_name, arrange, waitingFor) => {
    const h = harness();
    arrange(h);
    await waiting(h);
    await vi.waitFor(() => expect(h.banner()).toMatchObject({ state: 'waiting', toAccountId: 'b', reason: 'exhausted', waitingFor }));
    expect(h.replaced()).toBe(0);
  });

  it('does not switch without a pane to read the input box from', async () => {
    const h = harness({ pane: 'none' });
    h.state(IDLE);
    await waiting(h);
    await vi.waitFor(() => expect(h.banner()).toMatchObject({ state: 'waiting', waitingFor: 'unknown_input' }));
    expect(h.replaced()).toBe(0);
  });

  it('asks the daemon again right before it stops agy, and stops, starts on the target with the conversation, and says so', async () => {
    const h = harness();
    h.state(IDLE);
    await waiting(h);
    await vi.waitFor(() => expect(h.banner()).toMatchObject({ state: 'switched', fromAccountId: 'default', toAccountId: 'b', reason: 'exhausted' }));
    expect(h.kinds().indexOf('confirm')).toBeGreaterThan(h.kinds().indexOf('signals'));
    expect(h.kinds().indexOf('confirm')).toBeLessThan(h.kinds().indexOf('result'));
    expect(h.requests).toContainEqual({ kind: 'result', runnerKey: 'runner-1', requestId: 'r1', outcome: 'switched' });
    expect(h.plans).toHaveLength(1);
    expect(h.plans[0]).toMatchObject({ accountId: 'b', accountHomeDir: '/logins/b', conversationId: CONVERSATION, childEpoch: 2, firstPrompt: null });
    expect(h.replaced()).toBe(1);
    await vi.waitFor(() => expect(h.server.metadata().agyAccountId).toBe('b'));
    expect(h.banner()).toMatchObject({ sudoUnavailable: true });
    expect(h.settles[0]).toHaveBeenCalled();
  });

  it('does not stop agy when the daemon no longer wants the request', async () => {
    const h = harness();
    h.daemon.confirmValid = false;
    h.state(IDLE);
    h.daemon.signals = SWITCH_TO_B;
    h.started();
    await vi.waitFor(() => expect(h.kinds()).toContain('confirm'));
    expect(h.replaced()).toBe(0);
  });

  it('waits for a confirmation when background work may be running, and goes on only after the app confirms it', async () => {
    const h = harness();
    h.state({ ...IDLE, activity: { kind: 'idle', background: true } });
    await waiting(h);
    await vi.waitFor(() => expect(h.banner()).toMatchObject({ state: 'needs_confirmation', requestId: 'r1', toAccountId: 'b' }));
    expect(h.replaced()).toBe(0);

    const confirm = h.server.handlers.get('agy.accountSwitch.confirm')!;
    expect(await confirm({ requestId: 'older' })).toEqual({ ok: false, reason: 'stale_request' });
    expect(await confirm({ requestId: 'r1' })).toEqual({ ok: true });
    await vi.waitFor(() => expect(h.banner()).toMatchObject({ state: 'switched' }));
    expect(h.replaced()).toBe(1);
  });

  it('keeps a draft in the way even after the app confirmed the background check', async () => {
    const h = harness();
    h.state({ ...IDLE, activity: { kind: 'idle', background: true } });
    h.screen.text = DRAFT_BOX;
    await waiting(h);
    await vi.waitFor(() => expect(h.banner()).toMatchObject({ state: 'waiting', waitingFor: 'draft' }));
    expect(await h.server.handlers.get('agy.accountSwitch.confirm')!({ requestId: 'r1' })).toEqual({ ok: true });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.replaced()).toBe(0);
  });

  it('refuses a confirmation when no request waits, or the runner cannot read the terminal', async () => {
    const h = harness();
    expect(await h.server.handlers.get('agy.accountSwitch.confirm')!({ requestId: 'r1' })).toEqual({ ok: false, reason: 'no_request' });
    const noPane = harness({ pane: 'none' });
    expect(await noPane.server.handlers.get('agy.accountSwitch.confirm')!({ requestId: 'r1' })).toEqual({ ok: false, reason: 'not_supported' });
  });

  it('puts the old login back on the same conversation when the target does not start, and says it failed', async () => {
    const h = harness({ startsOk: [false, true] });
    h.state(IDLE);
    await waiting(h);
    await vi.waitFor(() => expect(h.banner()).toMatchObject({ state: 'failed', failure: 'target_start_failed', fromAccountId: 'default', toAccountId: 'b' }));
    expect(h.requests).toContainEqual({ kind: 'result', runnerKey: 'runner-1', requestId: 'r1', outcome: 'target_failed' });
    expect(h.plans.map((plan) => [plan.accountId, plan.conversationId, plan.childEpoch, plan.firstPrompt])).toEqual([
      ['b', CONVERSATION, 2, null],
      ['default', CONVERSATION, 3, null],
    ]);
    await vi.waitFor(() => expect(h.server.metadata().agyAccountId).toBe('default'));
  });

  it('keeps the pane and says agy failed to start when the old login does not start either', async () => {
    const h = harness({ startsOk: [false, false] });
    h.state(IDLE);
    await waiting(h);
    await vi.waitFor(() => expect(h.banner()).toMatchObject({ state: 'failed', failure: 'source_start_failed' }));
    expect(h.requests).toContainEqual({ kind: 'result', runnerKey: 'runner-1', requestId: 'r1', outcome: 'source_failed' });
    // The session is handed back to the runner either way: no automatic end here.
    expect(h.settles.at(-1)).toHaveBeenCalled();
  });

  it('reports the request as abandoned when the app stops the session during the switch', async () => {
    const h = harness();
    (h.control.replace as ReturnType<typeof vi.fn>).mockImplementation(async () => ({ kind: 'ended' as const }));
    h.state(IDLE);
    h.daemon.signals = SWITCH_TO_B;
    h.started();
    await vi.waitFor(() => expect(h.requests).toContainEqual({ kind: 'result', runnerKey: 'runner-1', requestId: 'r1', outcome: 'abandoned' }));
    expect(h.banner()?.state).not.toBe('switched');
  });
});

describe('the continuation after a limit', () => {
  /** agy worked, then its quota notice appeared. */
  async function cutOff(h: ReturnType<typeof harness>) {
    h.started();
    h.state(IDLE);
    await vi.waitFor(() => expect(h.signals()).not.toHaveLength(0));
    h.state(WORKING);
    h.screen.text = withNotice(EMPTY_BOX);
    h.state(IDLE);
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ limitHit: true }));
  }

  it('is sent with the relaunch only when the last turn was cut off by the limit', async () => {
    const h = harness();
    await cutOff(h);
    h.daemon.signals = SWITCH_TO_B;
    h.clock.now += 6_000;
    await vi.waitFor(() => expect(h.plans).toHaveLength(1));
    expect(h.plans[0]!.firstPrompt).toBe(CONTINUE);
  });

  it('is not sent when the switch is an early one, with no notice on screen', async () => {
    const h = harness();
    h.started();
    h.state(IDLE);
    h.daemon.signals = { ok: true, decision: { ...(SWITCH_TO_B as { decision: object }).decision, request: { requestId: 'r2', toAccountId: 'b', toAccountHomeDir: '/logins/b', reason: 'low' } } } as AgyAccountSessionResponseV1;
    await vi.waitFor(() => expect(h.plans).toHaveLength(1));
    expect(h.plans[0]!.firstPrompt).toBeNull();
  });

  it('does not take a notice of the conversation\'s history for a new limit', async () => {
    const h = harness();
    // The reopened conversation shows an old notice before agy has run a turn.
    h.screen.text = withNotice(EMPTY_BOX);
    h.started();
    h.state(IDLE);
    await vi.waitFor(() => expect(h.signals()).not.toHaveLength(0));
    h.state(WORKING);
    h.state(IDLE);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.signals().every((request) => request.kind === 'signals' && request.limitHit === false)).toBe(true);
  });

  it('follows a refusal of the first turn, whether agy was first seen working or only after it', async () => {
    // agy draws the notice, a moment later its menu, and only then its state names the new conversation.
    const fresh = harness({ opens: null });
    fresh.screen.text = withNotice(EMPTY_BOX);
    fresh.started();
    fresh.state({ ...IDLE, conversationId: null });
    await vi.waitFor(() => expect(fresh.signals()).not.toHaveLength(0));
    fresh.screen.text = withMenu(withNotice(EMPTY_BOX));
    await vi.waitFor(() => expect(fresh.signals().at(-1)).toMatchObject({ limitHit: true }));
    fresh.state(IDLE);
    await vi.waitFor(() => expect(fresh.signals().at(-1)).toMatchObject({ conversationId: CONVERSATION }));
    expect(fresh.signals().at(-1)).toMatchObject({ limitHit: true });

    const reopened = harness();
    reopened.started();
    reopened.state(WORKING);
    await vi.waitFor(() => expect(reopened.signals()).not.toHaveLength(0));
    reopened.screen.text = withNotice(EMPTY_BOX);
    reopened.state(IDLE);
    await vi.waitFor(() => expect(reopened.signals().at(-1)).toMatchObject({ limitHit: true }));

    // Refused before the first look at the reopened conversation: agy opens its menu for a new refusal only.
    const refusedAtOnce = harness();
    refusedAtOnce.screen.text = withMenu(withNotice(EMPTY_BOX));
    refusedAtOnce.started();
    refusedAtOnce.state(IDLE);
    await vi.waitFor(() => expect(refusedAtOnce.signals().at(-1)).toMatchObject({ limitHit: true }));

    // That look came just before the menu.
    const beforeItsMenu = harness();
    beforeItsMenu.screen.text = withNotice(EMPTY_BOX);
    beforeItsMenu.started();
    beforeItsMenu.state(IDLE);
    await vi.waitFor(() => expect(beforeItsMenu.signals().at(-1)).toMatchObject({ limitHit: false }));
    beforeItsMenu.screen.text = withMenu(withNotice(EMPTY_BOX));
    await vi.waitFor(() => expect(beforeItsMenu.signals().at(-1)).toMatchObject({ limitHit: true }));
  });

  it('takes the refusals of a conversation opened in the terminal for its history, and one agy opens its menu for as new', async () => {
    /** `/resume` in agy: another conversation, whose last turn was refused on another day. */
    async function openEarlier(screen: string) {
      const h = harness();
      h.started();
      h.state(IDLE);
      await vi.waitFor(() => expect(h.signals()).not.toHaveLength(0));
      h.state({ ...IDLE, conversationId: 'earlier' });
      h.screen.text = screen;
      await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ conversationId: 'earlier' }));
      await new Promise((resolve) => setTimeout(resolve, 60));
      return h;
    }
    const h = await openEarlier(withNotice(EMPTY_BOX, 7));
    expect(h.signals().at(-1)).toMatchObject({ limitHit: false });
    h.screen.text = withNotice(EMPTY_BOX, 7, 9);
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ limitHit: true }));

    const refusedAtOnce = await openEarlier(withMenu(withNotice(EMPTY_BOX, 7, 9)));
    expect(refusedAtOnce.signals().at(-1)).toMatchObject({ limitHit: true });
  });

  it.each([
    { from: 'another conversation', opens: CONVERSATION },
    { from: 'a terminal nothing was asked in', opens: null },
  ])('takes them for its history too when they are on the screen before the runner has read which conversation it is, coming from $from', async ({ opens }) => {
    const h = harness({ opens });
    // agy writes that it goes to another conversation, and then which one, before anybody reads either.
    const unread: AgyStateFields[] = [];
    h.firstChildHooks.onFollowed?.(async () => {
      const next = unread.shift();
      if (next) h.state(next);
    });
    h.started();
    h.state({ ...IDLE, conversationId: opens });
    await vi.waitFor(() => expect(h.signals()).not.toHaveLength(0));
    const wasLimitHit = () => h.signals().some((request) => request.kind === 'signals' && request.limitHit);

    unread.push({ ...IDLE, conversationId: null }, { ...IDLE, conversationId: 'earlier' });
    h.screen.text = withNotice(EMPTY_BOX, 7);
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ conversationId: 'earlier' }));
    // A long one is drawn only some looks after agy left the last one.
    h.screen.text = EMPTY_BOX;
    unread.push({ ...IDLE, conversationId: null });
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ conversationId: null }));
    unread.push({ ...IDLE, conversationId: 'long' });
    h.screen.text = withNotice(EMPTY_BOX, 8);
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ conversationId: 'long' }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    // Left and opened again: another terminal had it refused meanwhile.
    unread.push({ ...IDLE, conversationId: null });
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ conversationId: null }));
    h.screen.text = withNotice(EMPTY_BOX, 8, 5);
    unread.push({ ...IDLE, conversationId: 'long' });
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ conversationId: 'long' }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(wasLimitHit()).toBe(false);

    h.screen.text = withNotice(EMPTY_BOX, 8, 9);
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ limitHit: true, conversationId: 'long' }));
  });

  it('keeps a refusal agy has its menu open for when it only then learns which conversation that is', async () => {
    const h = harness();
    h.started();
    h.state(IDLE);
    await vi.waitFor(() => expect(h.signals()).not.toHaveLength(0));
    h.screen.text = withMenu(withNotice(EMPTY_BOX, 9));
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ limitHit: true }));
    h.state({ ...IDLE, conversationId: 'next' });
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ limitHit: true, conversationId: 'next' }));

    // Once the menu is closed the user can go to another conversation: the limit was this one's.
    h.screen.text = withNotice(EMPTY_BOX, 9);
    h.state({ ...IDLE, conversationId: 'other' });
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ limitHit: false, conversationId: 'other' }));
  });

  /** The session moves to `b`, whose agy then shows `screen`. */
  async function moved(h: ReturnType<typeof harness>, decision: AgyAccountSessionResponseV1, screen: string) {
    await cutOff(h);
    const replace = vi.mocked(h.control.replace);
    const start = replace.getMockImplementation()!;
    replace.mockImplementation(async (spec) => {
      h.screen.text = screen;
      return start(spec);
    });
    h.daemon.signals = decision;
    h.clock.now += 6_000;
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ accountId: 'b', childEpoch: 2 }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    return h.signals().filter((request) => request.kind === 'signals' && request.childEpoch === 2 && request.limitHit).length > 0;
  }

  it('goes on past a login that refuses the continuation at once', async () => {
    const h = harness();
    expect(await moved(h, SWITCH_TO_B, withMenu(withNotice(EMPTY_BOX, 1, 3)))).toBe(true);
    expect(h.plans[0]!.firstPrompt).toBe(CONTINUE);
  });

  it('takes what the reopened conversation shows for its history, also an older refusal this session had not seen', async () => {
    const byHand = { ok: true, decision: { action: 'switch', request: { requestId: 'r3', toAccountId: 'b', toAccountHomeDir: '/logins/b', reason: 'manual' } } } as const;
    for (const [decision, firstPrompt] of [[SWITCH_TO_B, CONTINUE], [byHand, null]] as const) {
      const h = harness();
      expect(await moved(h, decision, withNotice(EMPTY_BOX, 0, 1))).toBe(false);
      expect(h.plans[0]!.firstPrompt).toBe(firstPrompt);
    }
  });

  it('is forgotten once something is typed, and a notice that stays on screen does not come back', async () => {
    const h = harness();
    await cutOff(h);
    h.clock.now += 10_000;
    h.input.lastInputAt = h.clock.now;
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ limitHit: false }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.signals().at(-1)).toMatchObject({ limitHit: false });
  });

  it('is forgotten when the conversation changes', async () => {
    const h = harness();
    await cutOff(h);
    h.state({ ...IDLE, conversationId: 'another-conversation' });
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ limitHit: false }));
  });

  it('is typed once into the empty input box when the own login recovers first, and not into a draft', async () => {
    const h = harness();
    await cutOff(h);
    h.daemon.signals = { ok: true, decision: { action: 'recovered', continuationPrompt: CONTINUE } };
    h.clock.now += 6_000;
    await vi.waitFor(() => expect(h.typed).toEqual([CONTINUE]));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.typed).toEqual([CONTINUE]);
    expect(h.escape.presses).toBe(0);

    const drafted = harness();
    await cutOff(drafted);
    drafted.screen.text = withNotice(DRAFT_BOX);
    drafted.daemon.signals = { ok: true, decision: { action: 'recovered', continuationPrompt: CONTINUE } };
    const before = drafted.signals().length;
    drafted.clock.now += 6_000;
    await vi.waitFor(() => expect(drafted.signals().length).toBeGreaterThan(before));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(drafted.typed).toEqual([]);
  });

  it('is over with the limit when the account wants nothing typed: the notice that stays says nothing new, the next one does', async () => {
    const h = harness();
    await cutOff(h);
    h.daemon.signals = { ok: true, decision: { action: 'recovered' } };
    h.clock.now += 6_000;
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ limitHit: false }));
    h.clock.now += 6_000;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.signals().at(-1)).toMatchObject({ limitHit: false });
    expect(h.typed).toEqual([]);
    expect(h.escape.presses).toBe(0);

    h.daemon.signals = { ok: true, decision: { action: 'none' } };
    h.screen.text = withNotice(EMPTY_BOX, 9);
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ limitHit: true }));
  });

  /** The own login recovers while agy's menu is open; Escape does `act`. */
  async function recoveredUnderMenu(act: (h: ReturnType<typeof harness>) => void) {
    const h = harness();
    await cutOff(h);
    h.screen.text = withMenu(withNotice(EMPTY_BOX));
    h.escape.act = () => act(h);
    h.daemon.signals = { ok: true, decision: { action: 'recovered', continuationPrompt: CONTINUE } };
    h.clock.now += 6_000;
    await vi.waitFor(() => expect(h.escape.presses).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 60));
    return h;
  }

  it('is typed only once the menu agy opened under its notice is closed', async () => {
    const closed = await recoveredUnderMenu((h) => {
      expect(h.typed).toEqual([]);
      h.screen.text = withNotice(EMPTY_BOX);
    });
    expect(closed.typed).toEqual([CONTINUE]);
    expect(closed.escape.presses).toBe(1);

    expect((await recoveredUnderMenu(() => undefined)).typed).toEqual([]);
  });

  it('is not typed when the user or agy went on while the menu closed', async () => {
    const typedMeanwhile = await recoveredUnderMenu((h) => {
      h.screen.text = withNotice(EMPTY_BOX);
      h.input.lastInputAt = h.clock.now + 1_000;
    });
    expect(typedMeanwhile.typed).toEqual([]);

    const working = await recoveredUnderMenu((h) => {
      h.screen.text = withNotice(EMPTY_BOX);
      h.state(WORKING);
    });
    expect(working.typed).toEqual([]);
  });

  it('is not typed when no turn was cut off', async () => {
    const h = harness();
    h.started();
    h.state(IDLE);
    h.daemon.signals = { ok: true, decision: { action: 'recovered', continuationPrompt: CONTINUE } };
    await vi.waitFor(() => expect(h.signals().length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.typed).toEqual([]);
  });
});

describe('the banner when every login is used up', () => {
  it('shows when the first login recovers, and clears when the daemon has nothing to say', async () => {
    const h = harness();
    h.started();
    h.state(IDLE);
    h.daemon.signals = { ok: true, decision: { action: 'all_exhausted', earliestResetAtMs: 1_800_003_600_000 } };
    await vi.waitFor(() => expect(h.banner()).toMatchObject({ state: 'all_exhausted', earliestResetAtMs: 1_800_003_600_000 }));
    h.daemon.signals = { ok: true, decision: { action: 'none' } };
    h.clock.now += 6_000;
    await vi.waitFor(() => expect(h.banner()).toMatchObject({ state: 'none' }));
  });
});

describe('a login that needs signing in', () => {
  it('counts as a failed target: the old login starts again and the daemon is told the login needs signing in', async () => {
    const h = harness({ outcomes: ['auth', 'ok'] });
    h.state(IDLE);
    h.daemon.signals = SWITCH_TO_B;
    h.started();
    await vi.waitFor(() => expect(h.banner()).toMatchObject({ state: 'failed', failure: 'target_start_failed', toAccountId: 'b' }));
    expect(h.requests).toContainEqual({ kind: 'login_unusable', runnerKey: 'runner-1', accountId: 'b', reason: 'needs_sign_in' });
    expect(h.requests).toContainEqual({ kind: 'result', runnerKey: 'runner-1', requestId: 'r1', outcome: 'target_failed' });
    expect(h.plans.map((plan) => plan.accountId)).toEqual(['b', 'default']);
    expect(h.settles.at(-1)).toHaveBeenCalled();
  });

  it('starts the first agy again on the daemon\'s next pick, with what the session was opened for', async () => {
    const h = harness({ account: 'b', outcomes: ['ok'], next: { accountId: 'c', homeDir: '/logins/c' } });
    h.firstChildHooks.onAuthenticating();
    await vi.waitFor(() => expect(h.plans).toHaveLength(1));
    expect(h.requests).toContainEqual({ kind: 'login_unusable', runnerKey: 'runner-1', accountId: 'b', reason: 'needs_sign_in' });
    expect(h.plans[0]).toMatchObject({ accountId: 'c', accountHomeDir: '/logins/c', conversationId: 'resume-1', firstPrompt: 'first prompt', childEpoch: 2 });
    await vi.waitFor(() => expect(h.settles[0]).toHaveBeenCalled());
  });

  it('falls back to the default login when the daemon has no other pick, and goes on to the next when that pick needs signing in too', async () => {
    const h = harness({ account: 'b', outcomes: ['auth', 'ok'], next: { accountId: 'c', homeDir: '/logins/c' } });
    h.firstChildHooks.onAuthenticating();
    await vi.waitFor(() => expect(h.plans).toHaveLength(2));
    // `c` needed signing in too and the daemon named it again: the default login is the end of the line.
    expect(h.plans.map((plan) => plan.accountId)).toEqual(['c', 'default']);
  });

  it('does not replace the running login if silent auth completes while chooseAccount is in flight', async () => {
    let resolveNext: ((pick: { accountId: string; homeDir: string | null } | null) => void) | null = null;
    const server = fakeServerSession();
    const requests: AgyAccountSessionRequestV1[] = [];
    const replace = vi.fn(async () => ({ kind: 'ended' as const }));
    const { switcher, firstChildHooks } = createAgySessionSwitcher({
      runnerKey: 'rk-late-start',
      launchModelId: null,
      requestedModelId: null,
      initialAccount: { accountId: 'a', homeDir: '/logins/a', entry: 'uid-a' },
      initialConversationId: null,
      initialFirstPrompt: 'hello',
      chooseAccount: () => new Promise((resolve) => {
        resolveNext = resolve;
      }),
      fallbackAccount: null,
      sendToDaemon: async (req) => {
        requests.push(req);
        return { ok: true };
      },
      pane: null,
      buildChild: () => ({ cli: { command: 'agy', args: [] }, env: {}, follow: () => async () => undefined }),
      tickMs: 50,
    });
    const control: NativeTerminalCliControl = {
      session: server.session,
      current: () => ({ exited: new Promise<number>(() => undefined), started: Promise.resolve(true), isRunning: () => true, settle: () => undefined }),
      replace,
      readLastInputAt: async () => 0,
      isEnding: () => false,
    };
    stops.push(switcher.start(control));

    firstChildHooks.onAuthenticating();
    await vi.waitFor(() => expect(resolveNext).not.toBeNull());
    // Silent auth finishes right as the daemon answers with fallback account `b`.
    firstChildHooks.onStarted();
    resolveNext!({ accountId: 'b', homeDir: '/logins/b' });
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(replace).not.toHaveBeenCalled();
    expect(server.metadata().agyAccountId).toBe('a');
  });

  it('lets the authenticating grace window govern a switch target that reached authenticating before startupMs', async () => {
    // Subcase 1: slow SSHFS startup reaches `authenticating` before `startupMs` (35 ms) and finishes silent auth at 60 ms.
    const slowValidServer = fakeServerSession();
    const slowValidPlans: AgyChildPlan[] = [];
    const slowValidRequests: AgyAccountSessionRequestV1[] = [];
    const slowValidDaemon = { signals: SWITCH_TO_B };
    const slowValid = createAgySessionSwitcher({
      runnerKey: 'rk-slow-valid',
      launchModelId: null,
      requestedModelId: null,
      initialAccount: { accountId: 'a', homeDir: '/logins/a' },
      initialConversationId: CONVERSATION,
      initialFirstPrompt: null,
      chooseAccount: async () => null,
      fallbackAccount: null,
      sendToDaemon: async (req) => {
        slowValidRequests.push(req);
        if (req.kind === 'signals') return slowValidDaemon.signals;
        if (req.kind === 'confirm') return { ok: true, valid: true };
        if (req.kind === 'result') slowValidDaemon.signals = { ok: true, decision: { action: 'none' } };
        return { ok: true };
      },
      pane: { readScreen: async () => EMPTY_BOX, typeLine: async () => ({ success: true }), pressEscape: async () => true, clear: async () => true },
      buildChild: (plan) => {
        slowValidPlans.push(plan);
        return { cli: { command: 'agy', args: [] }, env: {}, follow: () => async () => undefined };
      },
      tickMs: 5,
      startupMs: 35,
    });
    const slowValidControl: NativeTerminalCliControl = {
      session: slowValidServer.session,
      current: () => ({ exited: new Promise<number>(() => undefined), started: Promise.resolve(true), isRunning: () => true, settle: () => undefined }),
      replace: vi.fn(async () => {
        const plan = slowValidPlans.at(-1)!;
        let resolveStarted!: (ok: boolean) => void;
        const started = new Promise<boolean>((resolve) => {
          resolveStarted = resolve;
        });
        setTimeout(() => {
          plan.hooks.onState({ conversationId: null, modelId: null, activity: null, agentState: 'authenticating' });
        }, 10);
        setTimeout(() => {
          plan.hooks.onStarted();
          plan.hooks.onState(IDLE);
          resolveStarted(true);
        }, 60);
        return {
          kind: 'running' as const,
          cli: { exited: new Promise<number>(() => undefined), started, isRunning: () => true, settle: vi.fn() },
        };
      }),
      readLastInputAt: async () => 0,
      isEnding: () => false,
    };
    stops.push(slowValid.switcher.start(slowValidControl));
    slowValid.firstChildHooks.onState(IDLE);
    slowValid.firstChildHooks.onStarted();

    await vi.waitFor(() => expect(slowValidServer.metadata().agyAccountSwitchV1).toMatchObject({
      state: 'switched',
      fromAccountId: 'a',
      toAccountId: 'b',
    }));
    expect(slowValidRequests).toContainEqual({ kind: 'result', runnerKey: 'rk-slow-valid', requestId: 'r1', outcome: 'switched' });

    // Subcase 2: slow SSHFS startup reaches `authenticating` before `startupMs` (35 ms) and hits `onAuthenticating` at 60 ms -> reports `needs_sign_in`.
    const slowSignedOutServer = fakeServerSession();
    const slowSignedOutPlans: AgyChildPlan[] = [];
    const slowSignedOutRequests: AgyAccountSessionRequestV1[] = [];
    const slowSignedOutDaemon = { signals: SWITCH_TO_B };
    let signedOutAttempt = 0;
    const slowSignedOut = createAgySessionSwitcher({
      runnerKey: 'rk-slow-signed-out',
      launchModelId: null,
      requestedModelId: null,
      initialAccount: { accountId: 'a', homeDir: '/logins/a' },
      initialConversationId: CONVERSATION,
      initialFirstPrompt: null,
      chooseAccount: async () => null,
      fallbackAccount: null,
      sendToDaemon: async (req) => {
        slowSignedOutRequests.push(req);
        if (req.kind === 'signals') return slowSignedOutDaemon.signals;
        if (req.kind === 'confirm') return { ok: true, valid: true };
        if (req.kind === 'result') slowSignedOutDaemon.signals = { ok: true, decision: { action: 'none' } };
        return { ok: true };
      },
      pane: { readScreen: async () => EMPTY_BOX, typeLine: async () => ({ success: true }), pressEscape: async () => true, clear: async () => true },
      buildChild: (plan) => {
        slowSignedOutPlans.push(plan);
        return { cli: { command: 'agy', args: [] }, env: {}, follow: () => async () => undefined };
      },
      tickMs: 5,
      startupMs: 35,
    });
    const slowSignedOutControl: NativeTerminalCliControl = {
      session: slowSignedOutServer.session,
      current: () => ({ exited: new Promise<number>(() => undefined), started: Promise.resolve(true), isRunning: () => true, settle: () => undefined }),
      replace: vi.fn(async () => {
        const plan = slowSignedOutPlans.at(-1)!;
        signedOutAttempt += 1;
        if (signedOutAttempt === 1) {
          setTimeout(() => {
            plan.hooks.onState({ conversationId: null, modelId: null, activity: null, agentState: 'authenticating' });
          }, 10);
          setTimeout(() => {
            plan.hooks.onAuthenticating();
          }, 60);
          return {
            kind: 'running' as const,
            cli: { exited: new Promise<number>(() => undefined), started: new Promise<boolean>(() => undefined), isRunning: () => true, settle: vi.fn() },
          };
        }
        plan.hooks.onStarted();
        plan.hooks.onState(IDLE);
        return {
          kind: 'running' as const,
          cli: { exited: new Promise<number>(() => undefined), started: Promise.resolve(true), isRunning: () => true, settle: vi.fn() },
        };
      }),
      readLastInputAt: async () => 0,
      isEnding: () => false,
    };
    stops.push(slowSignedOut.switcher.start(slowSignedOutControl));
    slowSignedOut.firstChildHooks.onState(IDLE);
    slowSignedOut.firstChildHooks.onStarted();

    await vi.waitFor(() => expect(slowSignedOutServer.metadata().agyAccountSwitchV1).toMatchObject({
      state: 'failed',
      failure: 'target_start_failed',
      toAccountId: 'b',
    }));
    expect(slowSignedOutRequests).toContainEqual({
      kind: 'login_unusable',
      runnerKey: 'rk-slow-signed-out',
      accountId: 'b',
      reason: 'needs_sign_in',
    });
  });
});

describe('once the real home joined the logins', () => {
  it('starts nothing on the real home: agy stays on the screen of the login that needs signing in', async () => {
    const h = harness({ account: 'b', outcomes: ['auth'], next: { accountId: 'c', homeDir: '/logins/c' }, fallback: null });
    h.firstChildHooks.onAuthenticating();
    await vi.waitFor(() => expect(h.settles[0]).toHaveBeenCalled());
    expect(h.requests).toContainEqual({ kind: 'login_unusable', runnerKey: 'runner-1', accountId: 'c', reason: 'needs_sign_in' });
    expect(h.plans.map((plan) => plan.accountId)).toEqual(['c']);
  });
});

describe('safety of the switch (review round 1)', () => {
  const HEARTBEAT = 6_000;
  async function cutOffFast(h: ReturnType<typeof harness>) {
    h.started();
    h.state(IDLE);
    await vi.waitFor(() => expect(h.signals()).not.toHaveLength(0));
    // A turn so short that no state ever showed it working.
    h.screen.text = withNotice(EMPTY_BOX);
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ limitHit: true }));
  }

  it('takes a notice after a turn too short to be seen working as new, and keeps it when the last input was in the same second', async () => {
    const h = harness();
    h.clock.now = 1_800_000_000_600;
    h.input.lastInputAt = 1_800_000_000_000;
    await cutOffFast(h);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.signals().at(-1)).toMatchObject({ limitHit: true });
  });

  it('does not type the continuation when something was typed while the daemon was answering', async () => {
    const h = harness();
    await cutOffFast(h);
    h.daemon.signals = { ok: true, decision: { action: 'recovered', continuationPrompt: CONTINUE } };
    h.input.lastInputAt = h.clock.now + 5_000;
    h.clock.now += HEARTBEAT;
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ limitHit: false }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.typed).toEqual([]);
  });

  it('does not type the continuation while background work runs', async () => {
    const h = harness();
    await cutOffFast(h);
    h.state({ ...IDLE, activity: { kind: 'idle', background: true } });
    h.daemon.signals = { ok: true, decision: { action: 'recovered', continuationPrompt: CONTINUE } };
    const before = h.signals().length;
    h.clock.now += HEARTBEAT;
    await vi.waitFor(() => expect(h.signals().length).toBeGreaterThan(before));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.typed).toEqual([]);
  });

  it('counts a target that shows nothing in time as failed and starts the old login again', async () => {
    const h = harness({ outcomes: ['wedged', 'ok'] });
    h.state(IDLE);
    h.daemon.signals = SWITCH_TO_B;
    h.started();
    await vi.waitFor(() => expect(h.banner()).toMatchObject({ state: 'failed', failure: 'target_start_failed' }));
    expect(h.requests).toContainEqual({ kind: 'result', runnerKey: 'runner-1', requestId: 'r1', outcome: 'target_failed' });
    expect(h.plans.map((plan) => plan.accountId)).toEqual(['b', 'default']);
  });

  it('reports a stop during the switch as abandoned, not as a failed login', async () => {
    const h = harness({ outcomes: ['fail'] });
    h.ending.value = true;
    h.state(IDLE);
    h.daemon.signals = SWITCH_TO_B;
    h.started();
    await vi.waitFor(() => expect(h.requests).toContainEqual({ kind: 'result', runnerKey: 'runner-1', requestId: 'r1', outcome: 'abandoned' }));
    expect(h.requests.some((request) => request.kind === 'result' && request.outcome === 'target_failed')).toBe(false);
    expect(h.plans).toHaveLength(1);
  });

  it('leaves everything as it was, and blames no login, when the replacement cannot be prepared', async () => {
    const h = harness({ outcomes: ['prep'] });
    h.state(IDLE);
    h.daemon.signals = SWITCH_TO_B;
    h.started();
    await vi.waitFor(() => expect(h.requests).toContainEqual({ kind: 'result', runnerKey: 'runner-1', requestId: 'r1', outcome: 'abandoned' }));
    expect(h.plans).toHaveLength(1);
    // The session still counts as running on its own login.
    expect(h.signals().every((request) => request.kind === 'signals' && request.accountId === 'default')).toBe(true);
  });

  it('goes on with the agy that runs when there is none to start for a moment, and tries again', async () => {
    const h = harness({
      canPlan: (nth) => nth > 1,
      daemonAsks: () => (h.banner()?.state === 'switched' ? { ok: true, decision: { action: 'none' } } : SWITCH_TO_B),
    });
    h.started();
    h.state(IDLE);
    await vi.waitFor(() => expect(h.banner()).toMatchObject({ state: 'switched', toAccountId: 'b' }));
    expect(h.plans.map((plan) => plan.accountId)).toEqual(['b', 'b']);
  });

  it.each([
    ['there is no agy to start', { canPlan: () => false }],
    ['its login cannot be prepared', { outcomes: ['prep', 'prep'] as const }],
  ])('says that it could not switch to the login the user chose when %s, and does not try again', async (_why, broken) => {
    const h = harness({
      ...broken,
      daemonAsks: (request) => (request.kind === 'signals' && request.assignment && (request.handledAssignedAtMs ?? 0) < request.assignment.assignedAtMs
        ? { ok: true, decision: { action: 'switch', request: { requestId: 'r1', toAccountId: 'b', toAccountHomeDir: '/logins/b', reason: 'manual' } } }
        : { ok: true, decision: { action: 'none' } }),
    });
    h.started();
    h.state(IDLE);
    await h.server.handlers.get(AGY_ACCOUNT_ASSIGN_RPC_METHOD)!({ assignment: { v: 1, mode: 'account', accountId: 'b', assignedAtMs: 500 } });
    await vi.waitFor(() => expect(h.signals().at(-1)).toMatchObject({ handledAssignedAtMs: 500 }));
    expect(h.banner()).toMatchObject({ state: 'failed', failure: 'target_start_failed', reason: 'manual', toAccountId: 'b' });
    expect(h.plans).toHaveLength(1);
  });

  it('starts the default login when the pick after a sign-in screen fails for another reason', async () => {
    const h = harness({ account: 'b', outcomes: ['fail', 'ok'], next: { accountId: 'c', homeDir: '/logins/c' } });
    h.firstChildHooks.onAuthenticating();
    await vi.waitFor(() => expect(h.plans).toHaveLength(2));
    expect(h.plans.map((plan) => plan.accountId)).toEqual(['c', 'default']);
  });

  it('never restarts a removed login when its replacement target fails, trying another usable login or failing closed', async () => {
    const moveOffRemoved: AgyAccountSessionResponseV1 = {
      ok: true,
      decision: {
        action: 'switch',
        request: { requestId: 'r-rem', toAccountId: 'b', toAccountHomeDir: '/logins/b', reason: 'removed' },
      },
    };
    const noneLeft = harness({ account: 'a', outcomes: ['fail'], next: null, fallback: null });
    noneLeft.state(IDLE);
    noneLeft.daemon.signals = moveOffRemoved;
    noneLeft.started();
    await vi.waitFor(() => expect(noneLeft.banner()).toMatchObject({ state: 'failed', failure: 'source_start_failed', reason: 'removed' }));
    expect(noneLeft.plans.map((plan) => plan.accountId)).toEqual(['b']);

    const thirdLogin = harness({ account: 'a', outcomes: ['fail', 'ok'], next: { accountId: 'c', homeDir: '/logins/c' }, fallback: null });
    thirdLogin.state(IDLE);
    thirdLogin.daemon.signals = moveOffRemoved;
    thirdLogin.started();
    await vi.waitFor(() => expect(thirdLogin.banner()).toMatchObject({ state: 'switched', fromAccountId: 'a', toAccountId: 'c', reason: 'removed' }));
    expect(thirdLogin.plans.map((plan) => plan.accountId)).toEqual(['b', 'c']);

    // Even a quota switch (`low`) whose source was removed while `b` was starting never restarts `a`, and a wedged second replacement still settles.
    const removedMidSwitch = harness({
      account: 'a',
      outcomes: ['fail', 'wedged'],
      next: { accountId: 'c', homeDir: '/logins/c' },
      fallback: null,
      sourceRemovedDuringSwitch: true,
    });
    removedMidSwitch.state(IDLE);
    removedMidSwitch.daemon.signals = {
      ok: true,
      decision: {
        action: 'switch',
        request: { requestId: 'r-low', toAccountId: 'b', toAccountHomeDir: '/logins/b', reason: 'low' },
      },
    };
    removedMidSwitch.started();
    await vi.waitFor(() => expect(removedMidSwitch.banner()).toMatchObject({
      state: 'failed',
      fromAccountId: 'a',
      reason: 'removed',
      failure: 'source_start_failed',
    }));
    expect(removedMidSwitch.plans.map((plan) => plan.accountId)).toEqual(['b', 'c']);
    expect(removedMidSwitch.settles[1]).toHaveBeenCalled();

    // An empty idle prompt with no `conversationId` yet still moves off a removed login immediately.
    const emptyPromptRemoved = harness({ account: 'a', outcomes: ['ok'], fallback: null });
    emptyPromptRemoved.state({ conversationId: null, modelId: null, activity: { kind: 'idle' }, agentState: 'idle' });
    emptyPromptRemoved.daemon.signals = moveOffRemoved;
    emptyPromptRemoved.started();
    await vi.waitFor(() => expect(emptyPromptRemoved.banner()).toMatchObject({
      state: 'switched',
      fromAccountId: 'a',
      toAccountId: 'b',
      reason: 'removed',
    }));
    expect(emptyPromptRemoved.plans[0]).toMatchObject({ accountId: 'b', conversationId: null, firstPrompt: null });
  });

  it('registers agy.accountSwitch.assign, persists monotonic assignment metadata, and executes manual switch without typing continuation', async () => {
    const h = harness({ account: 'a', outcomes: ['ok'], fallback: null });
    h.state(IDLE);
    h.screen.text = withNotice(EMPTY_BOX);
    h.started();
    h.daemon.signals = {
      ok: true,
      decision: {
        action: 'switch',
        request: { requestId: 'r-man', toAccountId: 'b', toAccountHomeDir: '/logins/b', reason: 'manual' },
        continuationPrompt: CONTINUE,
        handledAssignedAtMs: 500,
      },
    };
    const assignHandler = h.server.handlers.get(AGY_ACCOUNT_ASSIGN_RPC_METHOD)!;
    const assignReply = await assignHandler({
      assignment: { v: 1, mode: 'account', accountId: 'b', assignedAtMs: 500 },
    });
    expect(assignReply).toEqual({ ok: true });
    const staleReply = await assignHandler({
      assignment: { v: 1, mode: 'account', accountId: 'a', assignedAtMs: 400 },
    });
    expect(staleReply).toEqual({ ok: false, reason: 'stale_assignment' });
    await vi.waitFor(() => expect(h.banner()).toMatchObject({
      state: 'switched',
      fromAccountId: 'a',
      toAccountId: 'b',
      reason: 'manual',
      handledAssignedAtMs: 500,
    }));
    expect(h.server.metadata().agyAccountAssignmentV1).toEqual({
      v: 1,
      mode: 'account',
      accountId: 'b',
      assignedAtMs: 500,
    });
    expect(h.plans[0]).toMatchObject({ accountId: 'b', conversationId: CONVERSATION, firstPrompt: null });
  });

  it("reads the tmux screen once per tick while a switch request waits on a draft", async () => {
    let screenReads = 0;
    let ticks = 0;
    const wrappedPane: OwnTerminalPane = {
      readScreen: async () => {
        screenReads += 1;
        return DRAFT_BOX;
      },
      typeLine: async () => ({ success: true }),
      pressEscape: async () => true,
      clear: async () => true,
    };
    // Rebuild switcher with wrappedPane to count per-tick screen reads
    const server = fakeServerSession();
    const clock = { now: 1_800_000_000_000 };
    const daemon = { signals: SWITCH_TO_B };
        const { switcher, firstChildHooks } = createAgySessionSwitcher({
      runnerKey: "rk-dedup",
      launchModelId: null,
      requestedModelId: null,
      initialAccount: { accountId: "a", homeDir: "/logins/a" },
      initialConversationId: CONVERSATION,
      initialFirstPrompt: null,
      chooseAccount: async () => null,
      fallbackAccount: null,
      sendToDaemon: async () => daemon.signals,
      pane: wrappedPane,
      buildChild: () => {
        throw new Error("should not switch while draft is present");
      },
      now: () => clock.now,
      tickMs: 20,
    });
    const control: NativeTerminalCliControl = {
      session: server.session,
      // Every tick asks once whether agy still runs.
      current: () => {
        ticks += 1;
        return { exited: new Promise(() => undefined), started: Promise.resolve(true), isRunning: () => true, settle: () => undefined };
      },
      replace: vi.fn() as any,
      readLastInputAt: async () => 0,
      isEnding: () => false,
    };
    stops.push(switcher.start(control));
    firstChildHooks.onState(IDLE);
    firstChildHooks.onStarted();

    // Wait for first tick to receive SWITCH_TO_B and publish waitingFor=draft
    await vi.waitFor(() => expect(server.metadata().agyAccountSwitchV1).toMatchObject({ state: "waiting", waitingFor: "draft" }));
    const before = { screenReads, ticks };
    clock.now += 500; // within SIGNAL_HEARTBEAT_MS (5_000)
    await vi.waitFor(() => expect(ticks).toBeGreaterThan(before.ticks));
    // Each tick reads the screen once, not twice, however many ran.
    expect(screenReads - before.screenReads).toBe(ticks - before.ticks);
  });

});
