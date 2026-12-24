import { describe, expect, it } from 'vitest';

import { createAgyLoginModels, type AgyModelsLogin } from './agyLoginModels';

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const NEON = { id: 'gemini-4-neon-high', name: 'Gemini Neon (High)' };
const HELIUM = { id: 'gemini-helium-high', name: 'Gemini Helium (High)' };

const login = (accountId: string, entry: string | null = null): AgyModelsLogin => ({ accountId, homeDir: `/logins/${accountId}`, entry });

/** agy on each login (the boundary): what it lists, or null when it answers nothing. */
function agy(lists: Record<string, ReadonlyArray<typeof NEON> | null>) {
  let clock = NOW;
  const asked: string[] = [];
  const models = createAgyLoginModels({
    readModels: async ({ accountId }) => {
      asked.push(accountId);
      await Promise.resolve();
      return lists[accountId] ?? null;
    },
    now: () => clock,
  });
  return { models, asked, lists, advance: (ms: number) => { clock += ms; } };
}

describe('createAgyLoginModels', () => {
  it('tells what a login offers once agy was asked on it, and asks once however many wait', async () => {
    const { models, asked } = agy({ b: [HELIUM], c: [HELIUM, NEON] });
    expect(models.offer(login('c'), 'gemini-4-neon-high')).toBe('unknown');
    await Promise.all([models.read([login('b'), login('c')]), models.read([login('c')])]);
    expect(models.offer(login('b'), 'gemini-4-neon-high')).toBe('not_offered');
    expect(models.offer(login('c'), 'gemini-4-neon-high')).toBe('offered');
    await models.read([login('b'), login('c')]);
    expect(asked.sort()).toEqual(['b', 'c']);
  });

  it('asks again only for a list older than allowed, or when told to', async () => {
    const { models, asked, advance } = agy({ b: [HELIUM] });
    await models.read([login('b')]);
    advance(5 * MINUTE);
    await models.read([login('b')], { maxAgeMs: 6 * MINUTE });
    expect(asked).toHaveLength(1);
    await models.read([login('b')], { maxAgeMs: 5 * MINUTE });
    expect(asked).toHaveLength(2);
    await models.read([login('b')], { force: true });
    expect(asked).toHaveLength(3);
  });

  it('keeps the last list when a login cannot be asked again, but no longer says it lacks a model', async () => {
    const { models, lists } = agy({ b: [HELIUM] });
    await models.read([login('b')]);
    lists.b = null;
    await models.read([login('b')], { force: true });
    expect(models.known(login('b'))).toMatchObject({ models: [HELIUM], readAtMs: NOW, renewFailed: true });
    expect(models.offer(login('b'), 'gemini-helium-high')).toBe('offered');
    expect(models.offer(login('b'), 'gemini-4-neon-high')).toBe('unknown');
  });

  it('leaves a login that did not answer alone for a while, unless told to ask', async () => {
    const { models, asked, advance, lists } = agy({ b: null });
    await models.read([login('b')]);
    await models.read([login('b')]);
    expect(asked).toHaveLength(1);
    advance(MINUTE);
    await models.read([login('b')]);
    expect(asked).toHaveLength(2);
    lists.b = [HELIUM];
    await models.read([login('b')], { force: true });
    expect(models.offer(login('b'), 'gemini-helium-high')).toBe('offered');
  });

  it('does not take an earlier login\'s list for the one that replaced it under the same name', async () => {
    const { models } = agy({ b: [HELIUM] });
    await models.read([login('b', 'first')]);
    expect(models.known(login('b', 'second'))).toBeNull();
    expect(models.offer(login('b', 'second'), 'gemini-4-neon-high')).toBe('unknown');
  });
});
