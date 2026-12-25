import { buildAcpConfigOptionOverridesV1FromConfigOptions, type SpawnConfigOptionValue } from '@piggercode/protocol';
import { describe, expect, it } from 'vitest';

import { checkCodexTerminalLaunchOptions, codexTerminalControlArgs } from './codexTerminalLaunchOptions';

function check(choice: Readonly<{ agentModeId?: string; configOptions?: Record<string, SpawnConfigOptionValue> }>) {
  return checkCodexTerminalLaunchOptions({
    modelId: 'gpt-5.5',
    typedPermissionMode: 'yolo',
    agentModeId: choice.agentModeId ?? null,
    configOptionOverrides: buildAcpConfigOptionOverridesV1FromConfigOptions({ configOptions: choice.configOptions, updatedAt: 1 }),
    launchProfile: 'work',
  });
}

function launchArgs(configOptions: Record<string, SpawnConfigOptionValue>) {
  return codexTerminalControlArgs({
    permissionMode: null,
    agentModeId: null,
    modelId: null,
    configOptionOverrides: buildAcpConfigOptionOverridesV1FromConfigOptions({ configOptions, updatedAt: 1 }),
  }).join(' ');
}

describe('checkCodexTerminalLaunchOptions', () => {
  it.each<[string, Record<string, SpawnConfigOptionValue>, string]>([
    ['a thinking level', { reasoning_effort: 'high' }, 'model_reasoning_effort="high"'],
    ['a thinking level PiggerCode has never heard of', { reasoning_effort: 'galaxy' }, 'model_reasoning_effort="galaxy"'],
    ['the fast speed', { service_tier: 'fast' }, 'service_tier="fast"'],
  ])('lets through %s, which the launch passes on', (_what, configOptions, passed) => {
    expect(check({ configOptions })).toEqual([]);
    expect(launchArgs(configOptions)).toContain(passed);
  });

  it.each<[string, Record<string, SpawnConfigOptionValue>, RegExp]>([
    ['another speed', { service_tier: 'slow' }, /service_tier.*"fast".*"slow"/],
    ['a thinking level that is no text', { reasoning_effort: 3 }, /thinking level.*"3"/],
    ['Ultracode', { ultracode: true }, /ultracode/],
    ['an option it does not have', { verbosity: 'low' }, /verbosity/],
  ])('names %s, which the launch leaves out', (_what, configOptions, reason) => {
    const reasons = check({ configOptions });
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(reason);
    expect(launchArgs(configOptions)).toBe(launchArgs({}));
  });

  it('names an agent mode, which Codex does not have', () => {
    expect(check({ agentModeId: 'plan' })).toEqual([expect.stringMatching(/agent mode.*"plan"/)]);
  });
});
