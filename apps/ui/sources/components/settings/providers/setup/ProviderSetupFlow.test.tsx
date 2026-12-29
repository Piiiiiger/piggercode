import * as React from 'react';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createModalModuleMock, renderScreen } from '@/dev/testkit';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tauriDesktopState = vi.hoisted(() => ({ value: true }));
const capabilitiesState = vi.hoisted(() => ({
    invoke: vi.fn(async (): Promise<unknown> => ({
        supported: true,
        response: { ok: true, result: null },
    })),
}));
const INSTALL_REFUSED = { supported: true, response: { ok: false, error: { message: 'boom' } } };

const routerPush = vi.fn();
vi.mock('expo-router', () => createExpoRouterMock({ router: { push: routerPush } }).module);

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        View: 'View',
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        theme: {
            colors: {
                textSecondary: 'gray',
                accent: {
                    blue: 'blue',
                },
            },
        },
    });
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

vi.mock('@/agents/registry/AgentIcon', () => ({
    AgentIcon: (props: Record<string, unknown>) => React.createElement('AgentIcon', props),
}));

vi.mock('@/utils/platform/tauri', () => ({
    isTauriDesktop: () => tauriDesktopState.value,
}));

const modalMock = createModalModuleMock({
    spies: {
        confirm: vi.fn(async () => true),
    },
});
vi.mock('@/modal', () => modalMock.module);

vi.mock('@/sync/ops', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/ops')>();
    return {
        ...original,
        machineCapabilitiesInvoke: capabilitiesState.invoke,
    };
});

vi.mock('@/components/ui/cards/ActionCard', () => ({
    ActionCard: (props: Record<string, unknown> & { primaryAction?: { onPress?: () => void } }) =>
        React.createElement('ActionCard', {
            ...props,
            onPress: props.primaryAction?.onPress,
        }),
}));

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: ({ children, title }: { children?: React.ReactNode; title?: React.ReactNode }) =>
        React.createElement('ItemGroup', { title }, children),
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: Record<string, unknown>) => React.createElement('Item', props),
}));

vi.mock('../ProviderCliInstallItem', () => ({
    ProviderCliInstallItem: (props: Record<string, unknown>) => React.createElement('ProviderCliInstallItem', props),
}));

vi.mock('@/components/settings/server/hooks/usePrimaryMachineFromActiveSelection', () => ({
    usePrimaryMachineFromActiveSelection: () => 'machine-1',
}));

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    return createPartialStorageModuleMock(importOriginal, {
        useMachine: () => ({
            id: 'machine-1',
            metadata: {
                displayName: 'Primary Machine',
            },
        }),
    });
});

vi.mock('@/sync/domains/server/serverProfiles', () => ({
    getActiveServerId: () => 'server-a',
    getActiveServerSnapshot: () => ({ serverId: 'server-a', serverUrl: 'https://relay.example.test', generation: 1 }),
    listServerProfiles: () => [],
}));

const useCLIDetectionMock = vi.fn((..._args: unknown[]) => ({
    available: { codex: false, claude: false },
    resolvedPath: { codex: null, claude: null },
    resolvedCommand: { codex: null, claude: null },
    resolutionSource: { codex: null, claude: null },
    tmux: null,
    isDetecting: false,
    timestamp: 1,
    refresh: vi.fn(),
}));

vi.mock('@/hooks/auth/useCLIDetection', () => ({
    useCLIDetection: (...args: unknown[]) => useCLIDetectionMock(...args),
}));

vi.mock('@/hooks/machine/useCapabilityInstallability', () => ({
    useCapabilityInstallability: () => null,
}));

describe('ProviderSetupFlow', () => {
    beforeEach(() => {
        tauriDesktopState.value = true;
        modalMock.spies.confirm.mockClear();
        capabilitiesState.invoke.mockClear();
        routerPush.mockClear();
        useCLIDetectionMock.mockClear();
    });

    afterEach(() => {
        tauriDesktopState.value = true;
    });

    async function renderSetup() {
        const { ProviderSetupFlow } = await import('./ProviderSetupFlow');
        return renderScreen(React.createElement(ProviderSetupFlow, {
            providerIds: ['codex', 'claude'],
        }));
    }

    it('installs only the agents that remain selected and then leads to the accounts', async () => {
        const screen = await renderSetup();

        await screen.pressByTestIdAsync('provider-setup-option-codex');
        await screen.pressByTestIdAsync('provider-setup-start-card');

        expect(modalMock.spies.confirm).toHaveBeenCalledTimes(1);
        expect(capabilitiesState.invoke.mock.calls.map((call: unknown[]) => (call[1] as { id: string }).id)).toEqual(['cli.claude']);

        const finished = screen.findByTestId('provider-setup-complete-card');
        expect(finished?.props.title).toBe('settingsProviders.setup.installedTitle');
        finished?.props.primaryAction.onPress();
        expect(routerPush).toHaveBeenCalledWith('/settings/connected-services');
    });

    it('never reports success while an install has failed, and installs a failed agent again on tap', async () => {
        capabilitiesState.invoke
            .mockResolvedValueOnce(INSTALL_REFUSED)
            .mockResolvedValueOnce(INSTALL_REFUSED);
        const screen = await renderSetup();

        await screen.pressByTestIdAsync('provider-setup-start-card');
        expect(screen.findByTestId('provider-setup-complete-card')?.props.title).toBe('settingsProviders.setup.failedTitle');

        await screen.pressByTestIdAsync('provider-setup-option-codex');
        expect(screen.findByTestId('provider-setup-complete-card')?.props.title).toBe('settingsProviders.setup.failedTitle');

        await screen.pressByTestIdAsync('provider-setup-option-claude');
        expect(screen.findByTestId('provider-setup-complete-card')?.props.title).toBe('settingsProviders.setup.installedTitle');
        expect(capabilitiesState.invoke).toHaveBeenCalledTimes(4);
    });

    it('asks the machine for no CLI login', async () => {
        const screen = await renderSetup();
        await screen.pressByTestIdAsync('provider-setup-start-card');

        for (const [, options] of useCLIDetectionMock.mock.calls) {
            expect(Object.keys(options as object)).not.toContain('includeLoginStatus');
        }
    });

    it('offers the same set-up in the browser', async () => {
        tauriDesktopState.value = false;
        const screen = await renderSetup();

        await screen.pressByTestIdAsync('provider-setup-start-card');

        expect(capabilitiesState.invoke).toHaveBeenCalledTimes(2);
        expect(screen.findByTestId('provider-setup-complete-card')?.props.title).toBe('settingsProviders.setup.installedTitle');
    });
});
