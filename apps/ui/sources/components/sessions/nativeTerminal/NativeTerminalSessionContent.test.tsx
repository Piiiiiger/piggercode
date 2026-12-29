import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});
const environment = vi.hoisted(() => ({
    deviceType: 'tablet' as 'phone' | 'tablet',
    hardwareKeyboard: false,
    clearTerminal: vi.fn(),
    requestRestart: vi.fn(),
}));
vi.mock('@/utils/platform/responsive', () => ({
    useDeviceType: () => environment.deviceType,
    useIsTablet: () => environment.deviceType === 'tablet',
}));
vi.mock('@/hooks/ui/useHasHardwareKeyboard', () => ({ useHasHardwareKeyboard: () => environment.hardwareKeyboard }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 20, left: 0, right: 0 }) }));
// The attached pane draws xterm and opens a PTY on the machine; this view only decides whether to mount it.
vi.mock('@/components/terminal/embedded/EmbeddedTerminalPane', () => ({
    EmbeddedTerminalPane: (props: Record<string, unknown>) => React.createElement('EmbeddedTerminalPane', props),
}));
vi.mock('@/components/sessions/actions/SessionHeaderAccountMenu', () => ({
    SessionHeaderAccountMenu: (props: Record<string, unknown>) => React.createElement('SessionHeaderAccountMenu', props),
}));
vi.mock('@/components/sessions/terminal/AgyAccountSwitchBanner', () => ({
    AgyAccountSwitchBanner: (props: Record<string, unknown>) => React.createElement('AgyAccountSwitchBanner', props),
}));
vi.mock('@/components/sessions/terminal/useSessionEmbeddedTerminalPty', () => ({
    useSessionEmbeddedTerminalPty: () => ({ status: 'connecting', clearTerminal: environment.clearTerminal, requestRestart: environment.requestRestart }),
}));
vi.mock('@/components/ui/buttons/RoundButton', () => ({
    RoundButton: (props: Record<string, unknown>) => React.createElement('RoundButton', props),
}));
vi.mock('@/components/ui/feedback/ActivitySpinner', () => ({
    ActivitySpinner: (props: Record<string, unknown>) => React.createElement('ActivitySpinner', props),
}));
vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: { children?: React.ReactNode }) => React.createElement('Text', props, props.children),
}));

describe('NativeTerminalSessionContent', () => {
    const originalState = storage.getState();
    afterEach(() => {
        storage.setState(originalState, true);
        environment.deviceType = 'tablet';
        environment.hardwareKeyboard = false;
    });

    async function renderSession(session: ReturnType<typeof createSessionFixture>, tabBarHeight = 0) {
        storage.setState({ sessions: { [session.id]: session } });
        const { NativeTerminalSessionContent } = await import('./NativeTerminalSessionContent');
        const { SessionTerminalActionsProvider, useSessionTerminalActions } = await import('./sessionTerminalActions');
        const { SessionCockpitBottomChromeHeightContext } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
        const bar: { actions: ReturnType<typeof useSessionTerminalActions> } = { actions: null };
        function Bar() {
            bar.actions = useSessionTerminalActions();
            return null;
        }
        const screen = await renderScreen(
            <SessionCockpitBottomChromeHeightContext.Provider value={tabBarHeight}>
                <SessionTerminalActionsProvider>
                    <Bar />
                    <NativeTerminalSessionContent sessionId={session.id} serverId={null} />
                </SessionTerminalActionsProvider>
            </SessionCockpitBottomChromeHeightContext.Provider>,
        );
        return Object.assign(screen, { bar });
    }

    function runningTerminal() {
        const base = createSessionFixture({ active: true });
        return { ...base, metadata: { ...base.metadata!, nativeTerminal: true } };
    }

    it('offers to move a chat that still runs into the terminal instead of attaching to it', async () => {
        const chat = createSessionFixture({ active: true });
        expect(chat.metadata?.nativeTerminal).not.toBe(true);

        const screen = await renderSession(chat);

        expect(screen.tree.root.findAllByType('EmbeddedTerminalPane' as never)).toHaveLength(0);
        expect(screen.findByTestId('session-native-terminal-chat-running')).not.toBeNull();
        expect(screen.findByTestId('session-native-terminal-switch')).not.toBeNull();
        expect(screen.bar.actions).toBeNull();
    });

    it('shows the CLI of a running terminal session as the page, and hands its actions to the bar over it', async () => {
        const screen = await renderSession(runningTerminal());

        const panes = screen.tree.root.findAllByType('EmbeddedTerminalPane' as never);
        expect(panes).toHaveLength(1);
        expect(panes[0]!.props.title).toBeUndefined();
        expect(screen.tree.root.findAllByType('AgyAccountSwitchBanner' as never)).toHaveLength(1);
        expect(screen.findByTestId('session-native-terminal-chat-running')).toBeNull();

        screen.bar.actions!.refresh();
        expect(environment.requestRestart).toHaveBeenCalledOnce();
        screen.bar.actions!.clear();
        expect(environment.clearTerminal).toHaveBeenCalledOnce();
        const renderer = { focus: vi.fn() };
        panes[0]!.props.terminalRef.current = renderer;
        screen.bar.actions!.focus();
        expect(renderer.focus).toHaveBeenCalledOnce();
    });

    it('takes its actions back from the bar when the session ends', async () => {
        const session = runningTerminal();
        const screen = await renderSession(session);
        expect(screen.bar.actions).not.toBeNull();

        const { act } = await import('react-test-renderer');
        await act(async () => {
            storage.setState({ sessions: { [session.id]: { ...session, active: false } } });
        });
        expect(screen.findByTestId('session-native-terminal-ended')).not.toBeNull();
        expect(screen.bar.actions).toBeNull();
    });

    it('has the keys a touch keyboard lacks only in the browser of a phone, never beside a real keyboard', async () => {
        const quickKeys = async () => (await renderSession(runningTerminal())).tree.root.findByType('EmbeddedTerminalPane' as never).props.showQuickKeys;

        expect(await quickKeys()).toBe(false);
        environment.deviceType = 'phone';
        expect(await quickKeys()).toBe(true);
        environment.hardwareKeyboard = true;
        expect(await quickKeys()).toBe(false);
    });

    it('ends above the phone\'s tab bar, or above the gesture area where there is none', async () => {
        const bottomInset = async (tabBarHeight: number) =>
            (await renderSession(runningTerminal(), tabBarHeight)).tree.root.findByType('EmbeddedTerminalPane' as never).props.bottomInset;

        expect(await bottomInset(84)).toBe(84);
        expect(await bottomInset(0)).toBe(20);
    });

    it('renders the ended-session account selector above the reopen button when stopped', async () => {
        const stopped = createSessionFixture({ active: false });
        const screen = await renderSession(stopped);

        expect(screen.findByTestId('session-native-terminal-ended')).not.toBeNull();
        const menus = screen.tree.root.findAllByType('SessionHeaderAccountMenu' as never);
        expect(menus).toHaveLength(1);
        expect(menus[0]!.props.variant).toBe('ended');
    });
});
