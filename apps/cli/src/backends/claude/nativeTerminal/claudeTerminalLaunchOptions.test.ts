import { buildAcpConfigOptionOverridesV1FromConfigOptions, type SpawnConfigOptionValue } from '@piggercode/protocol';
import { describe, expect, it } from 'vitest';

import type { PermissionMode } from '@/api/types';

import { planClaudeNativeTerminalLaunch } from './claudeNativeTerminalLaunch';
import { checkClaudeTerminalLaunchOptions } from './claudeTerminalLaunchOptions';

type Choice = Readonly<{
  modelId?: string;
  permissionMode?: PermissionMode;
  agentModeId?: string;
  configOptions?: Record<string, SpawnConfigOptionValue>;
  launchProfile?: string;
}>;

function overridesOf(choice: Choice) {
  return buildAcpConfigOptionOverridesV1FromConfigOptions({ configOptions: choice.configOptions, updatedAt: 1 });
}

function check(choice: Choice) {
  return checkClaudeTerminalLaunchOptions({
    modelId: choice.modelId ?? null,
    typedPermissionMode: choice.permissionMode ?? null,
    agentModeId: choice.agentModeId ?? null,
    configOptionOverrides: overridesOf(choice),
    launchProfile: choice.launchProfile ?? null,
  });
}

/** What the launch really gives Claude for the same choice. */
function launchArgs(choice: Choice) {
  const { args } = planClaudeNativeTerminalLaunch({
    resumeClaudeSessionId: null,
    firstPrompt: null,
    controls: {
      permissionMode: choice.permissionMode ?? null,
      agentModeId: choice.agentModeId ?? null,
      modelId: choice.modelId ?? null,
      configOptionOverrides: overridesOf(choice),
    },
    transcriptExists: () => false,
    newClaudeSessionId: () => 'new-id',
  });
  const valueAfter = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  return {
    effort: valueAfter('--effort'),
    permissionMode: valueAfter('--permission-mode'),
    ultracode: (JSON.parse(valueAfter('--settings')!) as { ultracode?: boolean }).ultracode,
  };
}

describe('checkClaudeTerminalLaunchOptions', () => {
  it.each<[string, Choice, Partial<ReturnType<typeof launchArgs>>]>([
    ['no choice at all', {}, {}],
    ['a model PiggerCode does not list, alone', { modelId: 'claude-next-1' }, {}],
    ['a thinking level the model has', { modelId: 'claude-opus-5', configOptions: { reasoning_effort: 'high' } }, { effort: 'high' }],
    ['Ultracode on a model that has it', { modelId: 'claude-opus-5', configOptions: { ultracode: true } }, { ultracode: true }],
    ['Ultracode switched off', { modelId: 'claude-opus-5', configOptions: { ultracode: 'false' } }, { ultracode: false }],
    ['plan mode', { agentModeId: 'plan' }, { permissionMode: 'plan' }],
    ['plan mode with the permission that means the same', { agentModeId: 'plan', permissionMode: 'plan' }, { permissionMode: 'plan' }],
    ['a permission mode', { permissionMode: 'yolo' }, { permissionMode: 'bypassPermissions' }],
    ['a launch profile', { launchProfile: 'work' }, {}],
    ['an option that was cleared', { configOptions: { reasoning_effort: null } }, {}],
  ])('lets through %s', (_what, choice, launched) => {
    expect(check(choice)).toEqual([]);
    expect(launchArgs(choice)).toMatchObject(launched);
  });

  it.each<[string, Choice, RegExp, Partial<ReturnType<typeof launchArgs>>]>([
    ['a thinking level without a model', { configOptions: { reasoning_effort: 'high' } }, /"high".*--model/, { effort: undefined }],
    ['a thinking level Claude does not have', { modelId: 'claude-opus-5', configOptions: { reasoning_effort: 'turbo' } }, /"turbo".*low, medium, high/, { effort: undefined }],
    ['a thinking level on a model without any', { modelId: 'claude-haiku-4-5', configOptions: { reasoning_effort: 'high' } }, /claude-haiku-4-5.*no thinking levels/, { effort: undefined }],
    ['a thinking level the launch would step down', { modelId: 'claude-sonnet-4-6', configOptions: { reasoning_effort: 'xhigh' } }, /"xhigh".*high/, { effort: 'high' }],
    ['a thinking level on a model PiggerCode does not list', { modelId: 'claude-next-1', configOptions: { reasoning_effort: 'high' } }, /claude-next-1.*inside Claude/, { effort: undefined }],
    ['Ultracode without a model', { configOptions: { ultracode: true } }, /Ultracode.*--model/, { ultracode: undefined }],
    ['Ultracode on a model without it', { modelId: 'claude-sonnet-4-6', configOptions: { ultracode: true } }, /claude-sonnet-4-6.*Ultracode/, { ultracode: undefined }],
    ['Ultracode on a model PiggerCode does not list', { modelId: 'claude-next-1', configOptions: { ultracode: true } }, /claude-next-1.*inside Claude/, { ultracode: undefined }],
    ['an Ultracode value that is neither on nor off', { modelId: 'claude-opus-5', configOptions: { ultracode: 'maybe' } }, /Ultracode.*"maybe"/, { ultracode: undefined }],
    ['an agent mode other than plan', { agentModeId: 'build' }, /"build".*"plan"/, { permissionMode: undefined }],
    ['a typed permission mode that plan mode replaces', { agentModeId: 'plan', permissionMode: 'yolo' }, /"plan".*"yolo"/, { permissionMode: 'plan' }],
    ['an option of another agent', { modelId: 'claude-opus-5', configOptions: { service_tier: 'fast' } }, /service_tier/, {}],
  ])('names %s', (_what, choice, reason, launched) => {
    const reasons = check(choice);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(reason);
    expect(launchArgs(choice)).toMatchObject(launched);
  });

  it('names every choice that would be dropped, not only the first', () => {
    expect(check({ agentModeId: 'build', configOptions: { reasoning_effort: 'high', ultracode: true } })).toHaveLength(3);
  });
});
