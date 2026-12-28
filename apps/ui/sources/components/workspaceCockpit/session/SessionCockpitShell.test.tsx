import * as React from 'react';

import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { getSessionReviewSection, selectSessionReviewSection } from '@/components/sessions/panes/sessionPaneActions';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
    SessionCockpitBottomChromeHeightContext,
    SessionCockpitChromeRegistryProvider,
    useSessionCockpitChromeRegistration,
    useSessionCockpitDismissingSessionId,
} from './SessionCockpitChromeRegistry';
import { SessionCockpitShell } from './SessionCockpitShell';
import { SessionCockpitSurfaceNavigationProvider } from './SessionCockpitSurfaceNavigation';
import {
    SessionCockpitSurfaceScreen,
    type SessionCockpitSurfaceScreenProps,
} from './SessionCockpitSurfaceScreen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routerPushSpy = vi.hoisted(() => vi.fn());
const pathnameState = vi.hoisted(() => ({
    pathname: '/session/s_1/git',
}));
const navigationFocusState = vi.hoisted(() => ({
    isFocused: true,
}));
const bottomTabsState = vi.hoisted(() => ({
    navigations: [] as string[],
}));
const navigationEventsState = vi.hoisted(() => {
    const listenersByEventName = new Map<string, Set<(event?: unknown) => void>>();
    const addListener = vi.fn((eventName: string, listener: (event?: unknown) => void) => {
        const listeners = listenersByEventName.get(eventName) ?? new Set();
        listenersByEventName.set(eventName, listeners);
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    });

    return {
        addListener,
        listenersByEventName,
    };
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        pathname: () => pathnameState.pathname,
        navigation: {
            addListener: navigationEventsState.addListener,
        },
        router: {
            push: routerPushSpy,
        },
    }).module;
});

vi.mock('@react-navigation/native', () => ({
    useIsFocused: () => navigationFocusState.isFocused,
}));

vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        useLocalSetting: () => null,
    });
});

vi.mock('@/components/sessions/shell/SessionView', () => ({
    SessionView: (props: Record<string, unknown> & { contentOverride?: React.ReactNode }) => React.createElement(
        'SessionView',
        props,
        props.contentOverride ?? null,
    ),
}));

vi.mock('@/components/sessions/panes/SessionDetailsPanel', () => ({
    SessionDetailsPanel: (props: Record<string, unknown>) => React.createElement('SessionDetailsPanel', props),
}));

vi.mock('@/components/sessions/panes/surfaces/SessionBrowseFilesSurface', () => ({
    SessionBrowseFilesSurface: (props: Record<string, unknown>) => React.createElement('SessionBrowseFilesSurface', props),
}));

vi.mock('@/components/sessions/panes/surfaces/SessionGitSurface', () => ({
    SessionGitSurface: (props: Record<string, unknown>) => React.createElement('SessionGitSurface', props),
}));

vi.mock('@/components/sessions/panes/surfaces/SessionTerminalSurface', () => ({
    SessionTerminalSurface: (props: Record<string, unknown>) => React.createElement('SessionTerminalSurface', props),
}));

vi.mock('@/components/navigation/mobile/chrome/bars/SessionCockpitTabBar', () => ({
    SessionCockpitTabBar: (props: Record<string, unknown>) => React.createElement('SessionCockpitTabBar', props),
}));

vi.mock('./SessionCockpitTabNavigator', () => ({
    SessionCockpitTabNavigator: (props: Record<string, unknown>) =>
        React.createElement('SessionCockpitTabNavigator', props),
}));

function PaneScopeProbe(props: Readonly<{ scopeId: string }>) {
    const pane = useAppPaneScope(props.scopeId);

    return React.createElement('PaneScopeProbe', {
        pane,
        scopeState: pane.scopeState,
        closeDetailsTab: pane.closeDetailsTab,
    });
}

function DeepLinkDetailsProbe(props: Readonly<{ scopeId: string; path: string }>) {
    const pane = useAppPaneScope(props.scopeId);
    const openedRef = React.useRef(false);

    React.useEffect(() => {
        if (openedRef.current) {
            return;
        }
        openedRef.current = true;
        pane.openDetailsTab({
            key: `file:${props.path}`,
            kind: 'file',
            title: props.path,
            resource: { path: props.path },
        });
    }, [pane, props.path]);

    return null;
}

