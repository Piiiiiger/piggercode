import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    buildConnectedServiceCredentialMetadata,
    buildConnectedServiceCredentialRecord,
    connectedServiceProfileSettingsKey,
    openConnectedServiceCredentialCiphertext,
    type ConnectedServiceCredentialRecordV1,
    type ConnectedServiceEndpointV1,
} from '@piggercode/protocol';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { createCurrentRelayFeaturesResponse, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { getServerFetchUrl } from '@/dev/testkit/mocks/serverFetch';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { sealConnectedServiceCredential } from '@/sync/domains/connectedServices/sealConnectedServiceCredential';

import { connectedServicesModuleState, installConnectedServicesCommonModuleMocks } from '../connectedServicesTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SERVICE = 'anthropic-compatible';
const KEY = 'sk-own-key';
const ADDRESS = 'https://api.example.com/anthropic';
const OPENED_REVISION = 'csr_0123456789ABCDEFGHJKMNPQRS';
const secret = Buffer.from(new Uint8Array(32).fill(3)).toString('base64url');

const state = vi.hoisted(() => ({
    applySettings: vi.fn(),
    refreshProfile: vi.fn(async () => {}),
    profileIds: [] as string[],
    labels: {} as Record<string, string>,
    credentials: { token: '', secret: '' },
}));

installConnectedServicesCommonModuleMocks();
vi.mock('@/auth/context/AuthContext', () => ({ useAuth: () => ({ credentials: state.credentials }) }));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: () => true }));
vi.mock('@/sync/store/settingsWriters', () => ({ useApplySettings: () => state.applySettings }));
vi.mock('@/sync/sync', () => ({ sync: { refreshProfile: state.refreshProfile } }));
vi.mock('@/sync/store/hooks', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/store/hooks')>(),
    useProfile: () => ({
        connectedServicesV2: [{ serviceId: SERVICE, profiles: state.profileIds.map((profileId) => ({ profileId, status: 'connected', kind: 'token' })) }],
        connectedServiceCredentialRevisionsV1: [],
    }),
    useSettings: () => ({ connectedServicesProfileLabelByKey: state.labels, connectedServicesDefaultProfileByServiceId: {} }),
}));
vi.mock('@/sync/domains/server/serverRuntime', () => ({
    getActiveServerSnapshot: () => ({ serverId: 'test', serverUrl: 'https://relay.example.test', kind: 'custom', generation: 1 }),
}));

function account(profileId: string, endpoint: Partial<ConnectedServiceEndpointV1> = {}): ConnectedServiceCredentialRecordV1 {
    return buildConnectedServiceCredentialRecord({
        now: 1,
        serviceId: SERVICE,
        profileId,
        kind: 'token',
        token: {
            token: KEY,
            providerAccountId: null,
            providerEmail: null,
            endpoint: { baseUrl: ADDRESS, model: 'big', smallModel: 'small', contextWindowTokens: 200_000, ...endpoint },
        },
    });
}

/** The relay: keeps accounts readable or sealed, and holds what was sent to it. */
function startRelay(options: Readonly<{ mode: 'plain' | 'e2ee'; stored?: ConnectedServiceCredentialRecordV1; refusal?: string }>) {
    // Two accounts at the relay, because the app remembers how an account keeps its data.
    state.credentials = { token: options.mode, secret };
    const writes: Array<Readonly<{ path: string; body: Record<string, any> }>> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
        const { pathname } = getServerFetchUrl(input);
        const answer = (body: unknown, status = 200) => Response.json(body, { status });
        if (pathname.endsWith('/v1/features')) return answer(createCurrentRelayFeaturesResponse());
        if (pathname.endsWith('/v1/account/encryption')) return answer({ mode: options.mode, updatedAt: 1 });
        if (!pathname.endsWith('/credential')) return answer({ status: 'ok' });
        if ((init?.method ?? 'GET') !== 'GET') {
            if (options.refusal) return answer({ error: options.refusal, reason: 'revision_mismatch', credentialRevision: null }, 409);
            writes.push({ path: pathname, body: JSON.parse(String(init?.body)) });
            return answer({ success: true, credentialRevision: 'csr_ZZZZZZZZZZZZZZZZZZZZZZZZZZ' });
        }
        if (!options.stored) return answer({ error: 'connect_credential_not_found' }, 404);
        return answer({
            credentialRevision: OPENED_REVISION,
            ...(options.mode === 'plain'
                ? { content: { t: 'plain', v: options.stored } }
                : {
                    sealed: { format: 'account_scoped_v1', ciphertext: sealConnectedServiceCredential({ credentials: state.credentials, record: options.stored }) },
                    metadata: buildConnectedServiceCredentialMetadata(options.stored),
                }),
        });
    }));
    return writes;
}

