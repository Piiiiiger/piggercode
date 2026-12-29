import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { profileDefaults, type Profile } from '@/sync/domains/profiles/profile';
import type { ProviderSettingsPlugin } from '@/agents/providers/shared/providerSettingsPlugin';
import { createPassThroughModule } from '@/dev/testkit/mocks/components';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { createReactNativeWebMock } from '@/dev/testkit/mocks/reactNative';
import { createStorageModuleMock, createStoreHooksModuleMock } from '@/dev/testkit/mocks/storage';
import { createTextModuleMock } from '@/dev/testkit/mocks/text';
import { createUnistylesMock } from '@/dev/testkit/mocks/unistyles';
import { createExpoVectorIconsMock } from '@/dev/testkit/mocks/icons';
import {
    flushHookEffects,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { installSessionSettingsEntryModuleMocks } from '../sessionSettingsEntryTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let mockProviderId: string | null = 'codex';
const routerPushSpy = vi.fn();
const modalShowSpy = vi.fn();
const mockProviderSettingsPlugin = vi.hoisted(
    () => vi.fn<(providerId: string) => ProviderSettingsPlugin | null>(() => null),
);
const featureEnabledById = new Map<string, boolean>();

const machineCapabilitiesInvokeMock = vi.fn(async () => ({
    supported: true,
    response: { ok: true, result: { plan: null } },
}));
const applySettingsMock = vi.fn();
const tauriDesktopState = vi.hoisted(() => ({ value: true }));
const cliDetectionState = {
    available: { codex: false } as Record<string, boolean | null>,
    resolvedPath: { codex: null } as Record<string, string | null>,
    resolutionSource: { codex: null } as Record<string, 'override' | 'system' | 'managed' | null>,
    tmux: null,
    isDetecting: false,
    timestamp: 1,
    refresh: vi.fn(),
};
const useCLIDetectionMock = vi.fn();
const useCapabilityInstallabilityMock = vi.fn();
function createConnectedServiceProfile(
    profileId = 'work',
): Profile['connectedServicesV2'][number]['profiles'][number] {
    return {
        profileId,
        status: 'connected',
        kind: 'oauth',
        providerEmail: null,
        providerAccountId: null,
        expiresAt: null,
        lastUsedAt: null,
        health: null,
    };
}

function createCodexConnectedService(
    overrides: Partial<Profile['connectedServicesV2'][number]> = {},
): Profile['connectedServicesV2'][number] {
    return {
        serviceId: 'openai-codex',
        profiles: [createConnectedServiceProfile()],
        groups: [],
        ...overrides,
    };
}

let profileState: Profile = {
    ...profileDefaults,
    id: 'profile-1',
    connectedServicesV2: [createCodexConnectedService()],
};
let machinesState = [
    { id: 'm1', metadata: { displayName: 'Machine One', host: 'm1', homeDir: '/Users/m1' } },
    { id: 'm2', metadata: { displayName: 'Machine Two', host: 'm2', homeDir: '/Users/m2' } },
    { id: 'm3', metadata: { displayName: 'Machine Three', host: 'm3', homeDir: '/Users/m3' } },
];
let machineListByServerIdState = {
    server1: [
        { id: 'm1', revokedAt: null },
        { id: 'm2', revokedAt: null },
    ],
    server2: [
        { id: 'm3', revokedAt: null },
    ],
};
let machineListStatusByServerIdState = {
    server1: { status: 'ready' },
    server2: { status: 'ready' },
};
let activeServerSnapshot: ActiveServerSnapshot = {
    serverId: 'server1',
    serverUrl: 'http://localhost:3000',
    generation: 1,
};
let activeServerSubscriber: ((snapshot: ActiveServerSnapshot) => void) | null = null;
const passThrough = (componentName: string) => createPassThroughModule([componentName]);

installSessionSettingsEntryModuleMocks({
    reactNative: () =>
        createReactNativeWebMock({
            View: 'View',
            TextInput: 'TextInput',
            Easing: {
                bezier: () => 'bezier',
                linear: 'linear',
            },
            Platform: {
                OS: 'ios',
                select: (value: any) => (value && typeof value === 'object' ? (value.ios ?? value.default) : value),
            },
        }),
    unistyles: () => createUnistylesMock(),
    routerModule: () => {
        const routerMock = createExpoRouterMock({
            router: {
                push: (value) => routerPushSpy(value),
                back: () => undefined,
                replace: () => undefined,
                setParams: vi.fn(),
            },
        });
        return {
            ...routerMock.module,
            useLocalSearchParams: () => ({ providerId: mockProviderId }),
            Redirect: (props: any) => React.createElement('Redirect', props),
        };
    },
    textModule: () => createTextModuleMock({ translate: (key) => key }),
    modalModule: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                show: (...args: any[]) => modalShowSpy(...args),
            },
        }).module;
    },
    featureEnabled: (featureId) =>
        featureEnabledById.get(featureId) ?? false,
    storageModule: (importOriginal) =>
        createStorageModuleMock({
            importOriginal,
            overrides: {
                // Test boundary fixture: this route reads a small subset of the storage contract.
                useSettings: (() => settingsState) as any,
                useAllMachines: (() => machinesState) as any,
                useMachineListByServerId: (() => machineListByServerIdState) as any,
                useMachineListStatusByServerId: (() => machineListStatusByServerIdState) as any,
                useLocalSetting: ((key: string) => {
                    if (key === 'bottomPaneHeightPx') return 320;
                    if (key === 'bottomPaneHeightBasisPx') return 900;
                    return undefined;
                }) as any,
                useLocalSettingMutable: ((key: string) => {
                    if (key === 'bottomPaneHeightPx') return [320, vi.fn()] as const;
                    if (key === 'bottomPaneHeightBasisPx') return [900, vi.fn()] as const;
                    if (key === 'contextSelectionsV1') {
                        return [
                            settingsState.contextSelectionsV1,
                            (next: any) => {
                                settingsState.contextSelectionsV1 = next;
                            },
                        ] as const;
                    }
                    return [undefined, vi.fn()] as const;
                }) as any,
                useSettingMutable: ((key: string) => {
                    if (key === 'contextSelectionsV1') {
                        return [
                            settingsState.contextSelectionsV1,
                            (next: any) => {
                                settingsState.contextSelectionsV1 = next;
                            },
                        ] as const;
                    }
                    return [undefined, vi.fn()] as const;
                }) as any,
                useSetting: (key: string) => {
                    if (key === 'serverSelectionGroups') return {};
                    if (key === 'serverSelectionActiveTargetKind') return 'server';
                    if (key === 'serverSelectionActiveTargetId') return 'server1';
                    return undefined;
                },
                useMachine: () => null,
            },
        }),
    storeHooksModule: (importOriginal) =>
        createStoreHooksModuleMock({
            importOriginal,
            overrides: {
                useProfile: () => profileState,
            },
        }),
});

