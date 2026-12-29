import type { AgyAccountUsageReportV1, AgyAccountUsageV1 } from '@piggercode/protocol';
import { describe, expect, it } from 'vitest';

import { createAgyAccountBroker, type AgyAccountBroker } from './agyAccountBroker';
import { createAgyLoginModels } from './agyLoginModels';

const NOW = 1_800_000_000_000;
const H = 3_600_000;
const FRESHNESS = 300_000;

type MeterRow = readonly [meterId: string, remaining: number, resetAtMs: number | null];

function usage(
  accountId: string,
  meters: readonly MeterRow[],
  observedAtMs: number | null = NOW,
  priority?: number,
): AgyAccountUsageV1 {
  return {
    accountId,
    email: null,
    planTier: null,
    observedAtMs,
    meters: meters.map(([meterId, remainingFraction, resetAtMs]) => ({ meterId, remainingFraction, resetAtMs })),
    ...(priority !== undefined ? { priority } : {}),
  };
}

const CONTINUE = { continuationPrompt: 'Continue.' };

/** The machine: logins and their readings (the usage file), what a probe of agy would read, and the clock. */
function machine(initial: readonly AgyAccountUsageV1[], options: Readonly<{
  probeReads?: Readonly<Record<string, readonly MeterRow[] | null>>;
  namespace?: { ok: true } | { ok: false; reason: string };
  incomplete?: readonly string[];
  /** Logins that left the machine's list; `default` once the real home joined the logins. */
  gone?: readonly string[];
  /** A login that joins the machine while the first read of agy runs. */
  joinOnProbe?: AgyAccountUsageV1;
  /** What `agy models` lists on each login; it does not answer on a login that is not named here. */
  modelLists?: Record<string, readonly string[]>;
  /** What the account wants a cut-off turn to go on with. */
  continuation?: () => Readonly<{ continuationPrompt?: string }>;
}> = {}) {
  let clock = NOW;
  let readings = [...initial];
  const probed: string[] = [];
  const recorded: AgyAccountUsageReportV1[] = [];
  const counter = { n: 0 };
  const modelLists = { ...options.modelLists };
  const listed: string[] = [];
  const broker: AgyAccountBroker = createAgyAccountBroker({
    models: createAgyLoginModels({
      readModels: async ({ accountId }) => {
        listed.push(accountId);
        return modelLists[accountId]?.map((id) => ({ id, name: id })) ?? null;
      },
      now: () => clock,
    }),
    readUsage: async () => readings,
    recordUsage: async (report) => { recorded.push(report); },
      refreshUsage: async (accountId) => {
      probed.push(accountId);
      const read = options.probeReads?.[accountId];
      if (!read) return false;
      readings = readings.map((reading) => (
        reading.accountId === accountId ? usage(accountId, read, clock, reading.priority) : reading
      ));
      if (options.joinOnProbe && !readings.some((reading) => reading.accountId === options.joinOnProbe!.accountId)) {
        readings = [...readings, options.joinOnProbe];
      }
      return true;
    },
    listHomes: async () => readings.filter((reading) => reading.accountId !== 'default').map((reading) => ({
      accountId: reading.accountId,
      homeDir: `/logins/${reading.accountId}`,
    })),
    isLoginComplete: async (homeDir) => !(options.incomplete ?? []).some((id) => homeDir.endsWith(`/${id}`)),
    namespaceSupport: async () => options.namespace ?? { ok: true },
    isLoginGone: async (accountId) => (options.gone ?? []).includes(accountId),
    continuation: options.continuation ?? (() => CONTINUE),
    quotaFreshnessMs: FRESHNESS,
    now: () => clock,
    newRequestId: () => `req-${(counter.n += 1)}`,
  });
  return {
    broker,
    probed,
    recorded,
    /** The logins `agy models` ran on, in order. */
    listed,
    modelLists,
    advance: (ms: number) => { clock += ms; },
    set: (next: readonly AgyAccountUsageV1[]) => { readings = [...next]; },
  };
}

const GEMINI_OK = (fiveHourReset: number | null, weeklyReset: number | null = NOW + 6 * 24 * H): MeterRow[] => [
  ['gemini-5h', 0.6, fiveHourReset],
  ['gemini-weekly', 0.6, weeklyReset],
];

const launch = (broker: AgyAccountBroker, modelId: string | null = null, runnerKey = 'runner-1') =>
  broker.chooseLaunchAccount({ runnerKey, modelId });

