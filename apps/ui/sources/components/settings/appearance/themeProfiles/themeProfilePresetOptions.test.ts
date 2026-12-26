import { describe, expect, it } from 'vitest';

import type { ThemePresetSourceOption } from './themeProfilePresetOptions';
import {
    buildThemePresetSourceOptions,
    replaceThemeProfileDraftFromPresetSource,
    resolveThemePresetSourcePreferredMode,
    themeProfileDraftMatchesPresetSource,
} from './themeProfilePresetOptions';
import { BUILT_IN_THEME_PROFILES } from '@/theme/profiles/builtInThemeProfiles';
import type { ThemeProfileV1 } from '@/theme/profiles/themeProfileTypes';

const profile = (overrides: ThemeProfileV1['overrides']): ThemeProfileV1 => ({
    schemaVersion: 1,
    id: 'theme_order',
    name: 'Order',
    createdAt: '2026-05-12T00:00:00.000Z',
    updatedAt: '2026-05-12T00:00:00.000Z',
    base: { light: 'light', dark: 'dark' },
    overrides,
});

const withAssetAppearance = (
    sourceProfile: ThemeProfileV1,
    assetAppearance: 'light' | 'dark',
): ThemeProfileV1 & { assetAppearance: 'light' | 'dark' } => ({
    ...sourceProfile,
    assetAppearance,
});

const source = (sourceProfile: ThemeProfileV1): ThemePresetSourceOption => ({
    id: sourceProfile.id,
    kind: 'custom',
    title: sourceProfile.name,
    subtitle: 'Custom theme',
    profile: sourceProfile,
    preferredMode: 'light',
});

describe('themeProfilePresetOptions', () => {
    it('matches preset values independent of override key insertion order', () => {
        const draft = profile({
            light: { 'text.primary': '#111111', 'background.canvas': '#FFFFFF' },
            dark: { 'surface.base': '#222222', 'text.primary': '#EEEEEE' },
        });
        const preset = source(profile({
            light: { 'background.canvas': '#FFFFFF', 'text.primary': '#111111' },
            dark: { 'text.primary': '#EEEEEE', 'surface.base': '#222222' },
        }));

        expect(themeProfileDraftMatchesPresetSource(draft, preset)).toBe(true);
    });

    it('infers custom theme mode from the side that actually contains profile colors', () => {
        expect(resolveThemePresetSourcePreferredMode(profile({
            light: {},
            dark: { 'background.canvas': '#08080A' },
        }))).toBe('dark');
        expect(resolveThemePresetSourcePreferredMode(profile({
            light: { 'background.canvas': '#FFFFFF' },
            dark: {},
        }))).toBe('light');
    });

    it('uses the inferred custom mode in preset source options', () => {
        const options = buildThemePresetSourceOptions({
            activeProfileIds: { light: null, dark: null },
            profiles: [profile({ light: {}, dark: { 'background.canvas': '#08080A' } })],
        });
        const custom = options.find((option) => option.id === 'theme_order');

        expect(custom?.preferredMode).toBe('dark');
    });

    it('uses explicit custom asset appearance instead of inferring from color override counts', () => {
        const options = buildThemePresetSourceOptions({
            activeProfileIds: { light: null, dark: null },
            profiles: [withAssetAppearance(profile({
                light: { 'background.canvas': '#FFFFFF' },
                dark: {},
            }), 'dark')],
        });
        const custom = options.find((option) => option.id === 'theme_order');

        expect(custom?.preferredMode).toBe('dark');
    });

    it('offers every built-in theme for the mode it was made for', () => {
        const options = buildThemePresetSourceOptions({ activeProfileIds: { light: null, dark: null }, profiles: [] });

        expect(options.filter((option) => option.kind === 'builtIn').map((option) => [option.id, option.preferredMode]))
            .toEqual(BUILT_IN_THEME_PROFILES.map((definition) => [definition.presetId, definition.preferredMode]));
    });

    describe('starting a draft over from another theme', () => {
        const later = '2026-05-13T00:00:00.000Z';
        const options = buildThemePresetSourceOptions({ activeProfileIds: { light: null, dark: null }, profiles: [] });
        const option = (id: string) => options.find((entry) => entry.id === id)!;
        const draft: ThemeProfileV1 = { ...profile({ light: {}, dark: { 'surface.base': '#123456' } }), assetAppearance: 'dark', skin: 'terminal' };

        it('takes the colors, the skin and the mode of that theme, and stays the same draft', () => {
            const { profile: print } = option('printLight');

            expect(replaceThemeProfileDraftFromPresetSource(draft, option('printLight'), later)).toEqual({
                ...draft,
                updatedAt: later,
                assetAppearance: 'light',
                skin: 'print',
                overrides: print!.overrides,
            });
        });

        it.each(['light', 'dark'] as const)('begins empty for %s, without the skin the draft had before', (mode) => {
            const { skin: _skin, ...withoutSkin } = draft;
            const empty = replaceThemeProfileDraftFromPresetSource(draft, option(mode), later);

            expect(empty).toEqual({ ...withoutSkin, updatedAt: later, assetAppearance: mode, overrides: { light: {}, dark: {} } });
            expect(empty).not.toHaveProperty('skin');
        });

        it.each(['light', 'dark', 'printLight', 'boldDark'])('has nothing to lose right after starting from %s', (id) => {
            const fresh = replaceThemeProfileDraftFromPresetSource(draft, option(id), later);

            expect(themeProfileDraftMatchesPresetSource(fresh, option(id))).toBe(true);
            expect(themeProfileDraftMatchesPresetSource({ ...fresh, overrides: { light: {}, dark: { 'surface.base': '#ABCDEF' } } }, option(id))).toBe(false);
        });
    });
});