vi.mock('@expo/vector-icons', () => createExpoVectorIconsMock());

vi.mock('@/components/ui/lists/ItemList', () => passThrough('ItemList'));

vi.mock('@/components/ui/lists/ItemGroup', () => passThrough('ItemGroup'));

vi.mock('@/components/ui/lists/Item', () => passThrough('Item'));

vi.mock('@/components/ui/forms/Switch', () => ({
    Switch: 'Switch',
}));

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: any) => {
        const toggle = () => props.onOpenChange?.(!props.open);
        const openMenu = () => props.onOpenChange?.(true);
        const closeMenu = () => props.onOpenChange?.(false);
        const triggerNode =
            typeof props.trigger === 'function'
                ? props.trigger({ open: Boolean(props.open), toggle, openMenu, closeMenu, selectedItem: null })
                : props.trigger;
        const itemTriggerNode = props.itemTrigger
            ? React.createElement('Item', {
                ...(props.itemTrigger.itemProps ?? {}),
                title: props.itemTrigger.title,
                subtitle: props.itemTrigger.subtitle,
                icon: props.itemTrigger.icon,
                detail: undefined,
                onPress: toggle,
                showChevron: false,
                selected: false,
            })
            : null;
        return React.createElement('DropdownMenu', props, itemTriggerNode ?? triggerNode ?? null);
    },
}));

vi.mock('@/components/ui/text/Text', () => ({
    Text: 'Text',
    TextInput: 'TextInput',
}));

vi.mock('@/utils/platform/tauri', () => ({
    isTauriDesktop: () => tauriDesktopState.value,
}));

vi.mock('@/sync/sync', () => ({
    sync: {
        applySettings: applySettingsMock,
    },
}));

vi.mock('@/sync/store/settingsWriters', () => ({
    useApplySettings: () => applySettingsMock,
}));

vi.mock('@/sync/domains/server/serverProfiles', () => ({
    getActiveServerSnapshot: () => activeServerSnapshot,
    listServerProfiles: () => [{ id: 'server1', serverUrl: 'http://localhost:3000', webappUrl: 'http://localhost:8081', name: 'server1' }],
}));

