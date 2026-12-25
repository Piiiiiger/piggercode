import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DAEMON_SERVICE_MANAGED_BY_ENV_KEY } from '@/daemon/service/plan';

import type { askForProjectMap } from './askForProjectMap';
import { ProjectMapGenerationError } from './projectMapGenerationError';
import { createProjectMapGenerations } from './projectMapGenerations';

// Real files; a test can do something at the moment one of the calls is made.
const files = vi.hoisted(() => ({ onCall: (_name: string): void => undefined }));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return Object.fromEntries(Object.entries(real).map(([name, call]) => [name, typeof call !== 'function' ? call
    : (...args: readonly unknown[]): unknown => { files.onCall(name); return Reflect.apply(call, real, args); }]));
});

type Ask = typeof askForProjectMap;
type Asked = Parameters<Ask>[0] & Readonly<{ answer: (text: string) => void; fail: (error: unknown) => void }>;

const ANSWER = '```markdown\n# Shop\n\n- Cart `src/cart.ts`: holds what was chosen\n- Pay `src/pay.ts`: takes the money\n```';
let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pc-map-generate-'));
  await mkdir(join(folder, 'src'));
  await writeFile(join(folder, 'src', 'cart.ts'), '');
});
afterEach(async () => {
  files.onCall = () => undefined;
  vi.unstubAllEnvs();
  await rm(folder, { recursive: true, force: true });
});

/** Generations with an AI that answers when the test says so, and ends when it is stopped. */
function withAi() {
  const asked: Asked[] = [];
  const ask: Ask = (params) => new Promise((answer, fail) => {
    asked.push({ ...params, answer, fail });
    params.signal.addEventListener('abort', () => fail(params.signal.reason), { once: true });
  });
  const generations = createProjectMapGenerations(ask);
  const start = (options: Partial<Parameters<typeof generations.start>[0]> = {}) => generations.start({
    folder, agentId: 'claude', language: 'en', mayWrite: async () => true, readLog: async () => ({ success: false, errorCode: 'NOT_REPOSITORY' }), ...options,
  });
  const ends = async () => await vi.waitFor(() => {
    const now = generations.get(folder)!;
    expect(['running', 'stopping']).not.toContain(now.state);
    return now;
  }, { interval: 2 });
  const isAsked = async (times = 1) => await vi.waitFor(() => expect(asked).toHaveLength(times), { interval: 2 });
  return { generations, asked, start, ends, isAsked };
}

const map = async () => await readFile(join(folder, '.piggercode', 'project-map.md'), 'utf8').catch(() => null);

