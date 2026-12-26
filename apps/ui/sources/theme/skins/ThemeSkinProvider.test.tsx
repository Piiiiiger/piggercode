import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';

import { renderScreen } from '@/dev/testkit';
import { darkTheme, type Theme } from '@/theme';
import { getBuiltInThemeProfileDefinition } from '@/theme/profiles/builtInThemeProfiles';
import { resolveThemeProfile } from '@/theme/profiles/resolveThemeProfile';

import { PIXEL_FONT_FAMILY as PIXEL_FAMILY } from './pixelFont';
import type { ThemeSkin } from './themeSkin';
import { useThemeSkin } from './ThemeSkinContext';

const active = vi.hoisted(() => ({ theme: null as unknown, OS: 'web', scale: 2, loadFont: vi.fn<(map: Record<string, unknown>) => Promise<void>>() }));

vi.mock('react-native-unistyles', async (importOriginal) => ({
    ...await importOriginal<Record<string, unknown>>(),
    useUnistyles: () => ({ theme: active.theme }),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            get OS() {
                return active.OS;
            },
            select: (options: Record<string, unknown>) => options[active.OS] ?? options.default,
        },
        useWindowDimensions: () => ({ width: 1440, height: 900, scale: active.scale, fontScale: 1 }),
    });
});

vi.mock('expo-font', () => ({ loadAsync: active.loadFont }));

const builtIn = (presetId: 'terminalDark' | 'pixelDark'): Theme => resolveThemeProfile({ mode: 'dark', profile: getBuiltInThemeProfileDefinition(presetId)!.profile });
const TERMINAL = builtIn('terminalDark');
const PIXEL = builtIn('pixelDark');

describe('ThemeSkinProvider on the web', () => {
    let page: { dataset: Record<string, string | undefined> };

    beforeEach(() => {
        page = { dataset: {} };
        vi.stubGlobal('document', { documentElement: page });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('marks the page for what a skin changes on all of it, square corners and pictures without soft edges, until the next theme', async () => {
        const { ThemeSkinProvider } = await import('./ThemeSkinProvider');
        active.theme = darkTheme;
        const screen = await renderScreen(<ThemeSkinProvider />);
        expect(page.dataset).toEqual({});

        active.theme = TERMINAL;
        await screen.update(<ThemeSkinProvider />);
        expect(page.dataset).toEqual({ happyCorners: 'square' });

        active.theme = PIXEL;
        await screen.update(<ThemeSkinProvider />);
        expect(page.dataset).toEqual({ happyCorners: 'square', happyPixelArt: 'true' });

        active.theme = darkTheme;
        await screen.update(<ThemeSkinProvider />);
        expect(page.dataset).toEqual({});
    });
});

describe('the font a skin brings along', () => {
    let skin: ThemeSkin;
    function Reader() {
        skin = useThemeSkin();
        return null;
    }

    beforeEach(() => {
        active.OS = 'android';
        active.scale = 2;
        active.loadFont.mockReset();
    });

    afterEach(() => {
        active.OS = 'web';
    });

    it('is loaded when the skin is put to use, and the text keeps the app\'s own font until it is there', async () => {
        const { ThemeSkinProvider } = await import('./ThemeSkinProvider');
        let arrive = () => {};
        active.loadFont.mockImplementation(() => new Promise((resolve) => { arrive = resolve; }));
        active.theme = TERMINAL;
        const page = () => <ThemeSkinProvider><Reader /></ThemeSkinProvider>;
        const screen = await renderScreen(page());
        expect(active.loadFont).not.toHaveBeenCalled();

        active.theme = PIXEL;
        await screen.update(page());
        expect(active.loadFont.mock.calls.map(([map]) => Object.keys(map))).toEqual([[PIXEL_FAMILY]]);
        expect(skin.id).toBe('pixel');
        expect(skin.fonts).toBeNull();

        await act(async () => arrive());
        expect(skin.fonts!.regular.fontFamily).toContain(PIXEL_FAMILY);
        const loaded = skin;
        await screen.update(page());
        expect(skin).toBe(loaded);
        expect(active.loadFont).toHaveBeenCalledTimes(1);
    });

    it('is set in sizes of whole dots of the screen, also after the window moved to another one', async () => {
        const { ThemeSkinProvider } = await import('./ThemeSkinProvider');
        active.loadFont.mockResolvedValue(undefined);
        active.theme = PIXEL;
        const page = () => <ThemeSkinProvider><Reader /></ThemeSkinProvider>;
        const screen = await renderScreen(page());
        expect(skin.fontSizeStep).toBe(6);

        active.scale = 1;
        await screen.update(page());
        expect(skin.fontSizeStep).toBe(12);

        active.theme = TERMINAL;
        await screen.update(page());
        expect(skin.fontSizeStep).toBeNull();
    });
});