describe('agy login choice at launch (UA2)', () => {
  it('orders two healthy logins by the one whose 5 hour window resets first, not the weekly one', async () => {
    const { broker } = machine([
      // default: week resets first, 5 h window last. b: 5 h window resets first, week last.
      usage('default', GEMINI_OK(NOW + 4 * H, NOW + 1 * 24 * H)),
      usage('b', GEMINI_OK(NOW + 1 * H, NOW + 6 * 24 * H)),
    ]);
    expect(await launch(broker)).toMatchObject({ ok: true, accountId: 'b', accountHomeDir: '/logins/b' });
  });

  it('reads a stale login first and chooses by what it reads', async () => {
    const { broker, probed } = machine([
      usage('default', GEMINI_OK(NOW + 4 * H), NOW - 2 * FRESHNESS),
      usage('b', GEMINI_OK(NOW + 3 * H)),
    ], { probeReads: { default: GEMINI_OK(NOW + 1 * H) } });
    expect(await launch(broker)).toMatchObject({ accountId: 'default', accountHomeDir: null });
    expect(probed).toEqual(['default']);
  });

  it('reads a login whose window reset since it was last read, and does not read a login with a fresh reading', async () => {
    const { broker, probed, advance } = machine([
      usage('default', [['gemini-5h', 0, NOW + 10 * 60_000], ['gemini-weekly', 0.5, null]], NOW),
      usage('b', GEMINI_OK(NOW + 3 * H), NOW),
    ], { probeReads: { default: GEMINI_OK(null) } });
    advance(60_000);
    await launch(broker);
    expect(probed).toEqual([]);
    advance(10 * 60_000);
    // `b` was read 11 minutes ago, past the freshness limit, and `default`'s window has reset: both are read.
    await launch(broker, null, 'runner-2');
    expect([...probed].sort()).toEqual(['b', 'default']);
  });

  it('leaves out a login with less than 5 % in a window that matters while another has more', async () => {
    const { broker } = machine([
      usage('default', [['gemini-5h', 0.04, NOW + 1 * H], ['gemini-weekly', 0.9, NOW + 6 * 24 * H]]),
      usage('b', GEMINI_OK(NOW + 4 * H)),
    ]);
    expect(await launch(broker)).toMatchObject({ accountId: 'b' });
  });

  it('still picks a login that can run when all are under 5 %, the one with the most left', async () => {
    const { broker } = machine([
      usage('default', [['gemini-5h', 0.02, NOW + 1 * H], ['gemini-weekly', 0.9, null]]),
      usage('b', [['gemini-5h', 0.04, NOW + 1 * H], ['gemini-weekly', 0.9, null]]),
    ]);
    expect(await launch(broker)).toMatchObject({ accountId: 'b' });
  });

  it('chooses the login that recovers first when every login is out, and the default login when none says when', async () => {
    const out = (reset: number | null): MeterRow[] => [['gemini-5h', 0, reset], ['gemini-weekly', 0.5, null]];
    const soonest = machine([usage('default', out(NOW + 3 * H)), usage('b', out(NOW + 1 * H))]);
    expect(await launch(soonest.broker)).toMatchObject({ accountId: 'b' });
    const unknown = machine([usage('default', out(null)), usage('b', out(null))]);
    expect(await launch(unknown.broker)).toMatchObject({ accountId: 'default' });
  });

  it('decides by the model group: a login out of Gemini can still run a third-party model', async () => {
    const rows: MeterRow[] = [['gemini-5h', 0, NOW + 4 * H], ['gemini-weekly', 0.9, null], ['3p-5h', 0.9, NOW + 1 * H], ['3p-weekly', 0.9, null]];
    const { broker } = machine([usage('default', rows), usage('b', GEMINI_OK(NOW + 3 * H))]);
    expect(await launch(broker, 'gemini-4-neon-high')).toMatchObject({ accountId: 'b' });
    expect(await launch(broker, 'claude-opus-4-5', 'runner-2')).toMatchObject({ accountId: 'default' });
    // No model: agy's default model is a Gemini one.
    expect(await launch(broker, null, 'runner-3')).toMatchObject({ accountId: 'b' });
  });

  it('counts the Argon weekly limit for an Argon model only', async () => {
    const rows: MeterRow[] = [['gemini-5h', 0.9, NOW + 1 * H], ['gemini-weekly', 0.9, null], ['gemini-argon-wtu-weekly', 0, NOW + 2 * 24 * H]];
    const { broker } = machine([usage('default', rows), usage('b', GEMINI_OK(NOW + 4 * H))]);
    expect(await launch(broker, 'gemini-4-argon')).toMatchObject({ accountId: 'b' });
    expect(await launch(broker, 'gemini-4-neon-high', 'runner-2')).toMatchObject({ accountId: 'default' });
  });

  it('uses a login nothing is known of only when no login is known to be healthy', async () => {
    const withHealthy = machine([usage('default', [], null), usage('b', GEMINI_OK(NOW + 4 * H))]);
    expect(await launch(withHealthy.broker)).toMatchObject({ accountId: 'b' });
    const none = machine([usage('default', [], null), usage('b', [], null)]);
    expect((await launch(none.broker)).ok).toBe(true);
  });

  it('leaves a login out with its reason when the namespace cannot run, or its login never finished, and never says it is chosen', async () => {
    const noNamespace = machine(
      [usage('default', GEMINI_OK(NOW + 4 * H)), usage('b', GEMINI_OK(NOW + 1 * H))],
      { namespace: { ok: false, reason: 'unshare: Operation not permitted' } },
    );
    expect(await launch(noNamespace.broker)).toMatchObject({
      accountId: 'default',
      unavailable: [{ accountId: 'b', reason: 'namespace_unavailable' }],
    });
    const unfinished = machine(
      [usage('default', GEMINI_OK(NOW + 4 * H)), usage('b', GEMINI_OK(NOW + 1 * H))],
      { incomplete: ['b'] },
    );
    expect(await launch(unfinished.broker)).toMatchObject({ accountId: 'default', unavailable: [{ accountId: 'b', reason: 'login_incomplete' }] });
  });

  it('leaves out a login that needs signing in, with that reason, until agy reports limits for it again', async () => {
    const { broker, advance, set, probed } = machine([
      usage('default', GEMINI_OK(NOW + 4 * H)),
      usage('b', GEMINI_OK(NOW + 1 * H)),
      usage('c', GEMINI_OK(NOW + 5 * H)),
    ], { probeReads: { c: GEMINI_OK(NOW + 5 * H), default: GEMINI_OK(NOW + 4 * H) } });
    expect(await launch(broker)).toMatchObject({ accountId: 'b' });
    await broker.handleSession({ kind: 'login_unusable', runnerKey: 'runner-1', accountId: 'b', reason: 'needs_sign_in' });
    expect(await launch(broker, null, 'runner-2')).toMatchObject({
      accountId: 'default',
      unavailable: [{ accountId: 'b', reason: 'needs_sign_in' }],
    });
    // Not read on its own, however stale: it comes back through signing in (or the refresh button), which store a reading.
    advance(10 * 60_000);
    set([
      usage('default', GEMINI_OK(NOW + 4 * H), NOW + 10 * 60_000),
      usage('b', GEMINI_OK(NOW + 1 * H), NOW),
      usage('c', GEMINI_OK(NOW + 5 * H), NOW),
    ]);
    probed.length = 0;
    expect(await launch(broker, null, 'runner-3')).toMatchObject({ accountId: 'default', unavailable: [{ accountId: 'b', reason: 'needs_sign_in' }] });
    // The stale `c` is read (two usable logins), the stale `b` that needs signing in is not.
    expect(probed).toEqual(['c']);
    set([
      usage('default', GEMINI_OK(NOW + 4 * H), NOW + 10 * 60_000),
      usage('b', GEMINI_OK(NOW + 1 * H), NOW + 10 * 60_000),
      usage('c', GEMINI_OK(NOW + 5 * H), NOW + 10 * 60_000),
    ]);
    expect(await launch(broker, null, 'runner-4')).toMatchObject({ accountId: 'b', unavailable: [] });
  });

  it('never waits on a read when there is only one login to choose', async () => {
    const { broker, probed } = machine([usage('default', GEMINI_OK(NOW + 1 * H), null)], { probeReads: { default: GEMINI_OK(null) } });
    expect(await launch(broker)).toMatchObject({ accountId: 'default', accountHomeDir: null });
    const unread = machine([usage('default', [], null), usage('b', GEMINI_OK(NOW + 1 * H))], { namespace: { ok: false, reason: 'no userns' } });
    expect(await launch(unread.broker)).toMatchObject({ accountId: 'default' });
    expect(probed).toEqual([]);
    expect(unread.probed).toEqual([]);
  });

  it('does not let launches that are decided at the same moment all take the same login', async () => {
    const { broker } = machine([
      usage('default', [['gemini-5h', 0.08, NOW + 1 * H], ['gemini-weekly', 0.9, null]], NOW - 2 * FRESHNESS),
      usage('b', GEMINI_OK(NOW + 4 * H)),
    ], { probeReads: { default: [['gemini-5h', 0.08, NOW + 1 * H], ['gemini-weekly', 0.9, null]] } });
    const [first, second] = await Promise.all([launch(broker, null, 'runner-1'), launch(broker, null, 'runner-2')]);
    expect([first, second].map((choice) => (choice.ok ? choice.accountId : null)).sort()).toEqual(['b', 'default']);
  });

  it('keeps a launch\'s claim when another login reports for that runner', async () => {
    const { broker } = machine([
      usage('default', [['gemini-5h', 0.08, NOW + 1 * H], ['gemini-weekly', 0.9, null]]),
      usage('b', GEMINI_OK(NOW + 4 * H)),
    ]);
    expect(await launch(broker, null, 'runner-1')).toMatchObject({ accountId: 'default' });
    await broker.handleSession({ kind: 'signals', runnerKey: 'runner-1', accountId: 'b', childEpoch: 1, modelId: null, conversationId: null, limitHit: false });
    expect(await launch(broker, null, 'runner-2')).toMatchObject({ accountId: 'b' });
  });

  it('does not send launches that start together to the same login that is close to its floor', async () => {
    const { broker } = machine([
      // Soonest to reset, but only 8 % left: one launch's worth of margin.
      usage('default', [['gemini-5h', 0.08, NOW + 1 * H], ['gemini-weekly', 0.9, null]]),
      usage('b', GEMINI_OK(NOW + 4 * H)),
    ]);
    const first = await launch(broker, null, 'runner-1');
    const second = await launch(broker, null, 'runner-2');
    expect([first, second].map((choice) => (choice.ok ? choice.accountId : null))).toEqual(['default', 'b']);
  });

  it('does not read a login again before its backoff ends after a read that failed', async () => {
    const { broker, probed, advance } = machine([usage('default', GEMINI_OK(NOW + 1 * H), null), usage('b', GEMINI_OK(NOW + 3 * H))]);
    await launch(broker, null, 'runner-1');
    await launch(broker, null, 'runner-2');
    expect(probed).toEqual(['default']);
    advance(31_000);
    await launch(broker, null, 'runner-3');
    expect(probed).toEqual(['default', 'default']);
  });
});

