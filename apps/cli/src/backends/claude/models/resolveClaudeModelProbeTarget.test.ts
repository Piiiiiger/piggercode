import { describe, expect, it } from 'vitest';

import type { ConnectedServiceCredentialRecordV1 } from '@piggercode/protocol';

import type { ConnectedServiceAuthGroupApi, ConnectedServiceCredentialApi } from '@/api/connectedServices/connectedServiceCredentialApi';
import type { Credentials } from '@/persistence';
import { resolveClaudeModelProbeTarget } from './resolveClaudeModelProbeTarget';

const credentials: Credentials = {
  token: 'account-token',
  encryption: { type: 'legacy', secret: new Uint8Array(32) },
};

function accountRecord(serviceId: 'anthropic' | 'claude-subscription'): ConnectedServiceCredentialRecordV1 {
  const base = { v: 1 as const, profileId: 'selected-account', createdAt: 1, updatedAt: 1, expiresAt: null };
  return serviceId === 'anthropic'
    ? {
      ...base,
      serviceId,
      kind: 'token',
      token: { token: 'account-login', providerAccountId: null, providerEmail: null, raw: null },
      oauth: null,
    }
    : {
      ...base,
      serviceId,
      kind: 'oauth',
      token: null,
      oauth: {
        accessToken: 'account-login',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: null,
        providerEmail: null,
        raw: null,
      },
    };
}

describe('resolveClaudeModelProbeTarget', () => {
  it('uses bearer auth before an API key from the same effective environment', async () => {
    const target = await resolveClaudeModelProbeTarget({
      processEnv: {
        ANTHROPIC_BASE_URL: 'https://gateway.example/anthropic',
        ANTHROPIC_AUTH_TOKEN: 'gateway-token',
        ANTHROPIC_API_KEY: 'ambient-api-key',
      },
    });

    expect(target).toMatchObject({
      baseUrl: 'https://gateway.example/anthropic',
      credential: { kind: 'bearer', value: 'gateway-token' },
    });
  });

  it('fails closed on an invalid explicit endpoint', async () => {
    await expect(resolveClaudeModelProbeTarget({
      processEnv: {
        ANTHROPIC_BASE_URL: 'not a url',
        ANTHROPIC_AUTH_TOKEN: 'must-not-be-rehomed',
      },
    })).resolves.toBeNull();
  });

  /** An account signed in in PiggerCode: a Claude subscription or an Anthropic API key. */
  async function targetForAccount(serviceId: 'anthropic' | 'claude-subscription', processEnv: NodeJS.ProcessEnv) {
    const record = accountRecord(serviceId);
    const api: ConnectedServiceCredentialApi & ConnectedServiceAuthGroupApi = {
      getAccountEncryptionMode: async () => 'plain',
      getConnectedServiceCredentialSealed: async () => null,
      getConnectedServiceCredentialPlain: async () => ({
        content: { t: 'plain', v: record },
        revisionSemantics: 'revisioned',
        credentialRevision: 'csr_abcdefghijklmnopqrstuv',
      }),
      listConnectedServiceAuthGroups: async () => [],
      getConnectedServiceAuthGroup: async () => null,
    };
    return await resolveClaudeModelProbeTarget({
      credentials,
      connectedServices: {
        v: 1,
        bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId: 'selected-account' } },
      },
      processEnv,
      createCredentialApi: () => api,
    });
  }

  it('uses the selected connected account instead of ambient auth', async () => {
    const processEnv = { ANTHROPIC_API_KEY: 'wrong-ambient-key' };

    expect((await targetForAccount('anthropic', processEnv))?.credential).toEqual({ kind: 'api_key', value: 'account-login' });
    expect((await targetForAccount('claude-subscription', processEnv))?.credential).toEqual({ kind: 'bearer', value: 'account-login' });
  });

  it('asks Anthropic itself with a subscription login, whatever address the request names', async () => {
    for (const address of ['https://gateway.example/anthropic', 'not a url']) {
      await expect(targetForAccount('claude-subscription', { ANTHROPIC_BASE_URL: address })).resolves.toMatchObject({
        baseUrl: null,
        credential: { value: 'account-login' },
      });
    }
  });

  it('asks the address the request names with an API key account', async () => {
    await expect(targetForAccount('anthropic', { ANTHROPIC_BASE_URL: 'https://gateway.example/anthropic' })).resolves.toMatchObject({
      baseUrl: 'https://gateway.example/anthropic',
      credential: { value: 'account-login' },
    });
    await expect(targetForAccount('anthropic', { ANTHROPIC_BASE_URL: 'not a url' })).resolves.toBeNull();
  });
});