describe('generating the map of a project', () => {
  it('has the AI look through the project and writes what it answers, with only paths that are there', async () => {
    const { generations, asked, start, ends, isAsked } = withAi();
    expect(generations.get(folder)).toBeNull();
    const { generationId } = start({ language: 'zh-Hans' });
    await isAsked();
    expect(asked[0]).toMatchObject({ folder, agentId: 'claude', language: 'zh-Hans', files: { list: '.: src/\nsrc: cart.ts', complete: true } });
    // Its folders were looked through for the list: with a folder of another computer that alone takes a while.
    expect(generations.get(folder)).toMatchObject({ generationId, agentId: 'claude', state: 'running', lookingAt: 'src' });
    asked[0]!.onLookingAt('src/cart.ts');
    expect(generations.get(`${folder}/`)).toMatchObject({ generationId, lookingAt: 'src/cart.ts' });

    asked[0]!.answer(ANSWER);
    const done = await ends();
    expect(done).toMatchObject({ generationId, state: 'done' });
    expect(done).not.toHaveProperty('lookingAt');
    expect(await map()).toBe('# Shop\n\n- Cart `src/cart.ts`：holds what was chosen\n- Pay：takes the money\n');
  });

  it('has one at a time in a folder: asking again gives the one that is under way', async () => {
    const { asked, start, isAsked } = withAi();
    const first = start();
    expect(start({ agentId: 'codex' })).toMatchObject({ generationId: first.generationId, agentId: 'claude' });
    await isAsked();
    expect(asked).toHaveLength(1);
  });

  it('stops the one the user saw and no later one', async () => {
    const { generations, asked, start, ends, isAsked } = withAi();
    const first = start();
    await isAsked();
    expect(generations.stop(folder, first.generationId)).toMatchObject({ state: 'stopping' });
    expect(await ends()).toMatchObject({ generationId: first.generationId, state: 'stopped' });
    expect(await readdir(folder)).toEqual(['src']);

    const second = start({ agentId: 'codex' });
    await isAsked(2);
    expect(generations.stop(folder, first.generationId)).toMatchObject({ generationId: second.generationId, agentId: 'codex', state: 'running' });
    expect(asked[1]!.signal.aborted).toBe(false);
  });

  it('says it was stopped only when it left nothing, whichever file call it was stopped at', async () => {
    const seen = new Set<string>();
    for (let at = 1, answer: string | undefined = 'none yet'; answer; at += 1) {
      const { generations, asked, start, ends, isAsked } = withAi();
      const { generationId } = start();
      await isAsked();
      let calls = 0;
      answer = undefined;
      files.onCall = () => {
        calls += 1;
        if (calls === at) answer = generations.stop(folder, generationId)?.state;
      };
      asked[0]!.answer(ANSWER);
      const { state } = await ends();
      files.onCall = () => undefined;
      const left = (await readdir(folder)).includes('.piggercode') ? (await readdir(join(folder, '.piggercode'))).sort().join() : 'nothing';
      if (answer) seen.add(`${answer}, ${state}, ${left}`);
      await rm(join(folder, '.piggercode'), { recursive: true, force: true });
    }
    expect([...seen]).toEqual(['stopping, stopped, nothing', 'running, done, .gitignore,project-map.md']);
  });

  it('says what came of the last step when it was too late to stop that', async () => {
    const { generations, asked, start, ends, isAsked } = withAi();
    const { generationId } = start();
    await isAsked();
    files.onCall = (name) => {
      if (name !== 'link') return;
      writeFileSync(join(folder, '.piggercode', 'project-map.md'), 'mine');
      generations.stop(folder, generationId);
    };
    asked[0]!.answer(ANSWER);
    expect(await ends()).toMatchObject({ state: 'failed', errorCode: 'map_exists' });
    expect(await map()).toBe('mine');
  });

  it.each([
    ['The folder is empty, there is nothing to divide.', 'not_a_map'],
    ["You've hit your limit · resets 3am", 'usage_limit'],
  ])('says why there is no map after the answer "%s"', async (answer, errorCode) => {
    const { asked, start, ends, isAsked } = withAi();
    start();
    await isAsked();
    asked[0]!.answer(answer);
    expect(await ends()).toMatchObject({ state: 'failed', errorCode });
    expect(await readdir(folder)).toEqual(['src']);
  });

  it('gives a reason of its own for an error, never the error\'s words', async () => {
    const { asked, start, ends, isAsked } = withAi();
    start();
    await isAsked();
    asked[0]!.fail(new Error('secret-token in /home/me/account'));
    expect(JSON.stringify(await ends())).not.toContain('secret');
    expect(await ends()).toMatchObject({ state: 'failed', errorCode: 'failed' });

    start();
    await isAsked(2);
    asked[1]!.fail(new ProjectMapGenerationError('no_account'));
    expect(await ends()).toMatchObject({ state: 'failed', errorCode: 'no_account' });
  });

  it('asks no AI where a map could not be written anyway', async () => {
    const { asked, start, ends } = withAi();
    start({ mayWrite: async () => false });
    expect(await ends()).toMatchObject({ state: 'failed', errorCode: 'folder_unavailable' });

    await mkdir(join(folder, '.piggercode'));
    await writeFile(join(folder, '.piggercode', 'project-map.md'), 'mine');
    start();
    expect(await ends()).toMatchObject({ state: 'failed', errorCode: 'map_exists' });
    expect(await map()).toBe('mine');

    await rm(folder, { recursive: true });
    start();
    expect(await ends()).toMatchObject({ state: 'failed', errorCode: 'folder_gone' });
    expect(asked).toEqual([]);
  });

  it('asks no AI on a computer that only lends its folders', async () => {
    vi.stubEnv(DAEMON_SERVICE_MANAGED_BY_ENV_KEY, 'desktop');
    const { asked, start, ends } = withAi();
    start();
    expect(await ends()).toMatchObject({ state: 'failed', errorCode: 'agents_not_hosted' });
    expect(asked).toEqual([]);
  });

  it('writes nothing once this machine may not write there any more', async () => {
    const { asked, start, ends, isAsked } = withAi();
    let allowed = true;
    start({ mayWrite: async (path) => { expect(path).toBe(join(folder, '.piggercode', 'project-map.md')); return allowed; } });
    await isAsked();
    allowed = false;
    asked[0]!.answer(ANSWER);
    expect(await ends()).toMatchObject({ state: 'failed', errorCode: 'folder_unavailable' });
    expect(await readdir(folder)).toEqual(['src']);
  });
});
