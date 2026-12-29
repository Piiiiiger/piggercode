import { randomBytes } from 'node:crypto';

import {
  buildConnectedServiceCredentialMetadata,
  buildConnectedServiceCredentialRecord,
  sealAccountScopedBlobCiphertext,
  type AccountScopedCryptoMaterial,
  type ConnectedServiceBindingsV1,
  type ConnectedServiceCredentialRecordV1,
} from '@piggercode/protocol';

import { patchAccountSettingsV2 } from './accountSettings';
import { readCliAccessKey } from './cliAccessKey';
import { fetchJson } from './http';

type RelayAccount = Readonly<{
  serverBaseUrl: string;
  token: string;
  /** The key it seals with; an account without one keeps its content readable. */
  material: AccountScopedCryptoMaterial | null;
}>;

/** The account a command line is signed in to. */
export async function readSignedInAccount(params: Readonly<{ serverBaseUrl: string; cliHomeDir: string }>): Promise<RelayAccount> {
  const key = await readCliAccessKey(params.cliHomeDir);
  if (!key) throw new Error(`The command line of ${params.cliHomeDir} is not signed in`);
  return {
    serverBaseUrl: params.serverBaseUrl,
    token: key.token,
    material: 'secret' in key
      ? { type: 'legacy', secret: Uint8Array.from(Buffer.from(key.secret, 'base64')) }
      : key.encryption && { type: 'dataKey', machineKey: Uint8Array.from(Buffer.from(key.encryption.machineKey, 'base64')) },
  };
}

async function keepsContentReadable(account: RelayAccount): Promise<boolean> {
  const response = await fetchJson<{ mode?: string }>(`${account.serverBaseUrl}/v1/account/encryption`, {
    headers: { Authorization: `Bearer ${account.token}` },
    timeoutMs: 20_000,
  });
  return response.data?.mode === 'plain';
}

/** Stores one provider account in the relay the way the app does, sealed or readable as the account keeps its content, and returns the revision the relay gave it. */
export async function storeProviderAccount(params: RelayAccount & Readonly<{
  record: ConnectedServiceCredentialRecordV1;
  allowProviderIdentityChange?: boolean;
}>): Promise<string> {
  const { record, material } = params;
  const readable = !material || await keepsContentReadable(params);
  const response = await fetchJson<{ success?: boolean; credentialRevision?: string }>(
    `${params.serverBaseUrl}/${readable ? 'v3' : 'v2'}/connect/${record.serviceId}/profiles/${record.profileId}/credential`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${params.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(readable
          ? { content: { t: 'plain', v: record } }
          : {
              sealed: {
                format: 'account_scoped_v1',
                ciphertext: sealAccountScopedBlobCiphertext({
                  kind: 'connected_service_credential',
                  material,
                  payload: record,
                  randomBytes: (length) => randomBytes(length),
                }),
              },
              metadata: buildConnectedServiceCredentialMetadata(record),
            }),
        ...(params.allowProviderIdentityChange ? { reconnect: { allowProviderIdentityChange: true } } : {}),
      }),
      timeoutMs: 20_000,
    },
  );
  if (response.status !== 200 || response.data?.success !== true || typeof response.data.credentialRevision !== 'string') {
    throw new Error(`Failed to store the account ${record.serviceId}/${record.profileId} (status=${response.status})`);
  }
  return response.data.credentialRevision;
}

/** A subscription login as the app stores it after a sign-in: without the mark of its origin nothing uses it. */
export function buildSubscriptionLogin(params: Readonly<{
  serviceId: 'claude-subscription' | 'openai-codex';
  profileId: string;
  expiresAt: number;
  accessToken?: string;
  refreshToken?: string;
}>): ConnectedServiceCredentialRecordV1 {
  const isClaude = params.serviceId === 'claude-subscription';
  return buildConnectedServiceCredentialRecord({
    now: Date.now(),
    serviceId: params.serviceId,
    profileId: params.profileId,
    kind: 'oauth',
    expiresAt: params.expiresAt,
    oauth: {
      accessToken: params.accessToken ?? 'not-a-real-login',
      refreshToken: params.refreshToken ?? 'not-a-real-login',
      idToken: isClaude ? null : 'not-a-real-login',
      scope: isClaude ? 'user:inference user:profile user:sessions:claude_code user:mcp_servers user:file_upload' : null,
      tokenType: 'Bearer',
      providerAccountId: `account-${params.profileId}`,
      providerEmail: 'user@example.test',
      raw: { credentialOrigin: 'fresh_authorization' },
    },
  });
}

type ApiKeyServiceId = 'anthropic' | 'openai';

const API_KEY_PROFILE_ID = 'test-key';

/** The entry of a start that names the account `storeApiKeyAccount` stored. */
export function useApiKeyAccount(serviceId: ApiKeyServiceId): ConnectedServiceBindingsV1 {
  return {
    v: 1,
    bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId: API_KEY_PROFILE_ID } },
  };
}

/**
 * Stores an API key and returns the entry that names it in a start. A session never starts without an account, and a
 * key is never chosen by itself. It is also the simplest account for a test: no machine has to manage it, nothing
 * refreshes it and nothing reads its usage.
 */
export async function storeApiKeyAccount(params: RelayAccount & Readonly<{
  serviceId: ApiKeyServiceId;
}>): Promise<ConnectedServiceBindingsV1> {
  await storeProviderAccount({
    ...params,
    record: buildConnectedServiceCredentialRecord({
      now: Date.now(),
      serviceId: params.serviceId,
      profileId: API_KEY_PROFILE_ID,
      kind: 'token',
      token: { token: 'not-a-real-key', providerAccountId: null, providerEmail: null },
    }),
  });
  return useApiKeyAccount(params.serviceId);
}

/**
 * The account setting that names the one machine that may refresh subscription logins. In use the app sets it when the
 * first machine is there; without it a session with a subscription login does not start.
 */
export function managedByMachine(machineId: string) {
  return { connectedServicesManagementV1: { v: 1, managingMachineId: machineId, poolsPaused: false } } as const;
}

/** Gives the account a Claude login that a session takes when its start names none, renewed by this machine. */
export async function storeClaudeSubscription(params: RelayAccount & Readonly<{ machineId: string }>): Promise<void> {
  await storeProviderAccount({
    ...params,
    record: buildSubscriptionLogin({
      serviceId: 'claude-subscription',
      profileId: 'test-login',
      expiresAt: Date.now() + 24 * 60 * 60_000,
    }),
  });
  await patchAccountSettingsV2({
    baseUrl: params.serverBaseUrl,
    token: params.token,
    material: params.material,
    settingsPatch: managedByMachine(params.machineId),
  });
}
