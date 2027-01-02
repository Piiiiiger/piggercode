import {
  TerminalAccountAssignmentV1Schema,
  type ConnectedServiceBindingsV1,
  type ConnectedServiceId,
  type ConnectedServiceQuotaSnapshotV1,
  type TerminalAccountAssignmentV1,
} from '@piggercode/protocol';
import { describe, expect, it, vi } from 'vitest';

import { logger } from '@/ui/logger';

import {
  createTerminalConnectedAccountBroker,
  describeTerminalLaunchRefusal,
  type TerminalConnectedAccountBroker,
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

const CONTINUE = { continuationPrompt: 'Continue.' };

type ChooseLaunchParams = Parameters<TerminalConnectedAccountBroker['chooseLaunchSelection']>[0];

describe('createTerminalConnectedAccountBroker', () => {
  it('chooses launch selection across auto, assigned profile, <5% fallback, and never the machine login', async () => {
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
      continuation: () => CONTINUE,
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

    // A local-login assignment from an older app or a stored session is automatic assignment now.
    expect(await broker.chooseLaunchSelection({
      agentId: 'codex',
      sessionKey: 's4',
      assignment: TerminalAccountAssignmentV1Schema.parse({ v: 1, mode: 'native', assignedAtMs: 40 }),
    })).toMatchObject({ kind: 'profile', serviceId: 'openai-codex', profileId: 'p-a' });

    // Bindings that name no account (older defaults, a session that last ran on the machine login) pick one too.
    expect(await broker.chooseLaunchSelection({
      agentId: 'codex',
      sessionKey: 's4b',
      explicitBindings: { v: 1, bindingsByServiceId: { 'openai-codex': { source: 'native' }, openai: { source: 'native' } } },
    })).toMatchObject({ kind: 'profile', serviceId: 'openai-codex', profileId: 'p-a' });

    // When profiles exist but all require reauth, auto mode fails closed rather than silently billing native login.
    profiles = [{ profileId: 'p-a', status: 'needs_reauth', createdAtMs: 1 }];
    expect(await broker.chooseLaunchSelection({
      agentId: 'codex',
      sessionKey: 's5',
      assignment: { v: 1, mode: 'auto', assignedAtMs: 50 },
    })).toEqual({ kind: 'none', reason: 'no_usable_account' });

    // With no account added at all, the launch fails instead of running on the machine's own CLI login.
    profiles = [];
    expect(await broker.chooseLaunchSelection({ agentId: 'codex', sessionKey: 's6' })).toEqual({
      kind: 'none',
      reason: 'no_usable_account',
    });
    expect(await broker.chooseLaunchSelection({
      agentId: 'codex',
      sessionKey: 's7',
      assignment: { v: 1, mode: 'auto', assignedAtMs: 60 },
    })).toEqual({ kind: 'none', reason: 'no_usable_account' });
  });

  it.each([
    { what: 'a first account', known: [], explicitBindings: null },
    {
      what: 'one more account that the start names',
      known: [{ profileId: 'p-a', status: 'connected' as const, createdAtMs: 1 }],
      explicitBindings: {
        v: 1 as const,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected' as const, selection: 'profile' as const, profileId: 'p-new' } },
      },
    },
  ])('starts with $what that was added after the list was last read', async ({ known, explicitBindings }) => {
    // The daemon reads the list every few seconds and keeps it in between.
    const kept: TerminalConnectedProfileSummary[] = [...known];
    const atRelay: TerminalConnectedProfileSummary[] = [...known, { profileId: 'p-new', status: 'connected', createdAtMs: 2 }];
    let list = kept;
    const broker = createTerminalConnectedAccountBroker({
      listProfiles: async (_serviceId, options) => {
        if (options?.fresh) list = atRelay;
        return list;
      },
      readQuotaSnapshot: () => null,
      probeProfileQuotas: async () => {},
      prepareTargetSwitch: async () => ({ ok: false, errorCode: 'not_used' }),
      commitTargetSwitch: async () => ({ ok: true }),
      continuation: () => CONTINUE,
      quotaFreshnessMs: 300_000,
      now: () => NOW,
    });

    expect(await broker.chooseLaunchSelection({ agentId: 'claude', sessionKey: 's1', explicitBindings })).toMatchObject({
      kind: 'profile',
      profileId: 'p-new',
    });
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
      continuation: () => CONTINUE,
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

  it('moves a session off the machine login only onto accounts, never rolling a failed start back to it or to the account that just failed', async () => {
    const profiles: TerminalConnectedProfileSummary[] = [
      { profileId: 'p-a', status: 'connected', priority: 0, createdAtMs: 1 },
      { profileId: 'p-b', status: 'connected', priority: 0, createdAtMs: 2 },
    ];
    const quotas = new Map<string, ConnectedServiceQuotaSnapshotV1>([
      ['claude-subscription:p-a', quota('claude-subscription', 'p-a', 20, NOW + 1 * H)],
      ['claude-subscription:p-b', quota('claude-subscription', 'p-b', 30, NOW + 3 * H)],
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
      continuation: () => CONTINUE,
      quotaFreshnessMs: 300_000,
      now: () => NOW,
    });
    // A session started on the machine's own CLI login before this change; its person picks automatic selection.
    const moveOffMachineLogin = async (sessionId: string, assignedAtMs: number) => {
      const response = await broker.handleSession({
        kind: 'signals',
        sessionId,
        runnerPid: 3030,
        agentId: 'claude',
        childEpoch: 1,
        currentSelection: { kind: 'native' },
        conversationId: `conv-${sessionId}`,
        transcriptExists: true,
        limitHit: false,
        assignment: { v: 1, mode: 'auto', assignedAtMs },
        handledAssignedAtMs: 0,
      });
      if (!response.ok || response.decision?.action !== 'switch' || !response.decision.request) {
        throw new Error(`expected a switch, got ${JSON.stringify(response)}`);
      }
      return response.decision.request;
    };

    const first = await moveOffMachineLogin('old-1', 100);
    expect(first.toSelection).toEqual({ kind: 'profile', serviceId: 'claude-subscription', profileId: 'p-a' });
    // `p-a` fails to start: the session recovers onto `p-b`, not back onto the machine login.
    expect(await broker.handleSession({
      kind: 'result',
      sessionId: 'old-1',
      runnerPid: 3030,
      requestId: first.requestId,
      outcome: 'target_failed',
    })).toMatchObject({
      ok: true,
      recoverySelection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'p-b' },
      sourceRemoved: true,
    });

    // Another such session moves to `p-b` (`p-a` is cooling down after its failed start); when `p-b` fails too,
    // nothing is left to recover onto: neither the machine login nor an account that just failed to start.
    const second = await moveOffMachineLogin('old-2', 200);
    expect(second.toSelection).toEqual({ kind: 'profile', serviceId: 'claude-subscription', profileId: 'p-b' });
    expect(await broker.handleSession({
      kind: 'result',
      sessionId: 'old-2',
      runnerPid: 3030,
      requestId: second.requestId,
      outcome: 'target_failed',
    })).toMatchObject({ ok: true, recoverySelection: null, sourceRemoved: true });
  });

  it('previews the account of an automatic launch without claiming it or reading quotas again', async () => {
    let quotaReads = 0;
    let freshLists = 0;
    let profiles: TerminalConnectedProfileSummary[] = [
      { profileId: 'p-a', status: 'connected', priority: 0, createdAtMs: 1 },
      { profileId: 'p-b', status: 'connected', priority: 0, createdAtMs: 2 },
    ];
    let allowed = true;
    const makeBroker = () => createTerminalConnectedAccountBroker({
      listProfiles: async (_serviceId, options) => {
        if (options?.fresh) freshLists += 1;
        return profiles;
      },
      // Old readings: a launch reads them again first, a preview does not. `p-a` has 7 % left: one claim (5 %) would send the next launch to `p-b`.
      readQuotaSnapshot: (s, p) => quota(s, p, p === 'p-a' ? 93 : 50, NOW + (p === 'p-a' ? 1 : 4) * H, NOW - H),
      probeProfileQuotas: async () => { quotaReads += 1; },
      decideLaunch: async () => (allowed
        ? { allowed: true }
        : { allowed: false, reason: 'not_managing_machine', managingMachineId: 'machine-vm' }),
      prepareTargetSwitch: async () => ({ ok: false, errorCode: 'unused' }),
      commitTargetSwitch: async () => ({ ok: true }),
      continuation: () => CONTINUE,
      quotaFreshnessMs: 300_000,
      now: () => NOW,
    });
    const chosenAfter = async (previews: number): Promise<unknown> => {
      const broker = makeBroker();
      for (let index = 0; index < previews; index += 1) await broker.previewLaunchSelection('codex');
      expect({ quotaReads, freshLists }).toEqual({ quotaReads: 0, freshLists: 0 });
      const choice = await broker.chooseLaunchSelection({ agentId: 'codex', sessionKey: 'launch' });
      quotaReads = 0;
      freshLists = 0;
      return choice;
    };

    const direct = await chosenAfter(0);
    expect(direct).toMatchObject({ kind: 'profile', serviceId: 'openai-codex' });
    expect(await chosenAfter(3)).toEqual(direct);
    expect(await makeBroker().previewLaunchSelection('codex')).toEqual(direct);

    // It is refused as the launch would be, never answered with the machine's own login.
    allowed = false;
    expect(await makeBroker().previewLaunchSelection('codex')).toMatchObject({ kind: 'management_denied', serviceId: 'openai-codex' });
    // An account that has to sign in again is still one that only the managing machine may use.
    profiles = [{ profileId: 'p-a', status: 'needs_reauth', priority: 0, createdAtMs: 1 }];
    expect(await makeBroker().previewLaunchSelection('codex')).toMatchObject({ kind: 'management_denied', serviceId: 'openai-codex' });
    // Without any account, that is what is missing, whichever machine may use one.
    profiles = [];
    expect(await makeBroker().previewLaunchSelection('codex')).toEqual({ kind: 'none', reason: 'no_usable_account' });
    allowed = true;
    expect(await makeBroker().previewLaunchSelection('codex')).toEqual({ kind: 'none', reason: 'no_usable_account' });
  });

  it("chooses among the agent's own services only: another provider's account leaves the choice automatic, an API-key account is kept", async () => {
    const profilesByService: Partial<Record<ConnectedServiceId, TerminalConnectedProfileSummary[]>> = {
      'openai-codex': [{ profileId: 'p-a', status: 'connected', priority: 0, createdAtMs: 1 }],
      openai: [{ profileId: 'key-1', status: 'connected', createdAtMs: 2 }],
      anthropic: [{ profileId: 'key-x', status: 'connected', createdAtMs: 3 }],
    };
    const broker = createTerminalConnectedAccountBroker({
      listProfiles: async (serviceId) => profilesByService[serviceId] ?? [],
      readQuotaSnapshot: (s, p) => (s === 'openai-codex' && p === 'p-a' ? quota('openai-codex', 'p-a', 20) : null),
      probeProfileQuotas: async () => {},
      prepareTargetSwitch: async () => ({ ok: false, errorCode: 'unused' }),
      commitTargetSwitch: async () => ({ ok: true }),
      continuation: () => CONTINUE,
      quotaFreshnessMs: 300_000,
      now: () => NOW,
    });
    const automatic = { kind: 'profile', serviceId: 'openai-codex', profileId: 'p-a' };

    expect(await broker.chooseLaunchSelection({
      agentId: 'codex',
      sessionKey: 'x-1',
      assignment: { v: 1, mode: 'profile', serviceId: 'anthropic', profileId: 'key-x', assignedAtMs: 1 },
    })).toMatchObject(automatic);
    expect(await broker.chooseLaunchSelection({
      agentId: 'codex',
      sessionKey: 'x-2',
      explicitBindings: {
        v: 1,
        bindingsByServiceId: { anthropic: { source: 'connected', selection: 'profile', profileId: 'key-x' } },
      },
    })).toMatchObject(automatic);
    // Another provider's pool is not this agent's pool either.
    expect(await broker.chooseLaunchSelection({
      agentId: 'codex',
      sessionKey: 'x-3',
      explicitBindings: {
        v: 1,
        bindingsByServiceId: { anthropic: { source: 'connected', selection: 'group', groupId: 'pool-x' } },
      },
    })).toMatchObject(automatic);

    expect(await broker.chooseLaunchSelection({
      agentId: 'codex',
      sessionKey: 'x-4',
      assignment: { v: 1, mode: 'profile', serviceId: 'openai', profileId: 'key-1', assignedAtMs: 2 },
    })).toEqual({
      kind: 'profile',
      serviceId: 'openai',
      profileId: 'key-1',
      bindings: { v: 1, bindingsByServiceId: { openai: { source: 'connected', selection: 'profile', profileId: 'key-1' } } },
    });

    // The launch route answers the same choice as bindings.
    expect(await broker.handleLaunch({ agentId: 'codex', launchKey: 'run-1' })).toEqual({
      ok: true,
      bindings: { v: 1, bindingsByServiceId: { 'openai-codex': { source: 'connected', selection: 'profile', profileId: 'p-a' } } },
    });
  });

  it('refuses launches on machines that may not launch subscription logins, and fails over on limitHit even if snapshot was not refreshed', async () => {
    const profiles: TerminalConnectedProfileSummary[] = [
      { profileId: 'p-a', status: 'connected', priority: 0, createdAtMs: 1 },
      { profileId: 'p-b', status: 'connected', priority: 0, createdAtMs: 2 },
    ];
    const quotas = new Map<string, ConnectedServiceQuotaSnapshotV1>([
      ['openai-codex:p-a', quota('openai-codex', 'p-a', 20, NOW + 1 * H)],
      ['openai-codex:p-b', quota('openai-codex', 'p-b', 30, NOW + 2 * H)],
    ]);

    let launchAllowed = false;
    const denial = { allowed: false, reason: 'not_managing_machine', managingMachineId: 'machine-vm' } as const;
    const broker = createTerminalConnectedAccountBroker({
      listProfiles: async () => profiles,
      decideLaunch: async () => (launchAllowed ? { allowed: true } : denial),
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
      continuation: () => CONTINUE,
      quotaFreshnessMs: 300_000,
      now: () => NOW,
    });

    // A machine that may not launch subscription logins refuses with the management reason, never the machine's
    // own CLI login, whether the launch is automatic or names an account; the daemon's own launches and those it
    // answers through `POST /terminal-account/launch` alike.
    expect(await broker.chooseLaunchSelection({ agentId: 'codex', sessionKey: 'sec-1' })).toEqual({
      kind: 'management_denied',
      serviceId: 'openai-codex',
      decision: denial,
    });
    expect(
      await broker.chooseLaunchSelection({
        agentId: 'codex',
        sessionKey: 'sec-2',
        assignment: { v: 1, mode: 'profile', serviceId: 'openai-codex', profileId: 'p-b', assignedAtMs: 10 },
      }),
    ).toEqual({ kind: 'management_denied', serviceId: 'openai-codex', decision: denial });
    expect(await broker.handleLaunch({ agentId: 'codex', launchKey: 'run-1' })).toEqual({
      ok: false,
      errorCode: 'not_managing_machine',
      errorMessage: expect.any(String),
    });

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

  describe('while the relay cannot be asked', () => {
    const UNCONFIRMED = { allowed: false, reason: 'settings_unconfirmed', managingMachineId: null } as const;
    const UNREADABLE = { ok: false, errorCode: 'accounts_unreadable' };
    /** What the relay fails to answer: which accounts there are, or whether this machine may use them. */
    type Outage = 'accounts' | 'settings' | 'settings, once the switch is being prepared' | 'accounts and settings';

    const setUp = () => {
      let outage: Outage | null = null;
      const quotas = new Map<string, ConnectedServiceQuotaSnapshotV1>([
        ['claude-subscription:p-a', quota('claude-subscription', 'p-a', 20)],
        ['claude-subscription:p-b', quota('claude-subscription', 'p-b', 30)],
      ]);
      const broker = createTerminalConnectedAccountBroker({
        listProfiles: async () => {
          if (outage?.startsWith('accounts')) throw new Error('connect ECONNREFUSED');
          return [
            { profileId: 'p-a', status: 'connected', createdAtMs: 1 },
            { profileId: 'p-b', status: 'connected', createdAtMs: 2 },
          ];
        },
        decideLaunch: async () => (outage?.endsWith('settings') ? UNCONFIRMED : { allowed: true }),
        readQuotaSnapshot: (s, p) => quotas.get(`${s}:${p}`) ?? null,
        probeProfileQuotas: async () => {},
        prepareTargetSwitch: async () => (outage
          ? { ok: false, errorCode: UNCONFIRMED.reason }
          : { ok: true, preparedEnv: {}, releaseHold: null, cleanupOnFailure: null, cleanupOnExit: null, materializationIdentity: null }),
        commitTargetSwitch: async () => ({ ok: true }),
        continuation: () => CONTINUE,
        quotaFreshnessMs: 300_000,
        now: () => NOW,
      });
      const signal = async (assignedProfileId?: string) => await broker.handleSession({
        kind: 'signals',
        sessionId: 'sess-1',
        runnerPid: 1001,
        agentId: 'claude',
        childEpoch: 1,
        currentSelection: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'p-a' },
        conversationId: 'conv-1',
        transcriptExists: true,
        limitHit: false,
        ...(assignedProfileId
          ? { assignment: { v: 1, mode: 'profile', serviceId: 'claude-subscription', profileId: assignedProfileId, assignedAtMs: 100 } }
          : {}),
      });
      return { broker, quotas, signal, setOutage: (next: Outage | null) => { outage = next; } };
    };

    it.each<Outage>(['accounts', 'settings'])('does not call every account used up when it cannot read the %s', async (outage) => {
      const { quotas, signal, setOutage } = setUp();
      quotas.set('claude-subscription:p-a', quota('claude-subscription', 'p-a', 100));

      setOutage(outage);
      expect(await signal()).toEqual(UNREADABLE);
      setOutage(null);
      expect(await signal()).toMatchObject({
        ok: true,
        decision: { action: 'switch', request: { toSelection: { profileId: 'p-b' }, reason: 'exhausted' } },
      });
    });

    it.each<Outage>(['accounts', 'settings', 'settings, once the switch is being prepared'])(
      'keeps the account a person chose for later when it cannot read the %s',
      async (outage) => {
        const { broker, signal, setOutage } = setUp();
        const chosen = await signal('p-b');
        expect(chosen).toMatchObject({ ok: true, decision: { action: 'switch', request: { toSelection: { profileId: 'p-b' }, reason: 'manual' } } });
        const requestId = chosen.ok ? chosen.decision!.request!.requestId : '';
        const prepare = async () => await broker.handleSession({
          kind: 'prepare_switch',
          sessionId: 'sess-1',
          runnerPid: 1001,
          agentId: 'claude',
          requestId,
          conversationId: 'conv-1',
          transcriptExists: true,
          cwd: '/workspace',
        });

        setOutage(outage);
        expect(await prepare()).toEqual(UNREADABLE);
        setOutage(null);
        expect(await signal('p-b')).toEqual(chosen);
        expect(await prepare()).toMatchObject({ ok: true, targetSelection: { profileId: 'p-b' } });
      },
    );

    it('names no account to go back to when the chosen one does not start and it cannot read the accounts', async () => {
      const { broker, signal, setOutage } = setUp();
      const chosen = await signal('p-b');
      const requestId = chosen.ok ? chosen.decision!.request!.requestId : '';

      setOutage('accounts');
      expect(await broker.handleSession({
        kind: 'result',
        sessionId: 'sess-1',
        runnerPid: 1001,
        requestId,
        outcome: 'target_failed',
      })).toEqual(UNREADABLE);
    });

    it('starts no session when it cannot read the accounts', async () => {
      const { broker, setOutage } = setUp();
      setOutage('accounts');
      expect(await broker.chooseLaunchSelection({ agentId: 'claude', sessionKey: 's1' })).toEqual({
        kind: 'none',
        reason: 'no_usable_account',
      });
      // Then nothing says that there is no account; what is missing is the relay's word.
      setOutage('accounts and settings');
      expect(await broker.chooseLaunchSelection({ agentId: 'claude', sessionKey: 's1' })).toMatchObject({
        kind: 'management_denied',
        decision: UNCONFIRMED,
      });
    });
  });

  it('starts on a subscription account when the API-key account the start names cannot be looked up', async () => {
    const broker = createTerminalConnectedAccountBroker({
      listProfiles: async (serviceId) => {
        if (serviceId === 'anthropic') throw new Error('timeout of 60000ms exceeded');
        return [{ profileId: 'p-a', status: 'connected', createdAtMs: 1 }];
      },
      readQuotaSnapshot: () => null,
      probeProfileQuotas: async () => {},
      prepareTargetSwitch: async () => ({ ok: false, errorCode: 'not_used' }),
      commitTargetSwitch: async () => ({ ok: true }),
      continuation: () => CONTINUE,
      quotaFreshnessMs: 300_000,
      now: () => NOW,
    });

    const onSubscription = { kind: 'profile', serviceId: 'claude-subscription', profileId: 'p-a' };
    expect(await broker.chooseLaunchSelection({
      agentId: 'claude',
      sessionKey: 's1',
      assignment: { v: 1, mode: 'profile', serviceId: 'anthropic', profileId: 'key-1', assignedAtMs: 10 },
    })).toMatchObject(onSubscription);
    expect(await broker.chooseLaunchSelection({
      agentId: 'claude',
      sessionKey: 's2',
      explicitBindings: { v: 1, bindingsByServiceId: { anthropic: { source: 'connected', selection: 'profile', profileId: 'key-1' } } },
    })).toMatchObject(onSubscription);
  });

  const nothingNamed: ConnectedServiceBindingsV1 = {
    v: 1, bindingsByServiceId: { 'claude-subscription': { source: 'native' }, anthropic: { source: 'native' } },
  };
  // App 0.4.5 starts sessions this way; it neither knows accounts billed by use as a stand-in nor says what they cost.
  it.each<{ how: string; start: Pick<ChooseLaunchParams, 'assignment' | 'explicitBindings'> }>([
    { how: 'that names no account', start: { explicitBindings: nothingNamed } },
    { how: 'whose person asked for the automatic choice', start: { assignment: { v: 1, mode: 'auto', assignedAtMs: 1 }, explicitBindings: nothingNamed } },
  ])('refuses a start $how when only accounts billed by use are there', async ({ start }) => {
    const broker = createTerminalConnectedAccountBroker({
      listProfiles: async (serviceId) => (serviceId === 'claude-subscription'
        ? []
        : [{ profileId: 'billed-by-use', status: 'connected', createdAtMs: 1 }]),
      readQuotaSnapshot: () => null,
      probeProfileQuotas: async () => {},
      prepareTargetSwitch: async () => ({ ok: false, errorCode: 'not_used' }),
      commitTargetSwitch: async () => ({ ok: true }),
      continuation: () => CONTINUE,
      quotaFreshnessMs: 300_000,
      now: () => NOW,
    });

    expect(await broker.chooseLaunchSelection({ agentId: 'claude', sessionKey: 's1', ...start })).toEqual({
      kind: 'none',
      reason: 'no_usable_account',
    });
  });

  describe('with a login whose last renewal failed', () => {
    const P_A = { kind: 'profile', serviceId: 'claude-subscription', profileId: 'p-a' } as const;

    /** `profiles` is what the relay says of the accounts; the usage read before a start may change it. */
    function setUp(
      profiles: TerminalConnectedProfileSummary[],
      readUsage: () => void = () => {},
      usage: Readonly<Record<string, ConnectedServiceQuotaSnapshotV1>> = {},
    ) {
      const broker = createTerminalConnectedAccountBroker({
        listProfiles: async () => [...profiles],
        readQuotaSnapshot: (_serviceId, profileId) => usage[profileId] ?? null,
        probeProfileQuotas: async () => readUsage(),
        prepareTargetSwitch: async () => ({ ok: false, errorCode: 'not_used' }),
        commitTargetSwitch: async () => ({ ok: true }),
        continuation: () => CONTINUE,
        quotaFreshnessMs: 300_000,
        now: () => NOW,
      });
      return { broker, start: async () => await broker.chooseLaunchSelection({ agentId: 'claude', sessionKey: 's1' }) };
    }

    it.each<{ when: string; status: TerminalConnectedProfileSummary['status'] }>([
      { when: 'before the start', status: 'refresh_failed_retryable' },
      { when: "in the start's own usage read", status: 'connected' },
    ])('starts on one that failed $when, because the start renews it', async ({ status }) => {
      const profiles: TerminalConnectedProfileSummary[] = [{ profileId: 'p-a', status }];
      const { start } = setUp(profiles, () => {
        profiles[0] = { profileId: 'p-a', status: 'refresh_failed_retryable' };
      });

      expect(await start()).toMatchObject(P_A);
    });

    it('leaves a running session on it, and moves the session only once it needs a new sign-in', async () => {
      const profiles: TerminalConnectedProfileSummary[] = [
        { profileId: 'p-a', status: 'refresh_failed_retryable' },
        { profileId: 'p-b', status: 'connected' },
      ];
      const { broker } = setUp(profiles);
      const report = async () => await broker.handleSession({
        kind: 'signals', sessionId: 's1', runnerPid: 4040, agentId: 'claude', childEpoch: 1, currentSelection: P_A,
        conversationId: 'conv-1', transcriptExists: true, limitHit: false,
      });

      expect(await report()).toMatchObject({ ok: true, decision: { action: 'none' } });
      profiles[0] = { profileId: 'p-a', status: 'needs_reauth' };
      expect(await report()).toMatchObject({
        ok: true, decision: { action: 'switch', request: { toSelection: { profileId: 'p-b' }, reason: 'removed' } },
      });
    });

    it('starts on another account before it, even one of lower priority', async () => {
      expect(await setUp([
        { profileId: 'p-a', status: 'refresh_failed_retryable', priority: 10, createdAtMs: 1 },
        { profileId: 'p-b', status: 'connected', createdAtMs: 2 },
      ]).start()).toMatchObject({ profileId: 'p-b' });
    });

    it.each([
      { when: 'its usage is nearly spent', used: 97, assignedAtMs: 10 },
      { when: 'the person turns on the automatic choice', used: 20, assignedAtMs: 20 },
    ])('does not take a running session to an account of lower priority when $when', async ({ used, assignedAtMs }) => {
      const { broker } = setUp([
        { profileId: 'p-a', status: 'refresh_failed_retryable', priority: 10, createdAtMs: 1 },
        { profileId: 'p-b', status: 'connected', priority: 5, createdAtMs: 2 },
      ], undefined, {
        'p-a': quota('claude-subscription', 'p-a', used, NOW + H),
        'p-b': quota('claude-subscription', 'p-b', 20, NOW + H),
      });

      expect(await broker.handleSession({
        kind: 'signals', sessionId: 's1', runnerPid: 4040, agentId: 'claude', childEpoch: 1, currentSelection: P_A,
        conversationId: 'conv-1', transcriptExists: true, limitHit: false,
        assignment: { v: 1, mode: 'auto', assignedAtMs }, handledAssignedAtMs: 10,
      })).toMatchObject({ ok: true, decision: { action: 'none' } });
    });
  });

  it('logs why it refused a start, with what the relay said of the accounts, and nothing for a preview', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const broker = createTerminalConnectedAccountBroker({
        listProfiles: async () => [{ profileId: 'p-a', status: 'needs_reauth', createdAtMs: 1 }],
        readQuotaSnapshot: () => null,
        probeProfileQuotas: async () => {},
        prepareTargetSwitch: async () => ({ ok: false, errorCode: 'not_used' }),
        commitTargetSwitch: async () => ({ ok: true }),
        continuation: () => CONTINUE,
        quotaFreshnessMs: 300_000,
        now: () => NOW,
      });

      expect(await broker.previewLaunchSelection('claude')).toMatchObject({ kind: 'none' });
      expect(warn).not.toHaveBeenCalled();
      expect(await broker.chooseLaunchSelection({ agentId: 'claude', sessionKey: 's1' })).toMatchObject({ kind: 'none' });
      expect(warn.mock.calls).toEqual([[expect.any(String), expect.objectContaining({
        agentId: 'claude',
        reason: 'no_usable_account',
        serviceId: 'claude-subscription',
        accounts: [{ profileId: 'p-a', status: 'needs_reauth' }],
      })]]);
    } finally {
      warn.mockRestore();
    }
  });

  describe('with an account of a third-party service', () => {
    const THIRD_PARTY = { kind: 'profile', serviceId: 'anthropic-compatible', profileId: 'other' } as const;
    const SUBSCRIPTION = { kind: 'profile', serviceId: 'claude-subscription', profileId: 'p-a' } as const;

    /** A computer whose subscription account is ready; `state` is what the relay says of the third-party one. */
    function setUp(state: { listed: boolean; reachable: boolean }) {
      const broker = createTerminalConnectedAccountBroker({
        listProfiles: async (serviceId) => {
          if (serviceId === 'claude-subscription') return [{ profileId: 'p-a', status: 'connected', createdAtMs: 1 }];
          if (!state.reachable) throw new Error('timeout of 60000ms exceeded');
          return state.listed ? [{ profileId: 'other', status: 'connected', createdAtMs: 2 }] : [];
        },
        readQuotaSnapshot: () => null,
        probeProfileQuotas: async () => {},
        prepareTargetSwitch: async () => ({ ok: false, errorCode: 'not_used' }),
        commitTargetSwitch: async () => ({ ok: true }),
        continuation: () => CONTINUE,
        quotaFreshnessMs: 300_000,
        now: () => NOW,
      });
      /** A running session reports, with what its person chose for it last. */
      const report = async (assignment?: TerminalAccountAssignmentV1) => await broker.handleSession({
        kind: 'signals', sessionId: 's1', runnerPid: 4040, agentId: 'claude', childEpoch: 1, currentSelection: THIRD_PARTY,
        conversationId: 'conv-1', transcriptExists: true, limitHit: false, assignment, handledAssignedAtMs: 0,
      });
      return { broker, report };
    }

    it.each<{ how: string; named: Pick<ChooseLaunchParams, 'assignment' | 'explicitBindings'> }>([
      { how: 'assigned', named: { assignment: { v: 1, mode: 'profile', serviceId: 'anthropic-compatible', profileId: 'other', assignedAtMs: 1 } } },
      {
        how: 'bound',
        named: { explicitBindings: { v: 1, bindingsByServiceId: { 'anthropic-compatible': { source: 'connected', selection: 'profile', profileId: 'other' } } } },
      },
    ])('starts on the one that is $how, or not at all', async ({ named }) => {
      const state = { listed: true, reachable: true };
      const { broker } = setUp(state);
      const start = async () => await broker.chooseLaunchSelection({ agentId: 'claude', sessionKey: 's1', ...named });

      expect(await start()).toEqual({
        ...THIRD_PARTY,
        bindings: { v: 1, bindingsByServiceId: { 'anthropic-compatible': { source: 'connected', selection: 'profile', profileId: 'other' } } },
      });
      for (const unusable of [{ listed: false }, { reachable: false }]) {
        const choice = await (Object.assign(state, { listed: true, reachable: true }, unusable), start());
        expect(choice).toEqual({ kind: 'none', reason: 'third_party_account_unavailable' });
        expect(describeTerminalLaunchRefusal(choice)?.failureReason).toEqual({ code: 'third_party_account_unavailable' });
      }
    });

    it('stops a session whose account was removed, unless its person has chosen another', async () => {
      const chosenByPerson = { v: 1, mode: 'profile', serviceId: 'claude-subscription', profileId: 'p-a', assignedAtMs: 5 } as const;

      const { report } = setUp({ listed: false, reachable: true });
      expect(await report()).toMatchObject({ ok: true, decision: { action: 'stop_removed' } });
      expect(await report({ v: 1, mode: 'auto', assignedAtMs: 4 })).toMatchObject({ ok: true, decision: { action: 'stop_removed' } });
      expect(await report(chosenByPerson)).toMatchObject({ ok: true, decision: { action: 'switch', request: { toSelection: SUBSCRIPTION } } });
    });

    it('goes back to it when the account chosen instead does not start, and nowhere when it is gone by then', async () => {
      const state = { listed: true, reachable: true };
      const failedSwitch = async (assignedAtMs: number) => {
        const { broker, report } = setUp(state);
        const response = await report({ v: 1, mode: 'profile', serviceId: 'claude-subscription', profileId: 'p-a', assignedAtMs });
        if (!response.ok || !response.decision?.request) throw new Error(`expected a switch, got ${JSON.stringify(response)}`);
        const { requestId } = response.decision.request;
        return { fail: async () => await broker.handleSession({ kind: 'result', sessionId: 's1', runnerPid: 4040, requestId, outcome: 'target_failed' }) };
      };

      expect(await (await failedSwitch(1)).fail()).toMatchObject({ ok: true, recoverySelection: THIRD_PARTY, sourceRemoved: false });
      const second = await failedSwitch(2);
      state.listed = false;
      expect(await second.fail()).toMatchObject({ ok: true, recoverySelection: null, sourceRemoved: true });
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
      continuation: () => CONTINUE,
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

  it('goes on with what the account wants at that moment, which may be nothing', async () => {
    let clock = NOW;
    let chosen: Readonly<{ continuationPrompt?: string }> = { continuationPrompt: 'Go on with the tests.' };
    const quotas = new Map<string, ConnectedServiceQuotaSnapshotV1>([
      ['p-a', quota('openai-codex', 'p-a', 100, NOW + 1 * H)],
      ['p-b', quota('openai-codex', 'p-b', 20, NOW + 4 * H)],
    ]);
    const broker = createTerminalConnectedAccountBroker({
      listProfiles: async () => [...quotas.keys()].map((profileId, index) => ({
        profileId, status: 'connected' as const, priority: 0, createdAtMs: index,
      })),
      readQuotaSnapshot: (_serviceId, profileId) => quotas.get(profileId) ?? null,
      probeProfileQuotas: async () => {},
      prepareTargetSwitch: async () => ({ ok: false, errorCode: 'unused' }),
      commitTargetSwitch: async () => ({ ok: true }),
      continuation: () => chosen,
      quotaFreshnessMs: 300_000,
      now: () => clock,
    });
    const decide = async () => {
      const response = await broker.handleSession({
        kind: 'signals',
        sessionId: 'sess-continue',
        runnerPid: 4040,
        agentId: 'codex',
        childEpoch: 1,
        currentSelection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'p-a' },
        conversationId: 'thread-1',
        transcriptExists: true,
        limitHit: false,
      });
      if (!response.ok) throw new Error(response.errorCode);
      return response.decision!;
    };
    expect(await decide()).toMatchObject({ action: 'switch', continuationPrompt: 'Go on with the tests.' });
    chosen = {};
    const byHand = await decide();
    expect(byHand).toMatchObject({ action: 'switch', request: { reason: 'exhausted' } });
    expect(byHand).not.toHaveProperty('continuationPrompt');

    // No other account is left; then this one has quota again.
    quotas.set('p-b', quota('openai-codex', 'p-b', 100, NOW + 4 * H));
    expect(await decide()).toMatchObject({ action: 'all_exhausted' });
    clock = NOW + 1 * H + 31_000;
    quotas.set('p-a', quota('openai-codex', 'p-a', 0, clock + 5 * H, clock));
    const recovered = await decide();
    expect(recovered).toMatchObject({ action: 'recovered' });
    expect(recovered).not.toHaveProperty('continuationPrompt');
  });
});
