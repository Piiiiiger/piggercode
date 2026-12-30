import type { ComposerSuggestionKindId } from '@/components/autocomplete/composerSuggestionKinds';
import type { ActiveSuggestionsHandler } from '@/components/autocomplete/useActiveSuggestions';
import * as React from 'react';

import type { AgentId } from '@/agents/catalog/catalog';
import type { NewSessionPromptStore } from '@/components/sessions/new/hooks/screenModel/newSessionPromptStore';
import type { NewSessionSendTarget } from '@/components/sessions/new/hooks/useNewSessionSend';
import type { ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { PermissionMode, ModelMode } from '@/sync/domains/permissions/permissionTypes';
import type { CLIAvailability } from '@/hooks/auth/useCLIDetection';
import { buildCliAvailabilityProbeState } from '@/components/sessions/new/modules/buildCliAvailabilityProbeState';

import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput';
import type {
    NewSessionWizardSectionPresentation,
    NewSessionWizardSelectionSectionId,
} from '@/sync/domains/settings/registry/account/accountSessionCreationSettingDefinitions';
import type { FavoriteModelSelectionV1 } from '@/sync/domains/models/favoriteModelSelections';
import type {
    NewSessionWizardAgentProps,
    NewSessionWizardFooterProps,
    NewSessionWizardLayoutProps,
    NewSessionWizardMachineProps,
} from '../components/NewSessionWizard';

/** The wizard-only prop sections. Absent entirely when the simple panel is rendered. */
export type NewSessionWizardSectionProps = Readonly<{
    layout: NewSessionWizardLayoutProps;
    agent: NewSessionWizardAgentProps;
    machine: NewSessionWizardMachineProps;
    footer: NewSessionWizardFooterProps;
    sectionPresentation?: Partial<Record<NewSessionWizardSelectionSectionId, NewSessionWizardSectionPresentation>>;
    useColumnLayout?: boolean;
}>;

export function useNewSessionWizardProps(params: Readonly<{
    /**
     * The enhanced wizard is off by default: its sections are built only when it is the
     * rendered variant, not on every render of a screen that shows the simple panel.
     */
    enabled: boolean;
    // Layout
    theme: any;
    styles: any;
    safeAreaTop: number;
    safeAreaBottom: number;
    headerHeight: number;
    newSessionSidePadding: number;
    newSessionBottomPadding: number;
    shouldBottomAnchor: boolean;
    sectionPresentation?: Partial<Record<NewSessionWizardSelectionSectionId, NewSessionWizardSectionPresentation>>;
    useColumnLayout?: boolean;

    selectedMachineId: string | null;

    // Agent section
    cliAvailability: CLIAvailability;
    enabledAgentIds: AgentId[];
    isAgentSelectable: (agentId: AgentId) => boolean;
    agentType: AgentId;
    agentLabel?: string;
    setAgentType: (agent: AgentId) => void;
    agentPickerOptions?: NewSessionWizardAgentProps['agentPickerOptions'];
    agentPickerSelectedOptionId?: NewSessionWizardAgentProps['agentPickerSelectedOptionId'];
    onAgentPickerSelect?: NewSessionWizardAgentProps['onAgentPickerSelect'];
    selectedBackendEntry?: ResolvedBackendCatalogEntry | null;
    modelOptions: ReadonlyArray<{ value: ModelMode; label: string; description: string }>;
    modelOptionsProbe?: NewSessionWizardAgentProps['modelOptionsProbe'];
    favoriteModelSelections?: readonly FavoriteModelSelectionV1[];
    setFavoriteModelSelections?: (favorites: FavoriteModelSelectionV1[]) => void;
    acpSessionModeOptions?: NewSessionWizardAgentProps['acpSessionModeOptions'];
    acpSessionModeId?: NewSessionWizardAgentProps['acpSessionModeId'];
    setAcpSessionModeId?: NewSessionWizardAgentProps['setAcpSessionModeId'];
    acpConfigOptions?: NewSessionWizardAgentProps['acpConfigOptions'];
    acpConfigOptionsProbe?: NewSessionWizardAgentProps['acpConfigOptionsProbe'];
    acpConfigOptionOverrides?: NewSessionWizardAgentProps['acpConfigOptionOverrides'];
    setSessionConfigOptionOverride?: NewSessionWizardAgentProps['setSessionConfigOptionOverride'];
    modelMode: ModelMode | undefined;
    setModelMode: (mode: ModelMode) => void;
    selectedIndicatorColor: string;
    permissionMode: PermissionMode;
    handlePermissionModeChange: (mode: PermissionMode) => void;

    // Machine section
    machines: ReadonlyArray<Machine>;
    targetServerId?: string | null;
    selectedMachine: Machine | null;
    recentMachines: ReadonlyArray<Machine>;
    favoriteMachineItems: ReadonlyArray<Machine>;
    useMachinePickerSearch: boolean;
    refreshMachineData: () => void;
    setSelectedMachineId: (id: string) => void;
    getBestPathForMachine: (id: string | null) => string;
    setSelectedPath: (path: string) => void;
    setDraftSelectedPath?: (path: string) => void;
    favoriteMachines: ReadonlyArray<string>;
    setFavoriteMachines: (ids: string[]) => void;
    selectedPath: string;
    recentPaths: ReadonlyArray<string>;
    favoriteDirectories: ReadonlyArray<string>;
    setFavoriteDirectories: (dirs: string[]) => void;

    // Footer section
    promptStore: NewSessionPromptStore;
    setSessionPrompt: (v: string) => void;
    handleCreateSession: NewSessionWizardFooterProps['handleCreateSession'];
    canCreate: boolean;
    isCreating: boolean;
    submitAccessibilityLabel?: NewSessionWizardFooterProps['submitAccessibilityLabel'];
    emptyAutocompleteKinds: readonly ComposerSuggestionKindId[];
    emptyAutocompleteSuggestions: ActiveSuggestionsHandler;
    connectionStatus?: any;
    machinePopover?: NewSessionWizardFooterProps['machinePopover'];
    pathPopover?: NewSessionWizardFooterProps['pathPopover'];
    resumeSessionId: string;
    resumePopover?: NewSessionWizardFooterProps['resumePopover'];
    sessionPromptInputMaxHeight?: number;
    agentInputExtraActionChips?: ReadonlyArray<AgentInputExtraActionChip>;
    resumePersistedLaunchKey?: string | null;
    getSendTarget?: () => NewSessionSendTarget;
}>): NewSessionWizardSectionProps | null {
    const enabled = params.enabled;
    const wizardLayoutProps = React.useMemo((): NewSessionWizardLayoutProps | null => {
        if (!enabled) return null;
        return {
            theme: params.theme,
            styles: params.styles,
            safeAreaTop: params.safeAreaTop,
            safeAreaBottom: params.safeAreaBottom,
            headerHeight: params.headerHeight,
            newSessionSidePadding: params.newSessionSidePadding,
            newSessionBottomPadding: params.newSessionBottomPadding,
            shouldBottomAnchor: params.shouldBottomAnchor,
        };
    }, [
        enabled,
        params.headerHeight,
        params.newSessionBottomPadding,
        params.newSessionSidePadding,
        params.safeAreaTop,
        params.shouldBottomAnchor,
        params.safeAreaBottom,
        params.theme,
        params.styles,
    ]);

    const wizardAgentProps = React.useMemo((): NewSessionWizardAgentProps | null => {
        if (!enabled) return null;
        const agentPickerProbe: NewSessionWizardAgentProps['agentPickerProbe'] =
            buildCliAvailabilityProbeState({
                selectedMachineId: params.selectedMachineId,
                cliAvailability: params.cliAvailability,
                onRefresh: () => {
                    void params.cliAvailability.refresh({ bypassCache: true });
                },
            });

        return {
            cliAvailability: params.cliAvailability,
            enabledAgentIds: params.enabledAgentIds,
            isAgentSelectable: params.isAgentSelectable,
            agentType: params.agentType,
            agentLabel: params.agentLabel,
            setAgentType: params.setAgentType,
            agentPickerOptions: params.agentPickerOptions,
            agentPickerSelectedOptionId: params.agentPickerSelectedOptionId,
            onAgentPickerSelect: params.onAgentPickerSelect,
            selectedBackendEntry: params.selectedBackendEntry,
            agentPickerProbe,
            modelOptions: params.modelOptions,
            modelOptionsProbe: params.modelOptionsProbe,
            favoriteModelSelections: params.favoriteModelSelections,
            setFavoriteModelSelections: params.setFavoriteModelSelections,
            acpSessionModeOptions: params.acpSessionModeOptions,
            acpSessionModeId: params.acpSessionModeId,
            setAcpSessionModeId: params.setAcpSessionModeId,
            acpConfigOptions: params.acpConfigOptions,
            acpConfigOptionsProbe: params.acpConfigOptionsProbe,
            acpConfigOptionOverrides: params.acpConfigOptionOverrides,
            setSessionConfigOptionOverride: params.setSessionConfigOptionOverride,
            modelMode: params.modelMode,
            setModelMode: params.setModelMode,
            selectedIndicatorColor: params.selectedIndicatorColor,
            permissionMode: params.permissionMode,
            handlePermissionModeChange: params.handlePermissionModeChange,
        };
    }, [
        enabled,
        params.agentType,
        params.agentLabel,
        params.agentPickerOptions,
        params.agentPickerSelectedOptionId,
        params.favoriteModelSelections,
        params.cliAvailability,
        params.selectedMachineId,
        params.enabledAgentIds,
        params.isAgentSelectable,
        params.modelMode,
        params.modelOptions,
        params.modelOptionsProbe,
        params.acpSessionModeId,
        params.acpSessionModeOptions,
        params.acpConfigOptions,
        params.acpConfigOptionsProbe,
        params.acpConfigOptionOverrides,
        params.permissionMode,
        params.selectedIndicatorColor,
        params.onAgentPickerSelect,
        params.selectedBackendEntry,
        params.setFavoriteModelSelections,
        params.setAgentType,
        params.setSessionConfigOptionOverride,
        params.setAcpSessionModeId,
        params.setModelMode,
        params.handlePermissionModeChange,
    ]);

    const wizardMachineProps = React.useMemo((): NewSessionWizardMachineProps | null => {
        if (!enabled) return null;
        return {
            machines: params.machines,
            serverId: params.targetServerId,
            selectedMachine: params.selectedMachine || null,
            recentMachines: params.recentMachines,
            favoriteMachineItems: params.favoriteMachineItems,
            useMachinePickerSearch: params.useMachinePickerSearch,
            onRefreshMachines: params.refreshMachineData,
            setSelectedMachineId: params.setSelectedMachineId as any,
            getBestPathForMachine: params.getBestPathForMachine as any,
            setSelectedPath: params.setSelectedPath,
            setDraftSelectedPath: params.setDraftSelectedPath,
            favoriteMachines: params.favoriteMachines,
            setFavoriteMachines: params.setFavoriteMachines,
            selectedPath: params.selectedPath,
            recentPaths: params.recentPaths,
            favoriteDirectories: params.favoriteDirectories,
            setFavoriteDirectories: params.setFavoriteDirectories,
        };
    }, [
        enabled,
        params.favoriteDirectories,
        params.favoriteMachineItems,
        params.favoriteMachines,
        params.getBestPathForMachine,
        params.machines,
        params.targetServerId,
        params.recentMachines,
        params.recentPaths,
        params.refreshMachineData,
        params.selectedMachine,
        params.selectedPath,
        params.setFavoriteDirectories,
        params.setFavoriteMachines,
        params.setDraftSelectedPath,
        params.setSelectedMachineId,
        params.setSelectedPath,
        params.useMachinePickerSearch,
    ]);

    const wizardFooterProps = React.useMemo((): NewSessionWizardFooterProps | null => {
        if (!enabled) return null;
        return {
            promptStore: params.promptStore,
            setSessionPrompt: params.setSessionPrompt,
            handleCreateSession: params.handleCreateSession,
            canCreate: params.canCreate,
            isCreating: params.isCreating,
            submitAccessibilityLabel: params.submitAccessibilityLabel,
            emptyAutocompleteKinds: params.emptyAutocompleteKinds,
            emptyAutocompleteSuggestions: params.emptyAutocompleteSuggestions,
            connectionStatus: params.connectionStatus,
            machinePopover: params.machinePopover,
            pathPopover: params.pathPopover,
            resumeSessionId: params.resumeSessionId,
            resumePopover: params.resumePopover,
            inputMaxHeight: params.sessionPromptInputMaxHeight,
            agentInputExtraActionChips: params.agentInputExtraActionChips,
            resumePersistedLaunchKey: params.resumePersistedLaunchKey,
            getSendTarget: params.getSendTarget,
        };
        // NOTE: Agent selection doesn't affect these props, but keeping dependencies
        // broad mirrors the previous in-screen memoization behavior and avoids subtle
        // referential changes during refactors.
    }, [
        enabled,
        params.agentType,
        params.agentInputExtraActionChips,
        params.resumePersistedLaunchKey,
        params.getSendTarget,
        params.canCreate,
        params.connectionStatus,
        params.emptyAutocompleteKinds,
        params.emptyAutocompleteSuggestions,
        params.handleCreateSession,
        params.isCreating,
        params.machinePopover,
        params.pathPopover,
        params.resumePopover,
        params.resumeSessionId,
        params.promptStore,
        params.sessionPromptInputMaxHeight,
        params.setSessionPrompt,
    ]);

    return React.useMemo((): NewSessionWizardSectionProps | null => {
        if (!wizardLayoutProps || !wizardAgentProps || !wizardMachineProps || !wizardFooterProps) {
            return null;
        }
        return {
            layout: wizardLayoutProps,
            sectionPresentation: params.sectionPresentation,
            useColumnLayout: params.useColumnLayout,
            agent: wizardAgentProps,
            machine: wizardMachineProps,
            footer: wizardFooterProps,
        };
    }, [
        params.sectionPresentation,
        params.useColumnLayout,
        wizardAgentProps,
        wizardFooterProps,
        wizardLayoutProps,
        wizardMachineProps,
    ]);
}
