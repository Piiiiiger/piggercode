import { describe, expect, it } from 'vitest';

import { AccountProfileSchema } from '@piggercode/protocol';

import { t } from '@/text';

import { listSessionAccounts } from './listSessionAccounts';

const token = (profileId: string, more: Record<string, unknown> = {}) => ({ profileId, status: 'connected', kind: 'token', ...more });

describe('listSessionAccounts', () => {
    const accounts = AccountProfileSchema.shape.connectedServicesV2.parse([
        { serviceId: 'anthropic-compatible', profiles: [token('other', { providerAccountId: 'https://api.example.com:8443/anthropic' })] },
        { serviceId: 'anthropic', profiles: [token('low'), token('high'), token('expired', { status: 'needs_reauth' })] },
        {
            serviceId: 'claude-subscription',
            profiles: [
                { profileId: 'a', status: 'connected', kind: 'oauth', providerEmail: 'a@example.com' },
                { profileId: 'b', status: 'connected', kind: 'oauth', providerEmail: 'b@example.com' },
            ],
        },
        { serviceId: 'openai', profiles: [token('codex-key')] },
    ]);
    const list = (agentId: 'claude' | 'codex' | 'agy') => listSessionAccounts({
        agentId,
        connectedServicesV2: accounts,
        labelsByKey: { 'claude-subscription/a': 'Same name', 'claude-subscription/b': 'Same name' },
        prioritiesByKey: { 'anthropic/high': 2 },
    }).map(({ serviceId, option, title, subtitle }) => [serviceId, option.profileId, title, subtitle]);

    it('lists what a session of the agent can run on: its services in their order, then by priority', () => {
        expect(list('claude')).toEqual([
            ['claude-subscription', 'a', 'Same name', 'a@example.com'],
            ['claude-subscription', 'b', 'Same name', 'b@example.com'],
            ['anthropic', 'high', 'high', t('connectedServices.overview.priorityBadge', { priority: '2' })],
            ['anthropic', 'low', 'low', undefined],
            ['anthropic-compatible', 'other', 'api.example.com:8443', undefined],
        ]);
        expect(list('codex')).toEqual([['openai', 'codex-key', 'codex-key', undefined]]);
        expect(list('agy')).toEqual([]);
    });
});
