import { describe, expect, it } from 'vitest';

import { t } from '@/text';

import { readActiveTerminalConnectedSelection, resolveTerminalConnectedProfileLabel } from './terminalAccountSwitch';

const connected = (profileId: string) => ({ source: 'connected', selection: 'profile', profileId });
const running = (bindingsByServiceId: Record<string, unknown>) => ({ connectedServices: { v: 1, bindingsByServiceId } });

describe('readActiveTerminalConnectedSelection', () => {
    it('finds the account in use beside the services that are not', () => {
        expect(readActiveTerminalConnectedSelection(running({
            'claude-subscription': { source: 'native' }, anthropic: connected('key'),
        }), 'claude')).toEqual({ kind: 'profile', serviceId: 'anthropic', profileId: 'key' });
        expect(readActiveTerminalConnectedSelection(running({
            'claude-subscription': { source: 'native' }, anthropic: { source: 'native' }, 'anthropic-compatible': connected('other'),
        }), 'claude')).toEqual({ kind: 'profile', serviceId: 'anthropic-compatible', profileId: 'other' });
        expect(readActiveTerminalConnectedSelection(running({ openai: connected('key') }), 'codex'))
            .toEqual({ kind: 'profile', serviceId: 'openai', profileId: 'key' });
    });

    it('says that an older session runs on the login of its machine, and nothing where nothing is known', () => {
        expect(readActiveTerminalConnectedSelection(running({ 'claude-subscription': { source: 'native' } }), 'claude')).toEqual({ kind: 'native' });
        expect(readActiveTerminalConnectedSelection(running({}), 'claude')).toBeNull();
        expect(readActiveTerminalConnectedSelection({}, 'claude')).toBeNull();
    });
});

describe('resolveTerminalConnectedProfileLabel', () => {
    it('finds the name of a third-party account, also when its service is not known', () => {
        const account = {
            connectedServicesV2: [],
            labelsByKey: { 'anthropic-compatible/other': 'My provider' },
            profileId: 'other',
        };
        expect(resolveTerminalConnectedProfileLabel({
            ...account,
            connectedServicesV2: [{
                serviceId: 'anthropic-compatible',
                profiles: [{
                    profileId: 'other', status: 'connected', kind: 'token', providerEmail: null, providerAccountId: 'https://api.example.com',
                    expiresAt: null, lastUsedAt: null, health: null,
                }],
                groups: [],
            }],
        })).toBe('My provider');
        expect(resolveTerminalConnectedProfileLabel(account)).toBe('other');
    });

    it('names an account that is gone by what is left of it, and never shows an id the app made', () => {
        const gone = { connectedServicesV2: [], labelsByKey: { 'anthropic/work': 'My key' } };
        expect(resolveTerminalConnectedProfileLabel({ ...gone, serviceId: 'anthropic', profileId: 'work' })).toBe('My key');
        expect(resolveTerminalConnectedProfileLabel({ ...gone, serviceId: 'anthropic', profileId: 'other' })).toBe('other');
        expect(resolveTerminalConnectedProfileLabel({ ...gone, serviceId: 'anthropic-compatible', profileId: 'mk3v9x2a' }))
            .toBe(t('connectedServices.serviceNames.thirdParty'));
    });
});
