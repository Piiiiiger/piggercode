import { describe, expect, it } from 'vitest';

import { SessionRunnerRuntimeStateV1Schema } from '@piggercode/protocol';

import type { TrackedSession } from '@/daemon/types';
import type { SpawnSessionOptions } from '@/rpc/handlers/registerSessionHandlers';

import type { SessionRunnerEntrypointIdentity } from './types';
import { resolveSessionRunnerRuntimeState } from './resolveRuntimeState';

function currentIdentity(version: string): SessionRunnerEntrypointIdentity {
  return {
    status: 'known',
    source: 'launch_spec',
    comparableId: `version:${version}`,
    entrypointVersion: version,
  };
}

function unknownCurrentIdentity(): SessionRunnerEntrypointIdentity {
  return { status: 'unknown', source: 'unknown', reason: 'entrypoint_not_found' };
}

function trackedSession(overrides: Partial<TrackedSession> = {}): TrackedSession {
  return {
    startedBy: 'daemon',
    pid: 4242,
    happySessionId: 'sess-1',
    processCommandHash: 'hash-1',
    processCommand:
      'node /Users/alice/.piggercode/cli-dev/versions/0.2.10/package-dist/index.mjs claude --happy-starting-mode remote --started-by daemon',
    vendorResumeId: 'claude-thread-1',
    spawnOptions: {
      directory: '/tmp/workspace',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      resume: 'claude-thread-1',
    } satisfies SpawnSessionOptions,
    ...overrides,
  };
}

