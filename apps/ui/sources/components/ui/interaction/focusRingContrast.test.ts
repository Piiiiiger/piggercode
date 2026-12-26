import { describe, expect, it } from 'vitest';

import { builtInTheme } from '@/dev/testkit/fixtures/themeSkinFixtures';
import { darkTheme, lightTheme } from '@/theme';
import { BUILT_IN_THEME_PROFILES } from '@/theme/profiles/builtInThemeProfiles';
import type { BuiltInThemeProfileDefinition } from '@/theme/profiles/themeProfileTypes';
import type { ThemeSkinId } from '@/theme/skins/themeSkinId';
import { parseThemeColor, themeContrastRatioOverLayers } from '@/theme/themeContrastMath';
import {
    getEditableThemeColorTokenDefinition,
    resolveThemeColorTokenBaseValue,
} from '@/theme/tokens/themeColorTokenDefinitions';

/**
 * WCAG 2.2 SC 1.4.11 / 2.4.11: a focus indicator must clear 3:1 against everything adjacent to it.
 * The ring is drawn over whatever the control is sitting on, so "everything adjacent" is the whole
 * set of surfaces either theme can paint behind it — including `border.strong`, which is the
 * binding case in both themes and is translucent in dark.
 *
 * `focus.ring` is a DEDICATED token, not an alias of `state.active` (PLAN ruling C8): the promise
 * it carries is this ratio table, and an accent re-tuned for brand reasons cannot carry it.
 */
const FOCUS_INDICATOR_MIN_RATIO = 3;

/** Each entry is a back-to-front layer stack the ring can be painted over. */
const LIGHT_BACKDROPS: Readonly<Record<string, readonly string[]>> = {
    'white': ['#ffffff'],
    'surface.base': ['surface.base'],
    'background.canvas': ['background.canvas'],
    'surface.inset': ['surface.inset'],
    'surface.elevated': ['surface.elevated'],
    'surface.pressed': ['surface.pressed'],
    'surface.selected': ['surface.selected'],
    'border.strong': ['surface.base', 'border.strong'],
    'border.strong over elevated': ['surface.elevated', 'border.strong'],
    'state.active tint': ['surface.base', 'state.active.background'],
};

const DARK_BACKDROPS: Readonly<Record<string, readonly string[]>> = {
    'surface.base': ['surface.base'],
    'background.canvas': ['background.canvas'],
    'surface.inset': ['surface.inset'],
    'surface.elevated': ['surface.elevated'],
    'surface.pressed': ['surface.pressed'],
    'surface.selected': ['surface.selected'],
    'border.strong': ['surface.base', 'border.strong'],
    'border.strong over elevated': ['surface.elevated', 'border.strong'],
    'border.strong over pressed': ['surface.pressed', 'border.strong'],
    'state.active tint': ['surface.base', 'state.active.background'],
};

/**
 * These looks draw `border.strong` as a solid line, as dark or as light as their text. The ring is a frame of its own and never
 * painted on that line (`FocusRing`), so there it has to stand out from the page and the fills beside it.
 */
const SKINS_WITH_SOLID_LINES: ReadonlySet<ThemeSkinId | undefined> = new Set(['print', 'pixel', 'bold']);

const backdropsOf = ({ preferredMode, profile }: BuiltInThemeProfileDefinition) => {
    const backdrops = preferredMode === 'light' ? LIGHT_BACKDROPS : DARK_BACKDROPS;
    if (!SKINS_WITH_SOLID_LINES.has(profile.skin)) return backdrops;
    return Object.fromEntries(Object.entries(backdrops).filter(([, layers]) => !layers.includes('border.strong')));
};

/** The base theme, which own themes are built on, and every theme the app brings. */
const THEMES = [
    ['light', lightTheme, LIGHT_BACKDROPS] as const,
    ['dark', darkTheme, DARK_BACKDROPS] as const,
    ...BUILT_IN_THEME_PROFILES.map((definition) => [definition.presetId, builtInTheme(definition.presetId), backdropsOf(definition)] as const),
];

function readLayer(theme: typeof lightTheme, layer: string): string {
    if (layer.startsWith('#') || layer.startsWith('rgb')) return layer;
    const value = resolveThemeColorTokenBaseValue(theme, layer);
    if (value === undefined) {
        throw new Error(`Theme color token "${layer}" is not registered or does not resolve to a color`);
    }
    return value;
}

describe('focus ring contrast (ruling C8)', () => {
    for (const [themeName, theme, backdrops] of THEMES) {
        it(`${themeName}: focus.ring clears the focus-indicator floor on every surface behind it`, () => {
            const ring = parseThemeColor(readLayer(theme, 'focus.ring'));

            for (const [label, layers] of Object.entries(backdrops)) {
                const ratio = themeContrastRatioOverLayers(
                    ring,
                    layers.map((layer) => readLayer(theme, layer)),
                );

                expect(Number(ratio.toFixed(2)), `focus.ring on ${label}`)
                    .toBeGreaterThanOrEqual(FOCUS_INDICATOR_MIN_RATIO);
            }
        });

        it(`${themeName}: focus.ring is its own hue, not an accent alias`, () => {
            const ring = readLayer(theme, 'focus.ring');

            expect(ring).not.toBe(theme.colors.state.active.foreground);
            expect(ring).not.toBe(theme.colors.state.active.onTint);
            expect(ring).not.toBe(theme.colors.state.info.foreground);
            expect(ring).not.toBe(theme.colors.accent.blue);
        });
    }

    it('declares the focus-indicator contract on the token itself', () => {
        expect(getEditableThemeColorTokenDefinition('focus.ring')?.contrastPairs).toEqual([
            { tokenId: 'surface.base', minRatio: FOCUS_INDICATOR_MIN_RATIO },
            { tokenId: 'border.strong', minRatio: FOCUS_INDICATOR_MIN_RATIO },
        ]);
    });
});
