import { describe, expect, it } from 'vitest';

import { resolveConnectedServiceProfileIdentityDisplay } from './resolveConnectedServiceIdentityDisplay';

describe('resolveConnectedServiceProfileIdentityDisplay', () => {
    it('keeps the stable profile id visible when provider email is the primary identity', () => {
        const display = resolveConnectedServiceProfileIdentityDisplay({
            profileId: 'work',
            providerEmail: 'work@example.com',
        });

        expect(display.primaryLabel).toBe('work@example.com');
        expect(display.secondaryLabel).toBe('work');
        expect(display.diagnosticLabel).toContain('work@example.com');
        expect(display.diagnosticLabel).toContain('work');
    });

    it('keeps the stable profile id visible when a label masks the provider identity', () => {
        const display = resolveConnectedServiceProfileIdentityDisplay({
            profileId: 'stable-profile-1',
            label: 'batiplus',
            providerEmail: 'person@example.com',
        });

        expect(display.primaryLabel).toBe('batiplus');
        expect(display.secondaryLabel).toContain('person@example.com');
        expect(display.secondaryLabel).toContain('stable-profile-1');
        expect(display.warning).toBe('label_masks_stable_identity');
    });

    it('leaves out the id of a third-party account: the app made it, so it says nothing to a person', () => {
        const account = { profileId: 'mk3v9x2a', address: 'https://api.example.com/anthropic' };

        expect(resolveConnectedServiceProfileIdentityDisplay(account)).toMatchObject({
            primaryLabel: 'api.example.com',
            diagnosticLabel: 'api.example.com',
        });
        expect(resolveConnectedServiceProfileIdentityDisplay(account).secondaryLabel).toBeUndefined();
        expect(resolveConnectedServiceProfileIdentityDisplay({ ...account, label: 'Work' })).toMatchObject({
            primaryLabel: 'Work',
            secondaryLabel: 'api.example.com',
            diagnosticLabel: 'Work · api.example.com',
        });
    });
});
