import { describe, expect, it } from 'vitest';

import type { Theme } from '@/theme';
import { parseThemeColor, themeColorRelativeLuminance, themeContrastRatio } from '@/theme/themeContrastMath';
import { resolveThemeColorTokenBaseValue } from '@/theme/tokens/themeColorTokenDefinitions';
import { defaultAnsiColors } from '@/theme/tokens/ansiColors';

import { BUILT_IN_THEME_PROFILES } from './builtInThemeProfiles';
import { resolveThemeProfile } from './resolveThemeProfile';
import { THEME_PROFILE_PUBLIC_TOKEN_IDS } from './themeProfileTokenRegistry';

const READABLE = 4.5;
/** What is no text but tells the state of a control. */
const VISIBLE = 3;

const color = (theme: Theme, token: string) => parseThemeColor(resolveThemeColorTokenBaseValue(theme, token)!);

describe.each(BUILT_IN_THEME_PROFILES)('the built-in theme $presetId', ({ preferredMode: mode, profile }) => {
    const theme = resolveThemeProfile({ mode, profile });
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
        ];

        expect(THEME_PROFILE_PUBLIC_TOKEN_IDS.filter((id) => !(id in profile.overrides[mode]))).toEqual(setElsewhere);
    });

    it('keeps the words of its frames and of a filled row readable', () => {
        expect(tooFaint(
            ['text.link', 'state.success.foreground', 'text.tertiary', 'state.info.foreground', 'state.warning.foreground'],
            ['background.canvas', 'surface.base'],
        )).toEqual([]);
        expect(tooFaint(['control.button.primary.foreground'], ['control.button.primary.background'])).toEqual([]);
    });
});
