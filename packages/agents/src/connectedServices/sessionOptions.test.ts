import { describe, expect, it } from 'vitest';

import { AGENTS_CORE } from '../manifest.js';
import type { AgentCore } from '../types.js';
import {
    buildConnectedServiceAccountGroupOptionsByServiceId,
    buildConnectedServiceProfileOptionsByServiceId,
    buildConnectedServicesBindingsPayload,
    resolveConnectedServiceAccountGroupViableProfileId,
    resolveAgentSupportedConnectedServiceIds,
} from './sessionOptions.js';

const agentCore = {
    id: 'codex',
    connectedServices: {
        supportedServiceIds: ['openai-codex', 'github'],
        supportedKindsByServiceId: {
            'openai-codex': ['oauth'],
        },
    },
} as AgentCore;

describe('connected-service session options', () => {
    it('names the address of a third-party account, and keeps the identity of any other account to itself', () => {
        const options = buildConnectedServiceProfileOptionsByServiceId({
            accountProfileConnectedServicesV2: [
                { serviceId: 'anthropic', profiles: [{ profileId: 'key', status: 'connected', kind: 'token', providerAccountId: 'org-1' }] },
                {
                    serviceId: 'anthropic-compatible',
                    profiles: [{ profileId: 'other', status: 'connected', kind: 'token', providerAccountId: 'https://api.example.com/anthropic' }],
                },
            ],
            agentCore: AGENTS_CORE.claude,
            supportedConnectedServiceIds: AGENTS_CORE.claude.connectedServices.supportedServiceIds,
            labelsByKey: {},
        });
        expect(options['anthropic-compatible']).toEqual([expect.objectContaining({ profileId: 'other', address: 'https://api.example.com/anthropic' })]);
        expect(JSON.stringify(options.anthropic)).not.toContain('org-1');
    });

    it('projects supported profiles without exposing profile secrets', () => {
        const options = buildConnectedServiceProfileOptionsByServiceId({
            accountProfileConnectedServicesV2: [
                {
                    serviceId: 'openai-codex',
                    profiles: [
                        {
                            profileId: 'profile_oauth',
                            status: 'connected',
                            kind: 'oauth',
                            providerEmail: 'dev@example.com',
                        },
                        {
                            profileId: 'profile_token',
                            status: 'connected',
                            kind: 'token',
                            providerEmail: 'token@example.com',
                        },
                        {
                            profileId: ' ',
                            status: 'connected',
                            kind: 'oauth',
                            providerEmail: 'ignored@example.com',
                        },
                    ],
                },
                {
                    serviceId: 'claude-subscription',
                    profiles: [{ profileId: 'unsupported_service', status: 'connected', kind: 'oauth' }],
                },
            ],
            agentCore,
            supportedConnectedServiceIds: resolveAgentSupportedConnectedServiceIds({
                connectedServicesFeatureEnabled: true,
                agentCore,
            }),
            labelsByKey: {
                'openai-codex/profile_oauth': 'Work OpenAI',
            },
        });

        expect(options).toEqual({
            'openai-codex': [
                {
                    profileId: 'profile_oauth',
                    status: 'connected',
                    kind: 'oauth',
                    providerEmail: 'dev@example.com',
                    label: 'Work OpenAI',
                },
                {
                    profileId: 'profile_token',
                    status: 'unsupported_kind',
                    kind: 'token',
                    providerEmail: 'token@example.com',
                    label: null,
                },
            ],
        });
        expect(JSON.stringify(options)).not.toContain('unsupported_service');
        expect(JSON.stringify(options)).not.toContain('SECRET');
    });

    it('preserves retryable credential-health statuses as selectable profile options', () => {
        const options = buildConnectedServiceProfileOptionsByServiceId({
            accountProfileConnectedServicesV2: [
                {
                    serviceId: 'openai-codex',
                    profiles: [
                        {
                            profileId: 'retryable',
                            status: 'refresh_failed_retryable',
                            kind: 'oauth',
                            providerEmail: 'retryable@example.com',
                        },
                    ],
                },
            ],
            agentCore,
            supportedConnectedServiceIds: ['openai-codex'],
            labelsByKey: {},
        });

        expect(options['openai-codex']).toEqual([
            expect.objectContaining({
                profileId: 'retryable',
                status: 'refresh_failed_retryable',
            }),
        ]);
    });

    it('projects account groups and resolves a viable connected member', () => {
        const groups = buildConnectedServiceAccountGroupOptionsByServiceId({
            accountGroupsFeatureEnabled: true,
            accountProfileConnectedServicesV2: [
                {
                    serviceId: 'openai-codex',
                    groups: [
                        {
                            groupId: 'group_1',
                            displayName: 'Work group',
                            activeProfileId: 'profile_a',
                            memberProfileIds: ['profile_a', 'profile_b'],
                            generation: 7,
                            policy: { autoSwitch: true },
                            state: { status: 'ready' },
                        },
                        {
                            groupId: 'empty',
                            activeProfileId: 'profile_empty',
                            memberProfileIds: [],
                            enabledMemberCount: 0,
                        },
                    ],
                },
            ],
            supportedConnectedServiceIds: ['openai-codex'],
        });

        expect(groups).toEqual({
            'openai-codex': [
                {
                    groupId: 'group_1',
                    label: 'Work group',
                    activeProfileId: 'profile_a',
                    memberProfileIds: ['profile_a', 'profile_b'],
                    generation: 7,
                    enabledMemberCount: 2,
                    autoSwitch: true,
                    status: 'ready',
                },
                {
                    groupId: 'empty',
                    label: 'empty',
                    activeProfileId: 'profile_empty',
                    enabledMemberCount: 0,
                    autoSwitch: false,
                    status: 'needs_members',
                },
            ],
        });
        expect(resolveConnectedServiceAccountGroupViableProfileId({
            group: groups['openai-codex']![0]!,
            connectedProfileIds: ['profile_b'],
        })).toBe('profile_b');
    });

    it('builds bindings payloads from profile and group choices using the same rules as session creation UI', () => {
        const payload = buildConnectedServicesBindingsPayload({
            supportedConnectedServiceIds: ['openai-codex', 'github'],
            connectedServiceProfileOptionsByServiceId: {
                'openai-codex': [
                    { profileId: 'profile_a', status: 'connected', kind: 'oauth' },
                    { profileId: 'profile_b', status: 'connected', kind: 'oauth' },
                ],
                github: [{ profileId: 'gh_profile', status: 'needs_reauth', kind: 'oauth' }],
            },
            accountGroupsFeatureEnabled: true,
            accountGroupSwitchingEnabled: true,
            connectedServiceAccountGroupOptionsByServiceId: {
                'openai-codex': [
                    {
                        groupId: 'group_1',
                        label: 'Work group',
                        activeProfileId: 'profile_b',
                        memberProfileIds: ['profile_a', 'profile_b'],
                        enabledMemberCount: 2,
                        autoSwitch: true,
                        status: 'ready',
                    },
                ],
            },
            connectedServicesBindingsByServiceId: {
                'openai-codex': { source: 'connected', selection: 'group', groupId: 'group_1' },
                github: { source: 'connected', selection: 'profile', profileId: 'gh_profile' },
            },
            defaultProfileByServiceId: {},
        });

        expect(payload).toEqual({
            v: 1,
            bindingsByServiceId: {
                'openai-codex': { source: 'connected', selection: 'group', groupId: 'group_1' },
                github: { source: 'connected', selection: 'profile', profileId: 'gh_profile' },
            },
        });
    });

    describe('for an agent with a service that released versions do not know', () => {
        const params = {
            supportedConnectedServiceIds: AGENTS_CORE.claude.connectedServices.supportedServiceIds,
            connectedServiceProfileOptionsByServiceId: {
                anthropic: [{ profileId: 'official', status: 'connected', kind: 'token' }],
                'anthropic-compatible': [{ profileId: 'other', status: 'connected', kind: 'token' }],
            },
            defaultProfileByServiceId: {},
        } as const;

        it('does not name that service in the choice of another account', () => {
            expect(buildConnectedServicesBindingsPayload({
                ...params,
                connectedServicesBindingsByServiceId: { anthropic: { source: 'connected', selection: 'profile', profileId: 'official' } },
            })).toEqual({
                v: 1,
                bindingsByServiceId: {
                    'claude-subscription': { source: 'native' },
                    anthropic: { source: 'connected', selection: 'profile', profileId: 'official' },
                },
            });
        });

        it('names it when one of its accounts is chosen', () => {
            expect(buildConnectedServicesBindingsPayload({
                ...params,
                connectedServicesBindingsByServiceId: { 'anthropic-compatible': { source: 'connected', selection: 'profile', profileId: 'other' } },
            })).toEqual({
                v: 1,
                bindingsByServiceId: {
                    'claude-subscription': { source: 'native' },
                    anthropic: { source: 'native' },
                    'anthropic-compatible': { source: 'connected', selection: 'profile', profileId: 'other' },
                },
            });
        });
    });

    it('preserves explicit connected intent when the selected target is currently unavailable', () => {
        expect(buildConnectedServicesBindingsPayload({
            supportedConnectedServiceIds: ['openai-codex', 'github'],
            connectedServiceProfileOptionsByServiceId: {
                'openai-codex': [],
                github: [],
            },
            accountGroupsFeatureEnabled: true,
            accountGroupSwitchingEnabled: true,
            connectedServiceAccountGroupOptionsByServiceId: {
                'openai-codex': [],
            },
            connectedServicesBindingsByServiceId: {
                'openai-codex': { source: 'connected', selection: 'group', groupId: 'missing-group' },
                github: { source: 'connected', selection: 'profile', profileId: 'needs-reauth' },
            },
            defaultProfileByServiceId: {},
        })).toEqual({
            v: 1,
            bindingsByServiceId: {
                'openai-codex': { source: 'connected', selection: 'group', groupId: 'missing-group' },
                github: { source: 'connected', selection: 'profile', profileId: 'needs-reauth' },
            },
        });
    });
});