function signals(over: Partial<{ accountId: string; childEpoch: number; modelId: string | null; limitHit: boolean; runnerKey: string }> = {}) {
  return {
    kind: 'signals' as const,
    runnerKey: 'runner-1',
    accountId: 'default',
    childEpoch: 1,
    modelId: null,
    conversationId: 'c1',
    limitHit: false,
    ...over,
  };
}

const decide = async (broker: AgyAccountBroker, over: Parameters<typeof signals>[0] = {}) => {
  const response = await broker.handleSession(signals(over));
  if (!response.ok) throw new Error(response.errorCode);
  return response.decision!;
};

describe('agy login switch decisions (UA3)', () => {
  const OUT: MeterRow[] = [['gemini-5h', 0, NOW + 2 * H], ['gemini-weekly', 0.5, null]];

  it('asks nothing while the login has room', async () => {
    const { broker } = machine([usage('default', GEMINI_OK(NOW + 1 * H)), usage('b', GEMINI_OK(NOW + 3 * H))]);
    expect(await decide(broker)).toEqual({ action: 'none' });
  });

  it('asks to move to the best other login when the group quota is exhausted', async () => {
    const { broker } = machine([usage('default', OUT), usage('b', GEMINI_OK(NOW + 3 * H))]);
    expect(await decide(broker)).toMatchObject({
      action: 'switch',
      request: { requestId: 'req-1', toAccountId: 'b', toAccountHomeDir: '/logins/b', reason: 'exhausted' },
      ...CONTINUE,
    });
  });

  it('goes on with what the account wants at that moment, which may be nothing', async () => {
    let chosen: Readonly<{ continuationPrompt?: string }> = { continuationPrompt: 'Go on with the tests.' };
    const { broker } = machine([usage('default', OUT), usage('b', GEMINI_OK(NOW + 3 * H))], { continuation: () => chosen });
    expect(await decide(broker)).toMatchObject({ action: 'switch', continuationPrompt: 'Go on with the tests.' });
    chosen = {};
    expect(await decide(broker)).toEqual({ action: 'switch', request: expect.objectContaining({ toAccountId: 'b' }) });

    const own = machine([usage('default', [['gemini-5h', 0, NOW + 1 * H], ['gemini-weekly', 0.5, null]])], { continuation: () => ({}) });
    expect((await decide(own.broker)).action).toBe('all_exhausted');
    own.advance(1 * H + 31_000);
    own.set([usage('default', GEMINI_OK(null), NOW + 1 * H + 31_000)]);
    expect(await decide(own.broker)).toEqual({ action: 'recovered' });
  });

  it('keeps one request id while the target and reason stand, and a new one when they change', async () => {
    const { broker, set } = machine([usage('default', OUT), usage('b', GEMINI_OK(NOW + 3 * H)), usage('c', GEMINI_OK(NOW + 4 * H))]);
    const first = await decide(broker);
    const again = await decide(broker);
    expect(again.request?.requestId).toBe(first.request?.requestId);
    set([usage('default', OUT), usage('b', OUT), usage('c', GEMINI_OK(NOW + 4 * H))]);
    expect((await decide(broker)).request).toMatchObject({ toAccountId: 'c', requestId: 'req-2' });
  });

  it('treats agy\'s limit line as exhausted even while the numbers still look fine', async () => {
    const { broker } = machine([usage('default', GEMINI_OK(NOW + 1 * H)), usage('b', GEMINI_OK(NOW + 3 * H))]);
    expect(await decide(broker, { limitHit: true })).toMatchObject({ action: 'switch', request: { toAccountId: 'b', reason: 'exhausted' } });
  });

  it('keeps the limit line standing against the same numbers reported again, and lets different numbers outweigh it', async () => {
    const { broker, advance, set } = machine([usage('default', GEMINI_OK(NOW + 1 * H)), usage('b', GEMINI_OK(NOW + 3 * H))]);
    expect((await decide(broker, { limitHit: true })).action).toBe('switch');
    // The session reports the same numbers a minute later (its heartbeat): a newer time, nothing new.
    advance(60_000);
    set([usage('default', GEMINI_OK(NOW + 1 * H), NOW + 60_000), usage('b', GEMINI_OK(NOW + 3 * H), NOW + 60_000)]);
    expect((await decide(broker, { limitHit: true })).action).toBe('switch');
    // Different numbers after the line: the login has room again.
    advance(60_000);
    set([usage('default', [['gemini-5h', 0.9, NOW + 1 * H], ['gemini-weekly', 0.6, null]], NOW + 120_000), usage('b', GEMINI_OK(NOW + 3 * H), NOW + 120_000)]);
    expect((await decide(broker, { limitHit: true })).action).toBe('none');
  });

  it('moves early under 5 % only when another login has more, and says it is low', async () => {
    const low: MeterRow[] = [['gemini-5h', 0.03, NOW + 1 * H], ['gemini-weekly', 0.9, null]];
    const better = machine([usage('default', low), usage('b', GEMINI_OK(NOW + 3 * H))]);
    expect(await decide(better.broker)).toMatchObject({ action: 'switch', request: { toAccountId: 'b', reason: 'low' } });
    const alsoLow = machine([usage('default', low), usage('b', [['gemini-5h', 0.04, NOW + 1 * H], ['gemini-weekly', 0.9, null]])]);
    expect(await decide(alsoLow.broker)).toEqual({ action: 'none' });
  });

  it('stops asking once three switches happened in the hour, and asks again when the hour is over', async () => {
    const { broker, advance, set } = machine([usage('default', OUT), usage('b', GEMINI_OK(NOW + 3 * H))]);
    for (let n = 0; n < 3; n += 1) {
      // Each time the session is back on the exhausted login (a later process of the same runner).
      const decision = await decide(broker, { childEpoch: n + 1 });
      expect(decision.action).toBe('switch');
      await broker.handleSession({ kind: 'result', runnerKey: 'runner-1', requestId: decision.request!.requestId, outcome: 'switched' });
    }
    expect(await decide(broker, { childEpoch: 4 })).toEqual({ action: 'none' });
    advance(H + 1_000);
    set([usage('default', OUT, NOW + H + 1_000), usage('b', GEMINI_OK(NOW + 9 * H), NOW + H + 1_000)]);
    expect((await decide(broker, { childEpoch: 5 })).action).toBe('switch');
  });

  it('reports all exhausted with the earliest reset, and reads the logins after it with the quota backoff', async () => {
    const { broker, probed, advance } = machine(
      [usage('default', [['gemini-5h', 0, NOW + 3 * H], ['gemini-weekly', 0.5, null]]), usage('b', [['gemini-5h', 0, NOW + 1 * H], ['gemini-weekly', 0.5, null]])],
      { probeReads: { b: [['gemini-5h', 1, null], ['gemini-weekly', 0.5, null]] } },
    );
    expect(await decide(broker)).toEqual({ action: 'all_exhausted', earliestResetAtMs: NOW + 1 * H });
    expect(probed).toEqual([]);
    // Not yet at the reset (plus the clock margin): nothing is read.
    advance(1 * H);
    expect((await decide(broker)).action).toBe('all_exhausted');
    expect(probed).toEqual([]);
    // After it: the login whose window reset is read (`b` reads full), then the session moves to it.
    advance(31_000);
    expect(await decide(broker)).toMatchObject({ action: 'switch', request: { toAccountId: 'b', reason: 'exhausted' } });
    expect(probed).toContain('b');
  });

  it('does not read again before the backoff ends when a read at the reset fails', async () => {
    const out: MeterRow[] = [['gemini-5h', 0, NOW + 1 * H], ['gemini-weekly', 0.5, null]];
    const { broker, probed, advance } = machine([usage('default', out), usage('b', out)]);
    await decide(broker);
    advance(1 * H + 31_000);
    await decide(broker);
    const after = probed.length;
    expect(after).toBeGreaterThan(0);
    await decide(broker);
    expect(probed).toHaveLength(after);
    advance(31_000);
    await decide(broker);
    expect(probed.length).toBeGreaterThan(after);
  });

  it('keeps reading a login whose window reset but whose read still says it is out, once the reading is old', async () => {
    const out: MeterRow[] = [['gemini-5h', 0, NOW + 1 * H], ['gemini-weekly', 0.5, null]];
    const { broker, probed, advance } = machine(
      [usage('default', out), usage('b', GEMINI_OK(NOW + 9 * H))],
      { probeReads: { default: out } },
    );
    const own = () => probed.filter((id) => id === 'default').length;
    advance(1 * H + 31_000);
    await decide(broker);
    expect(own()).toBe(1);
    // The new reading still names the old reset: it expires with the freshness, and is read again.
    advance(FRESHNESS + 1_000);
    await decide(broker);
    expect(own()).toBeGreaterThan(1);
  });

  it('clears the banner and offers the continuation when the session\'s own login recovers first', async () => {
    const { broker, advance, set } = machine([usage('default', [['gemini-5h', 0, NOW + 1 * H], ['gemini-weekly', 0.5, null]])]);
    expect((await decide(broker)).action).toBe('all_exhausted');
    advance(1 * H + 31_000);
    set([usage('default', GEMINI_OK(null), NOW + 1 * H + 31_000)]);
    expect(await decide(broker)).toMatchObject({ action: 'recovered', ...CONTINUE });
    expect(await decide(broker)).toEqual({ action: 'none' });
  });

  it('keeps confirming a request the runner asks about again, not counting its own claim against the target', async () => {
    const nearFloor: MeterRow[] = [['gemini-5h', 0.08, NOW + 1 * H], ['gemini-weekly', 0.6, NOW + 6 * 24 * H]];
    const { broker } = machine([usage('default', OUT), usage('b', nearFloor), usage('c', GEMINI_OK(NOW + 4 * H))]);
    const request = (await decide(broker)).request!;
    expect(request.toAccountId).toBe('b');
    // The runner asks again when agy turned busy between the first confirmation and the stop.
    for (let n = 0; n < 2; n += 1) {
      expect(await broker.handleSession({ kind: 'confirm', runnerKey: 'runner-1', requestId: request.requestId }))
        .toEqual({ ok: true, valid: true });
    }
  });

  it('confirms a request while it still stands and refuses an old id, or one whose target ran out meanwhile', async () => {
    const { broker, set } = machine([usage('default', OUT), usage('b', GEMINI_OK(NOW + 3 * H))]);
    const request = (await decide(broker)).request!;
    expect(await broker.handleSession({ kind: 'confirm', runnerKey: 'runner-1', requestId: 'older' })).toEqual({ ok: true, valid: false });
    expect(await broker.handleSession({ kind: 'confirm', runnerKey: 'runner-1', requestId: request.requestId })).toEqual({ ok: true, valid: true });
    set([usage('default', OUT), usage('b', OUT)]);
    expect(await broker.handleSession({ kind: 'confirm', runnerKey: 'runner-1', requestId: request.requestId })).toEqual({ ok: true, valid: false });
  });

  it('keeps a login that failed to start out of the choice for the cooldown', async () => {
    const { broker, advance } = machine([usage('default', OUT), usage('b', GEMINI_OK(NOW + 3 * H)), usage('c', GEMINI_OK(NOW + 4 * H))]);
    const request = (await decide(broker)).request!;
    expect(request.toAccountId).toBe('b');
    await broker.handleSession({ kind: 'result', runnerKey: 'runner-1', requestId: request.requestId, outcome: 'target_failed' });
    expect((await decide(broker)).request?.toAccountId).toBe('c');
    advance(31_000);
    expect((await decide(broker)).request?.toAccountId).toBe('b');
  });

  it('ignores signals from an agy process older than the newest one of that runner', async () => {
    const { broker } = machine([usage('default', OUT), usage('b', GEMINI_OK(NOW + 3 * H))]);
    await decide(broker, { accountId: 'b', childEpoch: 2 });
    expect(await decide(broker, { accountId: 'default', childEpoch: 1 })).toEqual({ action: 'none' });
  });
});