describe('resolveSessionRunnerRuntimeState', () => {
  it.each(['项目', 'M-iM-!M-9M-gM^[M-.'])('characterizes runner freshness under a Unicode or escaped path prefix (%s)', prefix => {
    const state = resolveSessionRunnerRuntimeState({
      sessionId: 'sess-1',
      tracked: trackedSession({
        processCommand: `node /Users/alice/${prefix}/.piggercode/cli/versions/0.2.10/package-dist/index.mjs claude --happy-starting-mode remote --started-by daemon`,
      }),
      currentIdentity: currentIdentity('0.2.10'),
    });
    expect(state.versionState).toBe('current');
  });

  it('reports current only when runner and canonical launch identities match', () => {
    const state = resolveSessionRunnerRuntimeState({
      sessionId: 'sess-1',
      tracked: trackedSession(),
      currentIdentity: currentIdentity('0.2.10'),
      observedAtMs: 100,
    });

    expect(state.versionState).toBe('current');
    expect(state.runner.runtimeId).toBe('version:0.2.10');
    expect(state.runner.processCommandHash).toBe('hash-1');
    expect(state.daemon.currentEntrypointVersion).toBe('version:0.2.10');
    expect(state.plannedRestart).toEqual({
      supported: true,
      eligible: true,
      disabledReason: null,
    });
    expect(SessionRunnerRuntimeStateV1Schema.parse(state)).toEqual(state);
  });

  it('threads daemon and machine identity into published runtime state when supplied', () => {
    const state = resolveSessionRunnerRuntimeState({
      sessionId: 'sess-1',
      tracked: trackedSession(),
      currentIdentity: currentIdentity('0.2.11'),
      machineId: ' machine-1 ',
      daemonId: ' daemon-1 ',
      observedAtMs: 100,
    });

    expect(state.machineId).toBe('machine-1');
    expect(state.daemonId).toBe('daemon-1');
    expect(SessionRunnerRuntimeStateV1Schema.parse(state)).toEqual(state);
  });

  it('reports stale when the runner command identity differs from the current launch identity', () => {
    const state = resolveSessionRunnerRuntimeState({
      sessionId: 'sess-1',
      tracked: trackedSession(),
      currentIdentity: currentIdentity('0.2.11'),
      observedAtMs: 100,
    });

    expect(state.versionState).toBe('stale');
    expect(state.runner.runtimeId).toBe('version:0.2.10');
    expect(state.daemon.currentEntrypointVersion).toBe('version:0.2.11');
  });

  it('fails closed when the runner command cannot be resolved', () => {
    const state = resolveSessionRunnerRuntimeState({
      sessionId: 'sess-1',
      tracked: trackedSession({ processCommand: 'node --happy-starting-mode remote' }),
      currentIdentity: currentIdentity('0.2.11'),
      observedAtMs: 100,
    });

    expect(state.versionState).toBe('unknown');
    expect(state.plannedRestart.eligible).toBe(false);
    expect(state.plannedRestart.disabledReason).toBe('runner_entrypoint_unknown');
  });

  it('classifies a frozen tsx source-mode runner as stale against the installed version', () => {
    const state = resolveSessionRunnerRuntimeState({
      sessionId: 'sess-1',
      tracked: trackedSession({
        processCommand:
          'node --import /Users/alice/dev/happier/node_modules/tsx/dist/esm/index.mjs /Users/alice/dev/happier/apps/cli/src/index.ts codex --happy-starting-mode remote --started-by daemon',
      }),
      currentIdentity: currentIdentity('0.2.11'),
      observedAtMs: 100,
    });

    expect(state.versionState).toBe('stale');
    expect(state.plannedRestart.eligible).toBe(true);
  });

  it('never claims current for equal mutable source paths (tsx runners are frozen at spawn)', () => {
    // Same source root ≠ same code generation: tsx loads source at spawn and never hot-reloads,
    // so path equality cannot attest the generation. Must be unknown, not already_current.
    const state = resolveSessionRunnerRuntimeState({
      sessionId: 'sess-1',
      tracked: trackedSession({
        processCommand:
          'node --import /Users/alice/dev/happier/node_modules/tsx/dist/esm/index.mjs /Users/alice/dev/happier/apps/cli/src/index.ts codex --happy-starting-mode remote --started-by daemon',
      }),
      currentIdentity: {
        status: 'known',
        source: 'launch_spec',
        comparableId: 'path:/users/alice/dev/happier/apps/cli',
        entrypointVersion: null,
      },
      observedAtMs: 100,
    });

    expect(state.versionState).toBe('unknown');
    expect(state.plannedRestart.eligible).toBe(false);
    expect(state.plannedRestart.disabledReason).toBe('runner_generation_unattested');
    expect(SessionRunnerRuntimeStateV1Schema.parse(state)).toEqual(state);
  });

  it('fails closed when the current daemon entrypoint identity cannot be resolved', () => {
    const state = resolveSessionRunnerRuntimeState({
      sessionId: 'sess-1',
      tracked: trackedSession(),
      currentIdentity: unknownCurrentIdentity(),
      observedAtMs: 100,
    });

    expect(state.versionState).toBe('unknown');
    expect(state.daemon.currentEntrypointSource).toBe('unknown');
    expect(state.plannedRestart.eligible).toBe(false);
    expect(state.plannedRestart.disabledReason).toBe('current_entrypoint_unknown');
  });

  it('marks missing restart context ineligible while preserving stale status evidence', () => {
    const state = resolveSessionRunnerRuntimeState({
      sessionId: 'sess-1',
      tracked: trackedSession({ spawnOptions: undefined }),
      currentIdentity: currentIdentity('0.2.11'),
      observedAtMs: 100,
    });

    expect(state.versionState).toBe('stale');
    expect(state.plannedRestart.eligible).toBe(false);
    expect(state.plannedRestart.disabledReason).toBe('missing_spawn_options');
  });

  it.each([
    ['local', ' --happy-starting-mode local'],
    ['unknown', ''],
  ])('reports the starting mode without judging the restart by it (%s)', (startingMode, flag) => {
    const state = resolveSessionRunnerRuntimeState({
      sessionId: 'sess-1',
      tracked: trackedSession({
        processCommand:
          `node /Users/alice/.piggercode/cli-dev/versions/0.2.10/package-dist/index.mjs claude${flag} --started-by daemon`,
      }),
      currentIdentity: currentIdentity('0.2.11'),
      observedAtMs: 100,
    });

    expect(state.versionState).toBe('stale');
    expect(state.runner.startingMode).toBe(startingMode);
    expect(state.plannedRestart).toEqual({ supported: true, eligible: true, disabledReason: null });
  });

  it('rejects Windows-hosted runners from planned restart eligibility', () => {
    const base = trackedSession();
    if (!base.spawnOptions) throw new Error('Expected spawn options fixture');
    const state = resolveSessionRunnerRuntimeState({
      sessionId: 'sess-1',
      tracked: trackedSession({
        spawnOptions: {
          ...base.spawnOptions,
          windowsRemoteSessionLaunchMode: 'windows_terminal',
        } satisfies SpawnSessionOptions,
      }),
      currentIdentity: currentIdentity('0.2.11'),
      observedAtMs: 100,
    });

    expect(state.versionState).toBe('stale');
    expect(state.plannedRestart.eligible).toBe(false);
    expect(state.plannedRestart.disabledReason).toBe('windows_hosted_runner');
  });

  it('marks otherwise eligible runners ineligible while a turn is in progress', () => {
    const state = resolveSessionRunnerRuntimeState({
      sessionId: 'sess-1',
      tracked: trackedSession(),
      currentIdentity: currentIdentity('0.2.11'),
      observedAtMs: 100,
      resolveActivityDisabledReason: () => 'turn_in_progress',
    });

    expect(state.versionState).toBe('stale');
    expect(state.plannedRestart.eligible).toBe(false);
    expect(state.plannedRestart.disabledReason).toBe('turn_in_progress');
  });
});
