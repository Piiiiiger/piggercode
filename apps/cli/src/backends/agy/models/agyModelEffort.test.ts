import { describe, expect, it } from 'vitest';

import { isAgyModelOffered, planAgyModelRequest } from './agyModelEffort';

const effort = (value: string) => ({
  v: 1 as const,
  updatedAt: 1,
  overrides: { reasoning_effort: { updatedAt: 1, value } },
});

/** What `agy models` (1.6.3) printed for two logins with different plans, shortened. */
const SMALL = [
  { id: 'gemini-helium-high', name: 'Gemini Helium (High)' },
  { id: 'gemini-helium-low', name: 'Gemini Helium (Low)' },
];
const LARGE = [
  { id: 'gemini-4-neon-high', name: 'Gemini Neon (High)' },
  { id: 'gemini-4-neon-low', name: 'Gemini Neon (Low)' },
  { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
  { id: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)' },
];

describe('planAgyModelRequest', () => {
  it('requires the very model and level the session asks agy for', () => {
    expect(planAgyModelRequest({ modelId: 'gemini-4-neon', configOptionOverrides: effort('high') })).toEqual({
      args: ['--model=gemini-4-neon', '--effort=high'],
      requiredModelId: 'gemini-4-neon-high',
    });
    // The id names the level already: a level chosen beside it is not passed, so it is not required either.
    expect(planAgyModelRequest({ modelId: 'gpt-oss-120b-medium', configOptionOverrides: effort('high') })).toEqual({
      args: ['--model=gpt-oss-120b-medium'],
      requiredModelId: 'gpt-oss-120b-medium',
    });
  });

  it('requires nothing when agy keeps its own model', () => {
    for (const modelId of [null, '', '  ', 'default']) {
      expect(planAgyModelRequest({ modelId, configOptionOverrides: effort('high') })).toEqual({ args: [], requiredModelId: null });
    }
  });
});

describe('isAgyModelOffered', () => {
  it('finds a model by id only at the level asked for, and at any level when none was asked for', () => {
    expect(isAgyModelOffered('gemini-4-neon-high', LARGE)).toBe(true);
    expect(isAgyModelOffered('gemini-4-neon-medium', LARGE)).toBe(false);
    expect(isAgyModelOffered('gemini-4-neon', LARGE)).toBe(true);
    expect(isAgyModelOffered('gemini-4-neon', SMALL)).toBe(false);
    expect(isAgyModelOffered('gemini-4', LARGE)).toBe(false);
  });

  it('takes a level asked of a model that is listed without levels', () => {
    expect(isAgyModelOffered('gemini-pro-orchestrator-high', LARGE)).toBe(true);
  });

  it('finds a model by the name agy shows, which agy also takes', () => {
    const { requiredModelId } = planAgyModelRequest({ modelId: 'Gemini Neon', configOptionOverrides: effort('high') });
    expect(isAgyModelOffered(requiredModelId!, LARGE)).toBe(true);
    expect(isAgyModelOffered(requiredModelId!, SMALL)).toBe(false);
    expect(isAgyModelOffered('gemini neon (low)', LARGE)).toBe(true);
  });
});