describe('every login equal: the real home joined the logins', () => {
  const out = (reset: number | null): MeterRow[] => [['gemini-5h', 0, reset], ['gemini-weekly', 0.5, null]];

  it('never starts a session on the real home\'s own login once it joined, and says why nothing can start', async () => {
    // Out with no known reset: before, the real home's own login took the session.
    expect(await launch(machine([usage('a', out(null))], { gone: ['default'] }).broker))
      .toEqual({ ok: false, errorCode: 'no_usable_login' });
    expect(await launch(machine([], { gone: ['default'] }).broker)).toEqual({ ok: false, errorCode: 'no_usable_login' });
    expect(await launch(machine([usage('a', GEMINI_OK(NOW + H))], { gone: ['default'], namespace: { ok: false, reason: 'userns off' } }).broker))
      .toEqual({ ok: false, errorCode: 'namespace_unavailable' });
    // Before it joined, the real home's own login is still the last resort.
    expect(await launch(machine([usage('a', out(null))]).broker)).toMatchObject({ ok: true, accountId: 'default' });
  });

  it('knows before a session exists that none can start, and why', async () => {
    const login = [usage('a', GEMINI_OK(NOW + H))];

    expect(await machine([], { gone: ['default'] }).broker.launchRefusal()).toBe('no_usable_login');
    expect(await machine(login, { gone: ['default'], namespace: { ok: false, reason: 'userns off' } }).broker.launchRefusal())
      .toBe('namespace_unavailable');
    expect(await machine(login, { gone: ['default'] }).broker.launchRefusal()).toBeNull();
    // Before it joined, agy's own first screen signs the person in.
    expect(await machine([]).broker.launchRefusal()).toBeNull();
  });

  it('moves a session off a removed login at idle, whatever its quota, with nothing to continue', async () => {
    const { broker, probed } = machine([usage('b', GEMINI_OK(NOW + 3 * H)), usage('c', GEMINI_OK(NOW + 4 * H, NOW - 1))], { gone: ['a'] });
    const decision = await decide(broker, { accountId: 'a' });
    expect(decision).toMatchObject({
      action: 'switch',
      request: { requestId: 'req-1', toAccountId: 'b', toAccountHomeDir: '/logins/b', reason: 'removed' },
    });
    expect(decision.continuationPrompt).toBeUndefined();
    expect(probed).toEqual([]);
    await expect(broker.handleSession({ kind: 'confirm', runnerKey: 'runner-1', requestId: 'req-1' }))
      .resolves.toEqual({ ok: true, valid: true });
  });

  it('moves a session still on the real home\'s own login once the real home joined the logins', async () => {
    const { broker } = machine([usage('a', GEMINI_OK(NOW + 3 * H))], { gone: ['default'] });
    expect(await decide(broker)).toMatchObject({ action: 'switch', request: { toAccountId: 'a', reason: 'removed' } });
  });

  it('moves a session off a removed login even after the hour\'s switches are used up', async () => {
    const { broker } = machine([usage('default', out(NOW + 2 * H)), usage('b', GEMINI_OK(NOW + 3 * H))], { gone: ['x'] });
    for (let n = 0; n < 3; n += 1) {
      const decision = await decide(broker, { childEpoch: n + 1 });
      await broker.handleSession({ kind: 'result', runnerKey: 'runner-1', requestId: decision.request!.requestId, outcome: 'switched' });
    }
    expect(await decide(broker, { accountId: 'x', childEpoch: 4 })).toMatchObject({ action: 'switch', request: { reason: 'removed' } });
  });

  it('never picks a login that joined while the others were being read, so no session lands on the real home under its name', async () => {
    const out = (reset: number): MeterRow[] => [['gemini-5h', 0, reset], ['gemini-weekly', 0.5, null]];
    const { broker } = machine([usage('default', out(NOW + 3 * H)), usage('b', out(NOW + 2 * H), null)], {
      probeReads: { b: out(NOW + 2 * H) },
      joinOnProbe: usage('c', out(NOW + 1 * H)),
    });
    expect(await launch(broker)).toMatchObject({ ok: true, accountId: 'b', accountHomeDir: '/logins/b' });
  });

  it('leaves a session on a removed login where it is while no other login can take it', async () => {
    expect(await decide(machine([], { gone: ['a'] }).broker, { accountId: 'a' })).toEqual({ action: 'none' });
  });
});