vi.mock('@/sync/domains/server/serverRuntime', () => ({
    getActiveServerSnapshot: () => activeServerSnapshot,
    subscribeActiveServer: (listener: (snapshot: ActiveServerSnapshot) => void) => {
        activeServerSubscriber = listener;
        return () => {
            if (activeServerSubscriber === listener) {
                activeServerSubscriber = null;
            }
        };
    },
}));

vi.mock('@/sync/domains/server/selection/serverSelectionResolution', () => ({
    getEffectiveServerSelectionFromRawSettings: () => ({ serverIds: ['server1'] }),
}));

vi.mock('@/hooks/auth/useCLIDetection', () => ({
    useCLIDetection: (...args: any[]) => useCLIDetectionMock(...args),
}));

vi.mock('@/hooks/machine/useCapabilityInstallability', () => ({
    useCapabilityInstallability: (...args: any[]) => useCapabilityInstallabilityMock(...args),
}));

vi.mock('@/sync/ops', async (importOriginal) => {
    const actual: any = await importOriginal();
    return { ...actual, machineCapabilitiesInvoke: machineCapabilitiesInvokeMock };
});

vi.mock('@/agents/catalog/catalog', async (importOriginal) => {
    const actual: any = await importOriginal();
    const createMockAgentCore = (agentId: string) => {
        if (agentId === 'claude') {
            return {
                id: agentId,
                displayNameKey: 'Claude',
                subtitleKey: 'subtitle',
                availability: { experimental: false },
                resume: {},
                sessionModes: { kind: 'none' },
                model: {
                    supportsSelection: true,
                    supportsFreeform: true,
                    defaultMode: 'claude-sonnet-4-6',
                    allowedModes: ['claude-opus-4-6', 'claude-sonnet-4-6', 'claude-haiku-4-5'],
                    dynamicProbe: 'static-only',
                    nonAcpApplyScope: 'spawn_only',
                    acpApplyBehavior: 'set_model',
                    acpModelConfigOptionId: null,
                },
                cli: {
                    detectKey: agentId,
                },
                uiConnectedService: { serviceId: null, label: 'cloud', connectRoute: null },
                connectedServices: {
                    supportedServiceIds: ['anthropic'],
                },
                ui: { agentPickerIconName: 'code-slash' },
            };
        }

        return {
            id: agentId,
            displayNameKey: 'Codex',
            subtitleKey: 'subtitle',
            availability: { experimental: false },
            resume: {},
            sessionModes: { kind: 'none' },
            model: {
                supportsSelection: true,
                supportsFreeform: true,
                defaultMode: 'default',
                allowedModes: ['default'],
                dynamicProbe: 'static-only',
                nonAcpApplyScope: 'spawn_only',
                acpApplyBehavior: 'set_model',
                acpModelConfigOptionId: null,
            },
            cli: {
                detectKey: agentId,
            },
            uiConnectedService: {
                serviceId: null,
                label: 'cloud',
                connectRoute: null,
            },
            connectedServices: {
                supportedServiceIds: ['openai-codex'],
            },
            ui: { agentPickerIconName: 'code-slash' },
        };
    };
    return {
        ...actual,
        isAgentId: (v: any) => v === 'codex' || v === 'claude',
        getAgentCore: (agentId: string) => createMockAgentCore(agentId),
    };
});

vi.mock('@/agents/providers/registry/providerSettingsRegistry', () => ({
    PROVIDER_SETTINGS_PLUGINS: [],
    getProviderSettingsPlugin: (providerId: string) => mockProviderSettingsPlugin(providerId),
}));

vi.mock('@/sync/domains/permissions/permissionModeOptions', () => ({
    getPermissionModeLabelForAgentType: () => 'Ask',
    getPermissionModeOptionsForAgentType: () => [
        { value: 'default', label: 'Default', description: 'Use the global default', icon: 'list' },
        { value: 'ask', label: 'Ask', description: 'Ask each time', icon: 'question' },
    ],
}));

vi.mock('@piggercode/agents', async (importOriginal) => {
    const actual: any = await importOriginal();
    return {
        ...actual,
        getProviderCliRuntimeSpec: () => ({
            id: 'codex',
            binaryName: 'codex',
            sourcePreferenceDefault: 'system-first',
            managedInstall: {
                kind: 'github_release_binary',
                githubRepo: 'openai/codex',
                binaryName: 'codex',
            },
            manualInstallKind: 'command',
            docsUrl: 'https://github.com/openai/codex',
        }),
    };
});

