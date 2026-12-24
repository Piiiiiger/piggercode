import { describe, expect, it, vi } from 'vitest';

import type { DaemonSpawnHooks } from '../spawnHooks';
import { resolveSpawnChildEnvironment } from './resolveSpawnChildEnvironment';

describe('resolveSpawnChildEnvironment provider validation context', () => {
  it('validates against the effective session directory and child environment', async () => {
    const validateSpawn = vi.fn(async () => ({ ok: true as const }));

    const result = await resolveSpawnChildEnvironment({
      options: {
        directory: 'C:\\workspace',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      },
      profileEnvironmentVariables: { ProgramFiles: 'C:\\Program Files' },
      daemonSpawnHooks: { validateSpawn },
      processEnv: { PATH: 'C:\\Windows\\System32', USERPROFILE: 'C:\\Users\\alice' },
      connectedServiceAuth: {
        env: { CODEX_HOME: 'C:\\happier\\codex-home' },
        cleanupOnFailure: null,
        cleanupOnExit: null,
      },
      logDebug: () => {},
      logInfo: () => {},
      logWarn: () => {},
    });

    expect(result.ok).toBe(true);
    expect(validateSpawn).toHaveBeenCalledWith(expect.objectContaining({
      directory: 'C:\\workspace',
      environmentVariables: expect.objectContaining({
        PATH: 'C:\\Windows\\System32',
        USERPROFILE: 'C:\\Users\\alice',
        ProgramFiles: 'C:\\Program Files',
        CODEX_HOME: 'C:\\happier\\codex-home',
      }),
    }));
  });

  it('says what a new session asks its agent for, and nothing of it for one that is opened again', async () => {
    const asked: Array<Parameters<NonNullable<DaemonSpawnHooks['validateSpawn']>>[0]> = [];
    const sessionConfigOptionOverrides = {
      v: 1 as const, updatedAt: 1, overrides: { reasoning_effort: { updatedAt: 1, value: 'high' } },
    };
    for (const existing of [{}, { existingSessionId: 'session-1' }, { resume: 'conversation-1' }]) {
      await resolveSpawnChildEnvironment({
        options: {
          directory: '/workspace',
          backendTarget: { kind: 'builtInAgent', agentId: 'agy' },
          modelId: 'gemini-4-neon',
          sessionConfigOptionOverrides,
          ...existing,
        },
        profileEnvironmentVariables: {},
        daemonSpawnHooks: { validateSpawn: async (selection) => { asked.push(selection); return { ok: true }; } },
        processEnv: {},
        logDebug: () => {},
        logInfo: () => {},
        logWarn: () => {},
      });
    }
    expect(asked.map((selection) => selection.newSession)).toEqual([
      { modelId: 'gemini-4-neon', configOptionOverrides: sessionConfigOptionOverrides },
      undefined,
      undefined,
    ]);
  });
});
