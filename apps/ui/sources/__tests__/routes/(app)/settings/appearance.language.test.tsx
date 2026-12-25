import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderSettingsView, standardCleanup } from '@/dev/testkit';
import {
    installSessionSettingsEntryModuleMocks,
    resetSessionSettingsEntryState,
    sessionSettingsEntryState,
} from './sessionSettingsEntryTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// A device set to Chinese.
vi.mock('@/text/deviceLocales', () => ({ getDeviceLocales: () => [{ languageCode: 'zh', languageScriptCode: null }] }));
vi.mock('expo-system-ui', () => ({ setBackgroundColorAsync: vi.fn() }));

installSessionSettingsEntryModuleMocks({ textModule: () => vi.importActual('@/text') });

afterEach(() => {
    standardCleanup();
    resetSessionSettingsEntryState();
});

describe('Appearance settings language', () => {
    it.each([
        ['follows the device', null],
        ['was one the app no longer speaks', 'fr'],
    ])('names the language the app speaks when the choice %s', async (_case, preferredLanguage) => {
        sessionSettingsEntryState.settingsState = {
            avatarStyle: 'meshGradientColumns',
            showFlavorIcons: true,
            preferredLanguage,
            themePreference: 'adaptive',
            uiFontScale: 1,
            uiItemDensity: 'comfortable',
            detailsPaneTabsBehavior: 'preview',
        };
        const { default: AppearanceSettingsScreen } = await import('@/app/(app)/settings/appearance');
        const { getLanguageNativeName, t } = await import('@/text');
        const screen = await renderSettingsView(React.createElement(AppearanceSettingsScreen), { flushOptions: { cycles: 0 } });

        const language = screen.findByProps({ title: t('settingsLanguage.currentLanguage') });
        expect(language.props.detail).toContain(getLanguageNativeName('zh-Hans'));
    });
});
