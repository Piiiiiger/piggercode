import { describe, expect, it } from 'vitest';

import { darkTheme, lightTheme } from '@/theme';
import { BUILT_IN_THEME_PROFILES } from './builtInThemeProfiles';
import type { ThemeProfileMode, ThemeProfileV1 } from './themeProfileTypes';
import { clearEffectiveThemeCache, resolveThemeProfile } from './resolveThemeProfile';

const profile = (overrides: ThemeProfileV1['overrides'], updatedAt = '2026-05-11T00:00:00.000Z'): ThemeProfileV1 => ({
    schemaVersion: 1,
    id: 'profile_test',
    name: 'Test profile',
    createdAt: '2026-05-11T00:00:00.000Z',
    updatedAt,
    base: { light: 'light', dark: 'dark' },
    overrides,
});

const builtInTheme = (presetId: string) => resolveThemeProfile({
    mode: presetId.endsWith('Dark') ? 'dark' : 'light',
    profile: BUILT_IN_THEME_PROFILES.find((entry) => entry.presetId === presetId)!.profile,
});

describe('resolveThemeProfile', () => {
    it('preserves canonical visual values when no profile is active', () => {
        expect(resolveThemeProfile({ mode: 'light', profile: null })).toBe(lightTheme);
        expect(resolveThemeProfile({ mode: 'dark', profile: null })).toBe(darkTheme);
    });

    it.each(['light', 'dark'] as const)('keeps the default selected radio visible in %s themes', (mode) => {
        for (const activeProfile of [null, ...BUILT_IN_THEME_PROFILES.map((definition) => definition.profile)]) {
            const effective = resolveThemeProfile({ mode, profile: activeProfile });
            expect(effective.colors.radio.dot).toBe(effective.colors.radio.active);
        }
    });

    it('follows the active radio ink unless the profile supplies a valid explicit dot', () => {
        const resolve = (dot: string | undefined) => resolveThemeProfile({
            mode: 'dark',
            profile: profile({
                light: {},
                dark: {
                    'control.radio.active': '#ABCDEF',
                    ...(dot === undefined ? {} : { 'control.radio.dot': dot }),
                },
            }),
        });

        expect(resolve(undefined).colors.radio.dot).toBe('#ABCDEF');
        expect(resolve('red').colors.radio.dot).toBe('#ABCDEF');
        expect(resolve('#123456').colors.radio.dot).toBe('#123456');
        // An explicit value equal to the base default is still an authored choice.
        expect(resolve(darkTheme.colors.radio.dot).colors.radio.dot).toBe(darkTheme.colors.radio.dot);
    });

    it('gives cards, menus and dialogs the lines of a look that draws in lines, and leaves them alone in the others', () => {
        const { shadowLevels, glass, border } = builtInTheme('boldDark').colors;
        for (const level of [1, 2, 3, 4, 5, 6] as const) expect(shadowLevels[level].boxShadow).toContain(border.surface);
        expect(glass.castShadow).toBe(shadowLevels[4].boxShadow);
        expect(builtInTheme('floatingDark').colors.shadowLevels).toEqual(darkTheme.colors.shadowLevels);
        expect(builtInTheme('calmLight').colors.shadowLevels).toEqual(lightTheme.colors.shadowLevels);
    });

    it('makes what floats over a page a menu where a look has no glass: nothing shows through, and a line around it', () => {
        for (const presetId of ['terminalDark', 'terminalLight', 'printDark', 'printLight', 'pixelDark', 'pixelLight', 'boldDark', 'boldLight']) {
            const { glass, surface, border } = builtInTheme(presetId).colors;
            expect([glass.webBlurTint, glass.border], presetId).toEqual([surface.elevated, border.modal]);
        }
        expect(builtInTheme('floatingDark').colors.glass).toMatchObject({ webBlurTint: darkTheme.colors.glass.webBlurTint, border: darkTheme.colors.glass.border });
    });

    it('applies valid overrides to light and dark separately and falls back for missing tokens', () => {
        const effectiveLight = resolveThemeProfile({
            mode: 'light',
            profile: profile({
                light: { 'background.canvas': '#fafafa', 'surface.base': '#eeeeee' },
                dark: { 'background.canvas': '#0A0A0B' },
            }),
        });
        const effectiveDark = resolveThemeProfile({
            mode: 'dark',
            profile: profile({
                light: { 'background.canvas': '#fafafa' },
                dark: { 'background.canvas': '#0A0A0B' },
            }),
        });

        expect(effectiveLight.colors.background.canvas).toBe('#fafafa');
        expect(effectiveLight.colors.surface.base).toBe('#eeeeee');
        expect(effectiveLight.colors.text.primary).toBe(lightTheme.colors.text.primary);
        expect(effectiveDark.colors.background.canvas).toBe('#0A0A0B');
        expect(effectiveDark.colors.surface.base).toBe(darkTheme.colors.surface.base);
    });

    it('ignores unknown token ids and invalid color values without mutating base themes', () => {
        const beforeCanvas = lightTheme.colors.background.canvas;
        const effective = resolveThemeProfile({
            mode: 'light',
            profile: profile({
                light: {
                    'background.canvas': '#fefefe',
                    'unknown.token': '#111111',
                    'surface.base': 'red',
                },
                dark: {},
            }),
        });

        expect(effective.colors.background.canvas).toBe('#fefefe');
        expect(effective.colors.surface.base).toBe(lightTheme.colors.surface.base);
        expect(lightTheme.colors.background.canvas).toBe(beforeCanvas);
    });

    it('derives linked color recipes after overrides are applied', () => {
        const effective = resolveThemeProfile({
            mode: 'light',
            profile: profile({
                light: {
                    'control.button.primary.background': '#123456',
                    'control.button.primary.foreground': '#FEDCBA',
                    'control.fab.background': '#654321',
                    'control.fab.backgroundPressed': '#765432',
                    'control.segmentedControl.activeBackground': '#ABCDEF',
                },
                dark: {},
            }),
        });

        expect(effective.colors.button.primary.gradient.colors).toEqual(['#123456', '#123456']);
        expect(effective.colors.fab.gradient.colors).toEqual(['#654321', '#765432']);
        expect(effective.colors.segmentedControl.activeGradient.colors).toEqual(['#ABCDEF', '#ABCDEF']);
    });

    it('derives internal feed card surfaces from the active elevated surface', () => {
        const effective = resolveThemeProfile({
            mode: 'dark',
            profile: profile({
                light: {},
                dark: {
                    'surface.elevated': '#10131A',
                },
            }),
        });

        expect(effective.colors.feed.card.background).toBe(effective.colors.surface.elevated);
        expect(effective.colors.feed.card.background).not.toBe(darkTheme.colors.feed.card.background);
    });

    it('paints the composer and glass panels of a dark theme in its own elevated tone and keeps them white in a light one', () => {
        const overrides = { 'surface.elevated': '#10131A' };
        const glass = (mode: 'light' | 'dark') => resolveThemeProfile({
            mode,
            profile: profile({ light: overrides, dark: overrides }),
        }).colors.glass;

        expect(glass('dark')).toMatchObject({ composerSurface: '#10131A', panelSurface: '#10131A' });
        expect(glass('light')).toEqual(lightTheme.colors.glass);
    });

    it('derives connection status colors from public state overrides', () => {
        const effective = resolveThemeProfile({
            mode: 'light',
            profile: profile({
                light: {
                    'state.success.foreground': '#101010',
                    'state.warning.foreground': '#202020',
                    'state.info.foreground': '#303030',
                    'state.neutral.foreground': '#404040',
                    'state.danger.foreground': '#505050',
                },
                dark: {},
            }),
        });

        expect(effective.colors.status.connected).toBe('#101010');
        expect(effective.colors.status.actionRequired).toBe('#202020');
        expect(effective.colors.status.connecting).toBe('#303030');
        expect(effective.colors.status.default).toBe('#404040');
        expect(effective.colors.status.disconnected).toBe('#404040');
        expect(effective.colors.status.error).toBe('#505050');
    });

    it('preserves canonical color recipes when an active profile has no overrides', () => {
        const effectiveLight = resolveThemeProfile({
            mode: 'light',
            profile: profile({ light: {}, dark: {} }),
        });
        const effectiveDark = resolveThemeProfile({
            mode: 'dark',
            profile: profile({ light: {}, dark: {} }),
        });

        expect(effectiveLight.colors.button.primary.gradient.colors).toEqual(lightTheme.colors.button.primary.gradient.colors);
        expect(effectiveLight.colors.fab.gradient.colors).toEqual(lightTheme.colors.fab.gradient.colors);
        expect(effectiveLight.colors.status).toEqual(lightTheme.colors.status);
        expect(effectiveDark.colors.button.primary.gradient.colors).toEqual(darkTheme.colors.button.primary.gradient.colors);
        expect(effectiveDark.colors.fab.gradient.colors).toEqual(darkTheme.colors.fab.gradient.colors);
        expect(effectiveDark.colors.status).toEqual(darkTheme.colors.status);
    });

    it('gives the theme the skin of its profile, also when only the skin differs from one resolved before', () => {
        const plain = profile({ light: {}, dark: { 'background.canvas': '#0A0A0B' } });

        expect(lightTheme.skin).toBe('standard');
        expect(darkTheme.skin).toBe('standard');
        expect(resolveThemeProfile({ mode: 'dark', profile: plain }).skin).toBe('standard');
        expect(resolveThemeProfile({ mode: 'dark', profile: { ...plain, skin: 'terminal' } }).skin).toBe('terminal');
        expect(resolveThemeProfile({ mode: 'light', profile: { ...plain, skin: 'terminal' } }).skin).toBe('terminal');
    });

    it('draws the terminal on the page color and in the page ink unless the profile names its own', () => {
        const resolve = (overrides: Record<string, string>) => resolveThemeProfile({
            mode: 'light',
            profile: profile({ light: { 'surface.base': '#F3F1E7', 'surface.selected': '#E0DCC9', 'text.primary': '#23281F', ...overrides }, dark: {} }),
        }).colors.terminalScreen;

        expect(resolve({})).toEqual({ background: '#F3F1E7', foreground: '#23281F', cursor: '#23281F', selection: '#E0DCC9' });
        expect(resolve({ 'terminalScreen.background': '#141816', 'terminalScreen.foreground': '#D5E0DB' })).toEqual({
            background: '#141816',
            foreground: '#D5E0DB',
            // The cursor is drawn in the terminal's ink wherever that comes from.
            cursor: '#D5E0DB',
            selection: '#E0DCC9',
        });
        expect(resolve({ 'terminalScreen.cursor': '#7FD99A', 'terminalScreen.selection': '#343438' })).toMatchObject({ cursor: '#7FD99A', selection: '#343438' });
    });

    it('draws the knob of a switch that is off as the one for "on" where its own does not show on the track', () => {
        const offKnob = (mode: ThemeProfileMode, colors: Readonly<{ page?: string; track: string; off: string; on: string }>) => {
            const overrides = {
                ...(colors.page ? { 'surface.base': colors.page } : null),
                'control.switch.track.inactive': colors.track,
                'control.switch.thumb.inactive': colors.off,
                'control.switch.thumb.active': colors.on,
            };
            return resolveThemeProfile({ mode, profile: profile({ light: {}, dark: {}, [mode]: overrides }) }).colors.switch.thumb.inactive;
        };

        expect(offKnob('dark', { track: '#666666', off: '#666666', on: '#FFFFFF' })).toBe('#FFFFFF');
        // A track that lets the page through is as dark as the page makes it.
        expect(offKnob('dark', { page: '#21222C', track: '#44475A75', off: '#6272A4', on: '#F8F8F2' })).toBe('#F8F8F2');
        expect(offKnob('dark', { track: '#444444', off: 'transparent', on: '#FFFFFF' })).toBe('#FFFFFF');

        expect(offKnob('dark', { track: '#2C313A', off: '#ABB2BF', on: '#FFFFFF' })).toBe('#ABB2BF');
        // Neither shows well: the one that shows better.
        expect(offKnob('light', { track: '#EBF0F4', off: '#8C959F', on: '#FFFFFF' })).toBe('#8C959F');
    });

    it('caches effective themes by mode, profile id, updated timestamp, and override hash', () => {
        clearEffectiveThemeCache();
        const firstProfile = profile({ light: { 'background.canvas': '#fafafa' }, dark: {} });
        const sameProfile = profile({ light: { 'background.canvas': '#fafafa' }, dark: {} });
        const changedProfile = profile({ light: { 'background.canvas': '#eeeeee' }, dark: {} });

        const first = resolveThemeProfile({ mode: 'light', profile: firstProfile });
        const second = resolveThemeProfile({ mode: 'light', profile: sameProfile });
        const third = resolveThemeProfile({ mode: 'light', profile: changedProfile });

        expect(second).toBe(first);
        expect(third).not.toBe(first);
        expect(third.colors.background.canvas).toBe('#eeeeee');
    });
});
