import type { ConnectedServiceId } from '@piggercode/protocol';
import { describe, expect, it } from 'vitest';

import type { AgyMachineUsage } from '@/hooks/server/connectedServices/useAgyAccountUsage';

import {
    buildAgyAccountEntries,
    buildConnectedAccountEntries,
    countAccountsByTab,
    filterAccountEntries,
    groupAccountEntriesIntoSections,
    orderAccountEntries,
    parseAgyAccountPriorityInput,
    resolveAccountGridItemWidth,
    resolveVisibleAccountTabs,
} from './accountsOverviewModel';

const MACHINE: AgyMachineUsage = {
    machineId: 'vm',
    machineName: 'build box',
    platform: 'linux',
    status: 'ok',
    canAddLogins: true,
    accounts: [
        { accountId: 'default', email: 'main@example.com', planTier: null, observedAtMs: 1, meters: [] },
        { accountId: 'b', email: null, planTier: null, observedAtMs: null, meters: [] },
    ],
};

function entries(services: ReadonlyArray<{
    serviceId: ConnectedServiceId;
    profiles: ReadonlyArray<{ profileId: string; status?: unknown; providerEmail?: unknown }>;
}>, agyMachines: readonly AgyMachineUsage[] = [], usageEnabled = true) {
    return orderAccountEntries(
        buildConnectedAccountEntries({
            services,
            labelsByKey: {},
            usageEnabled,
            serviceLabel: (serviceId) => `service ${serviceId}`,
        }),
        buildAgyAccountEntries({
            agyMachines,
            agyAccountTitle: (account) => account.email ?? `login ${account.accountId}`,
            agyServiceLabel: 'Gemini',
        }),
    );
}

describe('account entries', () => {
    it('lists every account under its agent, with what needs attention first', () => {
        const list = entries([
            { serviceId: 'github', profiles: [{ profileId: 'token', status: 'connected' }] },
            { serviceId: 'claude-subscription', profiles: [{ profileId: 'c', status: 'connected', providerEmail: 'c@example.com' }] },
            { serviceId: 'openai-codex', profiles: [
                { profileId: 'ok', status: 'connected', providerEmail: 'ok@example.com' },
                { profileId: 'expired', status: 'needs_reauth', providerEmail: 'expired@example.com' },
            ] },
            { serviceId: 'openai', profiles: [{ profileId: 'key', status: 'connected' }] },
        ], [MACHINE]);

        expect(list[0]).toMatchObject({ profileId: 'expired', tab: 'codex' });
        expect(list.map((entry) => entry.tab).slice(1)).toEqual(['codex', 'codex', 'claude', 'agy', 'agy', 'other']);
    });

    it('reads usage only for subscription logins, and for none while usage is off', () => {
        const services = [
            { serviceId: 'openai-codex' as const, profiles: [{ profileId: 'sub', status: 'connected' }] },
            { serviceId: 'openai' as const, profiles: [{ profileId: 'key', status: 'connected' }] },
        ];
        const showsUsage = (list: ReturnType<typeof entries>) => Object.fromEntries(
            list.flatMap((entry) => (entry.kind === 'connected' ? [[entry.profileId, entry.showsUsage]] : [])),
        );

        expect(showsUsage(entries(services))).toEqual({ sub: true, key: false });
        expect(showsUsage(entries(services, [], false))).toEqual({ sub: false, key: false });
    });

    it('tells third-party accounts apart by the address they use', () => {
        const [named, unnamed] = buildConnectedAccountEntries({
            services: [{ serviceId: 'anthropic-compatible', profiles: ['a', 'b'].map((profileId) => (
                { profileId, status: 'connected', providerAccountId: 'https://api.example.com/anthropic' }
            )) }],
            labelsByKey: { 'anthropic-compatible/a': 'Work' },
            usageEnabled: true,
            serviceLabel: () => 'Third-party API',
        });
        expect(named).toMatchObject({ tab: 'claude', title: 'Work', identityLabel: 'api.example.com', showsUsage: false });
        expect(named?.searchText).toContain('api.example.com');
        expect(unnamed).toMatchObject({ title: 'api.example.com', identityLabel: null });
    });

    it('leaves out a profile with no id', () => {
        expect(entries([{ serviceId: 'openai-codex', profiles: [{ profileId: '  ' }] }])).toEqual([]);
    });
});

describe('tabs and search', () => {
    const list = entries([
        { serviceId: 'openai-codex', profiles: [{ profileId: 'a', status: 'connected', providerEmail: 'work@example.com' }] },
    ], [MACHINE]);

    it('counts each tab and offers Gemini only once it holds an account', () => {
        const counts = countAccountsByTab(list);
        expect(counts).toEqual({ all: 3, codex: 1, claude: 0, agy: 2, other: 0 });
        expect(resolveVisibleAccountTabs(counts)).toEqual(['all', 'codex', 'claude', 'agy']);
        expect(resolveVisibleAccountTabs(countAccountsByTab([]))).toEqual(['all', 'codex', 'claude']);
    });

    it('filters by tab, and by account, email or machine in any case', () => {
        const titles = (tab: Parameters<typeof filterAccountEntries>[1], query: string) => (
            filterAccountEntries(list, tab, query).map((entry) => entry.title)
        );
        expect(titles('codex', '')).toEqual(['work@example.com']);
        expect(titles('all', '  WORK@ ')).toEqual(['work@example.com']);
        // agy's order: the real home's login first.
        expect(titles('all', 'build box')).toEqual(['main@example.com', 'login b']);
        expect(titles('codex', 'main@')).toEqual([]);
    });
});

