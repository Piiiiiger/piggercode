import { describe, expect, it } from 'vitest';

import { BUILT_IN_THEME_PROFILES } from '@/theme/profiles/builtInThemeProfiles';
import type { ThemeSelection } from '@/theme/profiles/themeProfileRuntime';
import type { ThemeProfileV1 } from '@/theme/profiles/themeProfileTypes';
import {
    buildBuiltInThemeStoreEntries,
    buildCustomThemeStoreEntries,
    listThemeStoreEntriesInUse,
    resolveThemeStoreEntryUse,
    selectThemeStoreEntry,
    selectThemeStoreLook,
    type ThemeStoreEntry,
} from './themeStoreEntries';

const customProfile = (id: string, assetAppearance: 'light' | 'dark'): ThemeProfileV1 => ({
    schemaVersion: 1,
    id,
    name: `My ${id}`,
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
    base: { light: 'light', dark: 'dark' },
    assetAppearance,
    overrides: { light: {}, dark: {} },
});

const selection = (
    themePreference: ThemeSelection['themePreference'],
    activeProfileIds: ThemeSelection['themeProfiles']['activeProfileIds'],
    profiles: readonly ThemeProfileV1[] = [],
): ThemeSelection => ({ themePreference, themeProfiles: { activeProfileIds, profiles } });

const builtIn = (id: string): ThemeStoreEntry => buildBuiltInThemeStoreEntries().find((entry) => entry.id === id)!;

describe('theme store', () => {
    it('shows every built-in look once, in the mode it was made for', () => {
        const shown = buildBuiltInThemeStoreEntries()
            .flatMap((entry) => entry.looks)
            .map((look) => `${look.profile?.id ?? 'base'} ${look.mode}`);

        expect([...shown].sort()).toEqual([
            'base light',
            'base dark',
            ...BUILT_IN_THEME_PROFILES.map((definition) => `${definition.profile.id} ${definition.preferredMode}`),
        ].sort());
    });

    it('gives an own theme the one look it was made for', () => {
        const [entry] = buildCustomThemeStoreEntries([customProfile('mine', 'dark')]);

        expect(entry).toMatchObject({ id: 'mine', name: 'My mine', looks: [{ mode: 'dark', profile: { id: 'mine' } }] });
    });

    describe('choosing a theme', () => {
        it('uses both looks of a theme that has two, and keeps light, dark or system as it is', () => {
            for (const preference of ['light', 'dark', 'adaptive'] as const) {
                expect(selectThemeStoreEntry(selection(preference, { light: null, dark: 'nightDark' }), builtIn('calm')))
                    .toEqual(selection(preference, { light: 'calmLight', dark: 'calmDark' }));
            }
        });

        it('goes back to the original colors in both modes', () => {
            expect(selectThemeStoreEntry(selection('dark', { light: 'calmLight', dark: 'calmDark' }), builtIn('original')))
                .toEqual(selection('dark', { light: null, dark: null }));
        });

        it('switches to the mode of a theme that has only the other one, so that the tap can be seen', () => {
            expect(selectThemeStoreEntry(selection('light', { light: 'calmLight', dark: 'calmDark' }), builtIn('tokyoNight')))
                .toEqual(selection('dark', { light: 'calmLight', dark: 'tokyoNight' }));
            expect(selectThemeStoreEntry(selection('dark', { light: 'calmLight', dark: 'calmDark' }), builtIn('paperLight')))
                .toEqual(selection('light', { light: 'paperLight', dark: 'calmDark' }));
        });

        it('keeps following the system with a theme that has one look', () => {
            expect(selectThemeStoreEntry(selection('adaptive', { light: 'calmLight', dark: 'calmDark' }), builtIn('tokyoNight')))
                .toEqual(selection('adaptive', { light: 'calmLight', dark: 'tokyoNight' }));
        });
    });

    describe('choosing a theme for one mode only', () => {
        const look = (id: string, mode: 'light' | 'dark') => builtIn(id).looks.find((entry) => entry.mode === mode)!;

        it('leaves the theme of the other mode alone while the app follows the system', () => {
            const calm = selection('adaptive', { light: 'calmLight', dark: 'calmDark' });

            expect(selectThemeStoreLook(calm, look('github', 'dark'))).toEqual(selection('adaptive', { light: 'calmLight', dark: 'githubDark' }));
            expect(selectThemeStoreLook(calm, look('original', 'light'))).toEqual(selection('adaptive', { light: null, dark: 'calmDark' }));
        });

        it('shows the mode it was chosen for when the app keeps to the other one', () => {
            expect(selectThemeStoreLook(selection('light', { light: 'calmLight', dark: null }), look('github', 'dark')))
                .toEqual(selection('dark', { light: 'calmLight', dark: 'githubDark' }));
        });
    });

    describe('telling which themes are in use', () => {
        const mixed = selection('adaptive', { light: 'calmLight', dark: 'tokyoNight' });

        it('says "now" for the theme on screen and names the mode of the one that waits', () => {
            expect(resolveThemeStoreEntryUse(builtIn('calm'), mixed, 'light')).toBe('now');
            expect(resolveThemeStoreEntryUse(builtIn('tokyoNight'), mixed, 'light')).toBe('dark');
            expect(resolveThemeStoreEntryUse(builtIn('calm'), mixed, 'dark')).toBe('light');
            expect(resolveThemeStoreEntryUse(builtIn('tokyoNight'), mixed, 'dark')).toBe('now');
            expect(resolveThemeStoreEntryUse(builtIn('github'), mixed, 'dark')).toBeNull();
        });

        it('shows the original colors as in use when the chosen own theme is gone', () => {
            const dangling = selection('dark', { light: null, dark: 'deleted' });

            expect(resolveThemeStoreEntryUse(builtIn('original'), dangling, 'dark')).toBe('now');
        });

        it('lists one theme for a fixed mode and one for each mode when following the system', () => {
            const mine = customProfile('mine', 'dark');
            const names = (current: ThemeSelection) => listThemeStoreEntriesInUse(current).map((entry) => entry.id);

            expect(names(selection('light', { light: 'calmLight', dark: 'mine' }, [mine]))).toEqual(['calm']);
            expect(names(selection('dark', { light: 'calmLight', dark: 'mine' }, [mine]))).toEqual(['mine']);
            expect(names(selection('adaptive', { light: 'calmLight', dark: 'mine' }, [mine]))).toEqual(['calm', 'mine']);
            expect(names(selection('adaptive', { light: 'calmLight', dark: 'calmDark' }))).toEqual(['calm']);
        });
    });
});
