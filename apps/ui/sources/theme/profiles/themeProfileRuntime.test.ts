import { describe, expect, it, vi } from 'vitest';

import { builtInTheme } from '@/dev/testkit/fixtures/themeSkinFixtures';
import { darkTheme, lightTheme, type Theme } from '@/theme';
import type { ThemePreferenceChangeInput } from '@/components/settings/appearance/themePreferenceTransition';
import {
    applyThemeRuntimeSelection,
    changeThemeSelection,
    resolveEffectiveThemeRuntimeBackground,
    resolveThemeRuntimeStartupThemes,
    resolveThemeRuntimeThemes,
    type ThemeSelection,
} from './themeProfileRuntime';
import { parseThemeProfilesLocalState, setActiveThemeProfileForMode } from './themeProfilePersistence';
import type { ThemeProfilesLocalStateV1 } from './themeProfileTypes';

const profileState: ThemeProfilesLocalStateV1 = {
    activeProfileIds: { light: 'ocean', dark: 'ocean' },
    profiles: [{
        schemaVersion: 1,
        id: 'ocean',
        name: 'Ocean',
        createdAt: '2026-05-11T00:00:00.000Z',
        updatedAt: '2026-05-11T00:00:00.000Z',
        base: { light: 'light', dark: 'dark' },
        overrides: {
            light: { 'background.canvas': '#fafafa' },
            dark: { 'background.canvas': '#0a0a0a' },
        },
    }],
};

const pairedProfileState = {
    activeProfileIds: {
        light: 'paper',
        dark: 'noir',
    },
    profiles: [
        {
            schemaVersion: 1,
            id: 'paper',
            name: 'Paper',
            createdAt: '2026-05-11T00:00:00.000Z',
            updatedAt: '2026-05-11T00:00:00.000Z',
            base: { light: 'light', dark: 'dark' },
            overrides: {
                light: { 'background.canvas': '#f8f6ef' },
                dark: { 'background.canvas': '#101010' },
            },
        },
        {
            schemaVersion: 1,
            id: 'noir',
            name: 'Noir',
            createdAt: '2026-05-11T00:00:00.000Z',
            updatedAt: '2026-05-11T00:00:00.000Z',
            base: { light: 'light', dark: 'dark' },
            overrides: {
                light: { 'background.canvas': '#eeeeee' },
                dark: { 'background.canvas': '#08090a' },
            },
        },
    ],
} as unknown as ThemeProfilesLocalStateV1;