vi.mock('@/components/settings/providers/ProviderCliInstallItem', () => passThrough('ProviderCliInstallItem'));

vi.mock('@/components/contextBar/ContextBar', () => passThrough('ContextBar'));

async function renderProviderSettingsScreen() {
    const Screen = (await import('@/app/(app)/settings/providers/[providerId]')).default;
    return renderScreen(React.createElement(Screen));
}

function createClaudeSettingsPlugin(): ProviderSettingsPlugin {
    return {
        providerId: 'claude',
        title: { key: 'settingsProviders.plugins.claude.title' },
        icon: { ionName: 'sparkles-outline', color: { kind: 'theme', token: 'orange' } },
        settings: {},
        uiSections: [
            {
                id: 'options',
                title: { key: 'settingsProviders.plugins.claude.sections.options.title' },
                fields: [
                    {
                        key: 'switchedOn',
                        kind: 'boolean',
                        title: { key: 'settingsProviders.enabledTitle' },
                    },
                    {
                        key: 'chosen',
                        kind: 'enum',
                        title: { key: 'settingsProviders.cliConnection' },
                        enumOptions: [
                            { id: 'first', title: { key: 'common.save' } },
                            { id: 'second', title: { key: 'common.cancel' } },
                        ],
                    },
                ],
            },
        ],
    };
}

