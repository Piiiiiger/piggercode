import { describe, expect, it } from 'vitest';

import { darkTheme } from '@/theme';

import { resolveThemeProfile } from './resolveThemeProfile';
import { createThemeProfileDraft, resetThemeProfileDraftToken } from './createThemeProfileDraft';
import { BUILT_IN_THEME_PROFILES, getBuiltInThemeProfileDefinition } from './builtInThemeProfiles';

describe('built-in theme profiles', () => {
    it('gives every theme a skin, so that each is a look of its own and not another set of colors', () => {
        const skins = BUILT_IN_THEME_PROFILES.map(({ presetId, preferredMode, profile }) => (
            [presetId, resolveThemeProfile({ mode: preferredMode, profile }).skin]
        ));

        expect(skins).toEqual([
            ['terminalDark', 'terminal'], ['terminalLight', 'terminal'],
            ['floatingDark', 'floating'], ['floatingLight', 'floating'],
            ['printDark', 'print'], ['printLight', 'print'],
            ['pixelDark', 'pixel'], ['pixelLight', 'pixel'],
            ['boldDark', 'bold'], ['boldLight', 'bold'],
        ]);
    });

    it('can be copied, but neither changed nor deleted', () => {
        for (const definition of BUILT_IN_THEME_PROFILES) {
            expect(definition).toMatchObject({ cloneable: true, editable: false, deletable: false });
        }
    });

    it('clones a built-in profile into an editable flat custom profile', () => {
        const builtIn = getBuiltInThemeProfileDefinition('printDark')!.profile;

        const clone = createThemeProfileDraft({ id: 'clone', name: 'My print', now: '2026-05-11T00:00:00.000Z', sourceProfile: builtIn });

        expect(clone.id).toBe('clone');
        expect(clone.overrides).toEqual(builtIn.overrides);
        expect(clone.overrides).not.toBe(builtIn.overrides);
    });

    it('resolves internal feed card surfaces from each built-in preset palette', () => {
        for (const definition of BUILT_IN_THEME_PROFILES) {
            const effective = resolveThemeProfile({
                mode: definition.preferredMode,
                profile: definition.profile,
            });

            expect(effective.colors.feed.card.background).toBe(effective.colors.surface.elevated);
        }
    });

    it('resets a token in a built-in clone back to canonical base, not the preset value', () => {
        const builtIn = getBuiltInThemeProfileDefinition('printDark')!.profile;
        const clone = createThemeProfileDraft({ id: 'clone', name: 'My print', now: '2026-05-11T00:00:00.000Z', sourceProfile: builtIn });
        const reset = resetThemeProfileDraftToken(clone, 'dark', 'background.canvas', '2026-05-11T00:01:00.000Z');

        expect(resolveThemeProfile({ mode: 'dark', profile: reset }).colors.background.canvas).toBe(darkTheme.colors.background.canvas);
    });
});
