import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderSettingsView, standardCleanup } from '@/dev/testkit';
import { installSessionSettingsEntryModuleMocks, resetSessionSettingsEntryState, sessionSettingsEntryState } from './sessionSettingsEntryTestHelpers';

const testGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
testGlobal.IS_REACT_ACT_ENVIRONMENT = true;

const shared = vi.hoisted(() => ({
    settingsState: {
        themePreference: 'light',
        uiFontScale: 1,
        uiItemDensity: 'comfortable',
        uiMultiPanePanelsEnabled: true,
        detailsPaneTabsBehavior: 'preview',
        avatarStyle: 'gradient',
        showFlavorIcons: true,
        preferredLanguage: null,
        themeProfiles: { activeProfileIds: { light: null, dark: null }, profiles: [] },
    } as Record<string, unknown>,
}));

type MutableSettingHook = (key: string) => [unknown, (next: unknown) => void];

const createMutableSettingHook = (settingsState: Record<string, unknown>): MutableSettingHook => {
    return (key: string) => [
        Object.prototype.hasOwnProperty.call(settingsState, key) ? settingsState[key] : null,
        (next: unknown) => {
            settingsState[key] = next;
        },
    ];
};

installSessionSettingsEntryModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Appearance: { getColorScheme: () => 'light' },
        });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    accent: { blue: '#00f', orange: '#f90', indigo: '#6366f1' },
                    status: { connecting: '#09f' },
                },
            },
        });
    },
    textModule: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return {
            ...createTextModuleMock(),
            getLanguageNativeName: () => 'English',
            SUPPORTED_LANGUAGES: { en: true },
        };
    },
    storageModule: async (importOriginal) => {
        const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        const mutableSetting = createMutableSettingHook(shared.settingsState);
        return createStorageModuleMock({
            importOriginal,
            overrides: {
                useSettingMutable: mutableSetting as typeof import('@/sync/domains/state/storage')['useSettingMutable'],
                useLocalSettingMutable: mutableSetting as typeof import('@/sync/domains/state/storage')['useLocalSettingMutable'],
            },
        });
    },
    useDeviceType: 'desktop',
});

vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }));

afterEach(() => {
    standardCleanup();
    resetSessionSettingsEntryState();
    shared.settingsState.themePreference = 'light';
    shared.settingsState.themeProfiles = { activeProfileIds: { light: null, dark: null }, profiles: [] };
});

describe('Appearance settings theme', () => {
    const renderAppearance = async () => {
        const mod = await import('@/app/(app)/settings/appearance');
        return await renderSettingsView(React.createElement(mod.default), { flushOptions: { cycles: 0 } });
    };
    const storeRowDetail = (screen: Awaited<ReturnType<typeof renderAppearance>>): unknown => (
        screen.findByTestId('settings-appearance-themeProfiles')?.props.detail
    );
    const pair = (id: string) => `settingsAppearance.themeProfiles.pairs.${id}`;
    const mode = (id: string) => `settingsAppearance.themeOptions.${id}`;

    it('leaves choosing a theme and its mode to the theme store', async () => {
        for (const themePreference of ['light', 'adaptive']) {
            shared.settingsState.themePreference = themePreference;
            const screen = await renderAppearance();

            const themeDropdowns = screen.findAllByType('DropdownMenu' as any)
                .filter((node: any) => node.props.items.some((item: any) => ['adaptive', 'light', 'dark'].includes(item.id)));
            expect(themeDropdowns.length).toBe(0);

            await act(async () => {
                screen.pressByTestId('settings-appearance-themeProfiles');
            });
            expect(sessionSettingsEntryState.routerPushSpy).toHaveBeenLastCalledWith('/settings/appearance/themes');
        }
    });

    it('names the theme in use and the mode on the row that opens the store', async () => {
        shared.settingsState.themePreference = 'dark';
        shared.settingsState.themeProfiles = { activeProfileIds: { light: null, dark: 'calmDark' }, profiles: [] };
        expect(storeRowDetail(await renderAppearance())).toBe(`${pair('calm')} · ${mode('dark')}`);

        shared.settingsState.themePreference = 'adaptive';
        expect(storeRowDetail(await renderAppearance())).toBe(`${pair('calm')} / ${pair('original')} · ${mode('adaptive')}`);

        shared.settingsState.themeProfiles = { activeProfileIds: { light: 'calmLight', dark: 'calmDark' }, profiles: [] };
        expect(storeRowDetail(await renderAppearance())).toBe(`${pair('calm')} · ${mode('adaptive')}`);
    });
});
