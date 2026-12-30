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

import {
    connectedServicesModuleState,
    installConnectedServicesCommonModuleMocks,
    resetConnectedServicesCommonModuleMockState,
} from '../connectedServicesTestHelpers';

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
    losesNextAnswer: false,
}));

installConnectedServicesCommonModuleMocks();
vi.mock('@/auth/context/AuthContext', () => ({ useAuth: () => ({ credentials: state.credentials }) }));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: () => true }));
vi.mock('@/sync/store/settingsWriters', () => ({ useApplySettings: () => state.applySettings }));
vi.mock('@/sync/sync', () => ({ sync: { refreshProfile: state.refreshProfile } }));
vi.mock('@/sync/store/hooks', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/store/hooks')>(),
    useProfile: () => ({
        connectedServicesV2: [{ serviceId: SERVICE, profiles: state.profileIds.map((profileId) => ({
            profileId, status: 'connected', kind: 'token', providerAccountId: ADDRESS,
        })) }],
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

/** The relay: keeps accounts readable or sealed, takes a change only to the revision it holds, and tells what it took. */
function startRelay(options: Readonly<{ mode: 'plain' | 'e2ee'; stored?: ConnectedServiceCredentialRecordV1 }>) {
    // Two accounts at the relay, because the app remembers how an account keeps its data.
    state.credentials = { token: options.mode, secret };
    const writes: Array<Readonly<{ path: string; body: Record<string, any> }>> = [];
    const held = new Map<string, Readonly<{ record: ConnectedServiceCredentialRecordV1; revision: string }>>();
    if (options.stored) held.set(options.stored.profileId, { record: options.stored, revision: OPENED_REVISION });
    const nextRevision = () => `csr_${String(writes.length).padStart(26, 'Z')}`;
    let losesAnswers = false;
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
        const { pathname } = getServerFetchUrl(input);
        const answer = (body: unknown, status = 200) => Response.json(body, { status });
        if (pathname.endsWith('/v1/features')) return answer(createCurrentRelayFeaturesResponse());
        if (pathname.endsWith('/v1/account/encryption')) return answer({ mode: options.mode, updatedAt: 1 });
        if (!pathname.endsWith('/credential')) return answer({ status: 'ok' });
        const profileId = pathname.split('/').at(-2)!;
        const { record: stored, revision } = held.get(profileId) ?? { record: null, revision: null };
        if (losesAnswers) return answer({}, 504);
        if ((init?.method ?? 'GET') !== 'GET') {
            const body = JSON.parse(String(init?.body));
            if (body.expectedCredentialRevision !== revision) {
                return answer({ error: 'connect_credential_mutation_superseded', reason: 'revision_mismatch', credentialRevision: revision }, 409);
            }
            writes.push({ path: pathname, body });
            if (options.mode === 'plain') held.set(profileId, { record: body.content.v, revision: nextRevision() });
            // Taken, but what lies in between gives up before the answer.
            if (state.losesNextAnswer) {
                state.losesNextAnswer = false;
                losesAnswers = true;
                return answer({}, 504);
            }
            return answer({ success: true, credentialRevision: nextRevision() });
        }
        if (!stored) return answer({ error: 'connect_credential_not_found' }, 404);
        return answer({
            credentialRevision: revision,
            ...(options.mode === 'plain'
                ? { content: { t: 'plain', v: stored } }
                : {
                    sealed: { format: 'account_scoped_v1', ciphertext: sealConnectedServiceCredential({ credentials: state.credentials, record: stored }) },
                    metadata: buildConnectedServiceCredentialMetadata(stored),
                }),
        });
    }));
    return {
        writes,
        /** What another device does with the account. */
        changeElsewhere: (profileId: string, record: ConnectedServiceCredentialRecordV1 | null) => {
            writes.push({ path: 'elsewhere', body: {} });
            if (record) held.set(profileId, { record, revision: nextRevision() });
            else held.delete(profileId);
        },
        isBack: () => { losesAnswers = false; },
    };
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
        state.losesNextAnswer = false;
        resetConnectedServicesCommonModuleMockState();
    });
    afterEach(() => {
        vi.useRealTimers();
        standardCleanup();
        vi.unstubAllGlobals();
    });

    it('adds an account under a name no earlier one had, with what the chosen provider documents', async () => {
        const { writes } = startRelay({ mode: 'plain' });
        state.profileIds = ['a'];
        const form = await openForm();
        const provider = form.screen.tree.findByType(DropdownMenu);
        act(() => { provider.props.onSelect('deepseek'); });
        expect(form.value('baseUrl')).toBe('https://api.deepseek.com/anthropic');
        form.type('key', ` ${KEY} `);
        form.type('model', 'my-model');
        await form.save();

        expect(writes).toHaveLength(1);
        // What a session or an automation still names after an account was removed must not become this one.
        const profileId = writes[0]?.path.match(/\/v3\/connect\/anthropic-compatible\/profiles\/([0-9a-z]{8})\/credential$/u)?.[1];
        expect(profileId).toBeDefined();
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
                [connectedServiceProfileSettingsKey({ serviceId: SERVICE, profileId: profileId! })]: 'connectedServices.thirdParty.providers.deepseek',
            },
        });
        expect(connectedServicesModuleState.routerBackSpy).toHaveBeenCalledTimes(1);
    });

    it('names every field that cannot be used, and sends nothing', async () => {
        const { writes } = startRelay({ mode: 'plain' });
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
        const { writes } = startRelay({ mode: 'e2ee', stored: account('a') });
        state.profileIds = ['a'];
        const form = await openForm('a');
        expect(connectedServicesModuleState.setOptionsSpy).toHaveBeenLastCalledWith({ headerTitle: 'api.example.com' });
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
        const { writes } = startRelay({ mode: 'plain', stored: account('a') });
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

    it('leads to the accounts after saving where the page was opened by its address', async () => {
        startRelay({ mode: 'plain', stored: account('a') });
        state.profileIds = ['a'];
        connectedServicesModuleState.canGoBack = false;
        const form = await openForm('a');
        form.type('model', 'bigger');
        await form.save();
        expect(connectedServicesModuleState.routerReplaceSpy).toHaveBeenCalledWith('/settings/connected-services');
    });

    it('saves what was changed here on top of what was changed elsewhere meanwhile, once the person has seen it', async () => {
        const { writes, changeElsewhere } = startRelay({ mode: 'plain', stored: account('a') });
        state.profileIds = ['a'];
        const form = await openForm('a');
        form.type('key', 'sk-new-key');
        changeElsewhere('a', account('a', { model: 'bigger' }));
        await form.save();

        expect(form.failure()).toBe('connectedServices.thirdParty.changedElsewhere');
        expect([form.value('key'), form.value('model')]).toEqual(['sk-new-key', 'bigger']);
        expect(writes.map(({ path }) => path)).toEqual(['elsewhere']);
        expect(connectedServicesModuleState.routerBackSpy).not.toHaveBeenCalled();

        await form.save();
        expect(writes.at(-1)?.body.content.v.token).toMatchObject({ token: 'sk-new-key', endpoint: { model: 'bigger', smallModel: 'small' } });
        expect(connectedServicesModuleState.routerBackSpy).toHaveBeenCalledTimes(1);
    });

    it('saves nothing more to an account that was removed elsewhere meanwhile', async () => {
        const { writes, changeElsewhere } = startRelay({ mode: 'plain', stored: account('a') });
        state.profileIds = ['a'];
        const form = await openForm('a');
        form.type('model', 'bigger');
        changeElsewhere('a', null);
        await form.save();

        expect(form.failure()).toBe('connectedServices.detail.errors.credentialNotFound');
        expect(form.screen.findByTestId('third-party-account:save')).toBeNull();
        expect(writes.map(({ path }) => path)).toEqual(['elsewhere']);
    });

    it.each([
        ['nothing', {}, 1],
        ['the model', { model: 'bigger' }, 2],
        ['the address', { baseUrl: 'https://other.example.com' }, 2],
        ['the key, on another device,', null, 2],
    ])('adds an account when the answer to the first attempt never arrived and %s was changed before the next', async (_what, change, accounts) => {
        const { writes, isBack, changeElsewhere } = startRelay({ mode: 'plain' });
        const form = await openForm();
        for (const [name, text] of [['name', 'Work'], ['baseUrl', ADDRESS], ['key', KEY], ['model', 'big']] as const) form.type(name, text);
        state.losesNextAnswer = true;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await form.save();
        await flushHookEffects({ advanceTimersMs: 5_000 });
        expect(form.failure()).not.toBeNull();
        expect(connectedServicesModuleState.routerBackSpy).not.toHaveBeenCalled();

        isBack();
        const first = writes[0]!.path;
        const profileId = first.split('/').at(-2)!;
        if (!change) changeElsewhere(profileId, { ...account(profileId), token: { ...account(profileId).token!, token: 'sk-rotated' } } as ConnectedServiceCredentialRecordV1);
        for (const [name, text] of Object.entries<string>(change ?? {})) form.type(name, text);
        await form.save();
        await flushHookEffects({ advanceTimersMs: 5_000 });
        if (accounts > 1) {
            // What the first attempt made may have been changed since, so it stays what it is: this is another one.
            expect(form.failure()).toBe('connectedServices.detail.errors.credentialRequestFailed');
            await form.save();
            await flushHookEffects({ advanceTimersMs: 5_000 });
        }
        const written = writes.map(({ path }) => path).filter((path) => path !== 'elsewhere');
        expect(written).toHaveLength(accounts);
        expect(new Set(written).size).toBe(accounts);
        expect(writes.at(-1)?.body.content.v.token).toMatchObject({ token: KEY, endpoint: { baseUrl: ADDRESS, model: 'big', ...change } });
        expect(form.failure()).toBeNull();
        expect(state.applySettings).toHaveBeenCalledTimes(1);
        expect(connectedServicesModuleState.routerBackSpy).toHaveBeenCalledTimes(1);
    });

    it('says when an account is gone', async () => {
        startRelay({ mode: 'plain' });
        const form = await openForm('a');
        expect(form.failure()).toBe('connectedServices.detail.errors.credentialNotFound');
        expect(form.screen.findByTestId('third-party-account:save')).toBeNull();
        // Its id says nothing to anyone.
        expect(connectedServicesModuleState.setOptionsSpy).toHaveBeenLastCalledWith({ headerTitle: 'connectedServices.serviceNames.thirdParty' });
    });
});
