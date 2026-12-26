import { describe, expect, it } from 'vitest';

import { parseThemeProfilesLocalState } from './themeProfilePersistence';
import type { ThemeProfileV1 } from './themeProfileTypes';

const profile = (id: string): ThemeProfileV1 => ({
    schemaVersion: 1,
    id,
    name: `Profile ${id}`,
    createdAt: '2026-05-12T00:00:00.000Z',
    updatedAt: '2026-05-12T00:00:00.000Z',
    base: { light: 'light', dark: 'dark' },
    overrides: { light: {}, dark: {} },
});

describe('theme profile persistence', () => {
    it('migrates a legacy active profile id into both visual mode selections', () => {
        const result = parseThemeProfilesLocalState({
            activeProfileId: 'ocean',
            profiles: [profile('ocean')],
        });

        expect(result.state).toEqual({
            activeProfileIds: { light: 'ocean', dark: 'ocean' },
            profiles: [expect.objectContaining({ id: 'ocean' })],
        });
        expect(result.changed).toBe(true);
    });

    it('sanitizes invalid per-mode active profile ids independently', () => {
        const result = parseThemeProfilesLocalState({
            activeProfileIds: {
                light: 'ocean',
                dark: 'missing',
            },
            profiles: [profile('ocean')],
        });

        expect(result.state.activeProfileIds).toEqual({
            light: 'ocean',
            dark: null,
        });
        expect(result.changed).toBe(true);
    });

    it('keeps the skin of a saved theme, and reads one it does not know as the usual skin', () => {
        const read = (skin: unknown) => parseThemeProfilesLocalState({
            activeProfileIds: { light: null, dark: 'ocean' },
            profiles: [{ ...profile('ocean'), assetAppearance: 'dark', ...(skin === undefined ? {} : { skin }) }],
        });

        const saved = read('terminal').state;
        expect(saved.profiles[0]!.skin).toBe('terminal');
        expect(parseThemeProfilesLocalState(saved)).toEqual({ state: saved, changed: false });
        expect(read(undefined).state.profiles[0]).not.toHaveProperty('skin');
        expect(read('from-a-later-version').state.profiles[0]).not.toHaveProperty('skin');
        expect(read('from-a-later-version').changed).toBe(true);
    });

    it('drops persisted custom profiles that use ids reserved for base themes', () => {
        const result = parseThemeProfilesLocalState({
            activeProfileId: 'light',
            profiles: [profile('light')],
        });

        expect(result.state).toEqual({ activeProfileIds: { light: null, dark: null }, profiles: [] });
        expect(result.changed).toBe(true);
    });

    it('drops persisted custom profiles that use the editor route id', () => {
        const result = parseThemeProfilesLocalState({
            activeProfileId: 'new',
            profiles: [profile('new')],
        });

        expect(result.state).toEqual({ activeProfileIds: { light: null, dark: null }, profiles: [] });
        expect(result.changed).toBe(true);
    });

    /**
     * An imported theme keeps a route-safe id from its file, or its name when the file has none, so an id this version
     * now uses for a built-in theme can already belong to a custom theme on a device.
     */
    describe('a custom theme whose id is now a built-in theme', () => {
        const ownColors: ThemeProfileV1 = {
            ...profile('printDark'),
            assetAppearance: 'dark',
            overrides: { light: {}, dark: { 'surface.base': '#123456' } },
        };

        it('keeps its colors, name and place under a new id, and stays the selected theme', () => {
            const result = parseThemeProfilesLocalState({
                activeProfileIds: { light: 'terminalLight', dark: 'printDark' },
                profiles: [ownColors, profile('ocean')],
            });

            expect(result.state.profiles).toEqual([
                { ...ownColors, id: 'theme_printDark' },
                expect.objectContaining({ id: 'ocean' }),
            ]);
            expect(result.state.activeProfileIds).toEqual({ light: 'terminalLight', dark: 'theme_printDark' });
            expect(result.changed).toBe(true);
        });

        it('reads the renamed state back unchanged', () => {
            const renamed = parseThemeProfilesLocalState({
                activeProfileIds: { light: null, dark: 'printDark' },
                profiles: [ownColors],
            }).state;

            expect(parseThemeProfilesLocalState(renamed)).toEqual({ state: renamed, changed: false });
        });

        it('takes the next free id when the first one belongs to another custom theme', () => {
            const result = parseThemeProfilesLocalState({
                activeProfileIds: { light: 'theme_printDark', dark: 'printDark' },
                profiles: [ownColors, profile('theme_printDark')],
            });

            expect(result.state.profiles.map(({ id, name }) => ({ id, name }))).toEqual([
                { id: 'theme_printDark_2', name: 'Profile printDark' },
                { id: 'theme_printDark', name: 'Profile theme_printDark' },
            ]);
            expect(result.state.activeProfileIds).toEqual({ light: 'theme_printDark', dark: 'theme_printDark_2' });
        });

        it('follows a selection saved in the older single-id form', () => {
            const result = parseThemeProfilesLocalState({ activeProfileId: 'printDark', profiles: [ownColors] });

            expect(result.state.activeProfileIds).toEqual({ light: 'theme_printDark', dark: 'theme_printDark' });
        });

        it('leaves a selected built-in theme alone when no custom theme had its id', () => {
            const state = { profiles: [], activeProfileIds: { light: 'printLight', dark: 'printDark' } };

            expect(parseThemeProfilesLocalState(state)).toEqual({ state, changed: false });
        });
    });
});
