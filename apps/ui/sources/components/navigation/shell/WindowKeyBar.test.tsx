import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import type { KeyboardShortcutHandlers } from '@/keyboard/runtime';
import { storage } from '@/sync/domains/state/storage';

import { installNavigationShellCommonModuleMocks } from './navigationShellTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const push = vi.hoisted(() => vi.fn());

installNavigationShellCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { push } }).module;
    },
    storage: async (importOriginal) => {
        const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        return createPartialStorageModuleMock(importOriginal, { useFriendRequestCount: () => 0 });
    },
});

vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// The connection, the updates and the running actions have a relay behind them.
vi.mock('@/components/navigation/ConnectionStatusControl', () => ({ ConnectionStatusControl: 'ConnectionStatusControl' }));
vi.mock('@/components/updates/UpdatesPopoverButton', () => ({ UpdatesEntry: 'UpdatesEntry' }));
vi.mock('@/components/inbox/actionOperations/ActionOperationActivityButton', () => ({ ActionOperationActivityButton: 'ActionOperationActivityButton' }));
vi.mock('@/hooks/server/useFriendsEnabled', () => ({ useFriendsEnabled: () => false }));

const run = {
    'session.new': vi.fn(),
    'commandPalette.open': vi.fn(),
    'session.visible.previous': vi.fn(),
    'session.visible.next': vi.fn(),
} satisfies KeyboardShortcutHandlers;

async function renderBar(settings: Partial<ReturnType<typeof storage.getState>['settings']> = {}, handlers: KeyboardShortcutHandlers = run) {
    storage.setState((state) => ({ ...state, settings: { ...state.settings, ...settings } }));
    // Both read the computer they run on when they load.
    const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
    const { WindowKeyBar } = await import('./WindowKeyBar');
    const screen = await renderScreen(<KeyboardShortcutProvider handlers={handlers}><WindowKeyBar /></KeyboardShortcutProvider>);
    /** Each thing the bar offers: its key and its name. */
    const offers = () => screen.root
        .findAll((node) => typeof node.type === 'string' && String(node.props.testID ?? '').startsWith('window-key:'))
        .map((node) => node.props.accessibilityLabel);
    return { screen, offers };
}

describe('WindowKeyBar', () => {
    beforeEach(() => {
        vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: () => undefined });
        vi.stubGlobal('navigator', { platform: 'MacIntel', userAgent: 'Mac', maxTouchPoints: 0 });
        push.mockReset();
        for (const command of Object.values(run)) command.mockReset();
        storage.setState((state) => ({
            ...state,
            settings: { ...state.settings, keyboardShortcutsV2Enabled: false, keyboardSingleKeyShortcutsEnabled: false, commandPaletteEnabled: false, keyboardShortcutDisabledCommandIdsV1: [] },
        }));
    });
    afterEach(() => vi.unstubAllGlobals());

    it('offers the commands whose keys work, and a new session always', async () => {
        const desktop = await renderBar();
        expect(desktop.offers()).toEqual(['sidebar.newSession']);
        expect(desktop.screen.getTextContent()).toContain('⌘N');

        const withKeys = await renderBar({ keyboardShortcutsV2Enabled: true, keyboardSingleKeyShortcutsEnabled: true });
        expect(withKeys.offers()).toEqual(['sidebar.newSession', 'sidebar.keys.previousSession', 'sidebar.keys.nextSession', 'sidebar.keys.shortcuts']);
        expect(withKeys.screen.getTextContent()).toContain('⌥');

        const withoutNew = await renderBar({ keyboardShortcutDisabledCommandIdsV1: ['session.new'] });
        expect(withoutNew.offers()[0]).toBe('sidebar.newSession');
        expect(withoutNew.screen.getTextContent()).not.toContain('⌘N');
    });

    it('leaves out the keys of the session list while the list is folded away', async () => {
        const { offers } = await renderBar({ keyboardShortcutsV2Enabled: true, keyboardSingleKeyShortcutsEnabled: true }, { 'session.new': run['session.new'] });

        expect(offers()).toEqual(['sidebar.newSession', 'sidebar.keys.shortcuts']);
    });

    it('runs the command of the key it shows', async () => {
        const { screen } = await renderBar({ keyboardShortcutsV2Enabled: true });

        await screen.pressByTestIdAsync('window-key:session.new');
        await screen.pressByTestIdAsync('window-key:session.visible.next');

        expect(run['session.new']).toHaveBeenCalledOnce();
        expect(run['session.visible.next']).toHaveBeenCalledOnce();
        expect(run['session.visible.previous']).not.toHaveBeenCalled();
    });

    it('leads home and to the settings, as the foot of the sidebar does', async () => {
        const { screen } = await renderBar();

        await screen.pressByTestIdAsync('desktop-sidebar-brand-button');
        await screen.pressByTestIdAsync('nav-settings');

        expect(push.mock.calls.map(([href]) => href)).toEqual(['/', '/settings']);
        expect(screen.findAllByType('ConnectionStatusControl' as never)).toHaveLength(1);
    });
});
