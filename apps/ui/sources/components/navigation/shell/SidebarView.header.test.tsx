import React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { findTestInstanceByTypeContainingText, pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { installNavigationShellCommonModuleMocks } from './navigationShellTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const routerPushSpy = vi.hoisted(() => vi.fn());

const friendRequestsState = vi.hoisted(() => ({
    items: [] as Array<{ id: string }>,
}));

const socketStatusState = vi.hoisted(() => ({
    status: 'connected' as 'connected' | 'connecting' | 'disconnected' | 'error',
    lastError: null as string | null,
}));

const syncErrorState = vi.hoisted(() => ({
    value: null as null | { message: string; retryable?: boolean; kind?: string; at?: number },
}));

installNavigationShellCommonModuleMocks({
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                alert: vi.fn(),
                confirm: vi.fn(),
                prompt: vi.fn(),
            },
        }).module;
    },
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                OS: 'ios',
            },
            View: 'View',
            Text: 'Text',
            Pressable: ({ children, ...props }: any) => React.createElement('Pressable', props, children),
            useWindowDimensions: () => ({ width: 1200, height: 800 }),
        });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        const routerMock = createExpoRouterMock({
            router: { push: routerPushSpy },
        });
        return routerMock.module;
    },
    storage: async (importOriginal) => {
        const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        return createPartialStorageModuleMock(importOriginal, {
            useSocketStatus: () => ({ status: socketStatusState.status, lastError: socketStatusState.lastError }),
            useFriendRequests: () => friendRequestsState.items,
            useFriendRequestCount: () => friendRequestsState.items.length,
            useSetting: () => false,
            useSyncError: () => syncErrorState.value as any,
            useRealtimeStatus: () => 'disconnected',
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                dark: false,
                colors: {
                    header: { tint: '#111' },
                    groupped: { background: '#fff' },
                    divider: '#ddd',
                    surface: '#fff',
                    shadow: { color: '#000' },
                    text: '#111',
                    textSecondary: '#777',
                    fab: { background: '#000' },
                    status: { error: '#f00' },
                },
            },
        });
    },
});

vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
    Octicons: 'Octicons',
}));

vi.mock('@/sync/sync', () => ({
    sync: {
        retryNow: vi.fn(),
    },
}));

vi.mock('@/utils/platform/responsive', () => ({
    useIsTablet: () => true,
    useDeviceType: () => 'tablet',
}));

vi.mock('@/hooks/server/useFriendsEnabled', () => ({
    useFriendsEnabled: () => true,
}));

const featureEnabledState: Record<string, boolean> = {
    'inbox.global': true,
    'actions.approvals': false,
};

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (featureId: string) => featureEnabledState[featureId] === true,
}));

vi.mock('@/sync/runtime/appVariant', () => ({
    resolveVisibleAppEnvironmentBadge: () => null,
}));

vi.mock('@/config', () => ({
    config: { variant: 'prod' },
}));

vi.mock('@/sync/domains/server/serverContext', () => ({
    isStackContext: () => false,
}));

vi.mock('@/sync/domains/server/serverConfig', () => ({
    isUsingCustomServer: () => false,
}));

vi.mock('@/components/ui/status/StatusDot', () => ({
    StatusDot: 'StatusDot',
}));

vi.mock('@/components/ui/popover', () => ({
    PopoverBoundaryProvider: ({ children }: any) => React.createElement('PopoverBoundaryProvider', null, children),
    PopoverScope: ({ children }: any) => React.createElement(React.Fragment, null, children),
}));

vi.mock('@/components/navigation/ConnectionStatusControl', () => ({
    ConnectionStatusControl: 'ConnectionStatusControl',
}));

vi.mock('./MainView', () => ({
    MainView: 'MainView',
}));

