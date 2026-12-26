import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { findTestInstanceByTypeContainingText, renderScreen } from '@/dev/testkit';
import { builtInThemeSkin } from '@/dev/testkit/fixtures/themeSkinFixtures';
import { ThemeSkinContext } from '@/theme/skins/ThemeSkinContext';
import { installEmbeddedTerminalPaneCommonModuleMocks } from './embeddedTerminalPaneTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installEmbeddedTerminalPaneCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: (props: any) => React.createElement('View', props, props.children),
            Pressable: (props: any) => React.createElement('Pressable', props, props.children),
            Platform: {
                OS: 'web',
                select: (value: any) => value?.default ?? null,
            },
        });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    text: '#fff',
                    textSecondary: '#aaa',
                },
            },
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key: string) => key,
        });
    },
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: (props: any) => React.createElement('Ionicons', props),
}));

vi.mock('@/components/ui/buttons/PrimaryCircleIconButton', () => ({
    PrimaryCircleIconButton: (props: any) => React.createElement('PrimaryCircleIconButton', props, props.children),
}));

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
}));

vi.mock('@/utils/ui/clipboard', () => ({
    setClipboardStringSafe: vi.fn(),
}));

vi.mock('@/utils/url/openExternalUrl', () => ({
    openExternalUrl: vi.fn(),
}));

import { EmbeddedTerminalPaneFrame } from './EmbeddedTerminalPaneFrame';
import { embeddedTerminalPaneStyles } from './embeddedTerminalPaneStyles';
import type { EmbeddedTerminalPaneController } from './types';

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return Object.assign({}, ...style.map((entry) => flattenStyle(entry)));
    }
    if (style && typeof style === 'object') {
        return style as Record<string, unknown>;
    }
    return {};
}

const connectedController: EmbeddedTerminalPaneController = {
    status: 'connected',
    error: null,
    detectedUrl: null,
    onInput: () => {},
    onResize: () => {},
    onReady: () => {},
    clearTerminal: () => {},
    requestRestart: () => {},
    retryConnect: () => {},
    dismissDetectedUrl: () => {},
};