describe('theme profile runtime', () => {
    it('falls back to canonical base themes when startup effective theme resolution fails', () => {
        const result = resolveThemeRuntimeStartupThemes({
            themeProfiles: profileState,
            themePreference: 'light',
            systemTheme: 'light',
            resolveThemes: () => {
                throw new Error('resolver failed');
            },
        });

        expect(result.themes.light).toBe(lightTheme);
        expect(result.themes.dark).toBe(darkTheme);
        expect(result.backgroundColor).toBe(lightTheme.colors.background.canvas);
    });

    it('falls back to canonical base themes when startup background resolution fails', () => {
        const brokenTheme = {
            ...lightTheme,
            colors: {
                ...lightTheme.colors,
                background: undefined,
            },
        } as unknown as Theme;

        const result = resolveThemeRuntimeStartupThemes({
            themeProfiles: profileState,
            themePreference: 'light',
            systemTheme: 'light',
            resolveThemes: () => ({
                light: brokenTheme,
                dark: darkTheme,
            }),
        });

        expect(result.themes.light).toBe(lightTheme);
        expect(result.themes.dark).toBe(darkTheme);
        expect(result.backgroundColor).toBe(lightTheme.colors.background.canvas);
    });

    it('resolves startup themes from the active custom profile before runtime configuration', () => {
        const themes = resolveThemeRuntimeThemes(profileState);

        expect(themes.light.colors.background.canvas).toBe('#fafafa');
        expect(themes.dark.colors.background.canvas).toBe('#0a0a0a');
    });

    it('resolves light and dark runtime themes from independent active profile selections', () => {
        const themes = resolveThemeRuntimeThemes(pairedProfileState);

        expect(themes.light.colors.background.canvas).toBe('#f8f6ef');
        expect(themes.dark.colors.background.canvas).toBe('#08090a');
    });

    it('resolves startup themes from active built-in presets without requiring a stored profile', () => {
        const themes = resolveThemeRuntimeThemes({
            activeProfileIds: { light: 'printLight', dark: 'boldDark' },
            profiles: [],
        });

        expect(themes.light).toBe(builtInTheme('printLight'));
        expect(themes.dark).toBe(builtInTheme('boldDark'));
    });

    it.each([
        ['a theme that is no longer built in', 'tokyoNight'],
        ['the default theme of an earlier version', 'claudeCodeDark'],
        ['the bare base theme, once a choice of its own', null],
        ['an own theme that is not on the device', 'theme_deleted'],
    ])('shows the default theme for a mode in which the device has stored %s', (_case, storedId) => {
        const stored = (activeProfileIds: { light: string | null; dark: string | null }) => (
            resolveThemeRuntimeThemes(parseThemeProfilesLocalState({ activeProfileIds, profiles: [] }).state)
        );

        const neither = stored({ light: storedId, dark: storedId });
        expect(neither.light).toBe(builtInTheme('terminalLight'));
        expect(neither.dark).toBe(builtInTheme('terminalDark'));

        const onlyLight = stored({ light: 'printLight', dark: storedId });
        expect(onlyLight.light).toBe(builtInTheme('printLight'));
        expect(onlyLight.dark).toBe(builtInTheme('terminalDark'));
    });

    it('uses adaptive system mode to choose the effective root background', () => {
        const themes = resolveThemeRuntimeThemes(profileState);

        expect(resolveEffectiveThemeRuntimeBackground({
            themes,
            themePreference: 'adaptive',
            systemTheme: 'dark',
        })).toBe('#0a0a0a');
    });

    it('updates both registered Unistyles themes on web when applying a profile', () => {
        const updateTheme = vi.fn();
        const setAdaptiveThemes = vi.fn();
        const setTheme = vi.fn();
        const setRootViewBackgroundColor = vi.fn();

        applyThemeRuntimeSelection({
            themePreference: 'dark',
            themeProfiles: profileState,
            systemTheme: 'light',
            platform: 'web',
            unistylesRuntime: {
                updateTheme,
                setAdaptiveThemes,
                setTheme,
                setRootViewBackgroundColor,
            },
            setSystemBackgroundColor: vi.fn(),
        });

        expect(updateTheme).toHaveBeenCalledWith('light', expect.any(Function));
        expect(updateTheme).toHaveBeenCalledWith('dark', expect.any(Function));
        expect(setAdaptiveThemes).toHaveBeenCalledWith(false);
        expect(setTheme).toHaveBeenCalledWith('dark');
        expect(setRootViewBackgroundColor).toHaveBeenCalledWith('#0a0a0a');
    });

    it('updates only the visual Unistyles theme on native when applying a profile', () => {
        const updateTheme = vi.fn();
        const setAdaptiveThemes = vi.fn();
        const setTheme = vi.fn();
        const setRootViewBackgroundColor = vi.fn();
        const recordBreadcrumb = vi.fn();

        applyThemeRuntimeSelection({
            themePreference: 'dark',
            themeProfiles: profileState,
            systemTheme: 'light',
            platform: 'ios',
            unistylesRuntime: {
                updateTheme,
                setAdaptiveThemes,
                setTheme,
                setRootViewBackgroundColor,
            },
            setSystemBackgroundColor: vi.fn(),
            recordBreadcrumb,
        });

        expect(updateTheme).toHaveBeenCalledTimes(1);
        expect(updateTheme).toHaveBeenCalledWith('dark', expect.any(Function));
        expect(setAdaptiveThemes).toHaveBeenCalledWith(false);
        expect(setTheme).toHaveBeenCalledWith('dark');
        expect(setRootViewBackgroundColor).toHaveBeenCalledWith('#0a0a0a');
        expect(recordBreadcrumb).toHaveBeenCalledWith(expect.objectContaining({
            phase: 'update-visual-theme',
            visualTheme: 'dark',
            platform: 'ios',
        }));
    });

    it('updates both registered Unistyles themes on native when adaptive mode can switch visual themes later', () => {
        const updateTheme = vi.fn();
        const setAdaptiveThemes = vi.fn();
        const setTheme = vi.fn();
        const setRootViewBackgroundColor = vi.fn();

        applyThemeRuntimeSelection({
            themePreference: 'adaptive',
            themeProfiles: pairedProfileState,
            systemTheme: 'light',
            platform: 'ios',
            unistylesRuntime: {
                updateTheme,
                setAdaptiveThemes,
                setTheme,
                setRootViewBackgroundColor,
            },
            setSystemBackgroundColor: vi.fn(),
        });

        expect(updateTheme).toHaveBeenCalledWith('light', expect.any(Function));
        expect(updateTheme).toHaveBeenCalledWith('dark', expect.any(Function));
        expect(setAdaptiveThemes).toHaveBeenCalledWith(true);
        expect(setTheme).not.toHaveBeenCalled();
        expect(setRootViewBackgroundColor).toHaveBeenCalledWith('#f8f6ef');
    });

    it('falls back to canonical base themes when profile resolution fails during application', () => {
        const updateTheme = vi.fn();
        const setRootViewBackgroundColor = vi.fn();

        applyThemeRuntimeSelection({
            themePreference: 'light',
            themeProfiles: profileState,
            systemTheme: 'light',
            resolveThemes: () => {
                throw new Error('resolver failed');
            },
            unistylesRuntime: {
                updateTheme,
                setAdaptiveThemes: vi.fn(),
                setTheme: vi.fn(),
                setRootViewBackgroundColor,
            },
            setSystemBackgroundColor: vi.fn(),
        });

        const firstLightUpdater = updateTheme.mock.calls.find(([themeName]) => themeName === 'light')?.[1];

        expect(typeof firstLightUpdater).toBe('function');
        expect(firstLightUpdater?.(profileState)).toBe(lightTheme);
        expect(setRootViewBackgroundColor).toHaveBeenCalledWith(lightTheme.colors.background.canvas);
    });

    it('reapplies canonical base themes when runtime theme application fails after custom themes resolve', () => {
        const updateTheme = vi.fn();
        const setRootViewBackgroundColor = vi.fn();
        const setAdaptiveThemes = vi.fn(() => {
            throw new Error('runtime failed');
        });

        const result = applyThemeRuntimeSelection({
            themePreference: 'dark',
            themeProfiles: profileState,
            systemTheme: 'dark',
            unistylesRuntime: {
                updateTheme,
                setAdaptiveThemes,
                setTheme: vi.fn(),
                setRootViewBackgroundColor,
            },
            setSystemBackgroundColor: vi.fn(),
        });

        expect(result.light).toBe(lightTheme);
        expect(result.dark).toBe(darkTheme);
        expect(updateTheme).toHaveBeenCalledWith('dark', expect.any(Function));
        expect(updateTheme).toHaveBeenCalledTimes(2);
        const finalDarkUpdater = updateTheme.mock.calls.filter(([themeName]) => themeName === 'dark').at(-1)?.[1];
        expect(finalDarkUpdater?.(profileState)).toBe(darkTheme);
    });

    const selection = (overrides: Partial<ThemeSelection> = {}): ThemeSelection => ({
        themePreference: 'light',
        themeProfiles: profileState,
        ...overrides,
    });

    it('saves a change and shows it, both inside the theme transition', async () => {
        const saveSelection = vi.fn();
        const applySelection = vi.fn();
        const setStatusBarStyle = vi.fn();
        let runMutation = () => {};
        const runThemePreferenceChange = vi.fn(async (input: ThemePreferenceChangeInput) => {
            runMutation = input.mutation;
        });
        const next = selection({ themePreference: 'dark' });

        await changeThemeSelection({
            change: (current) => ({ ...current, themePreference: 'dark' }),
            loadSelection: () => selection(),
            saveSelection,
            animate: true,
            reduceMotion: false,
            systemTheme: 'light',
            platform: 'web',
            runThemePreferenceChange,
            applySelection,
            setStatusBarStyle,
        });

        expect(runThemePreferenceChange).toHaveBeenCalledWith(expect.objectContaining({
            currentPreference: 'light',
            nextPreference: 'dark',
            forceAnimate: true,
            reduceMotion: false,
        }));
        expect(saveSelection).not.toHaveBeenCalled();

        runMutation();

        expect(saveSelection).toHaveBeenCalledWith(next);
        expect(applySelection).toHaveBeenCalledWith({ ...next, systemTheme: 'light' });
        expect(setStatusBarStyle).toHaveBeenCalledWith('light', true);
    });

    it('keeps an earlier choice whose transition had not got to its turn yet', async () => {
        let current = selection({ themeProfiles: { activeProfileIds: { light: null, dark: null }, profiles: [] } });
        const waiting: Array<() => void> = [];
        const change = (mode: 'light' | 'dark', id: string) => changeThemeSelection({
            change: (latest) => ({ ...latest, themeProfiles: setActiveThemeProfileForMode(latest.themeProfiles, mode, id) }),
            loadSelection: () => current,
            saveSelection: (next) => { current = next; },
            animate: true,
            reduceMotion: false,
            systemTheme: 'light',
            platform: 'web',
            runThemePreferenceChange: async (input) => { waiting.push(input.mutation); },
            applySelection: vi.fn(),
            setStatusBarStyle: vi.fn(),
        });

        await change('light', 'printLight');
        await change('dark', 'boldDark');
        waiting.forEach((mutation) => mutation());

        expect(current.themeProfiles.activeProfileIds).toEqual({ light: 'printLight', dark: 'boldDark' });
    });

    it.each([
        ['the device asks for less motion', { animate: true, reduceMotion: true }],
        ['the change is not to be animated', { animate: false, reduceMotion: false }],
    ])('has made the change when it returns, if %s', (_case, motion) => {
        const saveSelection = vi.fn();
        const applySelection = vi.fn();

        void changeThemeSelection({
            change: (current) => ({ ...current, themeProfiles: setActiveThemeProfileForMode(current.themeProfiles, 'light', null) }),
            loadSelection: () => selection(),
            saveSelection,
            systemTheme: 'light',
            platform: 'web',
            applySelection,
            setStatusBarStyle: vi.fn(),
            ...motion,
        });

        expect(saveSelection).toHaveBeenCalledOnce();
        expect(applySelection).toHaveBeenCalledOnce();
    });
});
