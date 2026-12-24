import { Appearance } from 'react-native';
import { StyleSheet, UnistylesRuntime } from 'react-native-unistyles';

import { loadThemeRuntimeLocalState } from './sync/domains/state/persistence';
import {
    resolveThemeRuntimeStartupThemes,
    resolveThemeRuntimeVisualTheme,
} from './theme/profiles/themeProfileRuntime';

const themeRuntimeLocalState = loadThemeRuntimeLocalState();
const themePreference = themeRuntimeLocalState.themePreference;
const startupThemes = resolveThemeRuntimeStartupThemes({
    themeProfiles: themeRuntimeLocalState.themeProfiles,
    themePreference,
    systemTheme: Appearance.getColorScheme(),
});
const appThemes = startupThemes.themes;

const breakpoints = {
    xs: 0,
    sm: 300,
    md: 500,
    lg: 800,
    xl: 1200,
};

type AppThemes = typeof appThemes;
type AppBreakpoints = typeof breakpoints;

declare module 'react-native-unistyles' {
    export interface UnistylesThemes extends AppThemes {}
    export interface UnistylesBreakpoints extends AppBreakpoints {}
}

const getInitialTheme = (): 'light' | 'dark' => {
    return resolveThemeRuntimeVisualTheme(themePreference, Appearance.getColorScheme());
};

const settings =
    themePreference === 'adaptive'
        ? {
            adaptiveThemes: true,
            CSSVars: true,
        }
        : {
            initialTheme: getInitialTheme(),
            CSSVars: true,
        };

StyleSheet.configure({
    settings,
    breakpoints,
    themes: appThemes,
});

/**
 * The library reads the system's light or dark state from the two media query lists it listens on, and every render does.
 * Chromium before 162 reports no change on a list that was read between the switch and the report (crbug.com/592283575):
 * the page then keeps half of its old colors. With lists of their own for reading, nothing touches the ones listened on.
 * Can go once no Chromium before 162 is in use.
 */
const readSystemSchemeFromOwnLists = (): void => {
    const runtime = UnistylesRuntime as unknown as { lightMedia?: MediaQueryList | null; darkMedia?: MediaQueryList | null };
    if (!runtime.lightMedia || !runtime.darkMedia) return;
    runtime.lightMedia = window.matchMedia(runtime.lightMedia.media);
    runtime.darkMedia = window.matchMedia(runtime.darkMedia.media);
};

readSystemSchemeFromOwnLists();

const setRootBackgroundColor = () => {
    const color = startupThemes.backgroundColor;
    UnistylesRuntime.setRootViewBackgroundColor(color);
};

setRootBackgroundColor();
