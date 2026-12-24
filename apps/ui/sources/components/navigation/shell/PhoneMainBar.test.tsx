import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installNavigationShellCommonModuleMocks } from './navigationShellTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ push: vi.fn(), friends: true, customServer: false }));

installNavigationShellCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { push: state.push } }).module;
    },
});
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 24, bottom: 0, left: 0, right: 0 }) }));
vi.mock('@/utils/platform/responsive', () => ({ useIsTablet: () => false, useDeviceType: () => 'phone' }));
vi.mock('@/hooks/server/useFriendsIdentityReadiness', () => ({ useFriendsIdentityReadiness: () => ({ isReady: state.friends }) }));
vi.mock('@/sync/domains/server/serverConfig', () => ({ isUsingCustomServer: () => state.customServer }));
vi.mock('@/components/navigation/ConnectionStatusControl', () => ({ ConnectionStatusControl: 'ConnectionStatusControl' }));
vi.mock('@/components/sessions/shell/SessionListBarButtons', () => ({ SessionListBarButtons: 'SessionListBarButtons' }));
vi.mock('@/components/inbox/actionOperations/ActionOperationActivityButton', () => ({ ActionOperationActivityButton: 'ActionOperationActivityButton' }));

async function renderBar(tab: 'sessions' | 'inbox' | 'friends' | 'settings') {
    const { PhoneMainBar } = await import('./PhoneMainBar');
    return renderScreen(<PhoneMainBar activeTab={tab} />);
}

describe('PhoneMainBar', () => {
    beforeEach(() => {
        state.push.mockReset();
        state.customServer = false;
    });

    it('gives the sessions tab the list\'s buttons and a new session', async () => {
        const screen = await renderBar('sessions');
        expect(screen.findAllByType('SessionListBarButtons' as never)).toHaveLength(1);
        await screen.pressByTestIdAsync('main-header-start-new-session');
        expect(state.push).toHaveBeenCalledOnce();
    });

    it('leaves the list\'s buttons out of the other tabs', async () => {
        for (const tab of ['inbox', 'friends', 'settings'] as const) {
            const screen = await renderBar(tab);
            expect(screen.findAllByType('SessionListBarButtons' as never)).toHaveLength(0);
            expect(screen.findByTestId('main-header-start-new-session')).toBeNull();
        }
    });

    it('shows the connection on every tab', async () => {
        for (const tab of ['sessions', 'inbox', 'friends', 'settings'] as const) {
            expect((await renderBar(tab)).findAllByType('ConnectionStatusControl' as never)).toHaveLength(1);
        }
    });
});
