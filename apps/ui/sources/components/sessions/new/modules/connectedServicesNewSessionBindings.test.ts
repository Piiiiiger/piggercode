import { describe, expect, it } from 'vitest';

import { AGENTS_CORE } from '@piggercode/agents';
import { AccountProfileSchema } from '@piggercode/protocol';
import {
    buildConnectedServiceAccountGroupOptionsByServiceId,
    buildConnectedServiceProfileOptionsByServiceId,
    buildConnectedServicesBindingsPayload,
    NEW_SESSION_TERMINAL_ASSIGNMENT_OPTION_KEY,
    resolveNewSessionAccountChoice,
    type ConnectedServicesProfileOptionsByServiceId,
} from './connectedServicesNewSessionBindings';

const profileOptionsByServiceId: ConnectedServicesProfileOptionsByServiceId = {
    'openai-codex': [
        { profileId: 'work', status: 'connected', providerEmail: 'work@example.com' },
        { profileId: 'backup', status: 'connected', providerEmail: 'backup@example.com' },
    ],
};

describe('buildConnectedServicesBindingsPayload', () => {
    it('emits a group binding without using the stored fallback profile id', () => {
        const payload = buildConnectedServicesBindingsPayload({
            supportedConnectedServiceIds: ['openai-codex'],
            connectedServiceProfileOptionsByServiceId: profileOptionsByServiceId,
            accountGroupsFeatureEnabled: true,
            connectedServiceAccountGroupOptionsByServiceId: {
                'openai-codex': [{
                    groupId: 'codex-main',
                    label: 'Codex main',
                    activeProfileId: 'backup',
                    enabledMemberCount: 2,
                    autoSwitch: true,
                    status: 'ready',
                }],
            },
            connectedServicesBindingsByServiceId: {
                'openai-codex': {
                    source: 'connected',
                    selection: 'group',
                    groupId: 'codex-main',
                    profileId: 'work',
                },
            },
            defaultProfileByServiceId: {},
        });

        expect(payload).toEqual({
            v: 1,
            bindingsByServiceId: {
                'openai-codex': {
                    source: 'connected',
                    selection: 'group',
                    groupId: 'codex-main',
                },
            },
        });
    });

    it('preserves a viable group binding when the active member needs reauth but another member is connected', () => {
        const payload = buildConnectedServicesBindingsPayload({
            supportedConnectedServiceIds: ['openai-codex'],
            connectedServiceProfileOptionsByServiceId: {
                'openai-codex': [
                    { profileId: 'work', status: 'needs_reauth', providerEmail: 'work@example.com' },
                    { profileId: 'backup', status: 'connected', providerEmail: 'backup@example.com' },
                ],
            },
            accountGroupsFeatureEnabled: true,
            connectedServiceAccountGroupOptionsByServiceId: {
                'openai-codex': [{
                    groupId: 'codex-main',
                    label: 'Codex main',
                    activeProfileId: 'work',
                    memberProfileIds: ['work', 'backup'],
                    enabledMemberCount: 2,
                    autoSwitch: true,
                    status: 'ready',
                }],
            },
            connectedServicesBindingsByServiceId: {
                'openai-codex': {
                    source: 'connected',
                    selection: 'group',
                    groupId: 'codex-main',
                    profileId: 'work',
                },
            },
            defaultProfileByServiceId: {},
        });

        expect(payload).toEqual({
            v: 1,
            bindingsByServiceId: {
                'openai-codex': {
                    source: 'connected',
                    selection: 'group',
                    groupId: 'codex-main',
                },
            },
        });
    });

    it('preserves a missing explicit group binding instead of silently selecting native auth', () => {
        const payload = buildConnectedServicesBindingsPayload({
            supportedConnectedServiceIds: ['openai-codex'],
            connectedServiceProfileOptionsByServiceId: profileOptionsByServiceId,
            accountGroupsFeatureEnabled: true,
            connectedServiceAccountGroupOptionsByServiceId: {
                'openai-codex': [{
                    groupId: 'codex-main',
                    label: 'Codex main',
                    activeProfileId: 'work',
                    enabledMemberCount: 2,
                    autoSwitch: true,
                    status: 'ready',
                }],
            },
            connectedServicesBindingsByServiceId: {
                'openai-codex': {
                    source: 'connected',
                    selection: 'group',
                    groupId: 'missing-group',
                    profileId: 'missing',
                },
            },
            defaultProfileByServiceId: { 'openai-codex': 'backup' },
        });

        expect(payload).toEqual({
            v: 1,
            bindingsByServiceId: {
                'openai-codex': { source: 'connected', selection: 'group', groupId: 'missing-group' },
            },
        });
    });

    it('preserves explicit group intent when the target server cannot currently use account groups', () => {
        const payload = buildConnectedServicesBindingsPayload({
            supportedConnectedServiceIds: ['openai-codex'],
            connectedServiceProfileOptionsByServiceId: profileOptionsByServiceId,
            accountGroupsFeatureEnabled: false,
            connectedServiceAccountGroupOptionsByServiceId: {
                'openai-codex': [{
                    groupId: 'codex-main',
                    label: 'Codex main',
                    activeProfileId: 'work',
                    enabledMemberCount: 2,
                    autoSwitch: true,
                    status: 'ready',
                }],
            },
            connectedServicesBindingsByServiceId: {
                'openai-codex': {
                    source: 'connected',
                    selection: 'group',
                    groupId: 'codex-main',
                    profileId: 'work',
                },
            },
            defaultProfileByServiceId: {},
        });

        expect(payload).toEqual({
            v: 1,
            bindingsByServiceId: {
                'openai-codex': { source: 'connected', selection: 'group', groupId: 'codex-main' },
            },
        });
    });

    it('preserves explicit group intent when the target runtime cannot currently switch account groups', () => {
        const payload = buildConnectedServicesBindingsPayload({
            supportedConnectedServiceIds: ['openai-codex'],
            connectedServiceProfileOptionsByServiceId: profileOptionsByServiceId,
            accountGroupsFeatureEnabled: true,
            accountGroupSwitchingEnabled: false,
            connectedServiceAccountGroupOptionsByServiceId: {
                'openai-codex': [{
                    groupId: 'codex-main',
                    label: 'Codex main',
                    activeProfileId: 'work',
                    enabledMemberCount: 2,
                    autoSwitch: true,
                    status: 'ready',
                }],
            },
            connectedServicesBindingsByServiceId: {
                'openai-codex': {
                    source: 'connected',
                    selection: 'group',
                    groupId: 'codex-main',
                    profileId: 'work',
                },
            },
            defaultProfileByServiceId: {},
        });

        expect(payload).toEqual({
            v: 1,
            bindingsByServiceId: {
                'openai-codex': { source: 'connected', selection: 'group', groupId: 'codex-main' },
            },
        });
    });
});

