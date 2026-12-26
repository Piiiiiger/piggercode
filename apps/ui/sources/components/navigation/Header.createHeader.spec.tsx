import * as React from 'react';
import type { NativeStackHeaderProps } from '@react-navigation/native-stack';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { builtInThemeSkin } from '@/dev/testkit/fixtures/themeSkinFixtures';
import { setPreferredLanguageFromSettings, t } from '@/text';
import { PageSkinContext } from '@/theme/skins/ThemeSkinContext';

import { createHeader } from './Header';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const responsiveState = vi.hoisted(() => ({
    isTablet: false,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            OS: 'web',
            select: (options: Record<string, unknown>) =>
                options.web ?? options.default ?? options.ios ?? options.android,
        },
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

vi.mock('@/utils/platform/responsive', () => ({
    useHeaderHeight: () => 44,
    useIsTablet: () => responsiveState.isTablet,
}));

vi.mock('@/components/navigation/desktopWindowChrome/DesktopWindowDragRegion', () => ({
    useDesktopWindowDragMouseProps: () => ({
        'data-tauri-drag-region': true,
    }),
}));

describe('createHeader', () => {
    beforeEach(() => {
        responsiveState.isTablet = false;
    });

    it('shows a translated accessible back button at tablet stack index one', async () => {
        responsiveState.isTablet = true;
        const navigation = {
            goBack: vi.fn(),
            getState: () => ({ index: 1 }),
        };

        setPreferredLanguageFromSettings('zh-Hans');
        const backLabel = t('common.back');
        const header = createHeader({
            options: {
                headerShown: true,
                headerTitle: 'Account',
                headerTintColor: '#111111',
                headerTitleStyle: {},
                headerShadowVisible: false,
                headerTransparent: false,
                headerStyle: {},
            },
            route: { key: 'settings-account', name: 'settings/account' },
            navigation,
            back: { title: 'Settings' },
        } as unknown as NativeStackHeaderProps);

        const screen = await renderScreen(header as React.ReactElement);
        const backButtons = screen.findAllByType('Pressable');

        expect(backButtons).toHaveLength(1);
        try {
            expect(backButtons[0]?.props.accessibilityRole).toBe('button');
            expect(backButtons[0]?.props.accessibilityLabel).toBe(backLabel);
            backButtons[0]?.props.onPress();
            expect(navigation.goBack).toHaveBeenCalledOnce();
        } finally {
            setPreferredLanguageFromSettings(null);
        }
    });

    it('stands on the top line of its page\'s frame, as wide as the page, in a skin that frames pages', async () => {
        const { page } = builtInThemeSkin('terminalDark').window!;
        const header = createHeader({
            options: { headerShown: true, title: 'Account', headerTitleStyle: {}, headerShadowVisible: false, headerStyle: { backgroundColor: '#123456' } },
            route: { key: 'settings-account', name: 'settings/account' },
            navigation: { goBack: vi.fn() },
            back: undefined,
        } as unknown as NativeStackHeaderProps) as React.ReactElement;
        const style = (node: { props: { style?: unknown } } | null) => Object.assign({}, ...[node?.props.style].flat(Infinity as 1).filter(Boolean) as object[]);
        const screen = await renderScreen(<PageSkinContext.Provider value={null}>{header}</PageSkinContext.Provider>);
        expect(screen.findByTestId('page-bar-line')).toBeNull();
        expect(style(screen.findByTestId('desktop-route-header-content'))).toMatchObject({ height: 44 });

        await screen.update(<PageSkinContext.Provider value={page}>{header}</PageSkinContext.Provider>);
        const bar = screen.findByTestId('desktop-route-header-drag-region')!;
        expect(bar.findAll((node) => typeof node.type === 'string' && node !== bar)[0]?.props.testID).toBe('page-bar-line');
        expect(style(bar).backgroundColor).toBe(page.bar.backgroundColor);
        expect(style(screen.findByTestId('desktop-route-header-content'))).toMatchObject({ height: page.barHeight, maxWidth: '100%' });
    });

    it('marks the route header drag and content regions with stable test IDs', async () => {
        const header = createHeader({
            options: {
                headerShown: true,
                title: 'Account',
                headerTitleStyle: {},
                headerShadowVisible: false,
                headerTransparent: false,
                headerStyle: {},
            },
            route: { key: 'settings-account', name: 'settings/account' },
            navigation: {
                goBack: vi.fn(),
                getState: () => ({ index: 0 }),
            },
            back: undefined,
        } as unknown as NativeStackHeaderProps);

        const screen = await renderScreen(header as React.ReactElement);

        expect(screen.findByTestId('desktop-route-header-drag-region')).not.toBeNull();
        expect(screen.findByTestId('desktop-route-header-content-wrapper')).not.toBeNull();
        expect(screen.findByTestId('desktop-route-header-content')).not.toBeNull();
        expect(screen.findByTestId('desktop-route-header-center')).not.toBeNull();
    });
});