async function openForm(profileId?: string) {
    connectedServicesModuleState.searchParams = { serviceId: SERVICE, ...(profileId ? { profileId } : {}) };
    const { ConnectedServiceProfileDetailView } = await import('../profile/ConnectedServiceProfileDetailView');
    const screen = await renderScreen(<ConnectedServiceProfileDetailView />);
    await flushHookEffects({ cycles: 4, turns: 4 });
    const field = (name: string) => screen.findByTestId(`third-party-account:${name}`);
    return {
        screen,
        value: (name: string) => field(name)?.props.value,
        type: (name: string, text: string) => act(() => screen.changeTextByTestId(`third-party-account:${name}`, text)),
        problem: (name: string) => screen.findByTestId(`third-party-account:${name}:problem`)?.props.children ?? null,
        failure: () => screen.findByTestId('third-party-account:failure')?.props.children ?? null,
        isEditable: (name: string) => field(name)?.props.editable !== false,
        save: async () => {
            await screen.pressByTestIdAsync('third-party-account:save');
            await flushHookEffects({ cycles: 4, turns: 4 });
        },
    };
}

describe('ThirdPartyAccountForm', () => {
    beforeEach(() => {
        state.applySettings.mockClear();
        state.refreshProfile.mockClear();
        state.profileIds = [];
        state.labels = {};
        connectedServicesModuleState.routerBackSpy.mockClear();
    });
    afterEach(() => {
        standardCleanup();
        vi.unstubAllGlobals();
    });

    it('adds an account under the next free name, with what the chosen provider documents', async () => {
        const writes = startRelay({ mode: 'plain' });
        state.profileIds = ['a'];
        const form = await openForm();
        const provider = form.screen.tree.findByType(DropdownMenu);
        act(() => { provider.props.onSelect('deepseek'); });
        expect(form.value('baseUrl')).toBe('https://api.deepseek.com/anthropic');
        form.type('key', ` ${KEY} `);
        form.type('model', 'my-model');
        await form.save();

        expect(writes).toHaveLength(1);
        expect(writes[0]?.path).toBe(`/v3/connect/${SERVICE}/profiles/b/credential`);
        // Nothing may stand there yet, and another address never replaces an account.
        expect(writes[0]?.body).toMatchObject({ expectedCredentialRevision: null });
        expect(writes[0]?.body).not.toHaveProperty('reconnect');
        expect(writes[0]?.body.content.v.token).toMatchObject({
            token: KEY,
            providerAccountId: 'https://api.deepseek.com/anthropic',
            endpoint: { baseUrl: 'https://api.deepseek.com/anthropic', model: 'my-model', smallModel: 'deepseek-flash', contextWindowTokens: 786_432 },
        });
        expect(state.applySettings).toHaveBeenCalledWith({
            connectedServicesProfileLabelByKey: {
                [connectedServiceProfileSettingsKey({ serviceId: SERVICE, profileId: 'b' })]: 'connectedServices.thirdParty.providers.deepseek',
            },
        });
        expect(connectedServicesModuleState.routerBackSpy).toHaveBeenCalledTimes(1);
    });

    it('names every field that cannot be used, and sends nothing', async () => {
        const writes = startRelay({ mode: 'plain' });
        const form = await openForm();
        form.type('baseUrl', 'http://gateway/anthropic');
        form.type('contextWindowTokens', '200k');
        await form.save();

        expect(form.problem('baseUrl')).toBe('connectedServices.thirdParty.addressNeedsHttps');
        expect(form.problem('key')).toBe('connectedServices.thirdParty.keyMissing');
        expect(form.problem('model')).toBe('connectedServices.thirdParty.modelMissing');
        expect(form.problem('contextWindowTokens')).toBe('connectedServices.thirdParty.contextInvalid');
        form.type('baseUrl', 'gateway');
        expect(form.problem('baseUrl')).toBeNull();
        await form.save();
        expect(form.problem('baseUrl')).toBe('connectedServices.thirdParty.addressInvalid');
        expect(writes).toHaveLength(0);
        expect(connectedServicesModuleState.routerBackSpy).not.toHaveBeenCalled();
    });

    it('changes an account without its key being typed again, and only as it was when opened', async () => {
        const writes = startRelay({ mode: 'e2ee', stored: account('a') });
        state.profileIds = ['a'];
        const form = await openForm('a');
        expect(form.value('baseUrl')).toBe(ADDRESS);
        expect(form.isEditable('baseUrl')).toBe(false);
        expect(form.value('key')).toBe('');
        expect(form.value('contextWindowTokens')).toBe('200000');
        form.type('model', 'bigger');
        form.type('smallModel', '');
        await form.save();

        expect(writes).toHaveLength(1);
        expect(writes[0]?.body.expectedCredentialRevision).toBe(OPENED_REVISION);
        const sent = openConnectedServiceCredentialCiphertext({
            material: resolveAccountScopedCryptoMaterialFromCredentials(state.credentials),
            ciphertext: writes[0]?.body.sealed.ciphertext,
        })?.value;
        expect(sent).toMatchObject({ profileId: 'a', token: { token: KEY } });
        expect((sent as ConnectedServiceCredentialRecordV1).token?.endpoint).toEqual({
            baseUrl: ADDRESS, model: 'bigger', contextWindowTokens: 200_000,
        });
        expect(state.applySettings).not.toHaveBeenCalled();
    });

    it('renames an account without touching what running sessions use', async () => {
        const writes = startRelay({ mode: 'plain', stored: account('a') });
        state.profileIds = ['a'];
        state.labels = { [connectedServiceProfileSettingsKey({ serviceId: SERVICE, profileId: 'a' })]: 'Old name' };
        const form = await openForm('a');
        expect(form.value('name')).toBe('Old name');
        form.type('name', 'New name');
        await form.save();

        expect(writes).toHaveLength(0);
        expect(state.applySettings).toHaveBeenCalledWith({
            connectedServicesProfileLabelByKey: { [connectedServiceProfileSettingsKey({ serviceId: SERVICE, profileId: 'a' })]: 'New name' },
        });
        expect(connectedServicesModuleState.routerBackSpy).toHaveBeenCalledTimes(1);
    });

    it('keeps what was typed when the account was changed elsewhere meanwhile', async () => {
        startRelay({ mode: 'plain', stored: account('a'), refusal: 'connect_credential_mutation_superseded' });
        state.profileIds = ['a'];
        const form = await openForm('a');
        form.type('model', 'bigger');
        await form.save();

        expect(form.failure()).toBe('connectedServices.detail.errors.credentialRequestFailed');
        expect(form.value('model')).toBe('bigger');
        expect(state.refreshProfile).toHaveBeenCalled();
        expect(connectedServicesModuleState.routerBackSpy).not.toHaveBeenCalled();
    });

    it('says when an account is gone', async () => {
        startRelay({ mode: 'plain' });
        const form = await openForm('a');
        expect(form.failure()).toBe('connectedServices.detail.errors.credentialNotFound');
        expect(form.screen.findByTestId('third-party-account:save')).toBeNull();
    });
});
