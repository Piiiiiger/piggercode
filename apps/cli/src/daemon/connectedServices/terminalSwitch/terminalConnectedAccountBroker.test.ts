import type { ConnectedServiceId, ConnectedServiceQuotaSnapshotV1 } from '@piggercode/protocol';
import { describe, expect, it, vi } from 'vitest';

import {
  createTerminalConnectedAccountBroker,
  type TerminalConnectedProfileSummary,
} from './terminalConnectedAccountBroker';

const NOW = 1_800_000_000_000;
const H = 3_600_000;

function quota(
  serviceId: ConnectedServiceId,
  profileId: string,
  usedPct: number,
  resetsAt: number | null = NOW + 2 * H,
  fetchedAt: number = NOW,
): ConnectedServiceQuotaSnapshotV1 {
  return {
    v: 1,
    serviceId,
    profileId,
    fetchedAt,
    staleAfterMs: 300_000,
    meters: ([
      {
        meterId: 'five_hour',
        label: '5h',
        used: usedPct,
        limit: 100,
        unit: 'percent',
        utilizationPct: usedPct,
        usedPct,
        resetsAt,
      },
    ] as unknown as ConnectedServiceQuotaSnapshotV1['meters']),
  } as unknown as ConnectedServiceQuotaSnapshotV1;
}

