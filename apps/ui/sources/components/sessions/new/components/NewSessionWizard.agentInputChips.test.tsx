import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installNewSessionComponentsCommonModuleMocks } from './newSessionComponentsTestHelpers';
import { createNewSessionPromptStore } from '@/components/sessions/new/hooks/screenModel/newSessionPromptStore';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const AgentInputMock = vi.fn((_props: any) => null);

installNewSessionComponentsCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('View', props, props.children),
            Text: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('Text', props, props.children),
            Pressable: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('Pressable', props, props.children),
            ScrollView: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('ScrollView', props, props.children),
            Platform: {
                OS: 'web',
                select: (value: any) => value.web ?? value.default ?? null,
            },
            Dimensions: { get: () => ({ width: 800, height: 600, scale: 1, fontScale: 1 }) },
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
    icons: async () => ({
        Ionicons: () => React.createElement('Ionicons'),
    }),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                alert: vi.fn(),
                confirm: vi.fn(),
            },
        }).module;
    },
});

vi.mock('expo-linear-gradient', () => ({
    LinearGradient: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('LinearGradient', props, props.children),
}));

vi.mock('color', () => ({
    default: () => ({
        alpha: () => ({ rgb: () => ({ string: () => 'rgba(0,0,0,0.08)' }) }),
    }),
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: () => null,
}));

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('ItemGroup', props, props.children),
}));

vi.mock('@/components/sessions/agentInput', () => ({
    AgentInput: AgentInputMock,
}));

vi.mock('@/components/sessions/attachments/AttachmentFilePicker', () => ({
    AttachmentFilePicker: () => null,
}));

vi.mock('@/components/sessions/attachments/useAttachmentsUploadConfig', () => ({
    useAttachmentsUploadConfig: () => ({ maxFileBytes: 1 }),
}));

vi.mock('@/components/ui/popover', () => ({
    PopoverPortalTargetProvider: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('PopoverPortalTargetProvider', props, props.children),
    PopoverBoundaryProvider: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('PopoverBoundaryProvider', props, props.children),
    PopoverScope: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement(React.Fragment, null, props.children),
}));

vi.mock('@/components/sessions/keyboardAvoidance', async () => {
    const ReactModule = await import('react');
    const { createMockComposerKeyboardLayout } = await import('@/dev/testkit');
    return {
        ComposerKeyboardScaffold: (props: Record<string, unknown> & {
            children?: React.ReactNode;
            composer?: React.ReactNode;
        }) => ReactModule.createElement(
            'ComposerKeyboardScaffold',
            props,
            props.children,
            props.composer,
        ),
        ComposerKeyboardScrollInset: () => null,
        useComposerKeyboardLayoutContext: () => createMockComposerKeyboardLayout(),
        useComposerAvailablePanelHeight: () => undefined,
    };
});

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => false,
}));

vi.mock('@/sync/sync', () => ({
    sync: { },
}));

vi.mock('@/components/sessions/new/components/MachineSelector', () => ({
    MachineSelector: () => null,
}));

vi.mock('@/components/sessions/new/components/PathSelectionList', () => ({
    PathSelectionList: () => null,
}));

function buildProps() {
    return {
        layout: {
            theme: {
                colors: {
                    background: { canvas: '#fff' },
                    border: { default: '#ddd' },
                    divider: '#ddd',
                    shadow: { color: '#000' },
                    groupped: { background: '#fff' },
                    text: '#000',
                    textSecondary: '#666',
                    input: { background: '#fff' },
                    button: { secondary: { tint: '#000' } },
                    state: {
                        danger: { foreground: '#b91c1c' },
                        neutral: { foreground: '#666' },
                        warning: { background: '#fff8e1', border: '#f5d38f' },
                    },
                    warning: '#d97706',
                    box: { warning: { background: '#fff8e1', border: '#f5d38f' } },
                    status: { connected: '#22c55e' },
                },
            } as any,
            styles: {} as any,
            safeAreaBottom: 0,
            headerHeight: 44,
            newSessionSidePadding: 0,
            newSessionBottomPadding: 0,
        },
        agent: {
            cliAvailability: { available: true },
            enabledAgentIds: ['codex'],
            isAgentSelectable: () => true,
            isCliBannerDismissed: () => true,
            dismissCliBanner: () => {},
            agentType: 'codex',
            setAgentType: () => {},
            selectedIndicatorColor: '#000',
            permissionMode: 'default',
            handlePermissionModeChange: () => {},
            modelOptions: [{ value: 'default', label: 'Default', description: '' }],
            modelMode: 'default',
            setModelMode: () => {},
        } as any,
        machine: {
            machines: [],
            serverId: null,
            selectedMachine: { metadata: { displayName: 'Machine 1', host: 'machine-1.local' } } as any,
            recentMachines: [],
            favoriteMachineItems: [],
            useMachinePickerSearch: false,
            onRefreshMachines: () => {},
            setSelectedMachineId: () => {},
            getBestPathForMachine: () => '',
            setSelectedPath: () => {},
            favoriteMachines: [],
            setFavoriteMachines: () => {},
            selectedPath: '',
            recentPaths: [],
            favoriteDirectories: [],
            setFavoriteDirectories: () => {},
        },
        footer: {
            promptStore: createNewSessionPromptStore(''),
            setSessionPrompt: () => {},
            handleCreateSession: () => {},
            canCreate: true,
            isCreating: false,
            emptyAutocompleteKinds: [],
            emptyAutocompleteSuggestions: async () => [],
            agentInputExtraActionChips: [],
        } as any,
    };
}