describe('no timed reads of an idle session', () => {
  it('reads nothing on a heartbeat of a healthy session past the freshness limit', async () => {
    const { broker, probed, advance } = machine([usage('default', GEMINI_OK(NOW + 1 * H)), usage('b', GEMINI_OK(NOW + 3 * H))]);
    await decide(broker);
    advance(FRESHNESS * 3);
    expect((await decide(broker, { childEpoch: 1 })).action).toBe('none');
    advance(FRESHNESS * 3);
    await decide(broker);
    expect(probed).toEqual([]);
  });

  it('never reads on a machine with a single login, even after a limit line', async () => {
    const { broker, probed } = machine([usage('default', [['gemini-5h', 0, NOW + 1 * H], ['gemini-weekly', 0.5, null]])]);
    await decide(broker, { limitHit: true });
    expect(probed).toEqual([]);
  });

  it('reads the own login to confirm a limit when there is another login to move to', async () => {
    const { broker, probed } = machine([usage('default', GEMINI_OK(NOW + 1 * H)), usage('b', GEMINI_OK(NOW + 3 * H))]);
    await decide(broker, { limitHit: true });
    expect(probed).toContain('default');
  });
});

describe('agy usage attribution', () => {
  const report = (over: Partial<AgyAccountUsageReportV1>): AgyAccountUsageReportV1 => ({
    email: null,
    planTier: null,
    observedAtMs: NOW,
    meters: [{ meterId: 'gemini-5h', remainingFraction: 0.5, resetAtMs: null }],
    ...over,
  });

  it('files what a process reports under its login and drops a late report from a replaced process', async () => {
    const { broker, recorded } = machine([usage('default', GEMINI_OK(null))]);
    await broker.handleSession({ kind: 'signals', runnerKey: 'k', accountId: 'b', childEpoch: 2, modelId: null, conversationId: null, limitHit: false });
    await broker.recordUsage(report({ accountId: 'b', runnerKey: 'k', childEpoch: 2 }));
    // The process before the switch reports late.
    await broker.recordUsage(report({ accountId: 'default', runnerKey: 'k', childEpoch: 1 }));
    await broker.recordUsage(report({ accountId: 'b', runnerKey: 'k', childEpoch: 2, observedAtMs: NOW + 1 }));
    expect(recorded.map((entry) => [entry.accountId, entry.childEpoch])).toEqual([['b', 2], ['b', 2]]);
  });

  it('files a report from an older CLI, which names no login, as it is', async () => {
    const { broker, recorded } = machine([usage('default', GEMINI_OK(null))]);
    await broker.recordUsage(report({}));
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.accountId).toBeUndefined();
  });
});

