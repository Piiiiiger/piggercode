import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { lightTheme } from '@/theme';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        View: 'View',
        ActivityIndicator: 'ActivityIndicator',
        Platform: {
            OS: 'web',
            select: (options: Record<string, unknown>) => options.web ?? options.default,
        },
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('react-native-reanimated', () => ({
    default: { View: 'AnimatedView' },
    useAnimatedStyle: () => ({ opacity: 1 }),
    useSharedValue: (value: number) => ({ value }),
    withRepeat: (value: unknown) => value,
    withTiming: (value: unknown) => value,
}));

function flattenStyle(style: unknown): Record<string, unknown> {
    if (!style) return {};
    if (Array.isArray(style)) {
        return style.reduce((acc, item) => Object.assign(acc, flattenStyle(item)), {} as Record<string, unknown>);
    }
    if (typeof style === 'object') return style as Record<string, unknown>;
    return {};
}

// Whichever loading indicator style the user picked, a running spinner on web is driven by a CSS
// animation somewhere in its subtree and a held one has none.
function findCssAnimatedNodes(node: { findAll: (predicate: (node: any) => boolean) => unknown[] }) {
    return node.findAll((child) => typeof child.type === 'string' && flattenStyle(child.props?.style).animationName != null);
}

describe('SessionRowAttentionIndicator', () => {
    it('uses a CSS-animated spinner for compact working indicators on web instead of React Native Web ActivityIndicator', async () => {
        const { SessionRowAttentionIndicator } = await import('./SessionRowAttentionIndicator');

        const screen = await renderScreen(
            <SessionRowAttentionIndicator
                indicator="working"
                sessionId="session-a"
                attentionState="working"
                workingMode="spinner"
            />,
        );

        expect(screen.findAllByType('ActivityIndicator' as never)).toHaveLength(0);
        const spinner = screen.findByTestId('session-row-attention-indicator-spinner-session-a');
        if (!spinner) {
            throw new Error('Expected CSS working spinner to render');
        }
        expect(findCssAnimatedNodes(spinner).length).toBeGreaterThan(0);
    });

    it('draws the working spinner at 16 px so it reads beside the row\'s agent icons', async () => {
        const { SessionRowAttentionIndicator } = await import('./SessionRowAttentionIndicator');
        const screen = await renderScreen(
            <SessionRowAttentionIndicator
                indicator="working"
                sessionId="session-size"
                attentionState="working"
                workingMode="spinner"
                animationEnabled={false}
            />,
        );

        const spinner = screen.findByTestId('session-row-attention-indicator-spinner-session-size');
        expect(flattenStyle(spinner?.props.style)).toMatchObject({ width: 16, height: 16 });
    });

    it('can render compact row indicators statically for mounted offscreen web rows', async () => {
        const { SessionRowAttentionIndicator } = await import('./SessionRowAttentionIndicator');

        const workingScreen = await renderScreen(
            <SessionRowAttentionIndicator
                indicator="working"
                sessionId="session-a"
                attentionState="working"
                workingMode="spinner"
                animationEnabled={false}
            />,
        );
        const spinner = workingScreen.findByTestId('session-row-attention-indicator-spinner-session-a');
        if (!spinner) {
            throw new Error('Expected CSS working spinner to render');
        }
        expect(findCssAnimatedNodes(spinner)).toHaveLength(0);

        const failedScreen = await renderScreen(
            <SessionRowAttentionIndicator
                indicator="failed"
                sessionId="session-b"
                attentionState="failed"
                animationEnabled={false}
            />,
        );
        const dot = failedScreen.findByTestId('session-row-attention-indicator-dot-session-b');
        if (!dot) {
            throw new Error('Expected status dot to render');
        }
        expect(flattenStyle(dot.props.style).animationName).toBeUndefined();
    });

    it.each([
        ['ready', 'ready', lightTheme.colors.text.link],
        ['permission', 'permission_required', lightTheme.colors.text.link],
        ['action', 'action_required', lightTheme.colors.text.link],
        ['failed', 'failed', lightTheme.colors.state.danger.foreground],
        ['reviewed', 'quiet', lightTheme.colors.state.neutral.foreground],
    ] as const)('says a %s turn in words when the row gives it a label, in the colour of its mark, in place of the bare dot', async (indicator, attentionState, color) => {
        const { SessionRowAttentionIndicator } = await import('./SessionRowAttentionIndicator');
        const screen = await renderScreen(
            <SessionRowAttentionIndicator
                indicator={indicator}
                sessionId="labelled"
                attentionState={attentionState}
                label="the state in words"
                animationEnabled={false}
            />,
        );

        const label = screen.findByTestId('session-row-attention-indicator-label-labelled:label');
        expect(label?.props.children).toBe('the state in words');
        expect(flattenStyle(label?.props.style).color).toBe(color);
        // The state stays findable by its attention state, and the bare dot gives way to the label.
        expect(screen.findByTestId(`session-list-attention-indicator-labelled-${attentionState}`)).toBeTruthy();
        expect(screen.findByTestId('session-row-attention-indicator-dot-labelled')).toBeNull();
    });

    it.each([
        ['permission', 'permission_required'],
        ['reviewed', 'quiet'],
    ] as const)('shows only the dot of a %s turn where the word has no room for its first glyph, and still announces the word', async (indicator, attentionState) => {
        const { SessionRowAttentionIndicator } = await import('./SessionRowAttentionIndicator');
        const screen = await renderScreen(
            <SessionRowAttentionIndicator indicator={indicator} sessionId="narrow" attentionState={attentionState} label="已查阅" animationEnabled={false} />,
        );
        const label = () => screen.findByTestId('session-row-attention-indicator-label-narrow:label');
        const giveLabelRoom = (width: number) => act(() => {
            label()?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 12 } } });
        });

        giveLabelRoom(3);
        expect(flattenStyle(label()?.props.style).opacity).toBe(0);
        expect(screen.findByTestId('session-row-attention-indicator-label-narrow:dot')).toBeTruthy();
        expect(screen.findByTestId('session-row-attention-indicator-narrow')?.props.accessibilityLabel).toBe('已查阅');

        // Two glyphs, the shortest word a row says (「错误」), in the smallest type.
        giveLabelRoom(16);
        expect(flattenStyle(label()?.props.style).opacity ?? 1).toBe(1);
    });

    it('keeps the bare dot for a finished turn when the row gives no label, and the spinner even with one', async () => {
        const { SessionRowAttentionIndicator } = await import('./SessionRowAttentionIndicator');
        const dotScreen = await renderScreen(
            <SessionRowAttentionIndicator indicator="ready" sessionId="bare" attentionState="ready" animationEnabled={false} />,
        );
        expect(dotScreen.findByTestId('session-row-attention-indicator-dot-bare')).toBeTruthy();
        expect(dotScreen.findByTestId('session-row-attention-indicator-label-bare:label')).toBeNull();

        const workingScreen = await renderScreen(
            <SessionRowAttentionIndicator indicator="working" sessionId="busy" attentionState="working" label="working" animationEnabled={false} />,
        );
        expect(workingScreen.findByTestId('session-row-attention-indicator-spinner-busy')).toBeTruthy();
        expect(workingScreen.findByTestId('session-row-attention-indicator-label-busy:label')).toBeNull();
    });

    it.each(['spinner', 'pulse'] as const)('keeps the %s working mark and shows unread only at its center until read', async (workingMode) => {
        const { SessionRowAttentionIndicator } = await import('./SessionRowAttentionIndicator');
        const element = (hasUnreadMessages: boolean) => <SessionRowAttentionIndicator indicator="working" attentionState="working"
            sessionId="background-unread" hasUnreadMessages={hasUnreadMessages} workingMode={workingMode} workingSpinnerTone="neutral" animationEnabled={false} />;
        const screen = await renderScreen(element(true));
        const markColor = () => screen.tree.root.findAll(node =>
            typeof node.props.color === 'string' && /^session-row-attention-indicator-(spinner|dot)-/.test(node.props.testID ?? ''))[0]?.props.color;
        const normalColor = workingMode === 'spinner' ? lightTheme.colors.text.tertiary : lightTheme.colors.state.info.foreground;
        expect(markColor()).toBe(normalColor);
        expect(screen.findByTestId('session-row-unread-center-background-unread')).toBeTruthy();
        expect(screen.findByTestId('session-row-unread-indicator-background-unread')).toBeNull();
        await screen.update(element(false));
        expect(markColor()).toBe(normalColor);
        expect(screen.findByTestId('session-row-unread-center-background-unread')).toBeNull();
    });

});
