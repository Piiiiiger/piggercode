import { describe, expect, it } from 'vitest';

import { PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';

import { isolateCodexRuntimeAuthEnv } from './isolateCodexRuntimeAuthEnv';

const COMPUTERS_LOGIN = {
  OPENAI_API_KEY: 'sk-computer',
  CODEX_API_KEY: 'sk-computer',
  CODEX_ACCESS_TOKEN: 'computer-token',
  OPENAI_BASE_URL: 'https://gateway.example.test/v1',
  OPENAI_API_BASE: 'https://gateway.example.test/v1',
  CODEX_REFRESH_TOKEN_URL_OVERRIDE: 'https://gateway.example.test/oauth/token',
  CODEX_REVOKE_TOKEN_URL_OVERRIDE: 'https://gateway.example.test/oauth/revoke',
  CODEX_APP_SERVER_CHATGPT_BASE_URL: 'https://gateway.example.test',
  OPENAI_FEDERATION_RULE_ID: 'computer-rule',
  OPENAI_IDENTITY_TOKEN_FILE: '/run/computer-identity',
  OPENAI_IDENTITY_TOKEN_SOURCE: 'file',
};
const UNRELATED = {
  PATH: '/bin',
  // A network proxy says how to reach the internet, not whose account to use.
  HTTPS_PROXY: 'http://127.0.0.1:7890',
  CODEX_HOME: '/accounts/work/codex-home',
  CODEX_SQLITE_HOME: '/home/user/.codex',
};

describe('isolateCodexRuntimeAuthEnv', () => {
  it.each([
    ['a subscription', { kind: 'profile', serviceId: 'openai-codex', profileId: 'work' }],
    ['an API key account', { kind: 'profile', serviceId: 'openai', profileId: 'work' }],
    ['a pool', { kind: 'group', serviceId: 'openai-codex', groupId: 'team', activeProfileId: 'work', fallbackProfileId: 'work', generation: 1 }],
  ])('leaves a Codex on %s nothing of the login or the address the computer itself is set up with', (_name, selection) => {
    const env = { ...UNRELATED, [PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([selection]) };
    expect(isolateCodexRuntimeAuthEnv({ ...env, ...COMPUTERS_LOGIN })).toEqual(env);
  });

  it('leaves a Codex without an account of its own as it is', () => {
    const env = { ...UNRELATED, ...COMPUTERS_LOGIN };
    expect(isolateCodexRuntimeAuthEnv(env)).toEqual(env);
  });
});
