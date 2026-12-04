import { describe, expect, it } from 'vitest';

import {
  buildClaudeEffortCliArgs,
  resolveClaudeDefaultEffortForModel,
  resolveClaudeUltracodeLaunchSetting,
  resolveModeEffortLevelsForModel,
} from './claudeEffort';

describe('buildClaudeEffortCliArgs', () => {
  it('sends the chosen level even when it is the model\'s usual one', () => {
    // Left out, claude would take the level saved in its own settings (modelSettings.<model>.effortLevel) instead.
    expect(buildClaudeEffortCliArgs({ modelId: 'claude-fable-5', effort: 'high' })).toEqual(['--effort', 'high']);
    expect(buildClaudeEffortCliArgs({ modelId: 'claude-opus-4-8', effort: 'high' })).toEqual(['--effort', 'high']);
    expect(buildClaudeEffortCliArgs({ modelId: 'claude-opus-5', effort: 'xhigh' })).toEqual(['--effort', 'xhigh']);
    expect(buildClaudeEffortCliArgs({ modelId: 'opus', effort: 'medium' })).toEqual(['--effort', 'medium']);
    for (const modelId of ['claude-fable-5-2', 'claude-sonnet-5-5', 'claude-haiku-5-5']) {
      expect(buildClaudeEffortCliArgs({ modelId, effort: 'high' })).toEqual(['--effort', 'high']);
      expect(buildClaudeEffortCliArgs({ modelId, effort: 'medium' })).toEqual(['--effort', 'medium']);
    }
  });

  it('keeps Opus 4.7 behavior where high still requires an explicit override', () => {
    expect(buildClaudeEffortCliArgs({ modelId: 'claude-opus-4-7', effort: 'high' })).toEqual(['--effort', 'high']);
  });

  it('resolves effort for [1m]-suffixed model ids the same as the bare id', () => {
    expect(buildClaudeEffortCliArgs({ modelId: 'claude-fable-5[1m]', effort: 'xhigh' })).toEqual(['--effort', 'xhigh']);
    expect(buildClaudeEffortCliArgs({ modelId: 'claude-fable-5[1m]', effort: 'high' })).toEqual(['--effort', 'high']);
    expect(buildClaudeEffortCliArgs({ modelId: 'claude-sonnet-4-6[1m]', effort: 'low' })).toEqual(['--effort', 'low']);
  });

  it('forwards effort for a discovered model only against its reported tiers', () => {
    // `reasoningEffort` is session-scoped and is not cleared when the model changes, so an
    // unknown model id alone is not evidence that the carried level is supported. Forward only
    // when the caller supplies the tiers the Models API actually reported, clamped to them.
    expect(buildClaudeEffortCliArgs({
      modelId: 'claude-opus-9',
      effort: 'xhigh',
      supportedLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
    })).toEqual(['--effort', 'xhigh']);

    // Carried level exceeds what the model reports: clamp down rather than pass it through.
    expect(buildClaudeEffortCliArgs({
      modelId: 'claude-opus-9',
      effort: 'max',
      supportedLevels: ['low', 'medium'],
    })).toEqual(['--effort', 'medium']);

    // No reported tiers means no evidence — never send a stale session effort.
    expect(buildClaudeEffortCliArgs({ modelId: 'claude-opus-9', effort: 'max' })).toEqual([]);
    expect(buildClaudeEffortCliArgs({ modelId: 'glm-4.6', effort: 'max' })).toEqual([]);
  });

  it('prefers a discovered model reported tiers over a substring alias match', () => {
    // `claude-opus-5-preview` contains the curated `opus-5` alias but is a different model; its own
    // reported tiers must win so the picker and the spawned flag agree.
    expect(buildClaudeEffortCliArgs({
      modelId: 'claude-opus-5-preview',
      effort: 'max',
      supportedLevels: ['low', 'medium'],
    })).toEqual(['--effort', 'medium']);
    // A curated id keeps its static table even when tiers are supplied.
    expect(buildClaudeEffortCliArgs({
      modelId: 'claude-haiku-4-5',
      effort: 'high',
      supportedLevels: ['low', 'medium', 'high'],
    })).toEqual([]);
  });

  it('does not let a discovered id inherit curated tiers through a substring alias', () => {
    // `claude-opus-5-preview` contains the `opus-5` substring the alias table matches on. Without
    // reported tiers there is no evidence for it, so nothing may be forwarded — clamping against
    // the curated Opus 5 table would apply another model's capabilities.
    expect(buildClaudeEffortCliArgs({ modelId: 'claude-opus-5-preview', effort: 'max' })).toEqual([]);
    expect(resolveClaudeUltracodeLaunchSetting({ modelId: 'claude-opus-5-preview', ultracode: true })).toBeNull();
    // With its own reported tiers it behaves normally.
    expect(buildClaudeEffortCliArgs({
      modelId: 'claude-opus-5-preview',
      effort: 'max',
      supportedLevels: ['low', 'medium'],
    })).toEqual(['--effort', 'medium']);
  });

  it('never sends --effort when no model is selected', () => {
    expect(buildClaudeEffortCliArgs({ modelId: undefined, effort: 'max' })).toEqual([]);
    expect(buildClaudeEffortCliArgs({ modelId: '', effort: 'max' })).toEqual([]);
    expect(buildClaudeEffortCliArgs({ modelId: '   ', effort: 'max' })).toEqual([]);
    expect(buildClaudeEffortCliArgs({ modelId: 'default', effort: 'max' })).toEqual([]);
  });

  it('never sends --effort for known models that do not support it', () => {
    expect(buildClaudeEffortCliArgs({ modelId: 'claude-haiku-4-5', effort: 'high' })).toEqual([]);
    expect(buildClaudeEffortCliArgs({ modelId: 'claude-sonnet-4-5', effort: 'high' })).toEqual([]);
  });
});

