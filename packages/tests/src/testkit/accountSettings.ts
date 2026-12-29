import { randomBytes } from 'node:crypto';

import {
  AccountSettingsV2UpdateResponseSchema,
  openAccountScopedBlobCiphertext,
  sealAccountScopedBlobCiphertext,
  type AccountScopedCryptoMaterial,
  type AccountSettingsV2UpdateRequest,
  type AccountSettingsV2UpdateResponse,
} from '@piggercode/protocol';

import { fetchJson } from './http';

type AccountSettingsV2GetResponse = Readonly<{
  content?: AccountSettingsV2UpdateRequest['content'];
  version?: unknown;
}>;

function sealSettings(material: AccountScopedCryptoMaterial, settings: unknown): AccountSettingsV2UpdateRequest['content'] {
  return {
    t: 'encrypted',
    c: sealAccountScopedBlobCiphertext({
      kind: 'account_settings',
      material,
      payload: settings,
      randomBytes: (length) => Uint8Array.from(randomBytes(length)),
    }),
  };
}

function openSettings(
  material: AccountScopedCryptoMaterial | null,
  content: AccountSettingsV2UpdateRequest['content'],
): Record<string, unknown> {
  if (!content) return {};
  let value: unknown;
  if (content.t === 'plain') {
    value = content.v;
  } else {
    if (!material) throw new Error('The settings of this account are sealed: name the key that opens them');
    const opened = openAccountScopedBlobCiphertext({ kind: 'account_settings', material, ciphertext: content.c });
    if (!opened) throw new Error('The settings of this account cannot be opened with this key');
    value = opened.value;
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

async function tryWriteAccountSettingsV2(params: Readonly<{
  baseUrl: string;
  token: string;
  content: AccountSettingsV2UpdateRequest['content'];
  expectedVersion: number;
}>): Promise<AccountSettingsV2UpdateResponse> {
  const postRes = await fetchJson<unknown>(`${params.baseUrl}/v2/account/settings`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      expectedVersion: params.expectedVersion,
      content: params.content,
    }),
    timeoutMs: 20_000,
  });

  if (postRes.status !== 200) {
    throw new Error(`Failed to update account settings (status=${postRes.status})`);
  }
  const parsed = AccountSettingsV2UpdateResponseSchema.safeParse(postRes.data);
  if (!parsed.success) {
    throw new Error('Failed to parse account settings update response');
  }
  return parsed.data;
}

/** Returns the version the settings have now. */
async function writeAccountSettingsV2(params: Parameters<typeof tryWriteAccountSettingsV2>[0]): Promise<number> {
  const result = await tryWriteAccountSettingsV2(params);
  if (!result.success) {
    throw new Error(
      `Failed to update account settings due to version mismatch (expected=${params.expectedVersion}, current=${result.currentVersion})`,
    );
  }
  return result.version;
}

export async function upsertPlainAccountSettingsV2(params: Readonly<{
  baseUrl: string;
  token: string;
  settings: Record<string, unknown>;
  expectedVersion?: number;
}>): Promise<number> {
  const getRes = await fetchJson<AccountSettingsV2GetResponse>(`${params.baseUrl}/v2/account/settings`, {
    headers: { Authorization: `Bearer ${params.token}` },
    timeoutMs: 20_000,
  });
  if (getRes.status !== 200 || typeof getRes.data?.version !== 'number') {
    throw new Error(`Failed to fetch current account settings version (status=${getRes.status})`);
  }
  if (getRes.data.content?.t === 'encrypted') {
    throw new Error('Cannot write plain account settings over encrypted account settings');
  }

  const expectedVersion = params.expectedVersion ?? getRes.data.version;
  return writeAccountSettingsV2({
    baseUrl: params.baseUrl,
    token: params.token,
    content: { t: 'plain', v: params.settings },
    expectedVersion,
  });
}

/** Changes single settings and keeps the others, also when the app writes at the same time. Without a key the account keeps its settings readable. */
export async function patchAccountSettingsV2(params: Readonly<{
  baseUrl: string;
  token: string;
  material?: AccountScopedCryptoMaterial | null;
  settingsPatch: Readonly<Record<string, unknown>>;
}>): Promise<number> {
  const material = params.material ?? null;
  const getRes = await fetchJson<AccountSettingsV2GetResponse>(`${params.baseUrl}/v2/account/settings`, {
    headers: { Authorization: `Bearer ${params.token}` },
    timeoutMs: 20_000,
  });
  if (getRes.status !== 200 || typeof getRes.data?.version !== 'number') {
    throw new Error(`Failed to fetch current account settings version (status=${getRes.status})`);
  }
  let currentContent = getRes.data.content ?? null;
  let currentVersion = getRes.data.version;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const settings = { ...openSettings(material, currentContent), ...params.settingsPatch };
    const result = await tryWriteAccountSettingsV2({
      baseUrl: params.baseUrl,
      token: params.token,
      expectedVersion: currentVersion,
      content: material ? sealSettings(material, settings) : { t: 'plain', v: settings },
    });
    if (result.success) return result.version;
    currentContent = result.currentContent;
    currentVersion = result.currentVersion;
  }

  throw new Error(`Failed to patch the account settings after repeated version conflicts (current=${currentVersion})`);
}

export async function upsertEncryptedAccountSettingsV2(params: Readonly<{
  baseUrl: string;
  token: string;
  secret: Uint8Array;
  settings: unknown;
}>): Promise<number> {
  const getRes = await fetchJson<AccountSettingsV2GetResponse>(`${params.baseUrl}/v2/account/settings`, {
    headers: { Authorization: `Bearer ${params.token}` },
    timeoutMs: 20_000,
  });
  if (getRes.status !== 200 || typeof getRes.data?.version !== 'number') {
    throw new Error(`Failed to fetch current account settings version (status=${getRes.status})`);
  }

  return writeAccountSettingsV2({
    baseUrl: params.baseUrl,
    token: params.token,
    expectedVersion: getRes.data.version,
    content: sealSettings({ type: 'legacy', secret: params.secret }, params.settings),
  });
}