describe('buildConnectedServiceProfileOptionsByServiceId', () => {
    it('preserves unsupported-kind projection and UI subtitle keys for a fixed agent fixture', () => {
        const options = buildConnectedServiceProfileOptionsByServiceId({
            accountProfileConnectedServicesV2: [{
                serviceId: 'claude-subscription',
                profiles: [
                    {
                        profileId: 'oauth-not-supported',
                        status: 'connected',
                        kind: 'oauth',
                        providerEmail: 'oauth@example.com',
                    },
                ],
            }],
            agentCore: {
                id: 'test-agent',
                connectedServices: {
                    supportedServiceIds: ['claude-subscription'],
                    supportedKindsByServiceId: {
                        'claude-subscription': ['token'],
                    },
                },
            },
            supportedConnectedServiceIds: ['claude-subscription'],
            labelsByKey: {},
        });

        expect(options['claude-subscription']).toEqual([
            expect.objectContaining({
                profileId: 'oauth-not-supported',
                status: 'unsupported_kind',
                kind: 'oauth',
                unsupportedSubtitleKey: 'connectedServices.detail.connectSetupTokenSubtitle',
            }),
        ]);
    });

});

describe('buildConnectedServiceAccountGroupOptionsByServiceId', () => {
    it('does not expose account-group options when account groups are disabled', () => {
        const options = buildConnectedServiceAccountGroupOptionsByServiceId({
            accountGroupsFeatureEnabled: false,
            accountProfileConnectedServicesV2: [{
                serviceId: 'openai-codex',
                groups: [{
                    groupId: 'codex-main',
                    displayName: 'Codex main',
                    activeProfileId: 'work',
                    members: [{ profileId: 'work', enabled: true }],
                }],
            }],
            supportedConnectedServiceIds: ['openai-codex'],
        });

        expect(options).toEqual({});
    });

    it('counts profile ids projected by the account profile API as enabled group members', () => {
        const options = buildConnectedServiceAccountGroupOptionsByServiceId({
            accountGroupsFeatureEnabled: true,
            accountProfileConnectedServicesV2: [{
                serviceId: 'openai-codex',
                groups: [{
                    groupId: 'codex-main',
                    displayName: 'Codex main',
                    activeProfileId: 'work',
                    memberProfileIds: ['work', 'backup'],
                }],
            }],
            supportedConnectedServiceIds: ['openai-codex'],
        });

        expect(options['openai-codex']).toEqual([expect.objectContaining({
            groupId: 'codex-main',
            enabledMemberCount: 2,
            status: 'ready',
        })]);
    });

    it('prefers state.status when projecting exhausted account groups', () => {
        const options = buildConnectedServiceAccountGroupOptionsByServiceId({
            accountGroupsFeatureEnabled: true,
            accountProfileConnectedServicesV2: [{
                serviceId: 'openai-codex',
                groups: [{
                    groupId: 'codex-main',
                    displayName: 'Codex main',
                    activeProfileId: 'work',
                    memberProfileIds: ['work', 'backup'],
                    state: {
                        status: 'exhausted',
                    },
                }],
            }],
            supportedConnectedServiceIds: ['openai-codex'],
        });

        expect(options['openai-codex']).toEqual([expect.objectContaining({
            groupId: 'codex-main',
            enabledMemberCount: 2,
            status: 'exhausted',
        })]);
    });
});