describe('agy login priority', () => {
  const OUT: MeterRow[] = [['gemini-5h', 0, NOW + 2 * H], ['gemini-weekly', 0.5, null]];
  const LOW: MeterRow[] = [['gemini-5h', 0.03, NOW + 1 * H], ['gemini-weekly', 0.9, null]];

  it('picks a higher-priority healthy login first, and uses expiry_first among logins of the same priority', async () => {
    // `a` (priority 0) resets in 1 h; `b` and `c` (both priority 5) reset in 4 h and 2 h: `c` wins (priority 5, earlier 5 h reset).
    const { broker } = machine([
      usage('a', GEMINI_OK(NOW + 1 * H), NOW, 0),
      usage('b', GEMINI_OK(NOW + 4 * H), NOW, 5),
      usage('c', GEMINI_OK(NOW + 2 * H), NOW, 5),
    ], { gone: ['default'] });
    expect(await launch(broker)).toMatchObject({ ok: true, accountId: 'c' });

    // Negative priority sits behind default 0 as a backup.
    const withBackup = machine([
      usage('a', GEMINI_OK(NOW + 1 * H), NOW, -1),
      usage('b', GEMINI_OK(NOW + 4 * H), NOW),
    ], { gone: ['default'] });
    expect(await launch(withBackup.broker)).toMatchObject({ ok: true, accountId: 'b' });
  });

  it('keeps using a higher-priority login even under 5 % until exhausted, and switches back with reason priority once a higher-priority login recovers', async () => {
    const { broker, set, advance, probed } = machine([
      usage('a', [['gemini-5h', 0, NOW + 1 * H], ['gemini-weekly', 0.5, null]], NOW, 10),
      usage('b', LOW, NOW, 5),
      usage('c', GEMINI_OK(NOW + 4 * H), NOW, 0),
      usage('d', GEMINI_OK(NOW + 1 * H), NOW, -1),
    ], {
      gone: ['default'],
      probeReads: { a: GEMINI_OK(NOW + 6 * H) },
    });

    // `a` (priority 10) is exhausted (0 %); `b` (priority 5, 3 % > 0 %) beats healthy lower-priority `c` (priority 0).
    expect(await launch(broker)).toMatchObject({ ok: true, accountId: 'b' });

    // Running session on `b` (3 % < 5 %, priority 5) stays on `b` while only lower-priority logins (`c`, `d`) are healthy.
    expect(await decide(broker, { accountId: 'b' })).toEqual({ action: 'none' });

    // Once `b` also hits 0 %, session moves to `c` (priority 0) ahead of `d` (priority -1).
    set([
      usage('a', [['gemini-5h', 0, NOW + 1 * H], ['gemini-weekly', 0.5, null]], NOW, 10),
      usage('b', OUT, NOW, 5),
      usage('c', GEMINI_OK(NOW + 4 * H), NOW, 0),
      usage('d', GEMINI_OK(NOW + 1 * H), NOW, -1),
    ]);
    expect(await decide(broker, { accountId: 'b' })).toMatchObject({
      action: 'switch',
      request: { toAccountId: 'c', reason: 'exhausted' },
    });

    // Before `a`'s reset deadline lands, running on healthy `c` does not switch or probe.
    probed.length = 0;
    expect(await decide(broker, { accountId: 'c' })).toEqual({ action: 'none' });
    expect(probed).toEqual([]);

    // Once `a`'s 5h reset window lands (+ 30 s margin), `c` probes `a` once and returns to higher-priority `a` at idle with `reason: 'priority'` and no continuation prompt.
    advance(1 * H + 30_000);
    const priorityBack = await decide(broker, { accountId: 'c' });
    expect(probed).toEqual(['a']);
    expect(priorityBack).toMatchObject({
      action: 'switch',
      request: { toAccountId: 'a', reason: 'priority' },
    });
    expect(priorityBack.continuationPrompt).toBeUndefined();
  });

  it('drops a login removed or replaced during a probe, invalidates a low switch when its source is removed, and reports active ids', async () => {
    let readings = [usage('a', [], null, 10), usage('b', GEMINI_OK(NOW + 2 * H), NOW, 0)];
    let homes = [
      { accountId: 'a', homeDir: '/real/home', entry: '1:1' },
      { accountId: 'b', homeDir: '/logins/b', entry: '1:2' },
    ];
    const replacedDuringProbe = createAgyAccountBroker({
      models: createAgyLoginModels({ readModels: async () => null }),
      readUsage: async () => readings,
      recordUsage: async () => {},
      refreshUsage: async (accountId) => {
        if (accountId === 'a') {
          // `a` (adopted real home) was removed and a brand-new login reused `a` during the probe.
          readings = [usage('a', GEMINI_OK(NOW + 1 * H), NOW, 10), usage('b', GEMINI_OK(NOW + 2 * H), NOW, 0)];
          homes = [
            { accountId: 'a', homeDir: '/logins/a', entry: '1:99' },
            { accountId: 'b', homeDir: '/logins/b', entry: '1:2' },
          ];
          return true;
        }
        return false;
      },
      listHomes: async () => homes,
      isLoginComplete: async () => true,
      namespaceSupport: async () => ({ ok: true }),
      continuation: () => CONTINUE,
      isLoginGone: async (accountId, accountEntry) => {
        if (accountId === 'default') return true;
        const found = homes.find((home) => home.accountId === accountId);
        return !found || Boolean(accountEntry && found.entry !== accountEntry);
      },
      quotaFreshnessMs: FRESHNESS,
      now: () => NOW,
    });
    // Never pairs the old `/real/home` path with the replacement's quota: picks `b`.
    expect(await launch(replacedDuringProbe)).toMatchObject({ ok: true, accountId: 'b', accountHomeDir: '/logins/b', accountEntry: '1:2' });
    // An old runner still on `a` (`1:1`) is moved off with `reason: 'removed'` even though a replacement `a` (`1:99`) exists.
    expect(await replacedDuringProbe.handleSession({
      kind: 'signals',
      runnerKey: 'old-a',
      accountId: 'a',
      accountEntry: '1:1',
      childEpoch: 1,
      modelId: 'gemini-4-neon-high',
      conversationId: 'c1',
      limitHit: false,
    })).toMatchObject({
      ok: true,
      decision: { action: 'switch', request: { toAccountId: 'a', toAccountHomeDir: '/logins/a', toAccountEntry: '1:99', reason: 'removed' } },
    });

    // Replacing `a` under the same name clears an earlier instance's `needs_sign_in` and target-failure cooldown.
    await replacedDuringProbe.handleSession({ kind: 'login_unusable', runnerKey: 'old-a', accountId: 'a', accountEntry: '1:1', reason: 'needs_sign_in' });
    expect(await launch(replacedDuringProbe)).toMatchObject({ ok: true, accountId: 'a', accountHomeDir: '/logins/a', accountEntry: '1:99' });

    // Confirming an 8 % target claims 5 % against it for other runners, never for the runner itself on its next heartbeat.
    const nearFloor: MeterRow[] = [['gemini-5h', 0.08, NOW + 1 * H], ['gemini-weekly', 0.6, NOW + 6 * 24 * H]];
    const gone = new Set<string>(['default']);
    let bHome = { accountId: 'b', homeDir: '/real/home', entry: 'u-old-b' };
    const lowMachine = createAgyAccountBroker({
      models: createAgyLoginModels({ readModels: async () => null }),
      readUsage: async () => [usage('a', LOW, NOW, 0), usage('b', nearFloor, NOW, 10), usage('c', GEMINI_OK(NOW + 4 * H), NOW, 0)],
      recordUsage: async () => {},
      refreshUsage: async () => false,
      listHomes: async () => [
        ...(gone.has('a') ? [] : [{ accountId: 'a', homeDir: '/logins/a', entry: 'u-a' }]),
        ...(gone.has('b') ? [] : [bHome]),
        ...(gone.has('c') ? [] : [{ accountId: 'c', homeDir: '/logins/c', entry: 'u-c' }]),
      ],
      isLoginComplete: async () => true,
      namespaceSupport: async () => ({ ok: true }),
      continuation: () => CONTINUE,
      isLoginGone: async (accountId) => gone.has(accountId),
      quotaFreshnessMs: FRESHNESS,
      now: () => NOW,
    });
    const first = await decide(lowMachine, { accountId: 'a' });
    expect(first.request).toMatchObject({ toAccountId: 'b', toAccountHomeDir: '/real/home', toAccountEntry: 'u-old-b', reason: 'low' });
    expect(await lowMachine.handleSession({ kind: 'confirm', runnerKey: 'runner-1', requestId: first.request!.requestId }))
      .toEqual({ ok: true, valid: true });
    expect([...lowMachine.activeAccountIds()].sort()).toEqual(['a', 'b']);
    const afterHeartbeat = await decide(lowMachine, { accountId: 'a' });
    expect(afterHeartbeat.request).toMatchObject({ requestId: first.request!.requestId, toAccountId: 'b', reason: 'low' });

    // Replacing target `b` under the same name invalidates `confirm`, so the runner never starts the old `/real/home` path.
    bHome = { accountId: 'b', homeDir: '/logins/b', entry: 'u-new-b' };
    expect(await lowMachine.handleSession({ kind: 'confirm', runnerKey: 'runner-1', requestId: first.request!.requestId }))
      .toEqual({ ok: true, valid: false });
    const retargeted = await decide(lowMachine, { accountId: 'a' });
    expect(retargeted.request).toMatchObject({ toAccountId: 'b', toAccountHomeDir: '/logins/b', toAccountEntry: 'u-new-b', reason: 'low' });

    // Removing source `a` while the `low` switch is pending invalidates `confirm`, and re-issues as `removed`.
    gone.add('a');
    expect(await lowMachine.handleSession({ kind: 'confirm', runnerKey: 'runner-1', requestId: retargeted.request!.requestId }))
      .toEqual({ ok: true, valid: false });
    const reissued = await decide(lowMachine, { accountId: 'a' });
    expect(reissued.request).toMatchObject({ toAccountId: 'b', reason: 'removed' });
    expect(await lowMachine.handleSession({ kind: 'result', runnerKey: 'runner-1', requestId: reissued.request!.requestId, outcome: 'target_failed' }))
      .toEqual({ ok: true, sourceRemoved: true });
    await lowMachine.handleSession({ kind: 'ended', runnerKey: 'runner-1' });
    expect(lowMachine.activeAccountIds()).toEqual([]);
  });

  it('honours per-session assignment at launch and runtime with <5% fallback and anti-ping-pong stickiness', async () => {
    const { broker, set } = machine([
      usage('a', GEMINI_OK(NOW + 1 * H), NOW, 10),
      usage('b', GEMINI_OK(NOW + 4 * H), NOW, 0),
    ], { gone: ['default'] });

    // Assigned `b` overrides priority/expiry_first when `b` is healthy (>= 5 %).
    expect(await broker.chooseLaunchAccount({
      runnerKey: 'r-assign',
      modelId: 'gemini-4-neon-high',
      assignment: { v: 1, mode: 'account', accountId: 'b', assignedAtMs: 100 },
    })).toMatchObject({ ok: true, accountId: 'b' });

    // Launch with higher-priority assigned `b` at 3 % (< 5 %) still honours `b` while > 0 % (strict priority-first).
    set([
      usage('a', GEMINI_OK(NOW + 1 * H), NOW, 0),
      usage('b', LOW, NOW, 10),
    ]);
    expect(await broker.chooseLaunchAccount({
      runnerKey: 'r-high-low-assign',
      modelId: 'gemini-4-neon-high',
      assignment: { v: 1, mode: 'account', accountId: 'b', assignedAtMs: 150 },
    })).toMatchObject({ ok: true, accountId: 'b' });

    // Launch fallback within equal priority: assigned `b` (priority 0) is at 3 % (< 5 %) while `a` (priority 0) is healthy -> launches on `a`.
    set([
      usage('a', GEMINI_OK(NOW + 1 * H), NOW, 0),
      usage('b', LOW, NOW, 0),
    ]);
    expect(await broker.chooseLaunchAccount({
      runnerKey: 'r-low-assign',
      modelId: 'gemini-4-neon-high',
      assignment: { v: 1, mode: 'account', accountId: 'b', assignedAtMs: 200 },
    })).toMatchObject({ ok: true, accountId: 'a' });

    // Running on fallback `a` with initial handledAssignedAtMs = 200: even after `b` recovers to healthy,
    // session stays on `a` (no ping-pong) until `a` itself drops below 5 % or user issues a newer assignment.
    set([
      usage('a', GEMINI_OK(NOW + 1 * H), NOW, 0),
      usage('b', GEMINI_OK(NOW + 4 * H), NOW, 0),
      usage('c', GEMINI_OK(NOW + 30 * 60_000), NOW, 5),
    ]);
    const stayOnA = await broker.handleSession({
      kind: 'signals',
      runnerKey: 'r-low-assign',
      accountId: 'a',
      childEpoch: 1,
      modelId: 'gemini-4-neon-high',
      conversationId: 'c-1',
      limitHit: false,
      assignment: { v: 1, mode: 'account', accountId: 'b', assignedAtMs: 200 },
      handledAssignedAtMs: 200,
    });
    expect(stayOnA).toEqual({ ok: true, decision: { action: 'none', handledAssignedAtMs: 200 } });

    // When `a` drops below 5 %, recovered assigned `b` is chosen first ahead of higher-priority `c`.
    set([
      usage('a', LOW, NOW, 0),
      usage('b', GEMINI_OK(NOW + 4 * H), NOW, 0),
      usage('c', GEMINI_OK(NOW + 30 * 60_000), NOW, 5),
    ]);
    const backToB = await broker.handleSession({
      kind: 'signals',
      runnerKey: 'r-low-assign',
      accountId: 'a',
      childEpoch: 1,
      modelId: 'gemini-4-neon-high',
      conversationId: 'c-1',
      limitHit: false,
      assignment: { v: 1, mode: 'account', accountId: 'b', assignedAtMs: 200 },
      handledAssignedAtMs: 200,
    });
    expect(backToB).toMatchObject({
      ok: true,
      decision: { action: 'switch', request: { toAccountId: 'b', reason: 'low' }, handledAssignedAtMs: 200 },
    });

    // Explicit manual switch (`assignedAtMs: 300 > 200`) to `c` triggers `reason: 'manual'` with no continuation prompt.
    set([
      usage('a', GEMINI_OK(NOW + 1 * H), NOW, 0),
      usage('b', GEMINI_OK(NOW + 4 * H), NOW, 0),
      usage('c', GEMINI_OK(NOW + 30 * 60_000), NOW, 5),
    ]);
    const manualSwitch = await broker.handleSession({
      kind: 'signals',
      runnerKey: 'r-low-assign',
      accountId: 'b',
      childEpoch: 2,
      modelId: 'gemini-4-neon-high',
      conversationId: 'c-1',
      limitHit: false,
      assignment: { v: 1, mode: 'account', accountId: 'c', assignedAtMs: 300 },
      handledAssignedAtMs: 200,
    });
    expect(manualSwitch).toMatchObject({
      ok: true,
      decision: { action: 'switch', request: { toAccountId: 'c', reason: 'manual' } },
    });
    const manualDecision = (manualSwitch as Extract<typeof manualSwitch, { ok: true }>).decision!;
    expect(manualDecision.continuationPrompt).toBeUndefined();
    expect(await broker.handleSession({
      kind: 'confirm',
      runnerKey: 'r-low-assign',
      requestId: manualDecision.request!.requestId,
    })).toEqual({ ok: true, valid: true });
    await broker.handleSession({
      kind: 'result',
      runnerKey: 'r-low-assign',
      requestId: manualDecision.request!.requestId,
      outcome: 'switched',
    });
    const settled = await broker.handleSession({
      kind: 'signals',
      runnerKey: 'r-low-assign',
      accountId: 'c',
      childEpoch: 3,
      modelId: 'gemini-4-neon-high',
      conversationId: 'c-1',
      limitHit: false,
      assignment: { v: 1, mode: 'account', accountId: 'c', assignedAtMs: 300 },
      handledAssignedAtMs: 200,
    });
    expect(settled).toEqual({ ok: true, decision: { action: 'none', handledAssignedAtMs: 300 } });
  });
});

