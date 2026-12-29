import '@/dev/testkit/setup/configuredRelay';
import { getServerFetchUrl } from '@/dev/testkit/mocks/serverFetch';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderSettingsView } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { profileDefaults, profileParse } from '@/sync/domains/profiles/profile';

import {
    createAccountFeaturesResponse,
    getRequestUrl,
    isFeaturesRequest,
} from './account.testHelpers';
import {
    installAccountSettingsRouteModuleMocks,
} from './accountSettingsRouteTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});

const settingMutableMock = vi.hoisted(() => ({
    values: {} as Record<string, unknown>,
    set: vi.fn((key: string, value: unknown) => {
        settingMutableMock.values[key] = value;
    }),
}));

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/state/storage')>();
    return {
        ...actual,
        useSettingMutable: (key: string) => [
            settingMutableMock.values[key],
            (value: unknown) => settingMutableMock.set(key, value),
        ],
    };
});

installAccountSettingsRouteModuleMocks();

const useFeatureEnabledMock = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (featureId: string) => useFeatureEnabledMock(featureId),
}));

vi.mock('expo-camera', () => ({
    useCameraPermissions: () => [{ granted: true }, async () => ({ granted: true })],
    CameraView: {
        isModernBarcodeScannerAvailable: false,
        onModernBarcodeScanned: () => ({ remove: () => {} }),
        launchScanner: () => {},
        dismissScanner: async () => {},
    },
}));

const useAuthMock = vi.hoisted(() => vi.fn());
vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => useAuthMock(),
}));

vi.mock('@/auth/oauth/contentKeyBinding', () => ({
    buildContentKeyBinding: async () => null,
}));

vi.mock('@/auth/flows/challenge', () => ({
    authChallenge: () => ({
        challenge: new Uint8Array(32).fill(1),
        signature: new Uint8Array(64).fill(2),
        publicKey: new Uint8Array(32).fill(3),
    }),
}));

function findEncryptionModeSwitch(screen: Awaited<ReturnType<typeof renderSettingsView>>) {
    return screen.findByTestId('settings-account-encryption-mode-switch');
}

function findEncryptionModeSwitches(screen: Awaited<ReturnType<typeof renderSettingsView>>) {
    return screen.findAllByTestId('settings-account-encryption-mode-switch');
}

function findClientEncryptionRequirementSwitch(screen: Awaited<ReturnType<typeof renderSettingsView>>) {
    return screen.findByTestId('settings-account-client-encryption-requirement-switch');
}

function createReachabilityProbeResponse(): { ok: true; status: 200; json: () => Promise<{ ok: true }> } {
    return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
    };
}

