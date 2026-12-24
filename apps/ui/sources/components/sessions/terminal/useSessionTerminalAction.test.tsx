import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Before the helpers: they replace react-native for what is imported after them.
import { renderHook, renderScreen } from '@/dev/testkit';
import {
    installSessionActionsCommonModuleMocks,
    resetSessionActionsCommonModuleMockState,
} from '@/components/sessions/actions/sessionActionsTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const layoutState = vi.hoisted(() => ({
    useRealPane: false,
    dockLocation: 'bottom' as 'bottom' | 'details' | 'sidebar',
    deviceType: 'tablet' as 'phone' | 'tablet',
    platformOS: 'web' as 'web' | 'ios' | 'android',
    windowWidthPx: 1400,
}));
const routerPushSpy = vi.hoisted(() => vi.fn());

installSessionActionsCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            useWindowDimensions: () => ({ width: layoutState.windowWidthPx, height: 900 }),
            Platform: Object.defineProperty({}, 'OS', {
                get: () => layoutState.platformOS,
                enumerable: true,
            }) as any,
        });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { push: routerPushSpy } }).module;
    },
    storage: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({
            useLocalSetting: (key: string) => {
                if (key === 'embeddedTerminalDockLocation') return layoutState.dockLocation;
                if (key === 'uiMultiPanePanelsEnabled') return true;
                return null;
            },
        });
    },
});

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession', () => ({
    usePreferredServerIdForSession: () => 'server-session',
}));

const openBottomSpy = vi.fn();
const closeBottomSpy = vi.fn();
const setBottomTabSpy = vi.fn();
const openRightSpy = vi.fn();
const closeRightSpy = vi.fn();
const setRightTabSpy = vi.fn();
const terminalFeatureScopeState = vi.hoisted(() => ({ enabledForServerId: 'server-session' as string | null }));

const pane = {
    scopeId: 'session:s1',
    scopeState: {
        right: { isOpen: false, activeTabId: null as string | null, tabState: {} },
        details: { isOpen: false, tabs: [], activeTabKey: null, tabState: {} },
        bottom: { isOpen: false, activeTabId: null as string | null, tabState: {} },
    },
    openRight: openRightSpy,
    closeRight: closeRightSpy,
    setRightTab: setRightTabSpy,
    setRightTabState: vi.fn(),
    openBottom: openBottomSpy,
    closeBottom: closeBottomSpy,
    setBottomTab: setBottomTabSpy,
    setBottomTabState: vi.fn(),
    openDetailsTab: vi.fn(),
    setDetailsTabState: vi.fn(),
    pinDetailsTab: vi.fn(),
    closeDetails: vi.fn(),
    closeDetailsTab: vi.fn(),
    setActiveDetailsTab: vi.fn(),
};

vi.mock('@/components/appShell/panes/hooks/useAppPaneScope', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/appShell/panes/hooks/useAppPaneScope')>();
    return { useAppPaneScope: (scopeId: string) => layoutState.useRealPane ? actual.useAppPaneScope(scopeId) : pane };
});

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (_featureId: string, scope?: { scopeKind?: string; serverId?: string | null }) =>
        terminalFeatureScopeState.enabledForServerId == null
        || (scope?.scopeKind === 'spawn' && scope.serverId === terminalFeatureScopeState.enabledForServerId),
}));

vi.mock('@/utils/platform/responsive', () => ({
    useDeviceType: () => layoutState.deviceType,
}));

async function renderAction() {
    const { useSessionTerminalAction } = await import('./useSessionTerminalAction');
    const hook = await renderHook(() => useSessionTerminalAction({ sessionId: 's1', scopeId: 'session:s1', serverId: 'server-session' }));
    return {
        read: hook.getCurrent,
        press: () => act(async () => { hook.getCurrent().onPress(); }),
    };
}