describe('resolveNewSessionAccountChoice', () => {
    type AgentId = 'claude' | 'codex' | 'agy';
    const accounts = (services: ReadonlyArray<Record<string, unknown>>) => AccountProfileSchema.shape.connectedServicesV2.parse(services);
    const subscription = (status = 'connected') => ({ serviceId: 'claude-subscription', profiles: [{ profileId: 'pro', status, kind: 'oauth' }] });
    const officialKeys = (...profileIds: string[]) => ({
        serviceId: 'anthropic', profiles: profileIds.map((profileId) => ({ profileId, status: 'connected', kind: 'token' })),
    });
    const thirdParty = {
        serviceId: 'anthropic-compatible',
        profiles: [{ profileId: 'other', status: 'connected', kind: 'token', providerAccountId: 'https://api.example.com/anthropic' }],
    };
    const profileBinding = (profileId: string) => ({ source: 'connected', selection: 'profile', profileId });
    const defaultFor = (agentId: AgentId, bindingsByServiceId: Record<string, unknown>) => ({
        v: 1, bindingsByAgentId: { [agentId]: { v: 1, bindingsByServiceId } },
    });
    const pick = (serviceId: string, profileId: string) => ({ v: 1, mode: 'profile', serviceId, profileId, assignedAtMs: 5 });
    const automatic = { v: 1, mode: 'auto', assignedAtMs: 5 };

    function choose(params: Readonly<{
        accounts: ReadonlyArray<Record<string, unknown>>;
        agentId?: AgentId;
        draft?: unknown;
        stored?: unknown;
        storedAdditional?: unknown;
        defaultProfiles?: Record<string, string>;
        current?: boolean;
        profileChosen?: boolean;
        resumes?: boolean;
    }>) {
        const agentId = params.agentId ?? 'claude';
        return resolveNewSessionAccountChoice({
            agentId,
            agentCore: AGENTS_CORE[agentId],
            agentOptionState: { [NEW_SESSION_TERMINAL_ASSIGNMENT_OPTION_KEY]: params.draft },
            accountProfileConnectedServicesV2: accounts(params.accounts),
            accountDataIsCurrent: params.current ?? true,
            settings: {
                connectedServicesProfileLabelByKey: {},
                connectedServicesDefaultProfileByServiceId: params.defaultProfiles ?? {},
                connectedServicesDefaultAuthByAgentIdV1: params.stored,
                connectedServicesAdditionalDefaultAuthByAgentIdV2: params.storedAdditional,
            },
            connectedServicesFeatureEnabled: true,
            accountGroupsFeatureEnabled: true,
            profileChosen: params.profileChosen ?? false,
            resumesConversation: params.resumes ?? false,
        });
    }

    it('starts with the account the person picked, also when the list no longer holds it', () => {
        const picked = pick('anthropic', 'gone');
        expect(choose({ accounts: [subscription(), officialKeys('key')], draft: picked, stored: defaultFor('claude', { anthropic: profileBinding('key') }) })).toEqual({
            assignment: picked,
            bindings: { v: 1, bindingsByServiceId: { anthropic: profileBinding('gone') } },
            account: { serviceId: 'anthropic', profileId: 'gone', option: null, unavailable: true, billing: 'byUse' },
            automatic: false,
        });
        // While only this device's memory speaks, an account it does not know may well be there.
        expect(choose({ accounts: [], draft: picked, current: false }).account).toMatchObject({ profileId: 'gone', unavailable: false });
    });

    it('starts with the default account of the agent, also when it is unusable', () => {
        const expired = subscription('needs_reauth');
        const choice = choose({ accounts: [expired, officialKeys('key')], stored: defaultFor('claude', { 'claude-subscription': profileBinding('pro') }) });
        expect(choice).toMatchObject({
            assignment: null, automatic: false, account: { serviceId: 'claude-subscription', profileId: 'pro', unavailable: true, billing: null },
        });
        expect(choice.bindings?.bindingsByServiceId['claude-subscription']).toEqual(profileBinding('pro'));

        const other = choose({ accounts: [thirdParty], storedAdditional: { v: 2, bindingsByAgentId: defaultFor('claude', { 'anthropic-compatible': profileBinding('other') }).bindingsByAgentId } });
        expect(other).toMatchObject({
            assignment: null, automatic: false, account: { serviceId: 'anthropic-compatible', profileId: 'other', unavailable: false, billing: 'thirdParty' },
        });
        expect(other.bindings?.bindingsByServiceId['anthropic-compatible']).toEqual(profileBinding('other'));
    });

    it('starts with the default pool, whichever of its accounts was in use when that was stored', () => {
        const pool = {
            serviceId: 'openai-codex',
            profiles: [{ profileId: 'work', status: 'connected', kind: 'oauth' }],
            groups: [{ groupId: 'pool', displayName: 'Pool', activeProfileId: 'work', memberProfileIds: ['work'] }],
        };
        const choice = choose({
            agentId: 'codex',
            accounts: [pool],
            stored: defaultFor('codex', { 'openai-codex': { source: 'connected', selection: 'group', groupId: 'pool', profileId: 'work' } }),
        });
        expect(choice).toMatchObject({ assignment: null, account: null, automatic: true });
        expect(choice.bindings?.bindingsByServiceId['openai-codex']).toEqual({ source: 'connected', selection: 'group', groupId: 'pool' });
    });

    it('leaves the choice to the machine while there is a subscription account, in whatever state', () => {
        const byMachine = { assignment: null, bindings: null, account: null, automatic: true };
        expect(choose({ accounts: [subscription(), officialKeys('key')] })).toEqual(byMachine);
        expect(choose({ accounts: [subscription('needs_reauth'), officialKeys('key')] })).toEqual(byMachine);
        expect(choose({ accounts: [subscription(), officialKeys('key')], draft: automatic })).toEqual({ ...byMachine, assignment: automatic });
        expect(choose({ accounts: [subscription()], stored: { v: 1, bindingsByAgentId: 'broken' } })).toEqual(byMachine);
    });

    it('uses a key account where there is no subscription account at all, official ones first', () => {
        const choice = choose({ accounts: [thirdParty, officialKeys('b', 'a')] });
        // The machine reads the bindings only when no assignment says “automatic”.
        expect(choice).toMatchObject({ assignment: null, automatic: true, account: { serviceId: 'anthropic', profileId: 'a', billing: 'byUse' } });
        expect(choice.bindings).toEqual({ v: 1, bindingsByServiceId: { 'claude-subscription': { source: 'native' }, anthropic: profileBinding('a') } });

        expect(choose({ accounts: [officialKeys('a', 'b')], defaultProfiles: { anthropic: 'b' } }).account?.profileId).toBe('b');
        expect(choose({ accounts: [thirdParty] }).account?.serviceId).toBe('anthropic-compatible');
        expect(choose({ accounts: [{ serviceId: 'openai', profiles: [{ profileId: 'key', status: 'connected', kind: 'token' }] }], agentId: 'codex' }).account)
            .toMatchObject({ serviceId: 'openai', profileId: 'key' });
        // “Automatic” picked by hand means the same, but never the default account.
        expect(choose({ accounts: [officialKeys('a', 'b')], draft: automatic, stored: defaultFor('claude', { anthropic: profileBinding('b') }) }))
            .toMatchObject({ assignment: null, automatic: true, account: { profileId: 'a' } });
    });

    it('bills nobody by itself when it cannot be sure, or when the person set up something else', () => {
        const keys = { accounts: [officialKeys('key')] };
        for (const unsure of [{ current: false }, { profileChosen: true }]) {
            expect(choose({ ...keys, ...unsure })).toEqual({ assignment: null, bindings: null, account: null, automatic: true });
        }
        expect(choose({ accounts: [{ serviceId: 'anthropic', profiles: [{ profileId: 'key', status: 'needs_reauth', kind: 'token' }] }] }).account).toBeNull();
    });

    it('does not carry an earlier conversation to another provider by itself', () => {
        expect(choose({ accounts: [thirdParty], resumes: true }).account).toBeNull();
        expect(choose({ accounts: [thirdParty, officialKeys('key')], resumes: true }).account?.serviceId).toBe('anthropic');
        expect(choose({ accounts: [thirdParty], resumes: true, draft: pick('anthropic-compatible', 'other') }).account?.serviceId).toBe('anthropic-compatible');
    });

    it('names no account for an agent that keeps its own', () => {
        expect(choose({ agentId: 'agy', accounts: [officialKeys('key')] })).toEqual({ assignment: null, bindings: null, account: null, automatic: true });
    });
});
