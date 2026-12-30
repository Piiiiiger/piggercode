import { describe, expect, it } from 'vitest';

import {
  PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY,
  PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';

import { readClaudeModelNames, resolveClaudeLaunchModelId } from './claudeLaunchModel';

/** The environment a start on an account of the service gets, before it goes to Claude. */
function accountEnv(serviceId: string, own: Record<string, string>, named: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...named,
    ...own,
    [PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{ kind: 'profile', serviceId, profileId: 'work' }]),
    [PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY]: JSON.stringify(Object.keys(own)),
    [PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR]: JSON.stringify([...Object.keys(named), ...Object.keys(own)]),
  };
}

const thirdParty = accountEnv('anthropic-compatible', {
  ANTHROPIC_AUTH_TOKEN: 'key',
  ANTHROPIC_BASE_URL: 'https://api.example.test/anthropic',
  ANTHROPIC_MODEL: 'big-model[1m]',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: 'small-model',
});

const modelOn = (env: NodeJS.ProcessEnv, chosen: string | null, lastReply: string | null = null) => (
  resolveClaudeLaunchModelId({ names: readClaudeModelNames(env), chosen, lastReply })
);

describe('the model a Claude start names', () => {
  it('on a third-party account is one of its own, written as the account has it, or one Claude Code turns into one of them', () => {
    expect(modelOn(thirdParty, 'big-model')).toBe('big-model[1m]');
    expect(modelOn(thirdParty, 'small-model')).toBe('small-model');
    expect(modelOn(thirdParty, 'opus')).toBe('opus');
    expect(modelOn(thirdParty, 'another-model-of-the-service')).toBe('another-model-of-the-service');
  });

  it('on a third-party account is no Claude model, neither a chosen one nor that of the last answer', () => {
    expect(modelOn(thirdParty, 'claude-opus-5-6')).toBeNull();
    expect(modelOn(thirdParty, 'claude-opus-5-6', 'big-model')).toBe('big-model[1m]');
    expect(modelOn(thirdParty, null, 'claude-opus-5-6')).toBeNull();
    expect(modelOn(thirdParty, null, 'model-of-another-service')).toBeNull();
    expect(modelOn(thirdParty, null, 'big-model')).toBe('big-model[1m]');
  });

  it.each([
    ['a subscription', accountEnv('claude-subscription', { CLAUDE_CONFIG_DIR: '/accounts/work' }, { ANTHROPIC_BASE_URL: 'https://gateway.example.test' })],
    ['a key of Anthropic', accountEnv('anthropic', { ANTHROPIC_API_KEY: 'key' })],
    ['the computer\'s own login', {}],
  ])('on %s is the chosen one, else that of the last answer as long as it is Claude\'s', (_account, env) => {
    expect(modelOn(env, 'claude-opus-5-6', 'claude-haiku-5-5')).toBe('claude-opus-5-6');
    expect(modelOn(env, null, 'claude-haiku-5-5')).toBe('claude-haiku-5-5');
    expect(modelOn(env, null)).toBeNull();
    // The conversation comes from a third-party account: left alone, Claude Code would ask for that model again.
    expect(modelOn(env, null, 'big-model[1m]')).toBe('default');
  });

  it('is not one that was typed for the service of another account', () => {
    const anthropic = accountEnv('claude-subscription', { CLAUDE_CONFIG_DIR: '/accounts/work' });
    const gateway = accountEnv('anthropic', { ANTHROPIC_API_KEY: 'key' }, { ANTHROPIC_BASE_URL: 'https://gateway.example.test' });
    const otherThirdParty = { ...thirdParty, ANTHROPIC_MODEL: 'other-big' };
    const modelAfter = (from: NodeJS.ProcessEnv, to: NodeJS.ProcessEnv, chosen: string, lastReply: string | null = null) => (
      resolveClaudeLaunchModelId({ names: readClaudeModelNames(to), chosen, chosenFor: readClaudeModelNames(from), lastReply })
    );

    expect(modelAfter(thirdParty, anthropic, 'small-model', 'small-model')).toBe('default');
    expect(modelAfter(thirdParty, anthropic, 'small-model', 'claude-opus-5-6')).toBe('claude-opus-5-6');
    expect(modelAfter(gateway, anthropic, 'vendor.model-1')).toBeNull();
    expect(modelAfter(anthropic, thirdParty, 'typed-model')).toBeNull();
    expect(modelAfter(thirdParty, otherThirdParty, 'big-model')).toBeNull();

    // What both have stays.
    expect(modelAfter(thirdParty, otherThirdParty, 'small-model')).toBe('small-model');
    expect(modelAfter(anthropic, thirdParty, 'haiku')).toBe('haiku');
    expect(modelAfter(gateway, anthropic, 'claude-opus-5-6')).toBe('claude-opus-5-6');
    expect(modelAfter(anthropic, anthropic, 'typed-model')).toBe('typed-model');
  });

  it.each([
    ['names an address of its own', accountEnv('anthropic', { ANTHROPIC_API_KEY: 'key' }, { ANTHROPIC_BASE_URL: 'https://gateway.example.test' })],
    ['uses a cloud', { CLAUDE_CODE_USE_BEDROCK: '1' }],
  ])('stays the one of the last answer where the start %s, whatever it is called there', (_start, env) => {
    expect(modelOn(env, null, 'vendor.model-1')).toBe('vendor.model-1');
  });
});