describe('NewSessionWizard agent input chips', () => {
    it('provides a screen-local popover boundary for chip popovers (portal scope comes from the /new screen)', async () => {
        const { NewSessionWizard } = await import('./NewSessionWizard');
        const popoverBoundaryRef = { current: null } as any;

        const screen = await renderScreen(React.createElement(NewSessionWizard, {
            ...buildProps(),
            popoverBoundaryRef,
        } as any));

        const portalProviders = screen.tree.findAll((node: any) => node?.type === 'PopoverPortalTargetProvider');
        expect(portalProviders.length).toBe(0);

        const boundaryProviders = screen.tree.findAll((node: any) => node?.type === 'PopoverBoundaryProvider');
        expect(boundaryProviders.length).toBe(1);
        expect(boundaryProviders[0]?.props?.boundaryRef).toBe(popoverBoundaryRef);
    });

    it('says that a machine without tmux can start no session', async () => {
        const { NewSessionWizard } = await import('./NewSessionWizard');
        const renderWizard = (tmux: boolean) => renderScreen(React.createElement(NewSessionWizard, {
            ...buildProps(),
            popoverBoundaryRef: { current: null },
            agent: { ...buildProps().agent, cliAvailability: { available: { codex: true }, tmux } },
        } as any));

        expect((await renderWizard(false)).getTextContent()).toContain('machine.tmux.notDetectedMessage');
        expect((await renderWizard(true)).getTextContent()).not.toContain('machine.tmux.notDetectedMessage');
    });

    it('passes engine picker popover props to AgentInput instead of the legacy agent click handler', async () => {
        const { NewSessionWizard } = await import('./NewSessionWizard');
        const onAgentPickerSelect = vi.fn();

        AgentInputMock.mockClear();

        await renderScreen(React.createElement(NewSessionWizard, {
                ...buildProps(),
                agent: {
                    ...buildProps().agent,
                    agentPickerOptions: [
                        { id: 'agent:claude', label: 'Claude' },
                        { id: 'agent:codex', label: 'Codex' },
                    ],
                    agentPickerSelectedOptionId: 'agent:claude',
                    onAgentPickerSelect,
                },
            } as any));

        expect(AgentInputMock).toHaveBeenCalled();
        const props = (AgentInputMock.mock.calls[0]?.[0] ?? {}) as any;

        expect(props.agentPickerSelectedOptionId).toBe('agent:claude');
        expect(props.agentPickerOptions).toEqual([
            { id: 'agent:claude', label: 'Claude' },
            { id: 'agent:codex', label: 'Codex' },
        ]);
        expect(props.onAgentPickerSelect).toBe(onAgentPickerSelect);
        expect(props.onAgentClick).toBeUndefined();
    });

    it('passes machine, path, and resume popover props to AgentInput and drops the legacy chip handlers when provided', async () => {
        const { NewSessionWizard } = await import('./NewSessionWizard');
        const props = buildProps();
        props.footer.machinePopover = { renderContent: () => null };
        props.footer.pathPopover = { renderContent: () => null };
        props.footer.resumePopover = { renderContent: () => null };
        props.footer.resumeSessionId = 'resume-1';
        props.footer.onResumeClick = () => {};

        AgentInputMock.mockClear();

        await renderScreen(React.createElement(NewSessionWizard, props as any));

        const agentInputProps = (AgentInputMock.mock.calls[0]?.[0] ?? {}) as any;

        expect(typeof agentInputProps.machinePopover?.renderContent).toBe('function');
        expect(typeof agentInputProps.pathPopover?.renderContent).toBe('function');
        expect(typeof agentInputProps.resumePopover?.renderContent).toBe('function');
        expect(agentInputProps.onMachineClick).toBeUndefined();
        expect(agentInputProps.onPathClick).toBeUndefined();
        expect(agentInputProps.onResumeClick).toBeUndefined();
    });

    it('opens the terminal with or without a first prompt, and takes pasted or dropped images', async () => {
        const { NewSessionWizard } = await import('./NewSessionWizard');
        AgentInputMock.mockClear();

        await renderScreen(React.createElement(NewSessionWizard, buildProps() as any));

        const agentInputProps = (AgentInputMock.mock.calls[0]?.[0] ?? {}) as any;
        expect(agentInputProps.canSendWithoutText).toBe(true);
        expect(agentInputProps.attachments).toEqual([]);
        expect(typeof agentInputProps.onAttachmentsAdded).toBe('function');
    });

    it('passes ACP config probe props through to AgentInput for the wizard action menu popover', async () => {
        const { NewSessionWizard } = await import('./NewSessionWizard');
        const props = buildProps();
        props.agent.acpConfigOptionsProbe = { phase: 'idle', onRefresh: vi.fn() };
        props.agent.acpConfigOptions = [
            {
                id: 'speed',
                name: 'Speed',
                type: 'select',
                currentValue: 'standard',
                options: [
                    { value: 'standard', name: 'Standard' },
                    { value: 'fast', name: 'Fast' },
                ],
            },
        ];
        props.agent.setSessionConfigOptionOverride = vi.fn();

        AgentInputMock.mockClear();

        await renderScreen(React.createElement(NewSessionWizard, props as any));

        expect(AgentInputMock).toHaveBeenCalled();
        const agentInputProps = (AgentInputMock.mock.calls[0]?.[0] ?? {}) as any;
        expect(agentInputProps.acpConfigOptionsOverrideProbe).toEqual({
            phase: 'idle',
            onRefresh: expect.any(Function),
        });
    });
});
