import * as React from 'react';
import { StyleSheet } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installConnectionStatusControlCommonModuleMocks } from './connectionStatusControlTestHelpers';


(
    globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT?: boolean;
    }
).IS_REACT_ACT_ENVIRONMENT = true;

installConnectionStatusControlCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                OS: 'web',
                select: (options: { web?: unknown; default?: unknown; ios?: unknown; android?: unknown }) =>
                    options.web ?? options.default ?? options.ios ?? options.android,
            },
            View: 'View',
            Pressable: 'Pressable',
        });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    status: {
                        connected: '#00ff00',
                        connecting: '#ffcc00',
                        actionRequired: '#ff9900',
                        disconnected: '#999999',
                        error: '#ff0000',
                        default: '#999999',
                    },
                    text: '#111111',
                    textSecondary: '#666666',
                },
            },
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
    storage: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({
            useSocketStatus: () => ({ status: 'connected' }),
            useSyncError: () => null,
            useLastSyncAt: () => null,
            useSettingMutable: () => [null, vi.fn()],
        });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            router: { replace: vi.fn(), push: vi.fn() },
        }).module;
    },
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
}));

vi.mock('@/components/ui/status/StatusDot', () => ({
    StatusDot: 'StatusDot',
}));

vi.mock('@/components/ui/popover', () => ({
    Popover: ({ open, children }: any) => (open ? React.createElement(React.Fragment, null, typeof children === 'function' ? children({ maxHeight: 400 }) : children) : null),
    PopoverScope: ({ children }: any) => React.createElement(React.Fragment, null, children),
}));

vi.mock('@/components/ui/overlays/FloatingOverlay', () => ({
    FloatingOverlay: ({ children }: any) => React.createElement(React.Fragment, null, children),
}));

vi.mock('@/sync/domains/server/serverConfig', () => ({
    getServerUrl: () => 'https://cloud.example.test',
}));

vi.mock('@/sync/domains/server/serverProfiles', () => ({
    areServerProfileIdentifiersEquivalent: (left: unknown, right: unknown) => String(left ?? '').trim() === String(right ?? '').trim(),
    getActiveServerId: () => 'srv-1',
    getServerProfileById: (id: string) =>
        id === 'srv-1'
            ? { id: 'srv-1', name: 'Happier Cloud', serverUrl: 'https://cloud.example.test' }
            : null,
    listServerProfiles: () => [{ id: 'srv-1', name: 'Happier Cloud', serverUrl: 'https://cloud.example.test' }],
    resolveServerProfileScopeId: (profile: { id: string; serverIdentityId?: string | null }) =>
        profile.serverIdentityId ?? profile.id,
    setActiveServerId: vi.fn(),
}));

vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => ({ isAuthenticated: true, refreshFromActiveServer: vi.fn(async () => {}) }),
}));

vi.mock('@/auth/storage/tokenStorage', () => ({
    TokenStorage: { getCredentialsForServerUrl: vi.fn(async () => ({ token: 't', secret: 's' })) },
}));

vi.mock('@/sync/runtime/orchestration/connectionManager', () => ({
    switchConnectionToActiveServer: vi.fn(async () => {}),
}));

vi.mock('@/sync/domains/server/selection/serverSelectionResolver', () => ({
    listServerSelectionTargets: () => [],
}));

vi.mock('@/sync/domains/server/selection/serverSelectionResolution', () => ({
    resolveActiveServerSelectionFromRawSettings: () => ({ activeTarget: { kind: 'server', id: 'srv-1' } }),
}));

vi.mock('@/sync/domains/server/url/serverUrlDisplay', () => ({
    toServerUrlDisplay: (value: string) => value,
}));

vi.mock('@/components/navigation/connection/useConnectionTargetActions', () => ({
    useConnectionTargetActions: () => [],
}));

vi.mock('@/components/navigation/connection/ConnectionTargetList', () => ({
    ConnectionTargetList: () => null,
}));

vi.mock('@/components/settings/server/modals/ServerSwitchAuthPrompt', () => ({
    promptSignedOutServerSwitchConfirmation: vi.fn(async () => true),
}));

vi.mock('@/components/navigation/connectionStatus/useConnectionHealth', () => ({
    useConnectionHealth: () => ({
        kind: 'no_machine',
        tone: 'attention',
        color: '#ff9900',
        isPulsing: false,
        statusLabelKey: 'status.actionRequired',
        machineLabelKey: 'newSession.noMachinesFound',
        onlineCount: 0,
        hasUnknownMachines: false,
    }),
}));

describe('ConnectionStatusControl (label)', () => {
    it('says how the connection stands, and leaves the server\'s name to the control\'s own name', async () => {
        const { ConnectionStatusControl } = await import('./ConnectionStatusControl');

        const screen = await renderScreen(React.createElement(ConnectionStatusControl, { variant: 'header' }));
        expect(screen.getTextContent()).toContain('connectionStatus.summary.noMachines');
        expect(screen.getTextContent()).not.toContain('Happier Cloud');
        expect(screen.findByTestId('connection-status-button')!.props.accessibilityLabel).toContain('Happier Cloud');
    });

    it('names the state of the live connection in words', async () => {
        const { ConnectionStatusControl } = await import('./ConnectionStatusControl');

        const screen = await renderScreen(React.createElement(ConnectionStatusControl, { variant: 'header' }));
        await screen.pressByTestIdAsync('connection-status-button');
        expect(screen.getTextContent()).toContain('connectionStatus.labels.socket status.connected');
    });

    it('stays on one line beside the icons, however long the words are', async () => {
        const { ConnectionStatusControl } = await import('./ConnectionStatusControl');

        const screen = await renderScreen(React.createElement(ConnectionStatusControl, { variant: 'sidebar' }));
        const button = screen.findAll((node) => typeof node.type === 'string' && node.props.testID === 'connection-status-button')[0]!;
        const trigger = StyleSheet.flatten(typeof button.props.style === 'function' ? button.props.style({ pressed: false }) : button.props.style);
        expect(trigger).toMatchObject({ flexShrink: 1, minWidth: 0 });
        const label = screen.findByType('Text' as any);
        expect(label!.props.numberOfLines).toBe(1);
        expect(StyleSheet.flatten(label!.props.style)).toMatchObject({ flexShrink: 1, minWidth: 0 });
    });

    it('uses the action-required status color when the server is connected but no machines are available', async () => {
        const { ConnectionStatusControl } = await import('./ConnectionStatusControl');

        const screen = await renderScreen(React.createElement(ConnectionStatusControl, { variant: 'header' }));

        const dot = screen.findByType('StatusDot' as any);
        expect(dot.props.color).toBe('#ff9900');
    });
});
