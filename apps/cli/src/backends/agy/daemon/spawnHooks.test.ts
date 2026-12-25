import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createProbeTempDir, writeExecutableScript } from '@/capabilities/probes/agentModelsProbe.testkit';

const effort = (value: string) => ({
  v: 1 as const,
  updatedAt: 1,
  overrides: { reasoning_effort: { updatedAt: 1, value } },
});

describe('starting an agy session', () => {
  let fixture: Awaited<ReturnType<typeof createProbeTempDir>>;

  beforeEach(async () => {
    fixture = await createProbeTempDir('piggercode-agy-spawn');
    await mkdir(join(fixture.dir, 'home'));
    // agy itself (the boundary) on a machine whose one login offers one model at two levels.
    await writeExecutableScript(join(fixture.dir, 'agy'), [
      '#!/bin/sh',
      `[ "$1" = models ] && printf 'gemini-helium-high\\tGemini Helium (High)\\ngemini-helium-low\\tGemini Helium (Low)\\n'`,
    ].join('\n'));
    vi.stubEnv('PIGGERCODE_AGY_PATH', join(fixture.dir, 'agy'));
    vi.stubEnv('PIGGERCODE_HOME_DIR', join(fixture.dir, 'piggercode'));
    vi.stubEnv('HOME', join(fixture.dir, 'home'));
    vi.resetModules();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fixture.cleanup();
  });

  it('refuses a new session whose model no login offers, by what the model picker learned, and lets every other one start', async () => {
    const { agyDaemonSpawnHooks } = await import('./spawnHooks');
    const { agyPreflightSessionControlsProbeAdapter } = await import('../preflight/agyPreflightSessionControlsProbeAdapter');
    const check = agyDaemonSpawnHooks.validateSpawn!;
    const missing = { modelId: 'gemini-4-neon', configOptionOverrides: effort('high') };

    // The only login there is was never asked: the session does not wait for that.
    expect(await check({ newSession: missing })).toEqual({ ok: true });

    await agyPreflightSessionControlsProbeAdapter.probeModelsRaw!({ cwd: fixture.dir, timeoutMs: 5_000 });
    expect(await check({ newSession: missing })).toEqual({ ok: false, errorMessage: expect.stringContaining('gemini-4-neon-high') });
    expect(await check({ newSession: { modelId: 'gemini-helium', configOptionOverrides: effort('xhigh') } })).toMatchObject({ ok: false });

    expect(await check({ newSession: { modelId: 'gemini-helium', configOptionOverrides: effort('low') } })).toEqual({ ok: true });
    expect(await check({ newSession: { modelId: 'default' } })).toEqual({ ok: true });
    // A session that is opened again keeps its conversation, whatever its login offers now.
    expect(await check({})).toEqual({ ok: true });
  });

  it('refuses new and reopened sessions on a machine whose logins were all removed', async () => {
    const { agyDaemonSpawnHooks } = await import('./spawnHooks');
    const { resolveAgyAccountsDir, markAgyHomeAdopted } = await import('../accounts/agyHomeAdoption');
    await mkdir(resolveAgyAccountsDir(), { recursive: true });
    await markAgyHomeAdopted(resolveAgyAccountsDir());

    const refused = { ok: false, errorMessage: expect.stringContaining('Accounts & usage') };
    expect(await agyDaemonSpawnHooks.validateSpawn!({ newSession: { modelId: 'default' } })).toEqual(refused);
    expect(await agyDaemonSpawnHooks.validateSpawn!({})).toEqual(refused);
  });
});
