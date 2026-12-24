import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createProbeTempDir, writeExecutableScript } from '@/capabilities/probes/agentModelsProbe.testkit';

describe('Antigravity (agy) preflight model probing', () => {
  let fixture: Awaited<ReturnType<typeof createProbeTempDir>>;

  /** agy itself (the boundary), on a machine with its one login. */
  async function fakeAgy(scriptBody: string): Promise<void> {
    await writeExecutableScript(join(fixture.dir, 'agy'), `#!/bin/sh\n${scriptBody}\n`);
  }

  async function probe(options: Readonly<{ bypassCache?: boolean; timeoutMs?: number }> = {}) {
    const { probeAgentModelsBestEffort } = await import('@/capabilities/probes/agentModelsProbe');
    return await probeAgentModelsBestEffort({ agentId: 'agy', cwd: fixture.dir, timeoutMs: 5_000, ...options });
  }

  beforeEach(async () => {
    fixture = await createProbeTempDir('piggercode-agy-models');
    await mkdir(join(fixture.dir, 'home'));
    vi.stubEnv('PIGGERCODE_AGY_PATH', join(fixture.dir, 'agy'));
    vi.stubEnv('PIGGERCODE_HOME_DIR', join(fixture.dir, 'piggercode'));
    vi.stubEnv('HOME', join(fixture.dir, 'home'));
    // What is known of a login lasts as long as the process.
    vi.resetModules();
  });

  afterEach(async () => {
    // A log line written later would make the folder again.
    (await import('@/ui/logger')).logger.flushSync();
    vi.unstubAllEnvs();
    await fixture.cleanup();
  });

  it('groups effort variants from `agy models` into base models with Thinking options and keeps standalone models ungrouped', async () => {
    await fakeAgy(`if [ "$1" = "models" ]; then
  printf 'Fetching available models...\\n' >&2
  printf 'gemini-4-neon-high\\tGemini 4 Neon (High)\\n'
  printf 'gemini-4-neon-xhigh\\tGemini 4 Neon (XHigh)\\n'
  printf 'gemini-4-neon-medium\\tGemini 4 Neon (Medium)\\n'
  printf 'gemini-4-neon-low\\tGemini 4 Neon (Low)\\n'
  printf 'gemini-pro-orchestrator\\tOrchestrator (Carbon)\\n'
  printf 'gemini-3.8-flash-high\\tGemini 3.8 Flash (High)\\n'
  printf 'gemini-3.8-flash-low\\tGemini 3.8 Flash (Low)\\n'
  printf 'gpt-oss-120b-medium\\tGPT-OSS 120B (Medium)\\n'
  exit 0
fi
exit 1`);

    const res = await probe();

    expect(res.provider).toBe('agy');
    expect(res.source).toBe('dynamic');
    expect(res.availableModels).toEqual([
      { id: 'default', name: 'Default' },
      {
        id: 'gemini-4-neon',
        name: 'Gemini 4 Neon',
        description: 'gemini-4-neon',
        modelOptions: [
          {
            id: 'reasoning_effort',
            name: 'Thinking',
            type: 'select',
            currentValue: 'high',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' },
              { value: 'xhigh', name: 'XHigh' },
            ],
          },
        ],
      },
      {
        id: 'gemini-pro-orchestrator',
        name: 'Orchestrator (Carbon)',
        description: 'gemini-pro-orchestrator',
      },
      {
        id: 'gemini-3.8-flash',
        name: 'Gemini 3.8 Flash',
        description: 'gemini-3.8-flash',
        modelOptions: [
          {
            id: 'reasoning_effort',
            name: 'Thinking',
            type: 'select',
            currentValue: 'high',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'high', name: 'High' },
            ],
          },
        ],
      },
      {
        id: 'gpt-oss-120b-medium',
        name: 'GPT-OSS 120B (Medium)',
        description: 'gpt-oss-120b-medium',
      },
    ]);
  });

  it('parses space-padded column output from `agy models` with descriptions and grouped Thinking options', async () => {
    await fakeAgy(`if [ "$1" = "models" ]; then
  printf 'gemini-4-carbon-medium         Gemini 4 Carbon (Medium)\\n'
  printf 'gemini-4-carbon-high           Gemini 4 Carbon (High)\\n'
  printf 'gemini-pro-orchestrator-neon   Orchestrator (Neon)\\n'
  exit 0
fi
exit 1`);

    const res = await probe();

    expect(res.source).toBe('dynamic');
    expect(res.availableModels).toEqual([
      { id: 'default', name: 'Default' },
      {
        id: 'gemini-4-carbon',
        name: 'Gemini 4 Carbon',
        description: 'gemini-4-carbon',
        modelOptions: [
          {
            id: 'reasoning_effort',
            name: 'Thinking',
            type: 'select',
            currentValue: 'medium',
            options: [
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' },
            ],
          },
        ],
      },
      {
        id: 'gemini-pro-orchestrator-neon',
        name: 'Orchestrator (Neon)',
        description: 'gemini-pro-orchestrator-neon',
      },
    ]);
  });

  it('falls back to Default with refreshError when `agy models` fails', async () => {
    await fakeAgy('exit 1');

    const res = await probe();

    expect(res.provider).toBe('agy');
    expect(res.source).toBe('static');
    expect(res.refreshError).toBe(true);
    expect(res.availableModels).toEqual([{ id: 'default', name: 'Default' }]);
  });

  it('answers from what agy listed before, and keeps that list when agy does not answer a refresh', async () => {
    await fakeAgy(`printf 'gemini-helium-high\\tGemini Helium (High)\\n'`);
    const first = await probe();
    expect(first).toMatchObject({ source: 'dynamic', refreshError: false });
    await fakeAgy('exit 1');
    expect(await probe()).toEqual(first);
    expect(await probe({ bypassCache: true })).toMatchObject({
      source: 'dynamic', refreshError: true, observedAt: first.observedAt, availableModels: first.availableModels,
    });
  });

  it('stops waiting at the limit of the request, and has the answer for the next one', async () => {
    const askedPath = join(fixture.dir, 'asked');
    await fakeAgy(`echo asked >> '${askedPath}'\nsleep 1\nprintf 'gemini-helium-high\\tGemini Helium (High)\\n'`);
    expect(await probe({ timeoutMs: 300 })).toMatchObject({ source: 'static', refreshError: true });
    expect(await probe()).toMatchObject({ source: 'dynamic', availableModels: [{ id: 'default' }, { id: 'gemini-helium-high' }] });
    expect(await readFile(askedPath, 'utf8')).toBe('asked\n');
  });
});
