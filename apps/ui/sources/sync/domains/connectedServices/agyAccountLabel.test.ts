import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string, params?: { name?: string }) => (params?.name ? `${key}:${params.name}` : key),
    });
});

import {
    agyAccountLabel,
    resolveAgyAccountRemark,
    setAgyAccountRemarkInRecord,
} from './agyAccountLabel';

describe('agyAccountLabel', () => {
    it('prefers a custom remark when set, otherwise falls back to email, and never exposes slot ids like a or b', () => {
        expect(agyAccountLabel({ accountId: 'a', email: 'a@example.com', label: '  主力号  ' })).toBe('主力号');
        expect(agyAccountLabel({ accountId: 'a', email: 'a@example.com', label: '   ' })).toBe('a@example.com');
        expect(agyAccountLabel({ accountId: 'b', email: 'b@example.com' })).toBe('b@example.com');
        expect(agyAccountLabel({ accountId: 'default' })).toBe('connectedServices.agyUsage.unknownAccount');
        expect(agyAccountLabel({ accountId: 'b' })).toBe('connectedServices.agyUsage.unknownAccount');
    });

    it('keys remarks by accountEntry when available without falling back to slot id across replacements', () => {
        const savedForFirst = setAgyAccountRemarkInRecord({
            labelsByKey: { 'agy/vm%3Aa': 'LegacySlotRemark' },
            machineId: 'vm',
            accountId: 'a',
            accountEntry: 'uid-1',
            label: 'Primary',
        });

        expect(savedForFirst['agy/vm%3Aa']).toBeUndefined();
        expect(resolveAgyAccountRemark({
            labelsByKey: savedForFirst,
            machineId: 'vm',
            accountId: 'a',
            accountEntry: 'uid-1',
        })).toBe('Primary');

        expect(resolveAgyAccountRemark({
            labelsByKey: { ...savedForFirst, 'agy/vm%3Aa': 'StaleSlot' },
            machineId: 'vm',
            accountId: 'a',
            accountEntry: 'uid-2',
        })).toBeNull();

        const withDefault = setAgyAccountRemarkInRecord({
            labelsByKey: savedForFirst,
            machineId: 'vm',
            accountId: 'default',
            label: 'Home Google',
        });
        expect(resolveAgyAccountRemark({
            labelsByKey: withDefault,
            machineId: 'vm',
            accountId: 'default',
        })).toBe('Home Google');

        const cleared = setAgyAccountRemarkInRecord({
            labelsByKey: withDefault,
            machineId: 'vm',
            accountId: 'a',
            accountEntry: 'uid-1',
            label: '   ',
        });
        expect(resolveAgyAccountRemark({
            labelsByKey: cleared,
            machineId: 'vm',
            accountId: 'a',
            accountEntry: 'uid-1',
        })).toBeNull();
    });
});
