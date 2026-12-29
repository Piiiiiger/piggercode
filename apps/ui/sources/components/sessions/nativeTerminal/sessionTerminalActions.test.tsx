import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { navigate } }).module);

import { AppPaneProvider, useAppPaneContext } from '@/components/appShell/panes/AppPaneProvider';
import { SessionCockpitSurfaceNavigationProvider } from '@/components/workspaceCockpit/session/SessionCockpitSurfaceNavigation';
import { SessionTerminalActionsProvider, useOfferSessionTerminalActions, useShowSessionTerminal } from './sessionTerminalActions';

const SCOPE = 'session:s1';
const REVIEW = 'scmReview:working';
const focus = vi.fn();
const terminal = { refresh: () => {}, clear: () => {}, focus };

beforeEach(() => {
    navigate.mockReset();
    focus.mockReset();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
});
afterEach(() => {
    standardCleanup();
    vi.unstubAllGlobals();
});

/** A review of the changes over a session's terminal, with what surrounds it. */
async function reviewIn(around: (review: React.ReactElement) => React.ReactElement) {
    const page = { panes: null as ReturnType<typeof useAppPaneContext>['state'] | null, show: () => {} };
    function Review() {
        const { dispatch, state } = useAppPaneContext();
        page.panes = state;
        page.show = useShowSessionTerminal('s1');
        React.useEffect(() => {
            dispatch({ type: 'activateScope', scopeId: SCOPE });
            dispatch({ type: 'openRight', scopeId: SCOPE, tabId: 'git' });
            dispatch({ type: 'openDetailsTab', scopeId: SCOPE, tab: { key: REVIEW, kind: 'scmReview', title: 'Review', resource: {} }, openAs: 'pinned' });
            dispatch({ type: 'setDetailsTabState', scopeId: SCOPE, tabKey: REVIEW, nextState: { scrollTop: 120 } });
            dispatch({ type: 'enterFocusMode', scopeId: SCOPE });
        }, [dispatch]);
        return null;
    }
    await renderScreen(<AppPaneProvider>{around(<Review />)}</AppPaneProvider>);
    return {
        showTerminal: () => act(async () => {
            page.show();
            await new Promise((resolve) => setTimeout(resolve, 20));
        }),
        panes: () => page.panes!,
    };
}

function Terminal() {
    useOfferSessionTerminalActions(terminal);
    return null;
}

describe('useShowSessionTerminal', () => {
    it('uncovers the terminal of the page and gives it the keyboard, keeping the review as it was', async () => {
        const page = await reviewIn((review) => <SessionTerminalActionsProvider><Terminal />{review}</SessionTerminalActionsProvider>);
        expect(page.panes().focusMode.scopeId).toBe(SCOPE);

        await page.showTerminal();

        const scope = page.panes().scopes[SCOPE]!;
        expect(page.panes().focusMode.scopeId).toBeNull();
        expect(scope.details.isOpen).toBe(false);
        expect(scope.right.isOpen).toBe(false);
        expect(scope.details.tabs.map((tab) => tab.key)).toEqual([REVIEW]);
        expect(scope.details.tabState[REVIEW]).toEqual({ scrollTop: 120 });
        expect(focus).toHaveBeenCalledOnce();
        expect(navigate).not.toHaveBeenCalled();
    });

    it('turns a phone to the terminal', async () => {
        const switchSurface = vi.fn();
        const page = await reviewIn((review) => (
            <SessionCockpitSurfaceNavigationProvider value={{ switchSurface, returnToPreviousSurface: () => {} }}>
                <SessionTerminalActionsProvider>{review}</SessionTerminalActionsProvider>
            </SessionCockpitSurfaceNavigationProvider>
        ));

        await page.showTerminal();

        expect(switchSurface.mock.calls).toEqual([['chat']]);
        expect(navigate).not.toHaveBeenCalled();
    });

    it('opens the session from a page of its own, which closes itself', async () => {
        const page = await reviewIn((review) => review);

        await page.showTerminal();

        expect(navigate).toHaveBeenCalledOnce();
        expect(navigate.mock.calls[0]![0]).toMatch(/^\/session\/s1\?(.*&)?mobileSurface=chat/);
        expect(page.panes().scopes[SCOPE]!.details.isOpen).toBe(true);
    });
});