function CockpitSurfaceHarness(props: SessionCockpitSurfaceScreenProps) {
    const [surface, setSurface] = React.useState(props.surface);
    const previousSurface = React.useRef(props.surface);
    React.useEffect(() => {
        setSurface(props.surface);
    }, [props.surface]);

    const switchSurface = React.useCallback((nextSurface: SessionCockpitSurfaceScreenProps['surface']) => {
        previousSurface.current = surface;
        bottomTabsState.navigations.push(nextSurface);
        setSurface(nextSurface);
    }, [surface]);

    return (
        <SessionCockpitSurfaceNavigationProvider value={{ switchSurface, returnToPreviousSurface: () => switchSurface(previousSurface.current) }}>
            <SessionCockpitSurfaceScreen {...props} surface={surface} />
        </SessionCockpitSurfaceNavigationProvider>
    );
}

function DismissingSessionProbe() {
    const dismissingSessionId = useSessionCockpitDismissingSessionId();

    return React.createElement('DismissingSessionProbe', { dismissingSessionId });
}

function CockpitRegistrationProbe() {
    const registration = useSessionCockpitChromeRegistration();

    return React.createElement('CockpitRegistrationProbe', { registration });
}

function SharedShellDismissHarness(props: Readonly<{ mounted?: boolean }>) {
    return (
        <AppPaneProvider>
            <SessionCockpitChromeRegistryProvider>
                {props.mounted === false ? null : (
                    <SessionCockpitShell
                        sessionId="s_1"
                        scopeId="session:s_1"
                        surface="git"
                        routeServerId="server-b"
                        terminalTabAvailable
                    />
                )}
                <DismissingSessionProbe />
            </SessionCockpitChromeRegistryProvider>
        </AppPaneProvider>
    );
}

function emitNavigationEvent(eventName: string, event?: unknown): void {
    const listeners = navigationEventsState.listenersByEventName.get(eventName);
    for (const listener of listeners ? [...listeners] : []) {
        listener(event);
    }
}

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return Object.assign({}, ...style.map((entry) => flattenStyle(entry)));
    }
    if (style && typeof style === 'object') {
        return style as Record<string, unknown>;
    }
    return {};
}

describe('SessionCockpitShell', () => {
    beforeEach(() => {
        standardCleanup();
        pathnameState.pathname = '/session/s_1/git';
        navigationEventsState.listenersByEventName.clear();
        navigationEventsState.addListener.mockClear();
    });

    it('answers a lateral swipe with one container transform over the whole session tree', async () => {
        const screen = await renderScreen(<SharedShellDismissHarness />);

        // Header, transcript and composer all recede together, and exactly once: the
        // motion belongs to this seam, not to SessionView or any surface below it.
        const swipeContainers = screen.tree.findAllByProps({ testID: 'session-cockpit-swipe-content' } as never);
        expect(swipeContainers).toHaveLength(1);
        expect(swipeContainers[0]?.findByType('SessionCockpitTabNavigator' as never)).toBeTruthy();
    });

    it('signals dismiss start, cancel, and unmount cleanup from the shared shell', async () => {
        const screen = await renderScreen(<SharedShellDismissHarness />);

        expect(navigationEventsState.addListener).toHaveBeenCalledWith('transitionStart', expect.any(Function));
        expect(navigationEventsState.addListener).toHaveBeenCalledWith('gestureCancel', expect.any(Function));
        expect(screen.tree.findByType('DismissingSessionProbe' as never).props.dismissingSessionId).toBeNull();

        await act(async () => {
            emitNavigationEvent('transitionStart', { data: { closing: true } });
        });
        expect(screen.tree.findByType('DismissingSessionProbe' as never).props.dismissingSessionId).toBe('s_1');

        await act(async () => {
            emitNavigationEvent('transitionStart', { data: { closing: false } });
        });
        expect(screen.tree.findByType('DismissingSessionProbe' as never).props.dismissingSessionId).toBeNull();

        await act(async () => {
            emitNavigationEvent('transitionStart', { data: { closing: true } });
        });
        expect(screen.tree.findByType('DismissingSessionProbe' as never).props.dismissingSessionId).toBe('s_1');

        await act(async () => {
            emitNavigationEvent('gestureCancel');
        });
        expect(screen.tree.findByType('DismissingSessionProbe' as never).props.dismissingSessionId).toBeNull();

        await act(async () => {
            emitNavigationEvent('transitionStart', { data: { closing: true } });
        });
        expect(screen.tree.findByType('DismissingSessionProbe' as never).props.dismissingSessionId).toBe('s_1');

        await screen.update(<SharedShellDismissHarness mounted={false} />);

        expect(screen.tree.findByType('DismissingSessionProbe' as never).props.dismissingSessionId).toBeNull();
        expect(navigationEventsState.listenersByEventName.get('transitionStart')?.size ?? 0).toBe(0);
        expect(navigationEventsState.listenersByEventName.get('gestureCancel')?.size ?? 0).toBe(0);
    });
});

