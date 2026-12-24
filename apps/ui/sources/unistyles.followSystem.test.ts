// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { UnistylesRuntime as RuntimeType, StyleSheet as StyleSheetType } from 'react-native-unistyles';

import { DEFAULT_THEME_PROFILES_LOCAL_STATE } from './theme/profiles/themeProfilePersistence';

type Scheme = 'light' | 'dark';

/** The library's own web code: the test setup replaces the package with a stand-in that follows nothing. */
const importUnistylesForWeb = async (): Promise<{ StyleSheet: typeof StyleSheetType; UnistylesRuntime: typeof RuntimeType }> => (
    await import(join(dirname(createRequire(import.meta.url).resolve('react-native-unistyles/package.json')), 'lib/module/web/index.js'))
);

/**
 * The browser's side, as Chromium before 162 does it (crbug.com/592283575): a media query list takes in the new state as
 * soon as a script reads it, and when the browser reports a switch, it tells only the lists that still hold the old one.
 */
const installSystemScheme = (initial: Scheme) => {
    let scheme = initial;
    const lists: SystemSchemeList[] = [];
    class SystemSchemeList extends EventTarget {
        private stored: boolean;

        constructor(readonly media: string) {
            super();
            this.stored = this.evaluate();
        }

        get matches(): boolean {
            this.stored = this.evaluate();
            return this.stored;
        }

        report(): void {
            const before = this.stored;
            if (this.matches !== before) this.dispatchEvent(Object.assign(new Event('change'), { matches: this.stored }));
        }

        private evaluate(): boolean {
            return this.media === `(prefers-color-scheme: ${scheme})`;
        }
    }
    vi.stubGlobal('matchMedia', (media: string) => {
        const list = new SystemSchemeList(media);
        lists.push(list);
        return list;
    });
    return {
        switchTo: (next: Scheme) => { scheme = next; },
        report: () => { [...lists].forEach((list) => list.report()); },
    };
};

describe('following the system on the web', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('shows the new colors when a render reads the switch before the browser reports it', async () => {
        vi.resetModules();
        const system = installSystemScheme('light');
        vi.doMock('react-native', async () => {
            const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
            return await createReactNativeWebMock({ Appearance: { getColorScheme: () => 'light' } });
        });
        vi.doMock('./sync/domains/state/persistence', () => ({
            loadThemeRuntimeLocalState: () => ({ themePreference: 'adaptive', themeProfiles: DEFAULT_THEME_PROFILES_LOCAL_STATE }),
        }));
        vi.doMock('expo-system-ui', () => ({ setBackgroundColorAsync: vi.fn(async () => {}) }));
        const unistyles = await importUnistylesForWeb();
        vi.doMock('react-native-unistyles', () => unistyles);
        await import('./unistyles.web');

        const shown: Scheme[] = [];
        unistyles.StyleSheet.addChangeListener(() => { shown.push(unistyles.UnistylesRuntime.getTheme().dark ? 'dark' : 'light'); });
        for (const next of ['dark', 'light'] as const) {
            system.switchTo(next);
            void unistyles.UnistylesRuntime.colorScheme; // every render reads it
            system.report();
        }

        expect(shown).toEqual(['dark', 'light']);
    });
});