describe('resolveClaudeUltracodeLaunchSetting', () => {
  // Every launch path and the live control use this value: true or false overrides Claude's own
  // settings for the process, null leaves them alone.
  it('passes an explicit on or off for a model that offers ultracode, in any form the choice arrives', () => {
    for (const ultracode of [true, 'true', ' TRUE ']) {
      expect(resolveClaudeUltracodeLaunchSetting({ modelId: 'claude-opus-5-5', ultracode })).toBe(true);
    }
    // xhigh-capable models, alias- and `[1m]`-tolerant.
    for (const modelId of ['claude-fable-5', 'claude-opus-5', 'claude-opus-4-8', 'opus', 'claude-fable-5[1m]']) {
      expect(resolveClaudeUltracodeLaunchSetting({ modelId, ultracode: true })).toBe(true);
    }
    expect(resolveClaudeUltracodeLaunchSetting({
      modelId: 'claude-opus-9',
      ultracode: true,
      supportedLevels: ['low', 'high', 'xhigh'],
    })).toBe(true);
    for (const ultracode of [false, 'false', ' False ']) {
      expect(resolveClaudeUltracodeLaunchSetting({ modelId: 'claude-opus-5-5', ultracode })).toBe(false);
    }
    expect(resolveClaudeUltracodeLaunchSetting({
      modelId: 'claude-opus-9',
      ultracode: false,
      supportedLevels: ['low', 'high', 'xhigh'],
    })).toBe(false);
  });

  it('leaves the setting to Claude when nothing was chosen or the model does not offer it', () => {
    expect(resolveClaudeUltracodeLaunchSetting({ modelId: 'claude-opus-5-5', ultracode: undefined })).toBeNull();
    expect(resolveClaudeUltracodeLaunchSetting({ modelId: 'claude-opus-5-5', ultracode: 'maybe' })).toBeNull();
    expect(resolveClaudeUltracodeLaunchSetting({ modelId: 'claude-sonnet-4-6', ultracode: false })).toBeNull();
    for (const modelId of ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5', 'default']) {
      expect(resolveClaudeUltracodeLaunchSetting({ modelId, ultracode: true })).toBeNull();
    }
    expect(resolveClaudeUltracodeLaunchSetting({ modelId: undefined, ultracode: false })).toBeNull();
    expect(resolveClaudeUltracodeLaunchSetting({ modelId: undefined, ultracode: true })).toBeNull();
    // A discovered model qualifies only with the tiers the API reported for it: a stale session
    // `ultracode` override is not evidence of support.
    expect(resolveClaudeUltracodeLaunchSetting({ modelId: 'claude-opus-9', ultracode: false })).toBeNull();
    expect(resolveClaudeUltracodeLaunchSetting({ modelId: 'claude-opus-9', ultracode: true })).toBeNull();
    expect(resolveClaudeUltracodeLaunchSetting({
      modelId: 'claude-opus-9',
      ultracode: true,
      supportedLevels: ['low', 'medium', 'high'],
    })).toBeNull();
  });
});

describe('resolveModeEffortLevelsForModel', () => {
  it('only supplies tiers when they belong to the model being launched', () => {
    const mode = { modelEffortLevels: ['low', 'xhigh'], modelEffortLevelsModelId: 'claude-opus-9' };

    expect(resolveModeEffortLevelsForModel(mode, 'claude-opus-9')).toEqual(['low', 'xhigh']);
    // A launch-time override (e.g. `--model` inside claudeArgs) must not reuse another model's
    // tiers as evidence.
    expect(resolveModeEffortLevelsForModel(mode, 'claude-opus-8')).toBeUndefined();
    expect(resolveModeEffortLevelsForModel(mode, '')).toBeUndefined();
    expect(resolveModeEffortLevelsForModel({ modelEffortLevels: ['low'] }, 'claude-opus-9')).toBeUndefined();
  });
});

describe('resolveClaudeDefaultEffortForModel', () => {
  it('resolves the model default effort with alias and [1m] tolerance', () => {
    expect(resolveClaudeDefaultEffortForModel('claude-fable-5')).toBe('high');
    expect(resolveClaudeDefaultEffortForModel('opus')).toBe('medium');
    expect(resolveClaudeDefaultEffortForModel('claude-opus-4-7[1m]')).toBe('xhigh');
    expect(resolveClaudeDefaultEffortForModel('claude-haiku-4-5')).toBeNull();
  });
});
