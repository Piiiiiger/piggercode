import { describe, expect, it } from 'vitest';

import { PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import { buildClaudeSubprocessEnv } from './buildClaudeSubprocessEnv';

describe('buildClaudeSubprocessEnv', () => {
  it('drops inherited session attribution while preserving an explicit child entrypoint', () => {
    const baseEnv = { PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' };
    expect(buildClaudeSubprocessEnv({ baseEnv }).CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
    const child = buildClaudeSubprocessEnv({ baseEnv, envOverlay: { CLAUDE_CODE_ENTRYPOINT: 'happier', CLAUDECODE: '1' } });
    expect(child.CLAUDE_CODE_ENTRYPOINT).toBe('happier');
    expect(child.CLAUDECODE).toBeUndefined();
    expect(baseEnv.CLAUDE_CODE_ENTRYPOINT).toBe('sdk-ts');
  });

  it('knows which address the start of an API key account named', () => {
    const baseEnv = {
      PATH: '/bin',
      ANTHROPIC_API_KEY: 'account-key',
      ANTHROPIC_BASE_URL: 'https://relay.example.test/anthropic',
      [PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{ kind: 'profile', serviceId: 'anthropic', profileId: 'work' }]),
    };

    expect(buildClaudeSubprocessEnv({ baseEnv: { ...baseEnv, [PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR]: '["ANTHROPIC_BASE_URL"]' } }))
      .toMatchObject({ PATH: '/bin', ANTHROPIC_API_KEY: 'account-key', ANTHROPIC_BASE_URL: 'https://relay.example.test/anthropic' });
    const unnamed = buildClaudeSubprocessEnv({ baseEnv });
    expect(unnamed).toMatchObject({ PATH: '/bin', ANTHROPIC_API_KEY: 'account-key' });
    expect(unnamed).not.toHaveProperty('ANTHROPIC_BASE_URL');
  });

  it('preserves only Claude\'s exact external sandbox assertion from the runner environment', () => {
    expect(buildClaudeSubprocessEnv({
      baseEnv: {
        PATH: '/bin',
        IS_SANDBOX: '1',
        UNRELATED_SECRET: 'do-not-forward',
      },
    })).toMatchObject({
      PATH: '/bin',
      IS_SANDBOX: '1',
    });

    expect(buildClaudeSubprocessEnv({
      baseEnv: {
        PATH: '/bin',
        IS_SANDBOX: '0',
      },
    })).toEqual({ PATH: '/bin' });
  });
});
