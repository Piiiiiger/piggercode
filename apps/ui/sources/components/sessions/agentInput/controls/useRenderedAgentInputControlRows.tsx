import * as React from 'react';

import type { AgentInputExtraActionChip } from '../agentInputContracts';
import type { SessionModeChipPresentation } from './resolveSessionModeChipPresentation';
import { buildCoreAgentInputControlNodes } from './buildCoreAgentInputControlNodes';
import { resolveRenderedAgentInputControls } from './resolveRenderedAgentInputControls';
import { resolveRenderedExtraActionChipNodes } from './resolveRenderedExtraActionChipNodes';
import type { AgentId } from '@/agents/catalog/catalog';
import type { View } from 'react-native';

type ChipStyle = (pressed: boolean) => any;

type SessionModeChipControlLike = Readonly<{
    label: string;
    selectedId: string;
}>;

export function useRenderedAgentInputControlRows(params: Readonly<{
    layout: 'scroll' | 'wrap' | 'collapsed';
    chips: ReadonlyArray<AgentInputExtraActionChip> | undefined;
    overlayAnchorRef: React.RefObject<View | null>;
    onToggleExtraChipCollapsedPopover: (chipKey: string) => void;
    themeTint: string;
    showChipLabels: boolean;
    showAutoHideChipLabels: boolean;
    chipStyle: ChipStyle;
    chipStyleAutoHide: ChipStyle;
    textStyle: any;
    countTextStyle: any;
    showPermissionChip: boolean;
    permissionChipAnchorRef: React.RefObject<View | null>;
    permissionChipLabel: string | null;
    onPermissionPress: () => void;
    hasActionMenuPopoverSections: boolean;
    actionMenuAnchorRef: React.RefObject<View | null>;
    onActionMenuPress: () => void;
    actionBarIsCollapsed: boolean;
    sessionModeChipControl: SessionModeChipControlLike | null;
    shouldRenderSessionModeChip: boolean;
    sessionModeChipAnchorRef: React.RefObject<View | null>;
    sessionModeChipPresentation: SessionModeChipPresentation | null;
    onModePress: () => void;
    agentId: AgentId | null;
    hasAgentSelection: boolean;
    agentChipAnchorRef: React.RefObject<View | null>;
    agentLabel: string;
    engineLabel: string;
    onAgentPress: () => void;
    machineChipAnchorRef: React.RefObject<View | null>;
    onMachinePress?: () => void;
    machineName?: string | null;
    pathChipAnchorRef: React.RefObject<View | null>;
    onPathPress?: () => void;
    currentPath?: string | null;
    resumeChipAnchorRef: React.RefObject<View | null>;
    onResumePress?: () => void;
    blurInput: () => void;
    resumeSessionId?: string | null;
    sessionId?: string;
    onFileViewerPress?: () => void;
    sourceControlCompact: boolean;
    sourceControlWrapperStyle: any;
}>): Readonly<{
    controlNodes: ReadonlyArray<React.ReactNode>;
    secondaryLeadingControls: ReadonlyArray<React.ReactNode>;
    extraChipAnchorRefsByKey: Readonly<Record<string, React.RefObject<View | null>>>;
}> {
    return React.useMemo(() => {
        const extraControlNodesById = resolveRenderedExtraActionChipNodes({
            chips: params.chips,
            renderContext: {
                chipStyle: params.chipStyle,
                showLabel: params.showChipLabels,
                iconColor: params.themeTint,
                textStyle: params.textStyle,
                countTextStyle: params.countTextStyle,
                chipAnchorRef: React.createRef<View | null>(),
                popoverAnchorRef: params.overlayAnchorRef,
                toggleCollapsedPopover: params.onToggleExtraChipCollapsedPopover,
            },
            autoHideRenderContext: {
                chipStyle: params.chipStyleAutoHide,
                showLabel: params.showAutoHideChipLabels,
                iconColor: params.themeTint,
                textStyle: params.textStyle,
                countTextStyle: params.countTextStyle,
                chipAnchorRef: React.createRef<View | null>(),
                popoverAnchorRef: params.overlayAnchorRef,
                toggleCollapsedPopover: params.onToggleExtraChipCollapsedPopover,
            },
        });

        const coreControlNodesById = buildCoreAgentInputControlNodes({
            showPermissionChip: params.showPermissionChip,
            permissionChipAnchorRef: params.permissionChipAnchorRef,
            permissionChipLabel: params.permissionChipLabel,
            onPermissionPress: params.onPermissionPress,
            hasActionMenuPopoverSections: params.hasActionMenuPopoverSections,
            actionMenuAnchorRef: params.actionMenuAnchorRef,
            onActionMenuPress: params.onActionMenuPress,
            actionBarIsCollapsed: params.actionBarIsCollapsed,
            sessionModeChipControl: params.sessionModeChipControl,
            shouldRenderSessionModeChip: params.shouldRenderSessionModeChip,
            sessionModeChipAnchorRef: params.sessionModeChipAnchorRef,
            sessionModeChipPresentation: params.sessionModeChipPresentation,
            sessionModeAccessibilityLabel: params.sessionModeChipPresentation?.label ?? params.sessionModeChipControl?.label ?? '',
            onModePress: params.onModePress,
            agentId: params.agentId,
            hasAgentSelection: params.hasAgentSelection,
            agentChipAnchorRef: params.agentChipAnchorRef,
            agentLabel: params.agentLabel,
            engineLabel: params.engineLabel,
            onAgentPress: params.onAgentPress,
            machineChipAnchorRef: params.machineChipAnchorRef,
            onMachinePress: params.onMachinePress,
            machineName: params.machineName,
            pathChipAnchorRef: params.pathChipAnchorRef,
            onPathPress: params.onPathPress,
            currentPath: params.currentPath,
            resumeChipAnchorRef: params.resumeChipAnchorRef,
            onResumePress: params.onResumePress,
            blurInput: params.blurInput,
            resumeSessionId: params.resumeSessionId,
            sessionId: params.sessionId,
            onFileViewerPress: params.onFileViewerPress,
            sourceControlCompact: params.sourceControlCompact,
            sourceControlWrapperStyle: params.sourceControlWrapperStyle,
            extraControlNodesById: extraControlNodesById.extraControlNodesById,
            tint: params.themeTint,
            showChipLabels: params.showChipLabels,
            chipStyle: params.chipStyle,
            textStyle: params.textStyle,
            countTextStyle: params.countTextStyle,
        });

        const renderedControls = resolveRenderedAgentInputControls({
            layout: params.layout,
            coreControlNodesById,
            extraControlNodesById: extraControlNodesById.extraControlNodesById,
            extraChips: extraControlNodesById.extraChips,
        });

        return {
            controlNodes: renderedControls.chips,
            secondaryLeadingControls: renderedControls.secondaryLeadingControls,
            extraChipAnchorRefsByKey: extraControlNodesById.extraChipAnchorRefsByKey as Readonly<Record<string, React.RefObject<View | null>>>,
        };
    }, [
        params.actionBarIsCollapsed,
        params.actionMenuAnchorRef,
        params.agentId,
        params.agentChipAnchorRef,
        params.agentLabel,
        params.engineLabel,
        params.chipStyle,
        params.chipStyleAutoHide,
        params.chips,
        params.countTextStyle,
        params.currentPath,
        params.hasActionMenuPopoverSections,
        params.hasAgentSelection,
        params.machineChipAnchorRef,
        params.layout,
        params.machineName,
        params.pathChipAnchorRef,
        params.onActionMenuPress,
        params.onAgentPress,
        params.onFileViewerPress,
        params.onMachinePress,
        params.onModePress,
        params.onPathPress,
        params.onPermissionPress,
        params.onResumePress,
        params.onToggleExtraChipCollapsedPopover,
        params.overlayAnchorRef,
        params.permissionChipAnchorRef,
        params.permissionChipLabel,
        params.resumeChipAnchorRef,
        params.resumeSessionId,
        params.sessionId,
        params.sessionModeChipAnchorRef,
        params.sessionModeChipControl,
        params.sessionModeChipPresentation,
        params.shouldRenderSessionModeChip,
        params.showAutoHideChipLabels,
        params.showChipLabels,
        params.showPermissionChip,
        params.sourceControlCompact,
        params.sourceControlWrapperStyle,
        params.textStyle,
        params.themeTint,
        params.blurInput,
    ]);
}
