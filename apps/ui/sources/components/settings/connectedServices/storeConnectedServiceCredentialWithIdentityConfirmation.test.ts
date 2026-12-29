import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createMachineFixture } from '@/dev/testkit';
import type { AccountSettingExclusiveUpdate } from '@/sync/engine/settings/syncSettings';
import type { ConnectedServiceCredentialRecordV1 } from '@piggercode/protocol';

const confirmMock = vi.fn();
const storeMock = vi.fn();
let consoleErrorSpy: ReturnType<typeof vi.spyOn> | null = null;

vi.mock('@/modal', () => ({
  Modal: {
    confirm: confirmMock,
  },
}));

vi.mock('@/sync/domains/connectedServices/storeConnectedServiceCredentialForAccount', () => ({
  storeConnectedServiceCredentialForAccount: storeMock,
}));

vi.mock('@/text', () => ({
  t: (key: string) => key,
}));

// Boundary: the sync engine's one-shot settings update and machine read, over one server-side value.
const server = vi.hoisted(() => ({ managingMachineId: null as string | null, readable: true }));
vi.mock('@/sync/runtime/getSyncSingleton', () => ({
  getSyncSingleton: () => ({
    updateAccountSettingOnce: async (update: AccountSettingExclusiveUpdate) => {
      if (!server.readable) throw new Error('settings could not be read');
      const next = await update.decide({ v: 1, managingMachineId: server.managingMachineId, poolsPaused: false });
      if (next !== undefined) server.managingMachineId = (next as { managingMachineId: string | null }).managingMachineId;
    },
    readMachinesOrThrow: async () => [createMachineFixture({
      id: 'vm',
      metadata: { host: 'vm', platform: 'linux', happyCliVersion: '0.3.42', happyHomeDir: '/h', homeDir: '/h' },
    })],
  }),
}));

const credentials: AuthCredentials = {
  token: 'token',
  secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
};

function sampleRecord(): ConnectedServiceCredentialRecordV1 {
  const now = Date.now();
  return {
    v: 1,
    serviceId: 'openai-codex',
    profileId: 'work',
    kind: 'token',
    createdAt: now,
    updatedAt: now,
    expiresAt: null,
    oauth: null,
    token: { token: 'tok', providerAccountId: null, providerEmail: null, raw: null },
  };
}

describe('storeConnectedServiceCredentialWithIdentityConfirmation', () => {
  beforeEach(() => {
    confirmMock.mockReset();
    storeMock.mockReset();
    server.managingMachineId = null;
    server.readable = true;
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy?.mockRestore();
    consoleErrorSpy = null;
  });

  it('returns false without replacing credentials when identity mismatch confirmation is cancelled', async () => {
    storeMock.mockRejectedValueOnce(new Error('connect_reconnect_provider_identity_mismatch'));
    confirmMock.mockResolvedValueOnce(false);
    const onStored = vi.fn();

    const { storeConnectedServiceCredentialWithIdentityConfirmation } = await import(
      './storeConnectedServiceCredentialWithIdentityConfirmation'
    );
    const stored = await storeConnectedServiceCredentialWithIdentityConfirmation(
      credentials,
      {
        serviceId: 'openai-codex',
        profileId: 'work',
        record: sampleRecord(),
      },
      { onStored },
    );

    expect(stored).toBe(false);
    expect(storeMock).toHaveBeenCalledTimes(1);
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(onStored).not.toHaveBeenCalled();
  });

  it('returns true after retrying with identity replacement when the follow-up effects fail', async () => {
    const mismatch = Object.assign(new Error('connect_reconnect_provider_identity_mismatch'), {
      expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    });
    storeMock.mockRejectedValueOnce(mismatch);
    storeMock.mockResolvedValueOnce(undefined);
    confirmMock.mockResolvedValueOnce(true);
    const onStored = vi.fn(async () => {
      throw new Error('post-store refresh failed');
    });

    const { storeConnectedServiceCredentialWithIdentityConfirmation } = await import(
      './storeConnectedServiceCredentialWithIdentityConfirmation'
    );
    const params = {
      serviceId: 'openai-codex' as const,
      profileId: 'work',
      record: sampleRecord(),
    };
    const stored = await storeConnectedServiceCredentialWithIdentityConfirmation(credentials, params, { onStored });

    expect(stored).toBe(true);
    expect(storeMock).toHaveBeenNthCalledWith(2, credentials, params, {
      allowProviderIdentityChange: true,
      expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    });
    expect(onStored).toHaveBeenCalledWith(params);
  });

  it('preserves the expect-absent guard across identity confirmation', async () => {
    const mismatch = Object.assign(new Error('connect_reconnect_provider_identity_mismatch'), {
      expectedCredentialRevision: null,
    });
    storeMock.mockRejectedValueOnce(mismatch);
    storeMock.mockRejectedValueOnce(Object.assign(new Error('connect_credential_mutation_superseded'), {
      code: 'connect_credential_mutation_superseded',
      credentialRevision: 'csr_1123456789ABCDEFGHJKMNPQRS',
    }));
    confirmMock.mockResolvedValueOnce(true);

    const { storeConnectedServiceCredentialWithIdentityConfirmation } = await import(
      './storeConnectedServiceCredentialWithIdentityConfirmation'
    );
    const params = {
      serviceId: 'openai-codex' as const,
      profileId: 'work',
      record: sampleRecord(),
    };

    await expect(storeConnectedServiceCredentialWithIdentityConfirmation(credentials, params)).rejects.toMatchObject({
      code: 'connect_credential_mutation_superseded',
    });
    expect(storeMock).toHaveBeenNthCalledWith(2, credentials, params, {
      allowProviderIdentityChange: true,
      expectedCredentialRevision: null,
    });
  });

  it('names the only machine to renew a subscription login, and stores the login all the same when it cannot', async () => {
    const { storeConnectedServiceCredentialWithIdentityConfirmation } = await import(
      './storeConnectedServiceCredentialWithIdentityConfirmation'
    );
    const apiKey = { serviceId: 'anthropic' as const, profileId: 'work', record: sampleRecord() };
    await storeConnectedServiceCredentialWithIdentityConfirmation(credentials, apiKey);
    expect(server.managingMachineId).toBeNull();

    const login = { serviceId: 'openai-codex' as const, profileId: 'work', record: sampleRecord() };
    server.readable = false;
    await expect(storeConnectedServiceCredentialWithIdentityConfirmation(credentials, login)).resolves.toBe(true);
    expect(server.managingMachineId).toBeNull();

    server.readable = true;
    await storeConnectedServiceCredentialWithIdentityConfirmation(credentials, login);
    expect(server.managingMachineId).toBe('vm');
  });

  it('returns true when follow-up effects fail after credentials are stored', async () => {
    const onStored = vi.fn(async () => {
      throw new Error('post-store refresh failed');
    });

    const { storeConnectedServiceCredentialWithIdentityConfirmation } = await import(
      './storeConnectedServiceCredentialWithIdentityConfirmation'
    );
    const params = {
      serviceId: 'openai-codex' as const,
      profileId: 'work',
      record: sampleRecord(),
    };
    const stored = await storeConnectedServiceCredentialWithIdentityConfirmation(credentials, params, { onStored });

    expect(stored).toBe(true);
    expect(storeMock).toHaveBeenCalledTimes(1);
    expect(onStored).toHaveBeenCalledWith(params);
    expect(storeMock.mock.invocationCallOrder[0]).toBeLessThan(onStored.mock.invocationCallOrder[0]);
  });
});
