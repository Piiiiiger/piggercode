import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installMachineDetailsCommonModuleMocks } from './machineDetailsTestHelpers';

type ReactActEnvironmentGlobal = typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
};

(globalThis as ReactActEnvironmentGlobal).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).expo = { EventEmitter: class {} };

const { refreshMachinesThrottledSpy, switchSpy, itemSpy, browseSpy, machineState, lookUp } = vi.hoisted(() => ({
    refreshMachinesThrottledSpy: vi.fn(async () => {}),
    switchSpy: vi.fn(async () => true),
    itemSpy: vi.fn(),
    browseSpy: vi.fn(),
    machineState: { current: null as any },
    lookUp: { status: 'idle' as string },
}));

installMachineDetailsCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        const routerMock = createExpoRouterMock({
            router: { back: vi.fn(), push: vi.fn(), replace: vi.fn() },
            params: { id: 'machine-1' },
        });
        return routerMock.module;
    },
    storage: async (importOriginal) => {
        const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleMock({
            importOriginal,
            overrides: {
                storage: { getState: () => ({}) } as any,
                useSessions: () => [],
                useAllMachines: () => [machineState.current],
                useMachine: () => machineState.current,
                useSetting: () => false,
                useSettingMutable: () => [null, vi.fn()],
                useSettings: () => ({ schemaVersion: 1 } as any),
            },
        });
    },
});

vi.mock('@/components/ui/lists/Item', () => ({ Item: (props: any) => { itemSpy(props); return null; } }));
vi.mock('@/components/ui/lists/ItemGroup', () => ({ ItemGroup: ({ children }: any) => React.createElement(React.Fragment, null, children) }));
vi.mock('@/components/ui/lists/ItemList', () => ({ ItemList: ({ children }: any) => React.createElement(React.Fragment, null, children) }));
vi.mock('@/components/ui/forms/MultiTextInput', () => ({ MultiTextInput: () => null }));
vi.mock('@/components/ui/pathBrowser/PathInputBrowseButton', () => ({
    PathInputBrowseButton: (props: any) => { browseSpy(props); return null; },
}));
vi.mock('@/components/ui/pathBrowser/openMachinePathBrowserModal', () => ({
    openMachinePathBrowserModal: vi.fn(async () => null),
}));
vi.mock('@/components/machines/DetectedClisList', () => ({ DetectedClisList: () => null }));
vi.mock('@/components/ui/forms/Switch', () => ({ Switch: () => null }));
vi.mock('@/components/ui/text/Text', () => ({
    Text: 'Text',
    TextInput: 'TextInput',
}));
vi.mock('@/components/machines/InstallableDepInstaller', () => ({ InstallableDepInstaller: () => null }));

vi.mock('@/hooks/session/useNavigateToSession', () => ({ useNavigateToSession: () => () => {} }));
vi.mock('@/hooks/ui/useMountedShouldContinue', () => ({
    useMountedShouldContinue: () => () => true,
}));
vi.mock('@/hooks/server/useMachineCapabilitiesCache', () => ({
    useMachineCapabilitiesCache: () => ({ state: { status: lookUp.status }, refresh: vi.fn() }),
}));

vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) => {
    const { createServerProfilesModuleMock } = await import('@/dev/testkit/mocks/serverProfiles');
    return createServerProfilesModuleMock({
        importOriginal,
        overrides: {
            getActiveServerId: () => 'server-a',
            listServerProfiles: () => [
                { id: 'server-a', serverUrl: 'https://server-a.example.test', name: 'Server A', createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
                { id: 'server-b', serverUrl: 'https://server-b.example.test', name: 'Server B', createdAt: 2, updatedAt: 2, lastUsedAt: 2 },
            ],
        },
    });
});

vi.mock('@/sync/domains/server/activeServerSwitch', () => ({
    setActiveServerAndSwitch: switchSpy,
}));

vi.mock('@/sync/sync', () => ({
    sync: {
        refreshMachinesThrottled: refreshMachinesThrottledSpy,
        refreshMachines: vi.fn(),
        retryNow: vi.fn(),
    },
}));
vi.mock('@/utils/system/fireAndForget', () => ({
    fireAndForget: (promise: Promise<unknown>, options?: { onError?: (error: unknown) => void }) => {
        void promise.catch((error) => {
            options?.onError?.(error);
        });
    },
}));
vi.mock('@/utils/errors/daemonUnavailableAlert', () => ({
    tryShowDaemonUnavailableAlertForRpcError: () => false,
}));

vi.mock('@/utils/sessions/sessionUtils', () => ({ formatPathRelativeToHome: () => '', getSessionName: () => '', getSessionSubtitle: () => '' }));
vi.mock('@/utils/path/pathUtils', () => ({ resolveAbsolutePath: () => '' }));
vi.mock('@/capabilities/installablesRegistry', () => ({ getInstallablesRegistryEntries: () => [] }));
vi.mock('@/agents/catalog/catalog', () => ({
    AGENT_IDS: ['codex'],
    DEFAULT_AGENT_ID: 'codex',
    getAgentCore: () => ({ cli: { detectKey: 'codex' } }),
    isAgentId: () => true,
}));
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: () => null,
}));
vi.mock('@/sync/ops/sessionMachineTarget', () => ({
    readMachineTargetForSession: () => null,
}));

describe('MachineDetailScreen (starting a session)', () => {
    function machine(state: Readonly<{ lastSeenMsAgo: number; revokedAt?: number }>) {
        const now = Date.now();
        return {
            id: 'machine-1',
            active: true,
            activeAt: now - state.lastSeenMsAgo,
            createdAt: now,
            updatedAt: now,
            seq: 0,
            metadata: { displayName: 'Mac', host: 'mac', platform: 'darwin', homeDir: '/Users/me' },
            metadataVersion: 1,
            daemonState: null,
            daemonStateVersion: 0,
            revokedAt: state.revokedAt ?? null,
        };
    }

    async function renderMachinePage(status: string, state: Parameters<typeof machine>[0]) {
        machineState.current = machine(state);
        lookUp.status = status;
        itemSpy.mockClear();
        browseSpy.mockClear();
        const { default: MachineDetailScreen } = await import('@/app/(app)/machine/[id]');
        await renderScreen(React.createElement(MachineDetailScreen));
        await flushHookEffects({ cycles: 2, turns: 1 });
        return {
            saysOffline: itemSpy.mock.calls.some(([props]) => props?.title === 'machine.offlineUnableToSpawn'),
            canStart: browseSpy.mock.calls.at(-1)?.[0]?.disabled === false,
        };
    }

    it.each(['loading', 'error', 'loaded'])('an online computer can start a session while its abilities are %s', async (status) => {
        expect(await renderMachinePage(status, { lastSeenMsAgo: 0 })).toEqual({ saysOffline: false, canStart: true });
    });

    it('says that it is offline only when it is', async () => {
        expect(await renderMachinePage('idle', { lastSeenMsAgo: 3_600_000 })).toEqual({ saysOffline: true, canStart: false });
    });

    it('a revoked computer starts nothing and is not called offline', async () => {
        expect(await renderMachinePage('loaded', { lastSeenMsAgo: 0, revokedAt: 1 })).toEqual({ saysOffline: false, canStart: false });
    });
});