describe('ProviderSettingsScreen', () => {
    afterEach(() => {
        standardCleanup();
    });

    beforeEach(() => {
        mockProviderId = 'codex';
        tauriDesktopState.value = true;
        applySettingsMock.mockReset();
        cliDetectionState.available = { codex: false };
        cliDetectionState.resolvedPath = { codex: null };
        cliDetectionState.resolutionSource = { codex: null };
        cliDetectionState.tmux = null;
        cliDetectionState.isDetecting = false;
        cliDetectionState.timestamp = 1;
        cliDetectionState.refresh = vi.fn();
        profileState = {
            ...profileDefaults,
            id: 'profile-1',
            connectedServicesV2: [createCodexConnectedService()],
        };
        settingsState.backendEnabledByTargetKey = {};
        settingsState.sessionDefaultPermissionModeByTargetKey = {};
        settingsState.backendCliSourcePreferenceById = {};
        settingsState.contextSelectionsV1 = undefined;
        machinesState = [
            { id: 'm1', metadata: { displayName: 'Machine One', host: 'm1', homeDir: '/Users/m1' } },
            { id: 'm2', metadata: { displayName: 'Machine Two', host: 'm2', homeDir: '/Users/m2' } },
            { id: 'm3', metadata: { displayName: 'Machine Three', host: 'm3', homeDir: '/Users/m3' } },
        ];
        machineListByServerIdState = {
            server1: [
                { id: 'm1', revokedAt: null },
                { id: 'm2', revokedAt: null },
            ],
            server2: [
                { id: 'm3', revokedAt: null },
            ],
        };
        machineListStatusByServerIdState = {
            server1: { status: 'ready' },
            server2: { status: 'ready' },
        };
        activeServerSnapshot = {
            serverId: 'server1',
            serverUrl: 'http://localhost:3000',
            generation: 1,
        };
        activeServerSubscriber = null;
        useCLIDetectionMock.mockReset();
        useCLIDetectionMock.mockImplementation(() => cliDetectionState);
        useCapabilityInstallabilityMock.mockReset();
        useCapabilityInstallabilityMock.mockReturnValue({ kind: 'installable' });
        routerPushSpy.mockReset();
        modalShowSpy.mockReset();
        mockProviderSettingsPlugin.mockReset();
        mockProviderSettingsPlugin.mockReturnValue(null);
        featureEnabledById.clear();
        featureEnabledById.set('connectedServices', true);
        featureEnabledById.set('connectedServices.accountGroups', true);
    });

    it('surfaces provider CLI install via capability installer item', async () => {
        const screen = await renderProviderSettingsScreen();
        const installer = screen.findByType('ProviderCliInstallItem' as any);
        expect(installer.props.machineId).toBe('m1');
        expect(installer.props.serverId).toBe('server1');
        expect(installer.props.capabilityId).toBe('cli.codex');
        expect(installer.props.installed).toBe(false);
        expect(installer.props.managedInstalled).toBe(false);
        expect(installer.props.installability).toMatchObject({ kind: 'installable' });
    });

    it('offers the CLI install in the browser too', async () => {
        tauriDesktopState.value = false;

        const screen = await renderProviderSettingsScreen();

        expect(screen.findAllByType('ProviderCliInstallItem' as any)).toHaveLength(1);
    });

    it('leads to the accounts and neither shows nor asks for a login of the machine\'s own CLI', async () => {
        const screen = await renderProviderSettingsScreen();

        const shownIds = screen.findAllByType('Item' as any).map((node: any) => String(node.props.testID ?? ''));
        expect(shownIds.filter((testId) => testId.startsWith('settings-provider-auth-'))).toEqual([]);
        expect(useCLIDetectionMock).toHaveBeenLastCalledWith('m1', {
            autoDetect: true,
            agentIds: ['codex'],
            serverId: 'server1',
        });

        await screen.pressByTestIdAsync('settings-provider-account');
        expect(routerPushSpy).toHaveBeenCalledWith('/settings/connected-services');
    });

    it('renders a machine-only context bar scoped to the active server machines', async () => {
        const screen = await renderProviderSettingsScreen();
        const contextBar = screen.findByType('ContextBar' as any);
        expect(contextBar.props.mode).toBe('machine_only');
        expect(contextBar.props.machine.selectedId).toBe('m1');
        expect(contextBar.props.machine.items.map((item: any) => item.id)).toEqual(['m1', 'm2']);
    });

    it('falls back to active server machines when the server-scoped machine cache is not populated yet', async () => {
        machinesState = [
            { id: 'm1', metadata: { displayName: 'Machine One', host: 'm1', homeDir: '/Users/m1' } },
            { id: 'm2', metadata: { displayName: 'Machine Two', host: 'm2', homeDir: '/Users/m2' } },
            { id: 'm3', metadata: { displayName: 'Machine Three', host: 'm3', homeDir: '/Users/m3' } },
        ];
        machineListByServerIdState = {
            server1: [],
            server2: [
                { id: 'm3', revokedAt: null },
            ],
        };

        const screen = await renderProviderSettingsScreen();
        const contextBar = screen.findByType('ContextBar' as any);
        expect(contextBar.props.machine.selectedId).toBe('m1');
        expect(contextBar.props.machine.items.map((item: any) => item.id)).toEqual(['m1', 'm2']);

        expect(useCLIDetectionMock).toHaveBeenLastCalledWith('m1', expect.objectContaining({
            serverId: 'server1',
        }));
        expect(useCapabilityInstallabilityMock).toHaveBeenLastCalledWith(expect.objectContaining({
            machineId: 'm1',
            serverId: 'server1',
        }));
    });

    it('uses the context bar machine selection for CLI detection and installability', async () => {
        const screen = await renderProviderSettingsScreen();
        const contextBar = screen.findByType('ContextBar' as any);
        await act(async () => {
            contextBar.props.machine.onSelect('m2');
        });
        await flushHookEffects();

        expect(useCLIDetectionMock).toHaveBeenLastCalledWith('m2', expect.objectContaining({
            serverId: 'server1',
            agentIds: ['codex'],
        }));
        expect(useCapabilityInstallabilityMock).toHaveBeenLastCalledWith(expect.objectContaining({
            machineId: 'm2',
            serverId: 'server1',
        }));
    });

    it('marks the installer row as managed-installed when the detected CLI resolves inside Happier tools', async () => {
        cliDetectionState.available = { codex: true };
        cliDetectionState.resolutionSource = { codex: 'managed' };

        const screen = await renderProviderSettingsScreen();
        const installer = screen.findByType('ProviderCliInstallItem' as any);
        expect(installer.props.installed).toBe(true);
        expect(installer.props.managedInstalled).toBe(true);
    });

    it('updates the selected machine when the active server changes', async () => {
        const screen = await renderProviderSettingsScreen();

        expect(useCLIDetectionMock).toHaveBeenLastCalledWith('m1', expect.objectContaining({
            autoDetect: true,
            serverId: 'server1',
        }));
        expect(useCapabilityInstallabilityMock).toHaveBeenLastCalledWith(expect.objectContaining({
            machineId: 'm1',
            capabilityId: 'cli.codex',
            serverId: 'server1',
        }));

        await act(async () => {
            activeServerSnapshot = {
                serverId: 'server2',
                serverUrl: 'http://localhost:4000',
                generation: 2,
            };
            activeServerSubscriber?.(activeServerSnapshot);
        });
        await flushHookEffects();

        const contextBar = screen.findByType('ContextBar' as any);
        expect(contextBar.props.machine.selectedId).toBe('m3');
        expect(contextBar.props.machine.items.map((item: any) => item.id)).toEqual(['m3']);

        expect(useCLIDetectionMock).toHaveBeenLastCalledWith('m3', expect.objectContaining({
            autoDetect: true,
            serverId: 'server2',
        }));
        expect(useCapabilityInstallabilityMock).toHaveBeenLastCalledWith(expect.objectContaining({
            machineId: 'm3',
            capabilityId: 'cli.codex',
            serverId: 'server2',
        }));

    });

    it('includes a permissions section to set the default permission mode for this backend', async () => {
        const screen = await renderProviderSettingsScreen();
        const items = screen.findAllByType('Item' as any);
        const permissionItem = items.find((item: any) => item?.props?.title === 'settingsSession.permissions.defaultPermissionModeTitle');
        expect(permissionItem).toBeTruthy();
    });

    it('shows the shared connected-services default auth row for providers that support connected services', async () => {
        const screen = await renderProviderSettingsScreen();
        const row = screen.findAllByType('Item' as any)
            .find((node: any) => node.props?.testID === 'settings-connected-services-default-auth-codex');
        expect(row).toBeTruthy();
    });

    it('routes the provider default-auth chooser settings action to the selected connected service settings screen', async () => {
        profileState = {
            ...profileDefaults,
            id: 'profile-1',
            connectedServicesV2: [createCodexConnectedService({ profiles: [] })],
        };
        const screen = await renderProviderSettingsScreen();
        const row = screen.findAllByType('Item' as any)
            .find((node: any) => node.props?.testID === 'settings-connected-services-default-auth-codex');
        expect(row).toBeTruthy();
        row?.props?.onPress?.();
        const modalDescriptor = modalShowSpy.mock.calls.at(-1)?.[0];
        modalDescriptor?.props?.onOpenSettings?.('openai-codex');
        expect(routerPushSpy).toHaveBeenCalledWith({
            pathname: '/settings/connected-services/[serviceId]',
            params: { serviceId: 'openai-codex' },
        });
    });

    it('shows the provider default model as a friendly model name instead of a raw model id', async () => {
        mockProviderId = 'claude';

        const screen = await renderProviderSettingsScreen();
        const items = screen.findAllByType('Item' as any);
        const defaultModelItem = items.find((item: any) => item?.props?.title === 'settingsProviders.defaultModelTitle');

        expect(defaultModelItem?.props?.subtitle).toBe('Sonnet 4.6');
    });

    it('shows the settings of the agent and stores what is changed', async () => {
        mockProviderId = 'claude';
        mockProviderSettingsPlugin.mockReturnValue(createClaudeSettingsPlugin());

        const screen = await renderProviderSettingsScreen();

        await screen.pressByTestIdAsync('settings-provider-field-switchedOn');
        await flushHookEffects();

        expect(applySettingsMock).toHaveBeenCalledWith({ switchedOn: true });

        const menu = screen.findAllByType('DropdownMenu' as any)
            .find((node: any) => Array.isArray(node.props?.items) && node.props.items.some((item: any) => item.id === 'second'));
        await act(async () => {
            menu?.props.onSelect('second');
        });
        await flushHookEffects();

        expect(applySettingsMock).toHaveBeenCalledWith({ chosen: 'second' });
    });

    it('renders and updates the backend CLI source preference when a managed install exists', async () => {
        const screen = await renderProviderSettingsScreen();
        const sourceMenu = screen
            .findAllByType('DropdownMenu' as any)
            .find((node: any) => node.props?.itemTrigger?.title === 'settingsProviders.cliSourcePreference.title');
        expect(sourceMenu).toBeTruthy();
        expect(sourceMenu!.props.selectedId).toBe('system-first');

        await act(async () => {
            sourceMenu!.props.onSelect('managed-first');
        });
        await flushHookEffects();

        expect(applySettingsMock).toHaveBeenCalledWith({
            backendCliSourcePreferenceById: {
                codex: 'managed-first',
            },
        });
    });

    it('says so when there is no such provider', async () => {
        mockProviderId = 'unknown';
        const screen = await renderProviderSettingsScreen();
        const groups = screen.findAllByType('ItemGroup' as any);
        expect(groups.length).toBeGreaterThan(0);
    });
});
const settingsState = {
    backendEnabledByTargetKey: {},
    sessionDefaultPermissionModeByTargetKey: {},
    backendCliSourcePreferenceById: {},
    contextSelectionsV1: undefined as any,
};