describe('sections', () => {
    const list = entries([
        { serviceId: 'openai-codex', profiles: [
            { profileId: 'a', status: 'connected', providerEmail: 'work@example.com' },
            { profileId: 'x', status: 'needs_reauth', providerEmail: 'expired@example.com' },
        ] },
    ], [MACHINE]);
    const shape = (sections: ReturnType<typeof groupAccountEntriesIntoSections>) => (
        sections.map((section) => [section.tab, section.entries.map((entry) => entry.title)])
    );

    it('lists each agent under its own heading when everything is shown, keeping the order within it', () => {
        expect(shape(groupAccountEntriesIntoSections(list, 'all'))).toEqual([
            ['codex', ['expired@example.com', 'work@example.com']],
            ['agy', ['main@example.com', 'login b']],
        ]);
    });

    it('shows one plain list for a single agent, an agent tab, or a search with one kind of result', () => {
        expect(shape(groupAccountEntriesIntoSections(filterAccountEntries(list, 'agy', ''), 'agy')))
            .toEqual([[null, ['main@example.com', 'login b']]]);
        expect(shape(groupAccountEntriesIntoSections(filterAccountEntries(list, 'all', 'work'), 'all')))
            .toEqual([[null, ['work@example.com']]]);
        expect(groupAccountEntriesIntoSections([], 'all')).toEqual([]);
    });
});

describe('resolveAccountGridItemWidth', () => {
    it('fits up to three equal columns of at least 280 px, and one on a phone', () => {
        expect(resolveAccountGridItemWidth(358)).toBe(358);
        expect(resolveAccountGridItemWidth(600)).toBe(294);
        expect(resolveAccountGridItemWidth(1000)).toBe(325);
        expect(resolveAccountGridItemWidth(1600)).toBe(525);
    });
});

describe('Gemini priority ordering and input parsing', () => {
    it('orders higher-priority Gemini logins first and keeps listed order within equal priority', () => {
        const prioritized: AgyMachineUsage = {
            ...MACHINE,
            accounts: [
                { accountId: 'a', email: 'backup@example.com', planTier: null, observedAtMs: 1, meters: [], priority: -1 },
                { accountId: 'b', email: 'normal-1@example.com', planTier: null, observedAtMs: 1, meters: [] },
                { accountId: 'c', email: 'top@example.com', planTier: null, observedAtMs: 1, meters: [], priority: 10 },
                { accountId: 'd', email: 'normal-2@example.com', planTier: null, observedAtMs: 1, meters: [], priority: 0 },
            ],
        };
        expect(entries([], [prioritized]).map((entry) => entry.title)).toEqual([
            'top@example.com',
            'normal-1@example.com',
            'normal-2@example.com',
            'backup@example.com',
        ]);

        const codexOrdered = orderAccountEntries(
            buildConnectedAccountEntries({
                services: [{
                    serviceId: 'openai-codex',
                    profiles: [
                        { profileId: 'low', status: 'connected', providerEmail: 'alpha@example.com' },
                        { profileId: 'high', status: 'connected', providerEmail: 'zeta@example.com' },
                    ],
                }],
                labelsByKey: {},
                prioritiesByKey: {
                    'openai-codex/high': 5,
                    'openai-codex/low': -1,
                },
                usageEnabled: true,
                serviceLabel: () => 'Codex',
            }),
            [],
        );
        expect(codexOrdered.map((entry) => entry.title)).toEqual(['zeta@example.com', 'alpha@example.com']);
    });

    it('parses integer priorities, treats empty input as 0, and rejects invalid values', () => {
        expect(parseAgyAccountPriorityInput('10')).toBe(10);
        expect(parseAgyAccountPriorityInput(' -2 ')).toBe(-2);
        expect(parseAgyAccountPriorityInput('10000')).toBe(10000);
        expect(parseAgyAccountPriorityInput('')).toBe(0);
        expect(parseAgyAccountPriorityInput('-0')).toBe(0);
        expect(parseAgyAccountPriorityInput('1.5')).toBeNull();
        expect(parseAgyAccountPriorityInput('abc')).toBeNull();
        expect(parseAgyAccountPriorityInput('99999999999999999999')).toBeNull();
    });

    it('uses custom remarks as Gemini card titles while preserving underlying email in identityLabel and searchText', () => {
        const remarked = buildAgyAccountEntries({
            agyMachines: [{
                ...MACHINE,
                accounts: [
                    { accountId: 'a', accountEntry: 'uid-a', email: 'alice@example.com', planTier: 'Pro', observedAtMs: 1, meters: [] },
                    { accountId: 'b', accountEntry: 'uid-b', email: 'bob@example.com', planTier: null, observedAtMs: 1, meters: [] },
                ],
            }],
            labelsByKey: {
                'agy/vm%3Auid-a': '主力号',
            },
            agyAccountTitle: (account, label) => label ?? account.email ?? `login ${account.accountId}`,
            agyServiceLabel: 'Gemini',
        });

        expect(remarked[0]).toMatchObject({
            title: '主力号',
            customLabel: '主力号',
            identityLabel: 'alice@example.com',
        });
        expect(remarked[1]).toMatchObject({
            title: 'bob@example.com',
            customLabel: null,
            identityLabel: null,
        });
        expect(filterAccountEntries(remarked, 'agy', 'alice@example.com').map((e) => e.title)).toEqual(['主力号']);
        expect(filterAccountEntries(remarked, 'agy', '主力号').map((e) => e.title)).toEqual(['主力号']);
    });
});