describe('the model a session asks for', () => {
  const NEON = 'gemini-4-neon-high';
  const HELIUM = 'gemini-helium-high';
  const OUT = (reset: number | null): MeterRow[] => [['gemini-5h', 0, reset], ['gemini-weekly', 0.5, null]];
  const LOW: MeterRow[] = [['gemini-5h', 0.03, NOW + 1 * H], ['gemini-weekly', 0.9, null]];

  const start = (broker: AgyAccountBroker, requestedModelId: string | null, extra: Partial<Parameters<AgyAccountBroker['chooseLaunchAccount']>[0]> = {}) =>
    broker.chooseLaunchAccount({ runnerKey: 'runner-1', modelId: 'gemini-4-neon', ...(requestedModelId ? { requestedModelId } : {}), ...extra });
  const signal = async (broker: AgyAccountBroker, accountId: string, extra: Partial<Extract<Parameters<AgyAccountBroker['handleSession']>[0], { kind: 'signals' }>> = {}) => {
    const answer = await broker.handleSession({
      kind: 'signals', runnerKey: 'runner-1', accountId, childEpoch: 1, modelId: 'Gemini Neon (High)', requestedModelId: NEON, conversationId: 'c1', limitHit: false, ...extra,
    });
    if (!answer.ok || !answer.decision) throw new Error('no decision');
    return answer.decision;
  };

  it('starts a session on a login that offers it, whatever the other logins have left, and reads only that one\'s limits', async () => {
    const { broker, listed, probed } = machine([
      usage('a', GEMINI_OK(NOW + 1 * H), NOW - 2 * FRESHNESS, 10),
      usage('b', LOW, NOW - 2 * FRESHNESS),
    ], { gone: ['default'], modelLists: { a: [HELIUM, 'gemini-4-neon-low'], b: [HELIUM, NEON] }, probeReads: { a: GEMINI_OK(NOW + 1 * H), b: LOW } });
    expect(await start(broker, NEON)).toMatchObject({ ok: true, accountId: 'b' });
    expect(listed.sort()).toEqual(['a', 'b']);
    expect(probed).toEqual(['b']);
    // What is known stands for the next session; with no model asked for, the limits decide as before.
    expect(await start(broker, HELIUM, { runnerKey: 'runner-2' })).toMatchObject({ accountId: 'a' });
    expect(await start(broker, null, { runnerKey: 'runner-3' })).toMatchObject({ accountId: 'a' });
    expect(listed).toHaveLength(2);
  });

  it('never starts it on another login because the one that offers it is out or was assigned otherwise', async () => {
    const { broker } = machine([
      usage('default', GEMINI_OK(NOW + 1 * H)),
      usage('b', OUT(null)),
    ], { modelLists: { default: [HELIUM], b: [NEON] } });
    expect(await start(broker, NEON)).toMatchObject({ accountId: 'b' });
    expect(await start(broker, NEON, {
      runnerKey: 'runner-2',
      assignment: { v: 1, mode: 'account', accountId: 'default', assignedAtMs: 1 },
    })).toMatchObject({ accountId: 'b' });
  });

  it('prefers a login known to offer it over one agy did not answer on, and takes that one before a login known to lack it', async () => {
    const known = machine([usage('default', GEMINI_OK(NOW + 1 * H)), usage('b', OUT(null))], { modelLists: { b: [NEON] } });
    expect(await start(known.broker, NEON)).toMatchObject({ accountId: 'b' });
    const unanswered = machine([usage('default', GEMINI_OK(NOW + 1 * H)), usage('b', GEMINI_OK(NOW + 4 * H))], { modelLists: { default: [HELIUM] } });
    expect(await start(unanswered.broker, NEON)).toMatchObject({ accountId: 'b' });
  });

  it('chooses by limits as before when no login offers it', async () => {
    const { broker } = machine([usage('default', OUT(null)), usage('b', OUT(null))], { modelLists: { default: [HELIUM], b: [HELIUM] } });
    expect(await start(broker, NEON)).toMatchObject({ accountId: 'default' });
  });

  it('asks agy nothing with a single login, nor for a session that asks for no model', async () => {
    const single = machine([usage('b', OUT(NOW + 1 * H))], { gone: ['default'], modelLists: { b: [NEON] } });
    expect(await start(single.broker, NEON)).toMatchObject({ accountId: 'b' });
    for (let i = 0; i < 3; i += 1) await signal(single.broker, 'b', { limitHit: true });
    const noModel = machine([usage('b', LOW), usage('c', GEMINI_OK(NOW + 1 * H), NOW, 5)], { gone: ['default'], modelLists: { b: [NEON], c: [NEON] } });
    await start(noModel.broker, null);
    await signal(noModel.broker, 'b', { requestedModelId: undefined });
    expect([...single.listed, ...noModel.listed]).toEqual([]);
  });

  it('moves a session that ran out only to a login that offers its model, and says when its own recovers while there is none', async () => {
    const { broker } = machine([
      usage('a', OUT(NOW + 2 * H)),
      usage('b', GEMINI_OK(NOW + 1 * H)),
      usage('c', LOW),
    ], { gone: ['default'], modelLists: { a: [NEON], b: [HELIUM], c: [NEON] } });
    expect(await signal(broker, 'a')).toMatchObject({ action: 'switch', request: { toAccountId: 'c', reason: 'exhausted' } });
    const alone = machine([usage('a', OUT(NOW + 2 * H)), usage('b', OUT(NOW + 1 * H))], { gone: ['default'], modelLists: { a: [NEON], b: [HELIUM] } });
    expect(await signal(alone.broker, 'a')).toEqual({ action: 'all_exhausted', earliestResetAtMs: NOW + 2 * H });
  });

  it('moves a session that ran out to a login agy did not answer on when no other offers its model, but not one that is only low', async () => {
    const logins = (own: MeterRow[]) => machine([usage('a', own), usage('b', GEMINI_OK(NOW + 1 * H))], { gone: ['default'], modelLists: { a: [NEON] } });
    expect(await signal(logins(OUT(NOW + 2 * H)).broker, 'a')).toMatchObject({ action: 'switch', request: { toAccountId: 'b' } });
    expect(await signal(logins(LOW).broker, 'a')).toEqual({ action: 'none' });
  });

  it('returns a session to a preferred login only when that one is known to offer its model, and does not keep asking', async () => {
    for (const a of [[HELIUM], undefined]) {
      const { broker, listed, probed } = machine([
        usage('a', GEMINI_OK(NOW + 1 * H), NOW - 2 * FRESHNESS, 10),
        usage('b', GEMINI_OK(NOW + 1 * H)),
      ], { gone: ['default'], modelLists: { ...(a ? { a } : {}), b: [NEON] }, probeReads: { a: GEMINI_OK(NOW + 1 * H) } });
      for (let i = 0; i < 20; i += 1) expect(await signal(broker, 'b')).toEqual({ action: 'none' });
      expect({ listed, probed }).toEqual({ listed: ['a'], probed: [] });
      expect(await signal(broker, 'b', { assignment: { v: 1, mode: 'auto', assignedAtMs: 5 } })).toEqual({ action: 'none', handledAssignedAtMs: 5 });
    }
    const offered = machine([
      usage('a', GEMINI_OK(NOW + 1 * H), NOW - 2 * FRESHNESS, 10),
      usage('b', GEMINI_OK(NOW + 1 * H)),
    ], { gone: ['default'], modelLists: { a: [NEON], b: [NEON] }, probeReads: { a: GEMINI_OK(NOW + 1 * H) } });
    const back = await signal(offered.broker, 'b');
    expect(back).toMatchObject({ action: 'switch', request: { toAccountId: 'a', reason: 'priority' } });
    // Right before the move it is judged again from what is known: nothing is asked for that.
    const asked = [...offered.listed];
    expect(await offered.broker.handleSession({ kind: 'confirm', runnerKey: 'runner-1', requestId: back.request!.requestId })).toEqual({ ok: true, valid: true });
    expect(offered.listed).toEqual(asked);
  });

  it('asks every login once more before it says that none offers the model a new session wants', async () => {
    const { broker, listed, modelLists, advance } = machine([usage('a', GEMINI_OK(null)), usage('b', GEMINI_OK(null))], {
      gone: ['default'], modelLists: { a: [HELIUM], b: [HELIUM] },
    });
    expect(await broker.modelOffer(NEON)).toBe('not_offered');
    expect(await broker.modelOffer(HELIUM)).toBe('offered');
    expect(listed).toHaveLength(2);
    // The plan of `b` changed since: a list this old is not taken as the last word against a model.
    modelLists.b = [HELIUM, NEON];
    expect(await broker.modelOffer(NEON)).toBe('not_offered');
    advance(FRESHNESS);
    expect(await broker.modelOffer(NEON)).toBe('offered');
    expect(listed).toHaveLength(4);
    // A login that does not answer now may have it.
    delete modelLists.a;
    delete modelLists.b;
    advance(FRESHNESS);
    expect(await broker.modelOffer('gemini-4-carbon-high')).toBe('unknown');
  });

  it('cannot tell without a login that can run, and waits for no answer on a single one', async () => {
    const incomplete = machine([usage('b', [], null)], { gone: ['default'], incomplete: ['b'], modelLists: { b: [HELIUM] } });
    expect(await incomplete.broker.modelOffer(NEON)).toBe('unknown');
    const single = machine([usage('b', [], null)], { gone: ['default'], modelLists: { b: [HELIUM] } });
    expect(await single.broker.modelOffer(NEON)).toBe('unknown');
    expect(single.listed).toEqual([]);
    // Once the model picker asked, the single login's list counts too.
    await single.broker.listModels({ maxAgeMs: H });
    expect(await single.broker.modelOffer(NEON)).toBe('not_offered');
  });

  it('lists what all logins offer together, and says when one of them did not answer', async () => {
    const { broker, modelLists, listed, advance } = machine([
      usage('a', GEMINI_OK(null)), usage('b', GEMINI_OK(null)), usage('c', GEMINI_OK(null)),
    ], { gone: ['default'], incomplete: ['c'], modelLists: { a: [HELIUM], b: [HELIUM, NEON], c: ['never-asked'] } });
    const row = (id: string) => ({ id, name: id });
    expect(await broker.listModels({ maxAgeMs: H })).toEqual({ models: [row(HELIUM), row(NEON)], observedAtMs: NOW, complete: true });
    await broker.listModels({ maxAgeMs: H });
    expect(listed.sort()).toEqual(['a', 'b']);
    delete modelLists.b;
    advance(1);
    expect(await broker.listModels({ renew: true })).toEqual({ models: [row(HELIUM), row(NEON)], observedAtMs: NOW + 1, complete: false });
    const none = machine([usage('a', GEMINI_OK(null))], { gone: ['default'] });
    expect(await none.broker.listModels({ maxAgeMs: H })).toBeNull();
  });
});
