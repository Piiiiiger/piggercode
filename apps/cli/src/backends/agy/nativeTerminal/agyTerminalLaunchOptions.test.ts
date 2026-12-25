import { buildAcpConfigOptionOverridesV1FromConfigOptions, type SpawnConfigOptionValue } from '@piggercode/protocol';
import { describe, expect, it } from 'vitest';

import { planAgyModelRequest } from '@/backends/agy/models/agyModelEffort';

import { checkAgyTerminalLaunchOptions } from './agyTerminalLaunchOptions';

type Choice = Readonly<{
  modelId?: string;
  agentModeId?: string;
  configOptions?: Record<string, SpawnConfigOptionValue>;
  launchProfile?: string;
}>;

function overridesOf(choice: Choice) {
  return buildAcpConfigOptionOverridesV1FromConfigOptions({ configOptions: choice.configOptions, updatedAt: 1 });
}

function check(choice: Choice) {
  return checkAgyTerminalLaunchOptions({
    modelId: choice.modelId ?? null,
    typedPermissionMode: 'yolo',
    agentModeId: choice.agentModeId ?? null,
    configOptionOverrides: overridesOf(choice),
    launchProfile: choice.launchProfile ?? null,
  });
}

function launchArgs(choice: Choice) {
  return planAgyModelRequest({ modelId: choice.modelId ?? null, configOptionOverrides: overridesOf(choice) }).args;
}

describe('checkAgyTerminalLaunchOptions', () => {
  it('lets through a model with a thinking level, which the launch passes on', () => {
    const choice = { modelId: 'gemini-4-neon', configOptions: { reasoning_effort: 'high' } };
    expect(check(choice)).toEqual([]);
    expect(launchArgs(choice)).toEqual(['--model=gemini-4-neon', '--effort=high']);
  });

  it.each<[string, Choice, RegExp]>([
    ['a thinking level without a model', { configOptions: { reasoning_effort: 'high' } }, /"high".*--model/],
    ['a thinking level next to the default model', { modelId: 'default', configOptions: { reasoning_effort: 'high' } }, /"high".*--model/],
    ['a thinking level next to a model that names its own', { modelId: 'gpt-oss-120b-medium', configOptions: { reasoning_effort: 'high' } }, /gpt-oss-120b-medium.*already/],
    ['a thinking level agy does not have', { modelId: 'gemini-4-neon', configOptions: { reasoning_effort: 'turbo' } }, /"turbo".*low, medium, high/],
    ['an option it does not have', { modelId: 'gemini-4-neon', configOptions: { ultracode: true } }, /ultracode/],
    ['an agent mode', { agentModeId: 'plan' }, /agent mode.*"plan"/],
    ['a launch profile', { launchProfile: 'work' }, /launch profile.*"work"/],
  ])('names %s', (_what, choice, reason) => {
    const reasons = check(choice);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(reason);
    expect(launchArgs(choice).some((arg) => arg.startsWith('--effort'))).toBe(false);
  });
});