describe('createTerminalConnectedAccountBroker', () => {
  it('chooses launch selection across auto, assigned profile, <5% fallback, and native mode', async () => {
    let profiles: TerminalConnectedProfileSummary[] = [
      { profileId: 'p-a', status: 'connected', priority: 0, createdAtMs: 1 },
      { profileId: 'p-b', status: 'connected', priority: 0, createdAtMs: 2 },
    ];
    const quotas = new Map<string, ConnectedServiceQuotaSnapshotV1>([
      ['openai-codex:p-a', quota('openai-codex', 'p-a', 20, NOW + 1 * H)],
      ['openai-codex:p-b', quota('openai-codex', 'p-b', 40, NOW + 4 * H)],
    ]);

    const broker = createTerminalConnectedAccountBroker({
      listProfiles: async () => profiles,
      readQuotaSnapshot: (s, p) => quotas.get(`${s}:${p}`) ?? null,
      probeProfileQuotas: async () => {},
      prepareTargetSwitch: async () => ({
        ok: true,
        preparedEnv: {},
        releaseHold: null,
        cleanupOnFailure: null,
        cleanupOnExit: null,
        materializationIdentity: null,
      }),
      commitTargetSwitch: async () => ({ ok: true }),
      quotaFreshnessMs: 300_000,
      now: () => NOW,
    });

    // Auto picks `p-a` (earlier 5h expiry).
    expect(await broker.chooseLaunchSelection({
      agentId: 'codex',
      sessionKey: 's1',
      assignment: { v: 1, mode: 'auto', assignedAtMs: 10 },
    })).toMatchObject({ kind: 'profile', serviceId: 'openai-codex', profileId: 'p-a' });

    // Assigned `p-b` overrides expiry_first when healthy (>= 5% remaining).
    expect(await broker.chooseLaunchSelection({
      agentId: 'codex',
      sessionKey: 's2',
      assignment: { v: 1, mode: 'profile', serviceId: 'openai-codex', profileId: 'p-b', assignedAtMs: 20 },
    })).toMatchObject({ kind: 'profile', serviceId: 'openai-codex', profileId: 'p-b' });

    // Assigned `p-b` at 97% used (3% remaining < 5%) automatically falls back to healthy `p-a`.
    quotas.set('openai-codex:p-b', quota('openai-codex', 'p-b', 97, NOW + 4 * H));
    expect(await broker.chooseLaunchSelection({
      agentId: 'codex',
      sessionKey: 's3',
      assignment: { v: 1, mode: 'profile', serviceId: 'openai-codex', profileId: 'p-b', assignedAtMs: 30 },
    })).toMatchObject({ kind: 'profile', serviceId: 'openai-codex', profileId: 'p-a' });

    // Explicit native mode returns concrete native binding.
    expect(await broker.chooseLaunchSelection({
      agentId: 'codex',
      sessionKey: 's4',
      assignment: { v: 1, mode: 'native', assignedAtMs: 40 },
    })).toEqual({
      kind: 'native',
      bindings: { v: 1, bindingsByServiceId: { 'openai-codex': { source: 'native' } } },
    });

    // When profiles exist but all require reauth, auto mode fails closed rather than silently billing native login.
    profiles = [{ profileId: 'p-a', status: 'needs_reauth', createdAtMs: 1 }];
    expect(await broker.chooseLaunchSelection({
      agentId: 'codex',
      sessionKey: 's5',
      assignment: { v: 1, mode: 'auto', assignedAtMs: 50 },
    })).toEqual({ kind: 'none', reason: 'no_usable_account' });
  });

  it('executes 2-phase prepare_switch + commit_switch for forward switches and target_failed rollbacks, and refuses unauthorized native fallback on profile deletion', async () => {
    let clock = NOW;
    let profiles: TerminalConnectedProfileSummary[] = [
      { profileId: 'p-a', status: 'connected', createdAtMs: 1 },
      { profileId: 'p-b', status: 'connected', createdAtMs: 2 },
    ];
    const quotas = new Map<string, ConnectedServiceQuotaSnapshotV1>([
      ['claude-subscription:p-a', quota('claude-subscription', 'p-a', 20, NOW + 2 * H)],
      ['claude-subscription:p-b', quota('claude-subscription', 'p-b', 30, NOW + 3 * H)],
    ]);
    const holdsReleased: string[] = [];
    const committedTargets: string[] = [];
    const probes: string[][] = [];

    const broker = createTerminalConnectedAccountBroker({
      listProfiles: async () => profiles,
      readQuotaSnapshot: (s, p) => quotas.get(`${s}:${p}`) ?? null,
      probeProfileQuotas: async (_s, ids) => {
        probes.push([...ids]);
      },
      prepareTargetSwitch: async ({ target }) => {
        const label = target.kind === 'native' ? 'native' : target.profileId;
        const preparedEnv: Record<string, string> = target.kind === 'native'
          ? {}
          : { CLAUDE_CONFIG_DIR: `/homes/${target.profileId}` };
        return {
          ok: true,
          preparedEnv,
          releaseHold: () => {
            holdsReleased.push(label);
          },
          cleanupOnFailure: null,
          cleanupOnExit: null,
          materializationIdentity: null,
        };
      },
      commitTargetSwitch: async ({ target, staged }) => {
        committedTargets.push(target.kind === 'native' ? 'native' : target.profileId);
        staged.releaseHold?.();
        return { ok: true };
      },
      quotaFreshnessMs: 300_000,
      now: () => clock,
    });

    // Manual switch from `p-a` -> `p-b`.
    const manualResp = await broker.handleSession({
      kind: 'signals',
      sessionId: 'sess-1',
      runnerPid: 1001,
      agentId: 'claude',
      childEpoch: 1,
      currentSelection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'p-a' },
      conversationId: 'conv-1',
      transcriptExists: true,
      limitHit: false,
      assignment: { v: 1, mode: 'profile', serviceId: 'claude-subscription', profileId: 'p-b', assignedAtMs: 500 },
      handledAssignedAtMs: 0,
    });
    expect(manualResp).toMatchObject({
      ok: true,
      decision: {
        action: 'switch',
        request: { toSelection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'p-b' }, reason: 'manual' },
      },
    });
    const reqId = (manualResp as Extract<typeof manualResp, { ok: true }>).decision!.request!.requestId;

    const prepared = await broker.handleSession({
      kind: 'prepare_switch',
      sessionId: 'sess-1',
      runnerPid: 1001,
      agentId: 'claude',
      requestId: reqId,
      conversationId: 'conv-1',
      transcriptExists: true,
      cwd: '/repo',
    });
    expect(prepared).toMatchObject({
      ok: true,
      preparedEnv: { CLAUDE_CONFIG_DIR: '/homes/p-b' },
    });

    const committed = await broker.handleSession({
      kind: 'commit_switch',
      sessionId: 'sess-1',
      runnerPid: 1001,
      requestId: reqId,
    });
    expect(committed).toMatchObject({ ok: true });
    expect(committedTargets).toEqual(['p-b']);
    expect(holdsReleased).toEqual(['p-b']);

    // Simulate `p-b` failing to start -> broker returns `p-a` as recoverySelection, which ALSO goes through 2-phase prepare + commit!
    const failedResult = await broker.handleSession({
      kind: 'result',
      sessionId: 'sess-1',
      runnerPid: 1001,
      requestId: reqId,
      outcome: 'target_failed',
    });
    expect(failedResult).toMatchObject({
      ok: true,
      recoverySelection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'p-a' },
      sourceRemoved: false,
      handledAssignedAtMs: 500,
    });

    const rollbackPrep = await broker.handleSession({
      kind: 'prepare_switch',
      sessionId: 'sess-1',
      runnerPid: 1001,
      agentId: 'claude',
      requestId: `${reqId}:rollback`,
      isRollback: true,
      toSelection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'p-a' },
      conversationId: 'conv-1',
      transcriptExists: true,
      cwd: '/repo',
    });
    expect(rollbackPrep).toMatchObject({
      ok: true,
      preparedEnv: { CLAUDE_CONFIG_DIR: '/homes/p-a' },
    });
    expect(await broker.handleSession({
      kind: 'commit_switch',
      sessionId: 'sess-1',
      runnerPid: 1001,
      requestId: `${reqId}:rollback`,
    })).toMatchObject({ ok: true });
    expect(committedTargets).toEqual(['p-b', 'p-a']);

    // R4b: limitHit debounce probes at most once per 15s and does NOT switch when quota is still healthy.
    clock += 20_000;
    await broker.handleSession({
      kind: 'signals',
      sessionId: 'sess-1',
      runnerPid: 1001,
      agentId: 'claude',
      childEpoch: 3,
      currentSelection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'p-a' },
      conversationId: 'conv-1',
      transcriptExists: true,
      limitHit: true,
      handledAssignedAtMs: 500,
    });
    await broker.handleSession({
      kind: 'signals',
      sessionId: 'sess-1',
      runnerPid: 1001,
      agentId: 'claude',
      childEpoch: 3,
      currentSelection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'p-a' },
      conversationId: 'conv-1',
      transcriptExists: true,
      limitHit: true,
      handledAssignedAtMs: 500,
    });
    expect(probes).toEqual([['p-a']]);

    // Deleting `p-a` when `0` usable profiles remain returns `stop_removed` (never unauthorized `'native'`).
    profiles = [];
    broker.notifyProfileDeleted('claude-subscription', 'p-a');
    const deletedResp = await broker.handleSession({
      kind: 'signals',
      sessionId: 'sess-1',
      runnerPid: 1001,
      agentId: 'claude',
      childEpoch: 3,
      currentSelection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'p-a' },
      conversationId: 'conv-1',
      transcriptExists: true,
      limitHit: false,
      handledAssignedAtMs: 500,
    });
    expect(deletedResp).toEqual({
      ok: true,
      decision: { action: 'stop_removed', handledAssignedAtMs: 500 },
    });
  });

  it('falls back to native on secondary machines where canLaunchService is false, and fails over on limitHit even if snapshot was not refreshed', async () => {
    const profiles: TerminalConnectedProfileSummary[] = [
      { profileId: 'p-a', status: 'connected', priority: 0, createdAtMs: 1 },
      { profileId: 'p-b', status: 'connected', priority: 0, createdAtMs: 2 },
    ];
    const quotas = new Map<string, ConnectedServiceQuotaSnapshotV1>([
      ['openai-codex:p-a', quota('openai-codex', 'p-a', 20, NOW + 1 * H)],
      ['openai-codex:p-b', quota('openai-codex', 'p-b', 30, NOW + 2 * H)],
    ]);

    let launchAllowed = false;
    const broker = createTerminalConnectedAccountBroker({
      listProfiles: async () => profiles,
      canLaunchService: async () => launchAllowed,
      readQuotaSnapshot: (s, p) => quotas.get(`${s}:${p}`) ?? null,
      probeProfileQuotas: async () => {
        // Simulate quota probe failing to overwrite the pre-hit 80%-remaining snapshot.
      },
      prepareTargetSwitch: async () => ({
        ok: true,
        preparedEnv: {},
        releaseHold: null,
        cleanupOnFailure: null,
        cleanupOnExit: null,
        materializationIdentity: null,
      }),
      commitTargetSwitch: async () => ({ ok: true }),
      quotaFreshnessMs: 300_000,
      now: () => NOW,
    });

    // Secondary machine (`canLaunchService === false`): auto / default falls back to native instead of failing spawn!
    expect(await broker.chooseLaunchSelection({ agentId: 'codex', sessionKey: 'sec-1' })).toMatchObject({
      kind: 'native',
    });
    expect(
      await broker.chooseLaunchSelection({
        agentId: 'codex',
        sessionKey: 'sec-2',
        assignment: { v: 1, mode: 'auto', assignedAtMs: 10 },
      }),
    ).toMatchObject({ kind: 'native' });

    // Managing machine (`canLaunchService === true`): screen `limitHit` fails over `p-a -> p-b` even when `p-a`'s pre-hit snapshot still showed 80% remaining!
    launchAllowed = true;
    const hitResp = await broker.handleSession({
      kind: 'signals',
      sessionId: 'sess-hit',
      runnerPid: 2020,
      agentId: 'codex',
      childEpoch: 1,
      currentSelection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'p-a' },
      conversationId: 'thread-1',
      transcriptExists: true,
      limitHit: true,
    });
    expect(hitResp).toMatchObject({
      ok: true,
      decision: {
        action: 'switch',
        request: {
          toSelection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'p-b' },
          reason: 'exhausted',
        },
      },
    });
  });

  it('strictly prefers higher-priority profiles even under 5% until exhausted, and switches back with reason priority once a higher-priority profile resets', async () => {
    let clock = NOW;
    const profiles: TerminalConnectedProfileSummary[] = [
      { profileId: 'p-high', status: 'connected', priority: 10, createdAtMs: 1 },
      { profileId: 'p-low', status: 'connected', priority: 0, createdAtMs: 2 },
    ];
    const quotas = new Map<string, ConnectedServiceQuotaSnapshotV1>([
      // `p-high` has only 3% remaining (97% used), while `p-low` has 80% remaining (20% used).
      ['openai-codex:p-high', quota('openai-codex', 'p-high', 97, NOW + 1 * H)],
      ['openai-codex:p-low', quota('openai-codex', 'p-low', 20, NOW + 4 * H)],
    ]);

    const probedBatches: string[][] = [];
    const broker = createTerminalConnectedAccountBroker({
      listProfiles: async () => profiles,
      readQuotaSnapshot: (s, p) => quotas.get(`${s}:${p}`) ?? null,
      probeProfileQuotas: async (_serviceId, ids) => {
        probedBatches.push([...ids]);
        if (ids.includes('p-high') && clock >= NOW + 1 * H + 30_000) {
          quotas.set('openai-codex:p-high', quota('openai-codex', 'p-high', 0, clock + 5 * H, clock));
        }
      },
      prepareTargetSwitch: async () => ({
        ok: true,
        preparedEnv: {},
        releaseHold: null,
        cleanupOnFailure: null,
        cleanupOnExit: null,
        materializationIdentity: null,
      }),
      commitTargetSwitch: async () => ({ ok: true }),
      quotaFreshnessMs: 300_000,
      now: () => clock,
    });

    // Launch picks `p-high` despite 3% < 5% because priority 10 > 0 and it is not exhausted.
    expect(await broker.chooseLaunchSelection({
      agentId: 'codex',
      sessionKey: 's-prio-launch',
      assignment: { v: 1, mode: 'auto', assignedAtMs: 10 },
    })).toMatchObject({ kind: 'profile', serviceId: 'openai-codex', profileId: 'p-high' });

    // Running on `p-high` at 3% does NOT soft-switch away to lower-priority `p-low`.
    expect(await broker.handleSession({
      kind: 'signals',
      sessionId: 'sess-prio',
      runnerPid: 3030,
      agentId: 'codex',
      childEpoch: 1,
      currentSelection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'p-high' },
      conversationId: 'conv-prio',
      transcriptExists: true,
      limitHit: false,
      assignment: { v: 1, mode: 'auto', assignedAtMs: 10 },
      handledAssignedAtMs: 10,
    })).toEqual({ ok: true, decision: { action: 'none', handledAssignedAtMs: 10 } });

    // Once `p-high` hits 100% used (0% remaining), session switches to `p-low`.
    quotas.set('openai-codex:p-high', quota('openai-codex', 'p-high', 100, NOW + 1 * H));
    expect(await broker.handleSession({
      kind: 'signals',
      sessionId: 'sess-prio',
      runnerPid: 3030,
      agentId: 'codex',
      childEpoch: 1,
      currentSelection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'p-high' },
      conversationId: 'conv-prio',
      transcriptExists: true,
      limitHit: false,
      assignment: { v: 1, mode: 'auto', assignedAtMs: 10 },
      handledAssignedAtMs: 10,
    })).toMatchObject({
      ok: true,
      decision: {
        action: 'switch',
        request: {
          toSelection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'p-low' },
          reason: 'exhausted',
        },
      },
    });

    // Running on `p-low` before `p-high`'s reset deadline: zero probes and stays on `p-low`.
    probedBatches.length = 0;
    clock = NOW + 10 * 60_000;
    expect(await broker.handleSession({
      kind: 'signals',
      sessionId: 'sess-prio',
      runnerPid: 3030,
      agentId: 'codex',
      childEpoch: 2,
      currentSelection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'p-low' },
      conversationId: 'conv-prio',
      transcriptExists: true,
      limitHit: false,
      assignment: { v: 1, mode: 'auto', assignedAtMs: 10 },
      handledAssignedAtMs: 10,
    })).toEqual({ ok: true, decision: { action: 'none', handledAssignedAtMs: 10 } });
    expect(probedBatches).toEqual([]);

    // Running on `p-low` after `p-high`'s reset time (+30s): probes only `p-high` and switches back with `reason: 'priority'` and no continuation prompt.
    clock = NOW + 1 * H + 30_000;
    const backResp = await broker.handleSession({
      kind: 'signals',
      sessionId: 'sess-prio',
      runnerPid: 3030,
      agentId: 'codex',
      childEpoch: 2,
      currentSelection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'p-low' },
      conversationId: 'conv-prio',
      transcriptExists: true,
      limitHit: false,
      assignment: { v: 1, mode: 'auto', assignedAtMs: 10 },
      handledAssignedAtMs: 10,
    });
    expect(probedBatches).toEqual([['p-high']]);
    expect(backResp).toMatchObject({
      ok: true,
      decision: {
        action: 'switch',
        request: {
          toSelection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'p-high' },
          reason: 'priority',
        },
      },
    });
    expect((backResp as Extract<typeof backResp, { ok: true }>).decision?.continuationPrompt).toBeUndefined();
  });
});
