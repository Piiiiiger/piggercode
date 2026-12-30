import { describe, expect, it } from 'vitest';

import { buildConnectedServiceCredentialRecord } from '@piggercode/protocol';

import { materializeClaudeKeyAuth } from './materializeClaudeKeyAuth';

const now = 1_700_000_000_000;

describe('materializeClaudeKeyAuth', () => {
  it('gives a key of Anthropic and leaves the address and the models to Claude Code', () => {
    const record = buildConnectedServiceCredentialRecord({
      now, serviceId: 'anthropic', profileId: 'default', kind: 'token',
      token: { token: 'sk-ant-test', providerAccountId: null, providerEmail: null },
    });

    expect(materializeClaudeKeyAuth({ record })).toEqual({ ANTHROPIC_API_KEY: 'sk-ant-test' });
  });

  it('takes no login of a subscription', () => {
    const record = buildConnectedServiceCredentialRecord({
      now, serviceId: 'anthropic', profileId: 'default', kind: 'oauth', expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access', refreshToken: 'refresh', idToken: null, scope: null, tokenType: null,
        providerAccountId: null, providerEmail: null,
      },
    });

    expect(() => materializeClaudeKeyAuth({ record })).toThrow(/oauth/i);
  });

  describe('of a third-party service', () => {
    const recordOf = (token: string, endpoint: Readonly<{ smallModel?: string; contextWindowTokens?: number; model?: string }> = {}) => (
      buildConnectedServiceCredentialRecord({
        now, serviceId: 'anthropic-compatible', profileId: 'other', kind: 'token',
        token: {
          token, providerAccountId: null, providerEmail: null,
          endpoint: { baseUrl: 'https://api.example.test/anthropic', model: 'big-model[1m]', ...endpoint },
        },
      })
    );

    it('sends every kind of request to its address, with its names for models', () => {
      expect(materializeClaudeKeyAuth({ record: recordOf('key', { smallModel: 'small-model', contextWindowTokens: 262_144 }) })).toEqual({
        ANTHROPIC_AUTH_TOKEN: 'key',
        ANTHROPIC_BASE_URL: 'https://api.example.test/anthropic',
        ANTHROPIC_MODEL: 'big-model[1m]',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'big-model[1m]',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'big-model[1m]',
        ANTHROPIC_DEFAULT_FABLE_MODEL: 'big-model[1m]',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'small-model',
        CLAUDE_CODE_MAX_CONTEXT_TOKENS: '262144',
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: '262144',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
      });
    });

    it('lets its one model do the side work too, and says nothing of a context length it was not told', () => {
      const env = materializeClaudeKeyAuth({ record: recordOf('key') });

      expect(env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('big-model[1m]');
      expect(Object.keys(env).filter((name) => /CONTEXT|COMPACT/u.test(name))).toEqual([]);
    });

    it('gives Claude Code no point to shorten a conversation at that it would warn about at every start', () => {
      const contextOf = (contextWindowTokens: number) => {
        const env = materializeClaudeKeyAuth({ record: recordOf('key', { contextWindowTokens }) });
        return [env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, env.CLAUDE_CODE_AUTO_COMPACT_WINDOW];
      };

      // It takes none below 100,000 tokens, and shortens a conversation in time by the model's own length alone.
      expect(contextOf(99_999)).toEqual(['99999', undefined]);
      expect(contextOf(100_000)).toEqual(['100000', '100000']);
    });

    it('hands on a key and a name as they are typed', () => {
      expect(materializeClaudeKeyAuth({ record: recordOf('a$b${HOME}', { model: 'vendor/$model' }) })).toMatchObject({
        ANTHROPIC_AUTH_TOKEN: 'a$b${HOME}',
        ANTHROPIC_MODEL: 'vendor/$model',
      });
    });
  });
});