describe('SidebarView', () => {
    beforeEach(() => {
        routerPushSpy.mockReset();
        friendRequestsState.items = [];
        socketStatusState.status = 'connected';
        socketStatusState.lastError = null;
        syncErrorState.value = null;
    });

    it('navigates to home when logo is pressed', async () => {
        const { SidebarView } = await import('./SidebarView');

        const screen = await renderScreen(<SidebarView />);
        const button = screen.findByProps({ accessibilityLabel: 'common.home' });
        await act(async () => {
            await pressTestInstanceAsync(button);
        });

        expect(routerPushSpy).toHaveBeenCalledWith('/');
    });

    it('leaves new sessions, home, the connection and settings to the line of keys under the window where there is one', async () => {
        const { SidebarView } = await import('./SidebarView');
        const rows = async (windowKeyBar: boolean) => {
            const screen = await renderScreen(<SidebarView windowKeyBar={windowKeyBar} />);
            return ['nav-new-session', 'sidebar-foot', 'nav-settings'].filter((id) => screen.findByTestId(id) !== null);
        };

        expect(await rows(false)).toEqual(['nav-new-session', 'sidebar-foot', 'nav-settings']);
        expect(await rows(true)).toEqual([]);
    });

    it('blocks shell navigation when an unsaved-changes guard is active and the user keeps editing', async () => {
        const { setActiveUnsavedChangesGuard, clearActiveUnsavedChangesGuard } = await import('@/utils/navigation/runGuardedNavigation');

        const isDirtyRef = { current: true };
        setActiveUnsavedChangesGuard({
            isDirtyRef,
            requestDecision: async () => 'keepEditing',
            tag: 'SidebarView.keepEditing',
        });

        const { SidebarView } = await import('./SidebarView');

        const screen = await renderScreen(<SidebarView />);
        const button = screen.findByProps({ accessibilityLabel: 'common.home' });
        await act(async () => {
            await pressTestInstanceAsync(button);
        });

        expect(routerPushSpy).not.toHaveBeenCalled();

        clearActiveUnsavedChangesGuard();
    });

    it('keeps one bar and the new-session row over the list, and the foot under it', async () => {
        const { SidebarView } = await import('./SidebarView');
        const screen = await renderScreen(<SidebarView />);
        const order = ['desktop-sidebar-chrome', 'nav-new-session', 'list', 'sidebar-foot'];
        const seen: string[] = [];
        for (const node of screen.findAll((candidate) => typeof candidate.type === 'string')) {
            const name = (node.type as unknown) === 'MainView' ? 'list' : node.props.testID;
            if (order.includes(name) && !seen.includes(name)) seen.push(name);
        }
        expect(seen).toEqual(order);
    });

    it('puts the masthead of a skin that has one over everything but the window\'s bar', async () => {
        const { SidebarView } = await import('./SidebarView');
        const { ThemeSkinContext } = await import('@/theme/skins/ThemeSkinContext');
        const { builtInThemeSkin } = await import('@/dev/testkit/fixtures/themeSkinFixtures');
        const screen = await renderScreen(<ThemeSkinContext.Provider value={builtInThemeSkin('printDark')}><SidebarView /></ThemeSkinContext.Provider>);
        const order = ['desktop-sidebar-chrome', 'sidebar-masthead', 'nav-new-session'];
        const seen = screen.findAll((node) => typeof node.type === 'string' && order.includes(node.props.testID)).map((node) => node.props.testID);
        expect([...new Set(seen)]).toEqual(order);
    });

    it('draws its first and last row as the skin does, each still in its place', async () => {
        const { SidebarView } = await import('./SidebarView');
        const { ThemeSkinContext } = await import('@/theme/skins/ThemeSkinContext');
        const { builtInThemeSkin } = await import('@/dev/testkit/fixtures/themeSkinFixtures');
        const { StyleSheet } = await import('react-native');
        const skin = builtInThemeSkin('boldDark');
        const { newSession, foot } = skin.sidebar!;
        const screen = await renderScreen(<ThemeSkinContext.Provider value={skin}><SidebarView /></ThemeSkinContext.Provider>);
        const style = (testID: string) => {
            const value = screen.findHostByTestId(testID)?.props.style;
            return StyleSheet.flatten(typeof value === 'function' ? value({}) : value);
        };

        expect(style('nav-new-session')).toMatchObject({ backgroundColor: newSession.row.backgroundColor, height: newSession.row.height });
        expect(style('sidebar-foot')).toMatchObject({ borderBottomWidth: foot.borderBottomWidth, backgroundColor: foot.backgroundColor });
        await screen.pressByTestIdAsync('nav-new-session');
        expect(routerPushSpy).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/new' }));
    });

    it('starts a session from the row over the list', async () => {
        const { SidebarView } = await import('./SidebarView');
        const screen = await renderScreen(<SidebarView />);
        await screen.pressByTestIdAsync('nav-new-session');
        expect(routerPushSpy).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/new' }));
    });

    it('opens the settings from the foot', async () => {
        const { SidebarView } = await import('./SidebarView');
        const screen = await renderScreen(<SidebarView />);
        await screen.pressByTestIdAsync('nav-settings');
        expect(routerPushSpy).toHaveBeenCalledWith('/settings');
    });

    it('shows how many people ask to be friends', async () => {
        friendRequestsState.items = [{ id: 'fr-1' }, { id: 'fr-2' }];
        const { SidebarView } = await import('./SidebarView');
        const screen = await renderScreen(<SidebarView />);

        const friendsButton = findTestInstanceByTypeContainingText(screen.tree, 'Pressable', '2');

        expect(friendsButton).toBeTruthy();
        expect(findTestInstanceByTypeContainingText(friendsButton!, 'Text', '2')).toBeTruthy();
    });

    it('does not surface raw socket errors in a sidebar banner above the session list', async () => {
        socketStatusState.status = 'error';
        socketStatusState.lastError = 'xhr poll error';

        const { SidebarView } = await import('./SidebarView');
        const screen = await renderScreen(<SidebarView />);

        expect(findTestInstanceByTypeContainingText(screen.tree, 'Text', 'xhr poll error')).toBeUndefined();
        expect(findTestInstanceByTypeContainingText(screen.tree, 'Text', 'status.error')).toBeUndefined();
    });

    it('does not render a separate retry banner above the session list when connection errors occur', async () => {
        syncErrorState.value = { message: 'xhr poll error', retryable: true, kind: 'unknown', at: Date.now() };

        const { SidebarView } = await import('./SidebarView');
        const screen = await renderScreen(<SidebarView />);

        expect(findTestInstanceByTypeContainingText(screen.tree, 'Text', 'common.retry')).toBeUndefined();
    });
});