describe('EmbeddedTerminalPaneFrame', () => {
    it('keeps the disconnected overlay inside the terminal surface so toolbar actions remain accessible', async () => {
        const controller: EmbeddedTerminalPaneController = {
            status: 'exited',
            error: null,
            detectedUrl: null,
            onInput: () => {},
            onResize: () => {},
            onReady: () => {},
            clearTerminal: () => {},
            requestRestart: () => {},
            retryConnect: () => {},
            dismissDetectedUrl: () => {},
        };

        const screen = await renderScreen(
            React.createElement(EmbeddedTerminalPaneFrame, {
                title: 'Provider login terminal',
                controller,
                onRequestClose: () => {},
                surface: React.createElement('TerminalSurface'),
                testIdPrefix: 'provider-auth-terminal',
                platformOS: 'web',
            }),
        );

        const overlay = screen.findByTestId('provider-auth-terminal-overlay');
        expect(overlay).toBeTruthy();
        expect(overlay?.parent?.props.style).toBe(embeddedTerminalPaneStyles.terminalSurface);
        expect(screen.findByTestId('provider-auth-terminal-close')).toBeTruthy();
    });

    it('ends above the keyboard, with the keys right under the terminal', async () => {
        const render = async (insets: { keyboardBottomInset?: number; bottomInset?: number }) => {
            const screen = await renderScreen(
                <EmbeddedTerminalPaneFrame
                    title="Terminal"
                    controller={connectedController}
                    surface={React.createElement('TerminalSurface')}
                    footer={React.createElement('QuickKeys')}
                    testIdPrefix="embedded-terminal"
                    platformOS="ios"
                    {...insets}
                />,
            );
            return screen.findByTestId('embedded-terminal-root')!;
        };

        // What covers the bottom is the keyboard or the tab bar under it, never both on top of each other.
        expect(flattenStyle((await render({ keyboardBottomInset: 216, bottomInset: 84 })).props.style).paddingBottom).toBe(216);
        const root = await render({ keyboardBottomInset: 0, bottomInset: 84 });
        expect(flattenStyle(root.props.style).paddingBottom).toBe(84);

        const order = root.findAll((node) => ['TerminalSurface', 'QuickKeys'].includes(String(node.type))).map((node) => String(node.type));
        expect(order).toEqual(['TerminalSurface', 'QuickKeys']);
        expect(root.findByProps({ testID: 'embedded-terminal-surface' }).findAllByType('QuickKeys' as never)).toHaveLength(0);
    });

    it('is the page itself without a title: no toolbar of its own', async () => {
        const screen = await renderScreen(
            <EmbeddedTerminalPaneFrame
                controller={connectedController}
                surface={React.createElement('TerminalSurface')}
                testIdPrefix="page-terminal"
                platformOS="web"
            />,
        );

        expect(screen.tree.root.findAllByType('TerminalSurface' as never)).toHaveLength(1);
        expect(screen.findByTestId('page-terminal-clear')).toBeNull();
        expect(screen.findByTestId('page-terminal-restart')).toBeNull();
    });

    it('stands on the ground of the terminal\'s own screen, and keeps the notes about it on the app\'s', async () => {
        const [page, terminal] = ['#fafafa', '#101010'];
        vi.resetModules();
        vi.doMock('react-native-unistyles', async () => {
            const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
            return createUnistylesMock({ theme: { colors: { surface: { base: page }, terminalScreen: { background: terminal } } } });
        });
        const { EmbeddedTerminalPaneFrame } = await import('./EmbeddedTerminalPaneFrame');
        const screen = await renderScreen(
            <EmbeddedTerminalPaneFrame
                controller={{ ...connectedController, status: 'exited' }}
                surface={React.createElement('TerminalSurface')}
                testIdPrefix="page-terminal"
                platformOS="web"
            />,
        );
        const ground = (id: string) => flattenStyle(screen.findByTestId(`page-terminal-${id}`)!.props.style).backgroundColor;

        expect(ground('surface')).toBe(terminal);
        expect(ground('root')).toBe(page);
        expect(ground('overlay')).toBe(page);
    });

    it('has the room around it that the skin gives a terminal page, and keeps its own in a panel', async () => {
        const skin = builtInThemeSkin('terminalLight');
        const surface = async (title?: string) => {
            const screen = await renderScreen(
                <ThemeSkinContext.Provider value={skin}>
                    <EmbeddedTerminalPaneFrame title={title} controller={connectedController} surface={React.createElement('TerminalSurface')} testIdPrefix="t" platformOS="web" />
                </ThemeSkinContext.Provider>,
            );
            return flattenStyle(screen.findByTestId('t-surface')!.props.style);
        };

        expect(await surface()).toMatchObject(skin.terminal!.page);
        expect(await surface('Shell')).toEqual(flattenStyle(embeddedTerminalPaneStyles.terminalSurface));
    });

    it('says what a connecting terminal waits for, with no retry to press', async () => {
        const controller: EmbeddedTerminalPaneController = {
            status: 'connecting',
            error: 'terminal_machine_waiting',
            detectedUrl: null,
            onInput: () => {},
            onResize: () => {},
            onReady: () => {},
            clearTerminal: () => {},
            requestRestart: () => {},
            retryConnect: () => {},
            dismissDetectedUrl: () => {},
        };

        const screen = await renderScreen(
            React.createElement(EmbeddedTerminalPaneFrame, {
                title: 'Agent terminal',
                controller,
                surface: React.createElement('TerminalSurface'),
                testIdPrefix: 'agent-terminal',
                platformOS: 'web',
            }),
        );

        expect(screen.findByTestId('agent-terminal-overlay')).toBeTruthy();
        expect(screen.findByTestId('agent-terminal-overlay-body')?.props.children).toBe('terminalEmbedded.errors.machineWaiting');
        expect(screen.findByTestId('agent-terminal-retry')).toBeNull();
    });

    it('says in the app\'s language why a terminal could not open, where that is known', async () => {
        const overlayBody = async (error: string) => {
            const screen = await renderScreen(
                <EmbeddedTerminalPaneFrame
                    controller={{ ...connectedController, status: 'error', error }}
                    surface={React.createElement('TerminalSurface')}
                    testIdPrefix="agent-terminal"
                    platformOS="web"
                />,
            );
            return screen.findByTestId('agent-terminal-overlay-body')?.props.children;
        };

        expect(await overlayBody('RPC method not available')).toBe('errors.daemonUnavailableBody');
        expect(await overlayBody('Something of its own')).toBe('Something of its own');
    });

    it('keeps the screen in sight under a small badge while it reconnects', async () => {
        const controller: EmbeddedTerminalPaneController = {
            status: 'reconnecting',
            error: null,
            detectedUrl: null,
            onInput: () => {},
            onResize: () => {},
            onReady: () => {},
            clearTerminal: () => {},
            requestRestart: () => {},
            retryConnect: () => {},
            dismissDetectedUrl: () => {},
        };

        const screen = await renderScreen(
            React.createElement(EmbeddedTerminalPaneFrame, {
                title: 'Agent terminal',
                controller,
                surface: React.createElement('TerminalSurface'),
                testIdPrefix: 'agent-terminal',
                platformOS: 'web',
            }),
        );

        expect(screen.findByTestId('agent-terminal-overlay')).toBeNull();
        const badge = screen.findByTestId('agent-terminal-reconnecting');
        expect(badge).toBeTruthy();
        expect(findTestInstanceByTypeContainingText(badge!, 'Text', 'terminalEmbedded.reconnecting')).toBeTruthy();
    });

    it('renders a single loading message without duplicate stacked common.loading text while connecting', async () => {
        const controller: EmbeddedTerminalPaneController = {
            status: 'connecting',
            error: null,
            detectedUrl: null,
            onInput: () => {},
            onResize: () => {},
            onReady: () => {},
            clearTerminal: () => {},
            requestRestart: () => {},
            retryConnect: () => {},
            dismissDetectedUrl: () => {},
        };

        const screen = await renderScreen(
            React.createElement(EmbeddedTerminalPaneFrame, {
                title: 'Agent terminal',
                controller,
                surface: React.createElement('TerminalSurface'),
                testIdPrefix: 'agent-terminal',
                platformOS: 'web',
            }),
        );

        const overlay = screen.findByTestId('agent-terminal-overlay');
        expect(overlay).toBeTruthy();
        const loadingNodes = overlay!.findAll((node) => String(node.type) === 'Text' && node.props.children === 'common.loading');
        expect(loadingNodes).toHaveLength(1);
        expect(screen.findByTestId('agent-terminal-overlay-body')?.props.children).toBe('common.loading');
    });
});
