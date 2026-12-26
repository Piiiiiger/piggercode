import { describe, expect, it } from 'vitest';

import { parseThemeColor, themeColorRelativeLuminance, themeContrastRatio } from '@/theme/themeContrastMath';
import { resolveThemeColorTokenBaseValue } from '@/theme/tokens/themeColorTokenDefinitions';
import { defaultAnsiColors } from '@/theme/tokens/ansiColors';

import { BUILT_IN_THEME_PAIRS } from './builtInThemePairs';
import { getBuiltInThemeProfileDefinition } from './builtInThemeProfiles';
import { resolveThemeProfile } from './resolveThemeProfile';
import { THEME_PROFILE_PUBLIC_TOKEN_IDS } from './themeProfileTokenRegistry';

const READABLE = 4.5;
/** What is no text but tells the state of a control. */
const VISIBLE = 3;

/** The built-in themes that bring a whole palette of their own, in both modes. */
const OWN_PALETTES = ['terminal', 'floating', 'print', 'pixel', 'bold', 'calm'].flatMap((pairId) => (
    (['light', 'dark'] as const).map((mode) => [pairId, mode] as const)
));

const load = (pairId: string, mode: 'light' | 'dark') => {
    const presetId = BUILT_IN_THEME_PAIRS.find((pair) => pair.id === pairId)!.profileIds[mode]!;
    const { profile } = getBuiltInThemeProfileDefinition(presetId)!;
    return { profile, overrides: profile.overrides[mode], theme: resolveThemeProfile({ mode, profile }) };
};

const color = (theme: ReturnType<typeof load>['theme'], token: string) => parseThemeColor(resolveThemeColorTokenBaseValue(theme, token)!);

describe.each(OWN_PALETTES)('the %s theme, %s', (pairId, mode) => {
    const { profile, overrides, theme } = load(pairId, mode);
    const tooFaint = (inks: readonly string[], surfaces: readonly string[], least = READABLE) => inks.flatMap((ink) => (
        surfaces
            .filter((surface) => themeContrastRatio(color(theme, ink), color(theme, surface)) < least)
            .map((surface) => `${ink} on ${surface}`)
    ));

    it('keeps every text level readable on the surfaces text sits on', () => {
        expect(tooFaint(
            ['text.primary', 'text.secondary', 'text.tertiary', 'text.link', 'text.destructive'],
            ['background.canvas', 'surface.base', 'surface.inset', 'surface.elevated', 'surface.selected', 'surface.pressed'],
        )).toEqual([]);
    });

    it('shows the knob of a switch that is on', () => {
        expect(tooFaint(['control.switch.thumb.active'], ['control.switch.track.active'], VISIBLE)).toEqual([]);
    });

    it('keeps what programs print in the terminal readable', () => {
        const darkTerminal = themeColorRelativeLuminance(color(theme, 'terminalScreen.background')) < 0.5;
        const inks = Object.keys(defaultAnsiColors)
            // Black on a dark terminal is a fill, as in every terminal; programs do not write with it.
            .filter((name) => !(darkTerminal && name === 'black'))
            .map((name) => `ansi.${name}`);

        expect(tooFaint([...inks, 'terminalScreen.foreground'], ['terminalScreen.background'])).toEqual([]);
        expect(tooFaint(['terminalScreen.foreground'], ['terminalScreen.selection'])).toEqual([]);
    });

    it('sets every public color itself, so nothing of the base theme shows through', () => {
        const setElsewhere = [
            'control.radio.dot', // follows control.radio.active
            'focus.ring', // one ring for every theme; focusRingContrast.test.ts checks it on this theme's surfaces
            // Without a skin the terminal is part of the page: surface.base, text.primary and surface.selected.
            ...(profile.skin ? [] : ['background', 'foreground', 'cursor', 'selection'].map((name) => `terminalScreen.${name}`)),
        ];

        expect(THEME_PROFILE_PUBLIC_TOKEN_IDS.filter((id) => !(id in overrides))).toEqual(setElsewhere);
    });

    it.runIf(profile.skin)('keeps the words of its frames and of a filled row readable', () => {
        expect(tooFaint(
            ['text.link', 'state.success.foreground', 'text.tertiary', 'state.info.foreground', 'state.warning.foreground'],
            ['background.canvas', 'surface.base'],
        )).toEqual([]);
        expect(tooFaint(['control.button.primary.foreground'], ['control.button.primary.background'])).toEqual([]);
    });
});