describe('SessionCockpitSurfaceScreen', () => {
    beforeEach(() => {
        standardCleanup();
        pathnameState.pathname = '/session/s_1/git';
        navigationEventsState.listenersByEventName.clear();
        navigationEventsState.addListener.mockClear();
        bottomTabsState.navigations = [];
        navigationFocusState.isFocused = true;
        routerPushSpy.mockClear();
    });

    it('closes an already-open right pane when the chat surface becomes active', async () => {
        const screen = await renderScreen(
            <AppPaneProvider>
                <CockpitSurfaceHarness
                    sessionId="s_1"
                    scopeId="session:s_1"
                    surface="terminal"
                    routeServerId="server-b"
                    terminalTabAvailable
                />
                <PaneScopeProbe scopeId="session:s_1" />
            </AppPaneProvider>,
        );

        await act(async () => {
            await screen.update(
                <AppPaneProvider>
                    <CockpitSurfaceHarness
                        sessionId="s_1"
                        scopeId="session:s_1"
                        surface="chat"
                        routeServerId="server-b"
                        terminalTabAvailable
                    />
                    <PaneScopeProbe scopeId="session:s_1" />
                </AppPaneProvider>,
            );
        });

        const probe = screen.tree.findByType('PaneScopeProbe' as never);
        expect(probe.props.scopeState?.right).toEqual(expect.objectContaining({
            isOpen: false,
            activeTabId: 'terminal',
        }));
        const sessionView = screen.tree.findByType('SessionView' as never);
        expect(sessionView.props.id).toBe('s_1');
        expect(sessionView.props.routeServerId).toBe('server-b');
        expect(sessionView.props.routeAnchorOverride).toBe(true);
        expect(sessionView.props.chatBottomSpacing).toBe('none');
    });

    it('publishes the focused surface as the cockpit navigation owner', async () => {
        const screen = await renderScreen(
            <AppPaneProvider>
                <SessionCockpitChromeRegistryProvider>
                    <CockpitSurfaceHarness
                        sessionId="s_1"
                        scopeId="session:s_1"
                        surface="chat"
                        routeServerId="server-b"
                        terminalTabAvailable
                    />
                    <CockpitRegistrationProbe />
                </SessionCockpitChromeRegistryProvider>
            </AppPaneProvider>,
        );

        const probe = screen.tree.findByType('CockpitRegistrationProbe' as never);
        expect(probe.props.registration).toEqual(expect.objectContaining({
            sessionId: 's_1',
            activeSurface: 'chat',
            terminalTabAvailable: true,
        }));

        await act(async () => {
            probe.props.registration.switchSurface('terminal');
        });

        expect(bottomTabsState.navigations).toContain('terminal');
        expect(screen.tree.findByProps({ testID: 'session-terminal-screen' } as never)).toBeTruthy();
    });

    it('does not let an inactive chat surface close the active cockpit pane state', async () => {
        const screen = await renderScreen(
            <AppPaneProvider>
                <CockpitSurfaceHarness
                    sessionId="s_1"
                    scopeId="session:s_1"
                    surface="terminal"
                    routeServerId="server-b"
                    terminalTabAvailable
                />
                <PaneScopeProbe scopeId="session:s_1" />
            </AppPaneProvider>,
        );

        let probe = screen.tree.findByType('PaneScopeProbe' as never);
        expect(probe.props.scopeState?.right).toEqual(expect.objectContaining({
            isOpen: true,
            activeTabId: 'terminal',
        }));

        navigationFocusState.isFocused = false;
        await act(async () => {
            await screen.update(
                <AppPaneProvider>
                    <CockpitSurfaceHarness
                        sessionId="s_1"
                        scopeId="session:s_1"
                        surface="chat"
                        routeServerId="server-b"
                        terminalTabAvailable
                    />
                    <PaneScopeProbe scopeId="session:s_1" />
                </AppPaneProvider>,
            );
        });

        probe = screen.tree.findByType('PaneScopeProbe' as never);
        expect(probe.props.scopeState?.right).toEqual(expect.objectContaining({
            isOpen: true,
            activeTabId: 'terminal',
        }));
    });

    it('passes cockpit tab focus into SessionView for inactive preloaded chat surfaces', async () => {
        navigationFocusState.isFocused = false;

        const screen = await renderScreen(
            <AppPaneProvider>
                <CockpitSurfaceHarness
                    sessionId="s_1"
                    scopeId="session:s_1"
                    surface="chat"
                    routeServerId="server-b"
                    terminalTabAvailable
                />
            </AppPaneProvider>,
        );

        const sessionView = screen.tree.findByType('SessionView' as never);
        expect(sessionView.props.surfaceFocusedOverride).toBe(false);
    });

    it('reuses the session chrome for fullscreen cockpit surfaces', async () => {
        const screen = await renderScreen(
            <AppPaneProvider>
                <CockpitSurfaceHarness
                    sessionId="s_1"
                    scopeId="session:s_1"
                    surface="terminal"
                    routeServerId="server-b"
                    terminalTabAvailable
                />
            </AppPaneProvider>,
        );

        const sessionView = screen.tree.findByType('SessionView' as never);
        expect(sessionView.props.id).toBe('s_1');
        expect(sessionView.props.routeServerId).toBe('server-b');
        expect(screen.findByTestId('session-terminal-screen')).toBeTruthy();
    });

    it.each([
        ['browse', 'session-files-screen'],
        ['git', 'session-git-screen'],
        ['terminal', 'session-terminal-screen'],
        ['tabs', 'session-details-screen'],
    ] as const)('keeps the end of the %s surface above the bar at the bottom', async (surface, testID) => {
        const screen = await renderScreen(
            <AppPaneProvider>
                <SessionCockpitBottomChromeHeightContext.Provider value={56}>
                    <CockpitSurfaceHarness sessionId="s_1" scopeId="session:s_1" surface={surface} terminalTabAvailable />
                </SessionCockpitBottomChromeHeightContext.Provider>
            </AppPaneProvider>,
        );
        const surfaceScreen = screen.tree.findByProps({ testID } as never);
        expect(flattenStyle(surfaceScreen.props.style)).toMatchObject({ paddingBottom: 56 });
    });

    it('keeps git surface detail-opening callbacks stable across cockpit rerenders', async () => {
        const screen = await renderScreen(
            <AppPaneProvider>
                <CockpitSurfaceHarness
                    sessionId="s_1"
                    scopeId="session:s_1"
                    surface="git"
                    routeServerId="server-b"
                    terminalTabAvailable
                />
            </AppPaneProvider>,
        );

        const firstGitSurface = screen.tree.findByType('SessionGitSurface' as never);
        const firstProps = { ...firstGitSurface.props };

        await act(async () => {
            await screen.update(
                <AppPaneProvider>
                    <CockpitSurfaceHarness
                        sessionId="s_1"
                        scopeId="session:s_1"
                        surface="git"
                        routeServerId="server-b"
                        jumpToSeq={42}
                        terminalTabAvailable
                    />
                </AppPaneProvider>,
            );
        });

        const nextGitSurface = screen.tree.findByType('SessionGitSurface' as never);
        expect(nextGitSurface.props.onOpenFile).toBe(firstProps.onOpenFile);
        expect(nextGitSurface.props.onOpenFilePinned).toBe(firstProps.onOpenFilePinned);
        expect(nextGitSurface.props.onOpenCommit).toBe(firstProps.onOpenCommit);
        expect(nextGitSurface.props.onOpenReviewAllChanges).toBe(firstProps.onOpenReviewAllChanges);
        expect(nextGitSurface.props.onOpenStashDetails).toBe(firstProps.onOpenStashDetails);
    });

    it('uses screen presentation for details', async () => {
        const screen = await renderScreen(
            <AppPaneProvider>
                <CockpitSurfaceHarness
                    sessionId="s_1"
                    scopeId="session:s_1"
                    surface="tabs"
                    terminalTabAvailable
                />
            </AppPaneProvider>,
        );

        const detailsPanel = screen.tree.findByType('SessionDetailsPanel' as never);
        expect(detailsPanel.props.presentation).toBe('screen');
        expect(detailsPanel.props.showHeaderActions).toBe(false);
    });

    it('has the details page in front exactly while its surface and the session\'s screen are', async () => {
        const isInFront = async (surfaceFocused: boolean, routeFocused: boolean) => {
            navigationFocusState.isFocused = surfaceFocused;
            const screen = await renderScreen(
                <AppPaneProvider>
                    <CockpitSurfaceHarness sessionId="s_1" scopeId="session:s_1" surface="tabs" routeFocused={routeFocused} terminalTabAvailable />
                </AppPaneProvider>,
            );
            const panel = screen.tree.findByType('SessionDetailsPanel' as never);
            // Not the pane's open state: going to the terminal and back leaves it closed.
            expect(panel.props.presentation).toBe('screen');
            return panel.props.isFocused;
        };
        expect(await isInFront(true, true)).toBe(true);
        expect(await isInFront(false, true)).toBe(false);
        // The session's info covers the whole session, and its pages stay as they are behind it.
        expect(await isInFront(true, false)).toBe(false);
    });

    it('opens file details on the internal details tab without pushing a sibling stack route', async () => {
        pathnameState.pathname = '/session/s_1/files';
        const screen = await renderScreen(
            <AppPaneProvider>
                <CockpitSurfaceHarness
                    sessionId="s_1"
                    scopeId="session:s_1"
                    surface="browse"
                    routeServerId="server-b"
                    terminalTabAvailable
                />
                <PaneScopeProbe scopeId="session:s_1" />
            </AppPaneProvider>,
        );

        const browseSurface = screen.tree.findByType('SessionBrowseFilesSurface' as never);
        await act(async () => {
            browseSurface.props.onOpenFile('src/example.ts');
            await new Promise((resolve) => setTimeout(resolve, 0));
        });

        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(bottomTabsState.navigations).toContain('tabs');
        const probe = screen.tree.findByType('PaneScopeProbe' as never);
        expect(probe.props.scopeState?.details).toEqual(expect.objectContaining({
            isOpen: true,
            activeTabKey: 'file:src/example.ts',
        }));
    });

    it.each(['git', 'browse'] as const)('returns to %s when the final details tab closes', async (surface) => {
        const screen = await renderScreen(
            <AppPaneProvider>
                <CockpitSurfaceHarness sessionId="s_1" scopeId="session:s_1" surface={surface} terminalTabAvailable />
                <PaneScopeProbe scopeId="session:s_1" />
            </AppPaneProvider>,
        );
        const sourceType = surface === 'git' ? 'SessionGitSurface' : 'SessionBrowseFilesSurface';
        await act(async () => {
            screen.tree.findByType(sourceType as never).props.onOpenFile('src/example.ts');
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(screen.tree.findAllByType('SessionDetailsPanel' as never)).toHaveLength(1);
        await act(async () => {
            screen.tree.findByType('PaneScopeProbe' as never).props.closeDetailsTab('file:src/example.ts');
        });
        expect(screen.tree.findAllByType(sourceType as never)).toHaveLength(1);
        expect(screen.tree.findAllByType('SessionDetailsPanel' as never)).toHaveLength(0);
    });

    it('opens commit details on the internal details tab without pushing a sibling stack route', async () => {
        const screen = await renderScreen(
            <AppPaneProvider>
                <CockpitSurfaceHarness
                    sessionId="s_1"
                    scopeId="session:s_1"
                    surface="git"
                    routeServerId="server-b"
                    terminalTabAvailable
                />
            </AppPaneProvider>,
        );

        const gitSurface = screen.tree.findByType('SessionGitSurface' as never);
        await act(async () => {
            gitSurface.props.onOpenCommit('abc1234 extra');
            await new Promise((resolve) => setTimeout(resolve, 0));
        });

        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(bottomTabsState.navigations).toContain('tabs');
    });

    it('opens review details on the internal details tab without pushing a sibling stack route', async () => {
        const screen = await renderScreen(
            <AppPaneProvider>
                <CockpitSurfaceHarness
                    sessionId="s_1"
                    scopeId="session:s_1"
                    surface="git"
                    routeServerId="server-b"
                    terminalTabAvailable
                />
            </AppPaneProvider>,
        );

        const gitSurface = screen.tree.findByType('SessionGitSurface' as never);
        await act(async () => {
            gitSurface.props.onOpenReviewAllChanges();
            await new Promise((resolve) => setTimeout(resolve, 0));
        });

        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(bottomTabsState.navigations).toContain('tabs');
    });

    it('opens the review from Git at the changes, whatever part of it was open last', async () => {
        const screen = await renderScreen(
            <AppPaneProvider>
                <CockpitSurfaceHarness sessionId="s_1" scopeId="session:s_1" surface="git" terminalTabAvailable />
                <PaneScopeProbe scopeId="session:s_1" />
            </AppPaneProvider>,
        );
        const pane = () => screen.tree.findByType('PaneScopeProbe' as never).props.pane as ReturnType<typeof useAppPaneScope>;
        await act(async () => selectSessionReviewSection(pane(), 'models'));

        await act(async () => {
            screen.tree.findByType('SessionGitSurface' as never).props.onOpenReviewAllChanges();
            await new Promise((resolve) => setTimeout(resolve, 0));
        });

        expect(bottomTabsState.navigations).toContain('tabs');
        expect(pane().scopeState?.details.activeTabKey).toBe('scmReview:working');
        expect(getSessionReviewSection(pane())).toBe('changes');
    });

    it('closes the details presentation when returning to chat from an opened review', async () => {
        const screen = await renderScreen(
            <AppPaneProvider>
                <CockpitSurfaceHarness
                    sessionId="s_1"
                    scopeId="session:s_1"
                    surface="git"
                    routeServerId="server-b"
                    terminalTabAvailable
                />
                <PaneScopeProbe scopeId="session:s_1" />
            </AppPaneProvider>,
        );

        const gitSurface = screen.tree.findByType('SessionGitSurface' as never);
        await act(async () => {
            gitSurface.props.onOpenReviewAllChanges();
            await new Promise((resolve) => setTimeout(resolve, 0));
        });

        let probe = screen.tree.findByType('PaneScopeProbe' as never);
        expect(probe.props.scopeState?.details).toEqual(expect.objectContaining({
            isOpen: true,
            activeTabKey: 'scmReview:working',
        }));

        await act(async () => {
            await screen.update(
                <AppPaneProvider>
                    <CockpitSurfaceHarness
                        sessionId="s_1"
                        scopeId="session:s_1"
                        surface="chat"
                        routeServerId="server-b"
                        terminalTabAvailable
                    />
                    <PaneScopeProbe scopeId="session:s_1" />
                </AppPaneProvider>,
            );
        });

        probe = screen.tree.findByType('PaneScopeProbe' as never);
        expect(probe.props.scopeState?.details).toEqual(expect.objectContaining({
            isOpen: false,
            activeTabKey: 'scmReview:working',
        }));
        expect(probe.props.scopeState?.details?.tabs).toHaveLength(1);
    });

    it('keeps root-route deep-linked details open while the chat surface settles', async () => {
        const screen = await renderScreen(
            <AppPaneProvider>
                <CockpitSurfaceHarness
                    sessionId="s_1"
                    scopeId="session:s_1"
                    surface="chat"
                    routeServerId="server-b"
                    paneUrlState={{
                        details: { kind: 'file', path: 'src/example.ts' },
                    }}
                    terminalTabAvailable
                />
                <DeepLinkDetailsProbe scopeId="session:s_1" path="src/example.ts" />
                <PaneScopeProbe scopeId="session:s_1" />
            </AppPaneProvider>,
        );

        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });

        const probe = screen.tree.findByType('PaneScopeProbe' as never);
        expect(probe.props.scopeState?.details).toEqual(expect.objectContaining({
            isOpen: true,
            activeTabKey: 'file:src/example.ts',
        }));
        expect(probe.props.scopeState?.details?.tabs).toHaveLength(1);
    });
});
