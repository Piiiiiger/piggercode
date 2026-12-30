import { describe, expect, it } from 'vitest';

import {
  PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY,
  PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import { isolateClaudeRuntimeAuthEnv } from './isolateClaudeRuntimeAuthEnv';

function accountEnv(
  serviceId: 'anthropic' | 'claude-subscription',
  env: Record<string, string>,
  namedByStart: readonly string[] = [],
): NodeJS.ProcessEnv {
  return isolateClaudeRuntimeAuthEnv({
    ...env,
    ...(serviceId === 'anthropic' ? { ANTHROPIC_API_KEY: 'account-key' } : {}),
    [PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{ kind: 'profile', serviceId, profileId: 'work' }]),
    [PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY]: JSON.stringify(serviceId === 'anthropic' ? ['ANTHROPIC_API_KEY'] : ['CLAUDE_CONFIG_DIR']),
    [PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR]: JSON.stringify(namedByStart),
  });
}

describe('isolateClaudeRuntimeAuthEnv', () => {
  it('lets a connected Claude subscription native config override ambient provider auth', () => {
    const env = isolateClaudeRuntimeAuthEnv({
      ANTHROPIC_API_KEY: 'ambient-api-key',
      ANTHROPIC_AUTH_TOKEN: 'ambient-auth-token',
      CLAUDE_CODE_OAUTH_TOKEN: 'ambient-oauth-token',
      CLAUDE_CODE_SETUP_TOKEN: 'ambient-setup-token',
      CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'refresh-token',
      CLAUDE_CODE_OAUTH_SCOPES: 'scopes',
      ANTHROPIC_PROFILE: 'ambient-profile',
      ANTHROPIC_FEDERATION_RULE_ID: 'ambient-rule',
      ANTHROPIC_IDENTITY_TOKEN: 'ambient-identity',
      ANTHROPIC_IDENTITY_TOKEN_FILE: '/run/ambient-identity',
      CLAUDE_CONFIG_DIR: '/tmp/connected-claude',
      [PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([
        { kind: 'profile', serviceId: 'claude-subscription', profileId: 'work' },
      ]),
      [PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY]: JSON.stringify([
        'CLAUDE_CONFIG_DIR',
      ]),
    });

    expect(env).toEqual({ CLAUDE_CONFIG_DIR: '/tmp/connected-claude', CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' });
  });

  it('preserves the connected Anthropic API key but strips stale Claude subscription auth', () => {
    const env = isolateClaudeRuntimeAuthEnv({
      ANTHROPIC_API_KEY: 'selected-api-key',
      CLAUDE_CODE_OAUTH_TOKEN: 'ambient-oauth-token',
      CLAUDE_CODE_SETUP_TOKEN: 'ambient-setup-token',
      [PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([
        { kind: 'profile', serviceId: 'anthropic', profileId: 'api-profile' },
      ]),
      [PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY]: JSON.stringify([
        'ANTHROPIC_API_KEY',
      ]),
    });

    expect(env.ANTHROPIC_API_KEY).toBe('selected-api-key');
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(env.CLAUDE_CODE_SETUP_TOKEN).toBeUndefined();
  });

  // Whichever account a conversation was begun on, Claude Code goes on with it here without asking.
  const goesOnUnasked = { CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' };

  const otherProvider = {
    ANTHROPIC_BASE_URL: 'https://gateway.example.test/anthropic',
    ANTHROPIC_UNIX_SOCKET: '/run/gateway.sock',
    CLAUDE_CODE_USE_BEDROCK: '1',
    CLAUDE_CODE_USE_VERTEX: '1',
    CLAUDE_CODE_USE_FOUNDRY: '1',
    CLAUDE_CODE_USE_GATEWAY: '1',
    ANTHROPIC_MODEL: 'glm-4.7',
    ANTHROPIC_DEFAULT_MODEL: 'glm-4.7',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-4.7',
    ANTHROPIC_DEFAULT_FABLE_MODEL: 'glm-4.7',
    ANTHROPIC_CUSTOM_MODEL_OPTION: 'glm-4.7-air',
    CLAUDE_CODE_SUBAGENT_MODEL: 'glm-4.7-air',
    ANTHROPIC_CUSTOM_HEADERS: 'x-tenant: 1',
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
  };

  it('sends an account\'s login to its own provider, whatever address the computer is set to', () => {
    const own = { HTTPS_PROXY: 'http://127.0.0.1:7890', API_TIMEOUT_MS: '600000' };

    expect(accountEnv('claude-subscription', { ...otherProvider, ...own })).toEqual({ ...own, ...goesOnUnasked });
    expect(accountEnv('anthropic', { ...otherProvider, ...own })).toEqual({ ...own, ...goesOnUnasked, ANTHROPIC_API_KEY: 'account-key' });
  });

  it('sends an API key to the address its start names, but a subscription login never', () => {
    const named = { ANTHROPIC_BASE_URL: 'https://relay.example.test/anthropic', ANTHROPIC_MODEL: 'relay-opus' };

    expect(accountEnv('anthropic', named, ['ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL'])).toEqual({ ...named, ...goesOnUnasked, ANTHROPIC_API_KEY: 'account-key' });
    expect(accountEnv('claude-subscription', named, ['ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL'])).not.toHaveProperty('ANTHROPIC_BASE_URL');
  });

  it('keeps the model a start names while it drops the address and the models the computer is set to', () => {
    expect(accountEnv('anthropic', { ...otherProvider, ANTHROPIC_MODEL: 'claude-opus-5-6' }, ['ANTHROPIC_MODEL']))
      .toEqual({ ...goesOnUnasked, ANTHROPIC_MODEL: 'claude-opus-5-6', ANTHROPIC_API_KEY: 'account-key' });
  });

  it('keeps the user\'s own model choices when no other provider is set', () => {
    expect(accountEnv('claude-subscription', { CLAUDE_CODE_SUBAGENT_MODEL: 'opus' })).toEqual({ ...goesOnUnasked, CLAUDE_CODE_SUBAGENT_MODEL: 'opus' });
  });

  it('leaves the address alone without an account and never hands on PiggerCode\'s own markers', () => {
    expect(isolateClaudeRuntimeAuthEnv({
      ...otherProvider,
      [PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR]: '["PATH"]',
    })).toEqual(otherProvider);
  });

  describe('on an account of a third-party service', () => {
    const own = {
      ANTHROPIC_AUTH_TOKEN: 'account-key',
      ANTHROPIC_BASE_URL: 'https://api.example.test/anthropic',
      ANTHROPIC_MODEL: 'big-model',
      CLAUDE_CONFIG_DIR: '/accounts/other',
    };
    const isolate = (env: Record<string, string>, materialized: readonly string[] = Object.keys(own)) => isolateClaudeRuntimeAuthEnv({
      ...env,
      ...own,
      [PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{ kind: 'profile', serviceId: 'anthropic-compatible', profileId: 'other' }]),
      [PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY]: JSON.stringify(materialized),
      [PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR]: JSON.stringify([...Object.keys(env), ...Object.keys(own)]),
    });

    it('sends its key only to its own address, also when the start names another', () => {
      expect(isolate({ ...otherProvider, ANTHROPIC_API_KEY: 'other-key', CLAUDE_CODE_OAUTH_TOKEN: 'other-login', KEPT: '1' }))
        .toEqual({ ...own, KEPT: '1', CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '1' });
    });

    it('hands out no key when nothing says that the address is its own', () => {
      const env = isolate({}, []);

      expect(env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN');
      expect(env).not.toHaveProperty('ANTHROPIC_BASE_URL');
    });
  });

  it('keeps native Claude auth behavior except refresh-only runtime secrets', () => {
    const env = isolateClaudeRuntimeAuthEnv({
      ANTHROPIC_API_KEY: 'native-api-key',
      CLAUDE_CODE_OAUTH_TOKEN: 'native-oauth-token',
      CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'refresh-token',
      CLAUDE_CODE_OAUTH_SCOPES: 'scopes',
      CLAUDE_CONFIG_DIR: '/tmp/native-claude',
    });

    expect(env.ANTHROPIC_API_KEY).toBe('native-api-key');
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('native-oauth-token');
    expect(env.CLAUDE_CONFIG_DIR).toBe('/tmp/native-claude');
    expect(env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN).toBeUndefined();
    expect(env.CLAUDE_CODE_OAUTH_SCOPES).toBeUndefined();
  });
});
