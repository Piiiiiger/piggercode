import { describe, expect, it } from 'vitest';

import { defaultAnsiColors } from '@/theme/tokens/ansiColors';
import { parseThemeColor, themeContrastRatio } from '@/theme/themeContrastMath';
import { resolveThemeColorTokenBaseValue } from '@/theme/tokens/themeColorTokenDefinitions';

import { getBuiltInThemeProfileDefinition } from './builtInThemeProfiles';
import { resolveThemeProfile } from './resolveThemeProfile';
import { THEME_PROFILE_PUBLIC_TOKEN_IDS } from './themeProfileTokenRegistry';

const READABLE = 4.5;

const calm = (mode: 'light' | 'dark') => {
    const profile = getBuiltInThemeProfileDefinition(mode === 'dark' ? 'calmDark' : 'calmLight')!.profile;
    return { overrides: profile.overrides[mode], theme: resolveThemeProfile({ mode, profile }) };
};

const contrast = (theme: ReturnType<typeof calm>['theme'], ink: string, surface: string) => themeContrastRatio(
    parseThemeColor(resolveThemeColorTokenBaseValue(theme, ink)!),
    parseThemeColor(resolveThemeColorTokenBaseValue(theme, surface)!),
);

describe.each(['light', 'dark'] as const)('the calm theme, %s', (mode) => {
    it('keeps every text level readable on the surfaces text sits on', () => {
        const { theme } = calm(mode);
        const tooFaint = ['text.primary', 'text.secondary', 'text.tertiary', 'text.link', 'text.destructive'].flatMap((ink) => (
            ['background.canvas', 'surface.base', 'surface.inset', 'surface.elevated', 'surface.selected', 'surface.pressed']
                .filter((surface) => contrast(theme, ink, surface) < READABLE)
                .map((surface) => `${ink} on ${surface}`)
        ));

        expect(tooFaint).toEqual([]);
    });

    it('keeps what programs print in the terminal readable', () => {
        const { theme } = calm(mode);
        const tooFaint = Object.keys(defaultAnsiColors)
            // Black on a dark terminal is a fill, as in every terminal; programs do not write with it.
            .filter((name) => !(mode === 'dark' && name === 'black'))
            .filter((name) => contrast(theme, `ansi.${name}`, 'surface.base') < READABLE);

        expect(tooFaint).toEqual([]);
    });

    it('sets every public color itself, so nothing of the base theme shows through', () => {
        const { overrides } = calm(mode);
        const setElsewhere = [
            'control.radio.dot', // follows control.radio.active
            'focus.ring', // one ring for every theme; focusRingContrast.test.ts checks it on this theme's surfaces
        ];

        expect(THEME_PROFILE_PUBLIC_TOKEN_IDS.filter((id) => !(id in overrides))).toEqual(setElsewhere);
    });
});