describe('Settings → Account (encryption mode toggle)', () => {
    beforeEach(() => {
        settingMutableMock.values = {
            useMachinePickerSearch: false,
            hideInactiveSessions: false,
            clientEncryptionRequirementV1: 'follow_account',
            clientEncryptionRequirementLocalV1: 'follow_account',
        };
        settingMutableMock.set.mockClear();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('does not fetch account encryption mode when the feature gate is disabled', async () => {
        useFeatureEnabledMock.mockReturnValue(false);
        useAuthMock.mockReturnValue({
            isAuthenticated: true,
            credentials: { token: 't', secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
            logout: vi.fn(),
            login: vi.fn(),
        });
        storage.getState().applyProfile({ ...profileDefaults, linkedProviders: [], username: null });

        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = getServerFetchUrl(input).pathname;
            const method = (init?.method ?? 'GET').toUpperCase();
            if (url.endsWith('/health') && method === 'GET') {
                return createReachabilityProbeResponse();
            }
            if (url.endsWith('/v1/auth/ping') && method === 'GET') {
                return createReachabilityProbeResponse();
            }
            if (isFeaturesRequest(url)) {
                return {
                    ok: true,
                    json: async () => createAccountFeaturesResponse({ encryptionAccountOptOutEnabled: false }),
                };
            }
            throw new Error(`Unexpected fetch: ${url} (${method})`);
        });
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const { default: AccountScreen } = await import('@/app/(app)/settings/account');

        let screen: Awaited<ReturnType<typeof renderSettingsView>> | undefined;
        try {
            screen = await renderSettingsView(<AccountScreen />);
            await act(async () => {});

            expect(findEncryptionModeSwitches(screen)).toHaveLength(0);
        } finally {
            await screen?.unmount();
        }
    });

    it('fetches + updates account encryption mode when enabled', async () => {
        useFeatureEnabledMock.mockImplementation((featureId: string) => featureId === 'encryption.accountOptOut');
        useAuthMock.mockReturnValue({
            isAuthenticated: true,
            credentials: { token: 't', secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
            logout: vi.fn(),
            login: vi.fn(),
        });
        storage.getState().applyProfile({ ...profileDefaults, linkedProviders: [], username: null });
        storage.getState().replaceSettings({ useMachinePickerSearch: false } as any, 7);

        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = getServerFetchUrl(input).pathname;
            const method = (init?.method ?? 'GET').toUpperCase();
            if (url.endsWith('/health') && method === 'GET') {
                return createReachabilityProbeResponse();
            }
            if (url.endsWith('/v1/auth/ping') && method === 'GET') {
                return createReachabilityProbeResponse();
            }
            if (isFeaturesRequest(url)) {
                return {
                    ok: true,
                    json: async () => createAccountFeaturesResponse({ encryptionAccountOptOutEnabled: true }),
                };
            }
            if (url.endsWith('/v1/account/encryption') && method === 'GET') {
                return {
                    ok: true,
                    json: async () => ({ mode: 'e2ee', updatedAt: 1 }),
                };
            }
            if (url.endsWith('/v1/account/encryption/migrate') && method === 'POST') {
                const body = init?.body ? JSON.parse(String(init.body)) : null;
                expect(body).toEqual(expect.objectContaining({
                    toMode: 'plain',
                    expectedSettingsVersion: 7,
                    settingsContent: expect.objectContaining({ t: 'plain' }),
                    connectedServices: { action: 'assert_empty' },
                    automations: { action: 'assert_empty' },
                }));
                return {
                    ok: true,
                    json: async () => ({ success: true, mode: 'plain', settingsVersion: 8 }),
                };
            }
            throw new Error(`Unexpected fetch: ${url} (${method})`);
        });
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const { default: AccountScreen } = await import('@/app/(app)/settings/account');

        let screen: Awaited<ReturnType<typeof renderSettingsView>> | undefined;
        try {
            screen = await renderSettingsView(<AccountScreen />);
            await act(async () => {});

            const encryptionSwitch = findEncryptionModeSwitch(screen);
            expect(encryptionSwitch).toBeTruthy();

            await act(async () => {
                await encryptionSwitch?.props.onValueChange(false);
            });

            const seen = fetchMock.mock.calls.map((call) => [getRequestUrl(call[0]), (call[1]?.method ?? 'GET').toUpperCase()]);
            expect(seen).toEqual(
                expect.arrayContaining([
                    [expect.stringContaining('/v1/account/encryption'), 'GET'],
                    [expect.stringContaining('/v1/account/encryption/migrate'), 'POST'],
                ]),
            );
        } finally {
            await screen?.unmount();
        }
    });

    it('stores both the synced preference and trusted local pin when E2EE is required', async () => {
        useFeatureEnabledMock.mockImplementation((featureId: string) => featureId === 'encryption.accountOptOut');
        useAuthMock.mockReturnValue({
            isAuthenticated: true,
            credentials: { token: 't', secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
            logout: vi.fn(),
            login: vi.fn(),
        });
        storage.getState().applyProfile({ ...profileDefaults, linkedProviders: [], username: null });
        storage.getState().replaceSettings({
            useMachinePickerSearch: false,
            clientEncryptionRequirementV1: 'follow_account',
            clientEncryptionRequirementLocalV1: 'follow_account',
        } as any, 7);

        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = getServerFetchUrl(input).pathname;
            const method = (init?.method ?? 'GET').toUpperCase();
            if (url.endsWith('/health') || url.endsWith('/v1/auth/ping')) return createReachabilityProbeResponse();
            if (isFeaturesRequest(url)) {
                return { ok: true, json: async () => createAccountFeaturesResponse({ encryptionAccountOptOutEnabled: true }) };
            }
            if (url.endsWith('/v1/account/encryption') && method === 'GET') {
                return { ok: true, json: async () => ({ mode: 'e2ee', updatedAt: 1 }) };
            }
            throw new Error(`Unexpected fetch: ${url} (${method})`);
        });
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const { default: AccountScreen } = await import('@/app/(app)/settings/account');
        let screen: Awaited<ReturnType<typeof renderSettingsView>> | undefined;
        try {
            screen = await renderSettingsView(<AccountScreen />);
            await act(async () => {});
            const requirementSwitch = findClientEncryptionRequirementSwitch(screen);
            if (!requirementSwitch) throw new Error('Expected client encryption requirement switch');
            await act(async () => requirementSwitch.props.onValueChange(true));

            expect(settingMutableMock.set.mock.calls).toEqual(expect.arrayContaining([
                ['clientEncryptionRequirementLocalV1', 'require_e2ee'],
                ['clientEncryptionRequirementV1', 'require_e2ee'],
            ]));
        } finally {
            await screen?.unmount();
        }
    });

    it.each([
        { refusal: { status: 404, body: { error: 'not-found' } }, reason: 'settingsAccount.encryptionErrors.notAllowed' },
        { refusal: { status: 409, body: { error: 'version-mismatch', currentVersion: 8 } }, reason: 'settingsAccount.encryptionErrors.accountChanged' },
        { refusal: { status: 400, body: { error: 'invalid-params' } }, reason: 'settingsAccount.encryptionErrors.relayOutdated' },
        { refusal: { status: 400, body: { error: 'machines_require_upgrade' } }, reason: 'errors.errorCode' },
    ])('says why the relay refused the switch ($refusal.body.error)', async ({ refusal, reason }) => {
        useFeatureEnabledMock.mockImplementation((featureId: string) => featureId === 'encryption.accountOptOut');
        useAuthMock.mockReturnValue({
            isAuthenticated: true,
            credentials: { token: 't', secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
            logout: vi.fn(),
            login: vi.fn(),
        });
        storage.getState().applyProfile({ ...profileDefaults, linkedProviders: [], username: null });
        storage.getState().replaceSettings({ useMachinePickerSearch: false } as any, 7);

        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = getServerFetchUrl(input).pathname;
            const method = (init?.method ?? 'GET').toUpperCase();
            if (url.endsWith('/health') && method === 'GET') {
                return createReachabilityProbeResponse();
            }
            if (url.endsWith('/v1/auth/ping') && method === 'GET') {
                return createReachabilityProbeResponse();
            }
            if (isFeaturesRequest(url)) {
                return {
                    ok: true,
                    json: async () => createAccountFeaturesResponse({ encryptionAccountOptOutEnabled: true }),
                };
            }
            if (url.endsWith('/v1/account/encryption') && method === 'GET') {
                return {
                    ok: true,
                    json: async () => ({ mode: 'e2ee', updatedAt: 1 }),
                };
            }
            if (url.endsWith('/v1/account/encryption/migrate') && method === 'POST') {
                return { ok: false, status: refusal.status, json: async () => refusal.body };
            }
            throw new Error(`Unexpected fetch: ${url} (${method})`);
        });
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const { Modal } = await import('@/modal');
        const alertSpy = vi.spyOn(Modal, 'alertAsync').mockResolvedValue();

        const { default: AccountScreen } = await import('@/app/(app)/settings/account');

        let screen: Awaited<ReturnType<typeof renderSettingsView>> | undefined;
        try {
            screen = await renderSettingsView(<AccountScreen />);
            await act(async () => {});

            const encryptionSwitch = findEncryptionModeSwitch(screen);
            expect(encryptionSwitch).toBeTruthy();

            await act(async () => {
                await encryptionSwitch?.props.onValueChange(false);
            });

            expect(alertSpy).toHaveBeenCalledWith(
                expect.any(String),
                `settingsAccount.encryptionUpdateFailed\n\n${reason}`,
            );
        } finally {
            await screen?.unmount();
        }
    });

    it('says why the switch failed when the request could not even be made', async () => {
        useFeatureEnabledMock.mockImplementation((featureId: string) => featureId === 'encryption.accountOptOut');
        useAuthMock.mockReturnValue({
            isAuthenticated: true,
            credentials: { token: 't', secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
            logout: vi.fn(),
            login: vi.fn(),
        });
        storage.getState().applyProfile(profileParse({
            id: 'account',
            connectedServicesV2: [{ serviceId: 'anthropic', profiles: [{ profileId: 'work', status: 'connected' }] }],
        }));
        storage.getState().replaceSettings({ useMachinePickerSearch: false } as any, 7);

        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = getServerFetchUrl(input).pathname;
            const method = (init?.method ?? 'GET').toUpperCase();
            if ((url.endsWith('/health') || url.endsWith('/v1/auth/ping')) && method === 'GET') {
                return createReachabilityProbeResponse();
            }
            if (isFeaturesRequest(url)) {
                return { ok: true, json: async () => createAccountFeaturesResponse({ encryptionAccountOptOutEnabled: true }) };
            }
            if (url.endsWith('/v1/account/encryption') && method === 'GET') {
                return { ok: true, json: async () => ({ mode: 'e2ee', updatedAt: 1 }) };
            }
            if (url.endsWith('/v2/connect/anthropic/profiles/work/credential') && method === 'GET') {
                return {
                    ok: true,
                    json: async () => ({
                        credentialRevision: 'csr_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
                        sealed: { format: 'account_scoped_v1', ciphertext: 'sealed for another key' },
                        metadata: { kind: 'token' },
                    }),
                };
            }
            throw new Error(`Unexpected fetch: ${url} (${method})`);
        });
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const { Modal } = await import('@/modal');
        const alertSpy = vi.spyOn(Modal, 'alertAsync').mockResolvedValue();
        const { default: AccountScreen } = await import('@/app/(app)/settings/account');

        let screen: Awaited<ReturnType<typeof renderSettingsView>> | undefined;
        try {
            screen = await renderSettingsView(<AccountScreen />);
            await act(async () => {});
            await act(async () => {
                await findEncryptionModeSwitch(screen!)?.props.onValueChange(false);
            });

            expect(alertSpy).toHaveBeenCalledWith(
                expect.any(String),
                expect.stringMatching(/^settingsAccount\.encryptionUpdateFailed\n\n.*anthropic\/work/),
            );
        } finally {
            await screen?.unmount();
        }
    });

    it('enables e2ee on keyless credentials by generating a secret and migrating', async () => {
        useFeatureEnabledMock.mockImplementation((featureId: string) => featureId === 'encryption.accountOptOut');
        const loginSpy = vi.fn(async () => {});
        useAuthMock.mockReturnValue({
            isAuthenticated: true,
            credentials: { token: 't', encryption: { publicKey: 'pk', machineKey: Buffer.from(new Uint8Array(32).fill(4)).toString('base64') } },
            logout: vi.fn(),
            login: loginSpy,
        });
        storage.getState().applyProfile({ ...profileDefaults, linkedProviders: [], username: null });
        storage.getState().replaceSettings({ useMachinePickerSearch: false } as any, 7);

        const { Modal } = await import('@/modal');
        const alertSpy = vi.spyOn(Modal, 'alertAsync').mockResolvedValue();

        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = getServerFetchUrl(input).pathname;
            const method = (init?.method ?? 'GET').toUpperCase();
            if (url.endsWith('/health') && method === 'GET') {
                return createReachabilityProbeResponse();
            }
            if (url.endsWith('/v1/auth/ping') && method === 'GET') {
                return createReachabilityProbeResponse();
            }
            if (isFeaturesRequest(url)) {
                return {
                    ok: true,
                    json: async () => createAccountFeaturesResponse({ encryptionAccountOptOutEnabled: true }),
                };
            }
            if (url.endsWith('/v1/account/encryption') && method === 'GET') {
                return {
                    ok: true,
                    json: async () => ({ mode: 'plain', updatedAt: 1 }),
                };
            }
            if (url.endsWith('/v1/account/encryption/migrate') && method === 'POST') {
                const body = init?.body ? JSON.parse(String(init.body)) : null;
                expect(body).toEqual(expect.objectContaining({
                    toMode: 'e2ee',
                    expectedSettingsVersion: 7,
                    settingsContent: expect.objectContaining({ t: 'encrypted' }),
                    connectedServices: { action: 'assert_empty' },
                    automations: { action: 'assert_empty' },
                    keyProof: expect.objectContaining({
                        publicKey: expect.any(String),
                        challenge: expect.any(String),
                        signature: expect.any(String),
                    }),
                }));
                return {
                    ok: true,
                    json: async () => ({ success: true, mode: 'e2ee', settingsVersion: 8 }),
                };
            }
            throw new Error(`Unexpected fetch: ${url} (${method})`);
        });
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const { default: AccountScreen } = await import('@/app/(app)/settings/account');

        let screen: Awaited<ReturnType<typeof renderSettingsView>> | undefined;
        try {
            screen = await renderSettingsView(<AccountScreen />);
            await act(async () => {});

            const encryptionSwitch = findEncryptionModeSwitch(screen);
            expect(encryptionSwitch).toBeTruthy();

            await act(async () => {
                await encryptionSwitch?.props.onValueChange(true);
            });

            expect(alertSpy).toHaveBeenCalled();
        } finally {
            await screen?.unmount();
        }
    });

    it('shows a restore-required message when enabling e2ee fails with invalid params on keyless credentials', async () => {
        useFeatureEnabledMock.mockImplementation((featureId: string) => featureId === 'encryption.accountOptOut');
        const loginSpy = vi.fn(async () => {});
        useAuthMock.mockReturnValue({
            isAuthenticated: true,
            credentials: { token: 't', encryption: { publicKey: 'pk', machineKey: Buffer.from(new Uint8Array(32).fill(4)).toString('base64') } },
            logout: vi.fn(),
            login: loginSpy,
        });
        storage.getState().applyProfile({ ...profileDefaults, linkedProviders: [], username: null });
        storage.getState().replaceSettings({ useMachinePickerSearch: false } as any, 7);

        const { Modal } = await import('@/modal');
        const alertSpy = vi.spyOn(Modal, 'alertAsync').mockResolvedValue();

        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = getServerFetchUrl(input).pathname;
            const method = (init?.method ?? 'GET').toUpperCase();
            if (url.endsWith('/health') && method === 'GET') {
                return createReachabilityProbeResponse();
            }
            if (url.endsWith('/v1/auth/ping') && method === 'GET') {
                return createReachabilityProbeResponse();
            }
            if (isFeaturesRequest(url)) {
                return {
                    ok: true,
                    json: async () => createAccountFeaturesResponse({ encryptionAccountOptOutEnabled: true }),
                };
            }
            if (url.endsWith('/v1/account/encryption') && method === 'GET') {
                return {
                    ok: true,
                    json: async () => ({ mode: 'plain', updatedAt: 1 }),
                };
            }
            if (url.endsWith('/v1/account/encryption/migrate') && method === 'POST') {
                return {
                    ok: false,
                    status: 400,
                    json: async () => ({ error: 'invalid-params', reason: 'restore_required' }),
                };
            }
            throw new Error(`Unexpected fetch: ${url} (${method})`);
        });
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const { default: AccountScreen } = await import('@/app/(app)/settings/account');

        let screen: Awaited<ReturnType<typeof renderSettingsView>> | undefined;
        try {
            screen = await renderSettingsView(<AccountScreen />);
            await act(async () => {});

            const encryptionSwitch = findEncryptionModeSwitch(screen);
            expect(encryptionSwitch).toBeTruthy();

            await act(async () => {
                await encryptionSwitch?.props.onValueChange(true);
            });

            expect(loginSpy).not.toHaveBeenCalled();
            expect(alertSpy).toHaveBeenCalledWith(
                'settingsAccount.restoreRequiredTitle',
                'settingsAccount.restoreRequiredBody',
                expect.arrayContaining([
                    expect.objectContaining({ text: 'navigation.restoreWithSecretKey' }),
                    expect.objectContaining({ text: 'connect.lostAccessConfirmButton' }),
                ]),
            );
        } finally {
            await screen?.unmount();
        }
    });
});