describe('useSessionTerminalAction', () => {
    beforeEach(() => {
        layoutState.useRealPane = false;
        resetSessionActionsCommonModuleMockState();
        openBottomSpy.mockClear();
        closeBottomSpy.mockClear();
        setBottomTabSpy.mockClear();
        openRightSpy.mockClear();
        closeRightSpy.mockClear();
        setRightTabSpy.mockClear();
        pane.scopeState.bottom.isOpen = false;
        pane.scopeState.bottom.activeTabId = null;
        pane.scopeState.right.isOpen = false;
        pane.scopeState.right.activeTabId = null;
        terminalFeatureScopeState.enabledForServerId = 'server-session';
        routerPushSpy.mockClear();
        layoutState.dockLocation = 'bottom';
        layoutState.deviceType = 'tablet';
        layoutState.platformOS = 'web';
        layoutState.windowWidthPx = 1400;
    });

    it('switches an open attached terminal back to the workspace shell instead of closing the pane', async () => {
        const { setSessionTerminalMode, readSessionTerminalMode } = await import('./sessionTerminalMode');
        setSessionTerminalMode('s1', 'session_attach');
        pane.scopeState.bottom.isOpen = true;
        pane.scopeState.bottom.activeTabId = 'terminal';

        const action = await renderAction();

        await action.press();

        expect(readSessionTerminalMode('s1')).toBe('workspace_shell');
        expect(closeBottomSpy).not.toHaveBeenCalled();
        expect(openBottomSpy).toHaveBeenCalledWith({ tabId: 'terminal' });
    });

    it('reveals a sidebar terminal hidden by details and preserves the details tabs', async () => {
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { PaneActionRailContext } = await import('@/components/appShell/panes/PaneActionRailContext');
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { useSessionTerminalAction } = await import('./useSessionTerminalAction');
        layoutState.useRealPane = true;
        layoutState.dockLocation = 'sidebar';
        let currentPane!: ReturnType<typeof useAppPaneScope>;
        let action!: ReturnType<typeof useSessionTerminalAction>;
        function Probe() {
            currentPane = useAppPaneScope('session:s1');
            action = useSessionTerminalAction({ sessionId: 's1', scopeId: 'session:s1' });
            return null;
        }
        await renderScreen(
            <AppPaneProvider>
                <PaneActionRailContext.Provider value={{ visible: true, contentWidthPx: 900, rightPaneHiddenByDetails: true }}>
                    <Probe />
                </PaneActionRailContext.Provider>
            </AppPaneProvider>,
        );
        await act(async () => {
            currentPane.openRight({ tabId: 'terminal' });
            currentPane.openDetailsTab({ key: 'review', kind: 'scmReview', title: 'Review', resource: { kind: 'scmReview', scope: 'working' } });
        });
        expect(action.available).toBe(true);
        expect(action.active).toBe(false);
        await act(async () => { action.onPress(); });
        expect(currentPane.scopeState?.right.isOpen).toBe(true);
        expect(currentPane.scopeState?.right.activeTabId).toBe('terminal');
        expect(currentPane.scopeState?.details.isOpen).toBe(false);
        expect(currentPane.scopeState?.details.tabs.map((tab) => tab.key)).toContain('review');
    });

    it('opens terminal in the bottom pane when docked to bottom', async () => {
        const action = await renderAction();
        expect(action.read().available).toBe(true);

        await action.press();

        expect(openBottomSpy).toHaveBeenCalledWith({ tabId: 'terminal' });
        expect(setBottomTabSpy).toHaveBeenCalledWith('terminal');
        expect(closeBottomSpy).not.toHaveBeenCalled();
    });

    it('closes the bottom pane when terminal is already open there', async () => {
        pane.scopeState.bottom.isOpen = true;
        pane.scopeState.bottom.activeTabId = 'terminal';

        const action = await renderAction();
        expect(action.read().available).toBe(true);

        await action.press();

        expect(closeBottomSpy).toHaveBeenCalledTimes(1);
        expect(openBottomSpy).not.toHaveBeenCalled();
    });

    /** The sidebar IS the right pane, and `resolvePaneLayout` hides the right pane on every phone. */
    it('opens the terminal screen instead of a hidden right pane on a phone layout', async () => {
        layoutState.dockLocation = 'sidebar';
        layoutState.deviceType = 'phone';
        layoutState.platformOS = 'ios';
        layoutState.windowWidthPx = 390;

        const action = await renderAction();

        await action.press();

        expect(routerPushSpy).toHaveBeenCalledWith('/session/s1/terminal?serverId=server-session');
        expect(openRightSpy).not.toHaveBeenCalled();
    });

    it('still opens the sidebar terminal in the right pane where the layout has one', async () => {
        layoutState.dockLocation = 'sidebar';

        const action = await renderAction();

        await action.press();

        expect(openRightSpy).toHaveBeenCalledWith({ tabId: 'terminal' });
        expect(setRightTabSpy).toHaveBeenCalledWith('terminal');
        expect(routerPushSpy).not.toHaveBeenCalled();
    });

    it('is there only when the server of the viewed session offers a terminal', async () => {
        terminalFeatureScopeState.enabledForServerId = 'server-session';
        expect((await renderAction()).read().available).toBe(true);

        terminalFeatureScopeState.enabledForServerId = 'another-server';
        const action = await renderAction();
        expect(action.read().available).toBe(false);
        await action.press();
        expect(openBottomSpy).not.toHaveBeenCalled();
    });
});
