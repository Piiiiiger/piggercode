import React from 'react';
import { View } from 'react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installNavigationShellCommonModuleMocks } from '../navigationShellTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ platformOS: 'web', startDragging: vi.fn() }));

installNavigationShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: { get OS() { return state.platformOS; }, select: (options: Record<string, unknown>) => options[state.platformOS] ?? options.default },
        });
    },
});

vi.mock('@/components/inbox/InboxPopoverButton', () => ({
    InboxPopoverButton: (props: Record<string, unknown>) => React.createElement('InboxPopoverButton', props),
}));

vi.mock('@/components/sessions/shell/SessionListBarButtons', () => ({
    SessionListBarButtons: () => React.createElement(View, { testID: 'session-list-bar-buttons' }),
}));

vi.mock('@/utils/platform/desktopWindowBridge', () => ({
    startDesktopWindowDragging: () => state.startDragging(),
    toggleDesktopWindowMaximize: vi.fn(),
}));

async function renderBar(props: Partial<React.ComponentProps<typeof import('./DesktopSidebarChrome').DesktopSidebarChrome>> = {}) {
    const { DesktopSidebarChrome } = await import('./DesktopSidebarChrome');
    return renderScreen(
        <DesktopSidebarChrome
            desktopWindowControls={<View testID="injected-desktop-window-controls" />}
            onPressCollapse={vi.fn()}
            onPressBack={vi.fn()}
            onPressForward={vi.fn()}
            canNavigateBack
            canNavigateForward
            inboxEnabled
            inboxSummary={{ hasContent: true } as never}
            {...props}
        />,
    );
}

/** The painted parts of the bar that carry a test id, from left to right. */
function partsOf(bar: ReactTestInstance): string[] {
    const seen: string[] = [];
    for (const node of bar.findAll((candidate) => typeof candidate.type === 'string' && typeof candidate.props.testID === 'string')) {
        if (!seen.includes(node.props.testID)) seen.push(node.props.testID);
    }
    return seen;
}

describe('DesktopSidebarChrome', () => {
    beforeEach(() => {
        vi.resetModules();
        state.platformOS = 'web';
        state.startDragging.mockReset();
    });

    it('holds the window buttons, the way back and forward, and what the list offers, on one bar', async () => {
        const screen = await renderBar();
        const parts = partsOf(screen.findByTestId('desktop-sidebar-chrome')!);
        const order = [
            'injected-desktop-window-controls',
            'sidebar-collapse-button',
            'sidebar-back-button',
            'sidebar-forward-button',
            'session-list-bar-buttons',
            'sidebar-inbox-button',
        ];
        expect(parts.filter((part) => order.includes(part))).toEqual(order);
        expect(screen.findByTestId('desktop-sidebar-title-text')).toBeNull();
    });

    it('names the app in a browser, whose own window has a way back', async () => {
        const screen = await renderBar({ desktopWindowControls: null });
        expect(screen.findByTestId('desktop-sidebar-title-text')).toBeTruthy();
        expect(screen.findByTestId('desktop-window-controls-host')).toBeNull();
        expect(screen.findByTestId('sidebar-back-button')).toBeNull();
        expect(screen.findByTestId('sidebar-forward-button')).toBeNull();
        expect(screen.findByTestId('sidebar-collapse-button')).toBeTruthy();
    });

    it('offers no folding on a tablet, where nothing could open the sidebar again', async () => {
        state.platformOS = 'android';
        const screen = await renderBar({ desktopWindowControls: null });
        expect(screen.findByTestId('sidebar-collapse-button')).toBeNull();
        expect(screen.findByTestId('session-list-bar-buttons')).toBeTruthy();
    });

    it('drags the window from the bar itself, not from its buttons', async () => {
        const screen = await renderBar();
        const bar = screen.findByTestId('desktop-sidebar-chrome')!;
        const press = (onButton: boolean) => bar.props.onMouseDown({
            buttons: 1,
            preventDefault: vi.fn(),
            target: { closest: () => (onButton ? {} : null) },
        });
        press(true);
        expect(state.startDragging).not.toHaveBeenCalled();
        press(false);
        expect(state.startDragging).toHaveBeenCalledTimes(1);
    });

    it('keeps back and forward in place while there is nowhere to go', async () => {
        const onPressBack = vi.fn();
        const onPressForward = vi.fn();
        const screen = await renderBar({ canNavigateBack: false, onPressBack, onPressForward });
        expect(screen.findByTestId('sidebar-back-button')!.props.disabled).toBe(true);
        expect(screen.findByTestId('sidebar-forward-button')!.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('sidebar-forward-button');
        expect(onPressForward).toHaveBeenCalledOnce();
        expect(onPressBack).not.toHaveBeenCalled();
    });

    // The bar is over the sidebar's OPEN state, so its button closes it.
    it('shows the glyph that closes the sidebar', async () => {
        const screen = await renderBar();
        expect(screen.findByTestId('sidebar-collapse-button')!.findByType('Icon' as never).props.name).toBe('sidebar-left-close');
    });
});
