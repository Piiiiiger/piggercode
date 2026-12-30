import * as React from 'react';

import type { AgentId } from '@/agents/catalog/catalog';
import type { ActionListItem } from '@/components/ui/lists/ActionListSection';

import { buildAgentInputActionMenuActions } from '../actionMenuActions';
import type { AgentInputExtraActionChip } from '../agentInputContracts';
import { buildCollapsedExtraControlActions } from './buildCollapsedExtraControlActions';

export function useAgentInputActionMenuActions(params: Readonly<{
    actionBarIsCollapsed: boolean;
    hasAnyActions: boolean;
    tint: string;
    agentId: AgentId | null;
    engineLabel?: string | null;
    agentType?: AgentId;
    machineName?: string | null;
    currentPath?: string | null;
    resumeSessionId?: string | null;
    sessionId?: string;
    extraActionChips?: readonly AgentInputExtraActionChip[];
    dismissActionMenu: () => void;
    blurInput: () => void;
    openCollapsedOptionsPopover: (chipKey: string | null) => void;
    resetCorePopovers: () => void;
    onAgentClick?: () => void;
    sessionModeLabel?: string | null;
    onSessionModeClick?: () => void;
    onMachineClick?: () => void;
    onPathClick?: () => void;
    onResumeClick?: () => void;
    onFileViewerPress?: () => void;
}>): ReadonlyArray<ActionListItem> {
    return React.useMemo(() => {
        const extraControlActions = buildCollapsedExtraControlActions({
            chips: params.extraActionChips,
            tint: params.tint,
            dismiss: params.dismissActionMenu,
            blurInput: params.blurInput,
            openCollapsedOptionsPopover: (chipKey) => params.openCollapsedOptionsPopover(chipKey),
            resetCorePopovers: params.resetCorePopovers,
        });

        return buildAgentInputActionMenuActions({
            actionBarIsCollapsed: params.actionBarIsCollapsed,
            hasAnyActions: params.hasAnyActions,
            tint: params.tint,
            agentId: params.agentId,
            engineLabel: params.engineLabel,
            agentType: params.agentType,
            machineName: params.machineName,
            currentPath: params.currentPath,
            resumeSessionId: params.resumeSessionId,
            sessionId: params.sessionId,
            onAgentClick: params.onAgentClick,
            sessionModeLabel: params.sessionModeLabel,
            onSessionModeClick: params.onSessionModeClick,
            onMachineClick: params.onMachineClick,
            onPathClick: params.onPathClick,
            onResumeClick: params.onResumeClick,
            onFileViewerPress: params.onFileViewerPress,
            extraControlActions,
            dismiss: params.dismissActionMenu,
            blurInput: params.blurInput,
        });
    }, [
        params.actionBarIsCollapsed,
        params.agentId,
        params.agentType,
        params.blurInput,
        params.currentPath,
        params.dismissActionMenu,
        params.engineLabel,
        params.extraActionChips,
        params.hasAnyActions,
        params.machineName,
        params.onAgentClick,
        params.onFileViewerPress,
        params.onMachineClick,
        params.onPathClick,
        params.onResumeClick,
        params.onSessionModeClick,
        params.openCollapsedOptionsPopover,
        params.resetCorePopovers,
        params.resumeSessionId,
        params.sessionId,
        params.sessionModeLabel,
        params.tint,
    ]);
}
