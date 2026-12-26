import { describe, expect, it } from 'vitest';

import { BUILT_IN_THEME_PROFILES } from '@/theme/profiles/builtInThemeProfiles';
import { DEFAULT_THEME_PROFILES_LOCAL_STATE } from '@/theme/profiles/themeProfilePersistence';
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

const own = (id: string, assetAppearance: 'light' | 'dark'): ThemeStoreEntry => (
    buildCustomThemeStoreEntries([customProfile(id, assetAppearance)])[0]!
);

describe('theme store', () => {
    it('offers the five looks and nothing else, each for light and for dark', () => {
        const entries = buildBuiltInThemeStoreEntries();

        expect(entries.map((entry) => entry.id)).toEqual(['terminal', 'floating', 'print', 'pixel', 'bold']);
        for (const entry of entries) expect(entry.looks.map((look) => look.mode), entry.id).toEqual(['light', 'dark']);
    });

    it('shows every built-in look once, in the mode it was made for', () => {
        const shown = buildBuiltInThemeStoreEntries()
            .flatMap((entry) => entry.looks)
            .map((look) => `${look.profile.id} ${look.mode}`);

        expect([...shown].sort()).toEqual(
            BUILT_IN_THEME_PROFILES.map((definition) => `${definition.profile.id} ${definition.preferredMode}`).sort(),
        );
    });

    it('gives an own theme the one look it was made for', () => {
        expect(own('mine', 'dark')).toMatchObject({ id: 'mine', name: 'My mine', looks: [{ mode: 'dark', profile: { id: 'mine' } }] });
    });

    describe('choosing a theme', () => {
        const mine = [customProfile('day', 'light'), customProfile('night', 'dark')];

        it('uses both looks of a theme that has two, and keeps light, dark or system as it is', () => {
            for (const preference of ['light', 'dark', 'adaptive'] as const) {
                expect(selectThemeStoreEntry(selection(preference, { light: null, dark: 'boldDark' }), builtIn('print')))
                    .toEqual(selection(preference, { light: 'printLight', dark: 'printDark' }));
            }
        });

        it('switches to the mode of a theme that has only the other one, so that the tap can be seen', () => {
            const print = { light: 'printLight', dark: 'printDark' };

            expect(selectThemeStoreEntry(selection('light', print, mine), own('night', 'dark')))
                .toEqual(selection('dark', { light: 'printLight', dark: 'night' }, mine));
            expect(selectThemeStoreEntry(selection('dark', print, mine), own('day', 'light')))
                .toEqual(selection('light', { light: 'day', dark: 'printDark' }, mine));
        });

        it('keeps following the system with a theme that has one look', () => {
            expect(selectThemeStoreEntry(selection('adaptive', { light: 'printLight', dark: 'printDark' }, mine), own('night', 'dark')))
                .toEqual(selection('adaptive', { light: 'printLight', dark: 'night' }, mine));
        });
    });

    describe('choosing a theme for one mode only', () => {
        const look = (id: string, mode: 'light' | 'dark') => builtIn(id).looks.find((entry) => entry.mode === mode)!;

        it('leaves the theme of the other mode alone while the app follows the system', () => {
            expect(selectThemeStoreLook(selection('adaptive', { light: 'printLight', dark: 'printDark' }), look('bold', 'dark')))
                .toEqual(selection('adaptive', { light: 'printLight', dark: 'boldDark' }));
        });

        it('shows the mode it was chosen for when the app keeps to the other one', () => {
            expect(selectThemeStoreLook(selection('light', { light: 'printLight', dark: null }), look('bold', 'dark')))
                .toEqual(selection('dark', { light: 'printLight', dark: 'boldDark' }));
        });
    });

    describe('telling which themes are in use', () => {
        const mixed = selection('adaptive', { light: 'printLight', dark: 'boldDark' });

        it('says "now" for the theme on screen and names the mode of the one that waits', () => {
            expect(resolveThemeStoreEntryUse(builtIn('print'), mixed, 'light')).toBe('now');
            expect(resolveThemeStoreEntryUse(builtIn('bold'), mixed, 'light')).toBe('dark');
            expect(resolveThemeStoreEntryUse(builtIn('print'), mixed, 'dark')).toBe('light');
            expect(resolveThemeStoreEntryUse(builtIn('bold'), mixed, 'dark')).toBe('now');
            expect(resolveThemeStoreEntryUse(builtIn('pixel'), mixed, 'dark')).toBeNull();
        });

        it.each([
            ['on a new device', DEFAULT_THEME_PROFILES_LOCAL_STATE.activeProfileIds],
            ['without a choice', { light: null, dark: null }],
            ['when the chosen own theme is gone', { light: 'deleted', dark: 'deleted' }],
        ])('shows Terminal as in use %s', (_case, activeProfileIds) => {
            for (const mode of ['light', 'dark'] as const) {
                expect(resolveThemeStoreEntryUse(builtIn('terminal'), selection('adaptive', activeProfileIds), mode)).toBe('now');
            }
            expect(listThemeStoreEntriesInUse(selection('adaptive', activeProfileIds)).map((entry) => entry.id)).toEqual(['terminal']);
        });

        it('lists one theme for a fixed mode and one for each mode when following the system', () => {
            const mine = customProfile('mine', 'dark');
            const names = (current: ThemeSelection) => listThemeStoreEntriesInUse(current).map((entry) => entry.id);

            expect(names(selection('light', { light: 'printLight', dark: 'mine' }, [mine]))).toEqual(['print']);
            expect(names(selection('dark', { light: 'printLight', dark: 'mine' }, [mine]))).toEqual(['mine']);
            expect(names(selection('adaptive', { light: 'printLight', dark: 'mine' }, [mine]))).toEqual(['print', 'mine']);
            expect(names(selection('adaptive', { light: 'printLight', dark: 'printDark' }))).toEqual(['print']);
        });
    });
});
