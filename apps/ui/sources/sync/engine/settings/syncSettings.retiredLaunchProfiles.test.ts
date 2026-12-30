import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    encryptSecretStringV1,
    openAccountScopedBlobCiphertext,
    sealAccountScopedBlobCiphertext,
} from '@piggercode/protocol';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { settingsDefaults, type Settings } from '@/sync/domains/settings/settings';
import { loadPendingSettings, savePendingSettings } from '@/sync/domains/state/persistence';
import { storage } from '@/sync/domains/state/storage';
import { deriveSettingsSecretsKeySet, unsealSecretsDeepWithKeys } from '@/sync/encryption/secretSettings';
import { syncSettings } from './syncSettings';

const boundary = vi.hoisted(() => ({ serverFetch: vi.fn() }));
vi.mock('@/sync/http/client', () => ({ serverFetch: boundary.serverFetch }));

/** The app had launch profiles until 0.4.6. It reads none of their settings now, and an account may still hold them. */
describe.each(['plain', 'e2ee'] as const)('syncSettings for a %s account that still holds launch profiles', (mode) => {
    const credentials = { token: 'token', secret: Buffer.from(new Uint8Array(32).fill(7)).toString('base64url') };
    const material = resolveAccountScopedCryptoMaterialFromCredentials(credentials);
    const { writeKey, readKeys } = deriveSettingsSecretsKeySet(material);
    const randomBytes = (length: number) => new Uint8Array(length).fill(4);
    const initialState = storage.getState();

    /** A key as this account keeps it: sealed when the account is encrypted, plain when it is not. */
    const key = (id: string, value: string) => ({
        id, name: id, kind: 'apiKey', createdAt: 1, updatedAt: 1,
        encryptedValue: mode === 'e2ee'
            ? { _isSecretValue: true, encryptedValue: encryptSecretStringV1(value, writeKey, randomBytes) }
            : { _isSecretValue: true, value },
    });
    const stored = {
        useMachinePickerSearch: false,
        useProfiles: true,
        profiles: [{ id: 'profile-1', name: 'Work' }],
        lastUsedProfile: 'profile-1',
        profileEnabledById: { anthropic: false },
        favoriteProfiles: ['profile-1'],
        secrets: [key('key-1', 'sk-first')],
        secretBindingsByProfileId: { 'profile-1': { API_KEY: 'key-1' } },
    };

    beforeEach(() => {
        invalidateAccountEncryptionModeCache();
        storage.setState({ settings: { ...settingsDefaults }, settingsVersion: 0 });
        savePendingSettings({});
        boundary.serverFetch.mockReset();
        boundary.serverFetch.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 1 });
            if (path !== '/v2/account/settings') throw new Error(`Unexpected request: ${path}`);
            if (init?.method === 'POST') return Response.json({ success: true, version: 5 });
            const content = mode === 'plain'
                ? { t: 'plain', v: stored }
                : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', material, payload: stored, randomBytes }) };
            return Response.json({ content, version: 4 });
        });
    });

    afterEach(() => {
        storage.setState(initialState, true);
    });

    /** Starts from what the queue on this device holds, as after an update of the app. Returns what is written to the relay. */
    async function syncFromQueue(queue: Record<string, unknown>): Promise<unknown[]> {
        savePendingSettings(queue as Partial<Settings>);
        await syncSettings({
            credentials,
            encryption: await createEncryptionFromAuthCredentials(credentials),
            pendingSettings: loadPendingSettings(),
            settingsSecretsKey: writeKey,
            settingsSecretsReadKeys: readKeys,
            clearPendingSettings: savePendingSettings,
        });
        return boundary.serverFetch.mock.calls
            .filter(([, init]) => init?.method === 'POST')
            .map(([, init]) => JSON.parse(String(init?.body)).content)
            .map((content) => (content.t === 'plain'
                ? content.v
                : openAccountScopedBlobCiphertext({ kind: 'account_settings', material, ciphertext: content.c })?.value))
            .map((settings) => unsealSecretsDeepWithKeys(settings, readKeys));
    }
    const opened = <T,>(settings: T): T => unsealSecretsDeepWithKeys(settings, readKeys);

    it('leaves them on the relay as they are', async () => {
        expect(await syncFromQueue({})).toEqual([]);
        expect(await syncFromQueue({ useMachinePickerSearch: true })).toEqual([opened({ ...stored, useMachinePickerSearch: true })]);
    });

    it('sends the change an older app had not sent yet, together with a new one', async () => {
        const waiting = { profiles: [{ id: 'profile-2', name: 'Home' }], secrets: [...stored.secrets, key('key-2', 'sk-second')] };

        expect(await syncFromQueue({ ...waiting, useMachinePickerSearch: true }))
            .toEqual([opened({ ...stored, ...waiting, useMachinePickerSearch: true })]);
        expect(loadPendingSettings()).toEqual({});
    });

    it('drops a waiting key that has no value and sends the rest', async () => {
        const broken = { id: 'key-3', name: 'No value', kind: 'apiKey', encryptedValue: { _isSecretValue: true } };

        expect(await syncFromQueue({ secrets: [broken], useMachinePickerSearch: true }))
            .toEqual([opened({ ...stored, useMachinePickerSearch: true })]);
        expect(loadPendingSettings()).toEqual({});
    });
});
