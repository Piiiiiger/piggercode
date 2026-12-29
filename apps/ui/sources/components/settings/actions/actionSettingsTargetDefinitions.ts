import { isActionInLocalVoiceAgentPrompt } from '@piggercode/agents';
import {
    getActionSpec,
    MEMORY_RECALL_GUIDANCE_REQUIRED_ACTION_IDS,
    type ActionId,
    type ActionSpec,
    type ActionSurfaces,
} from '@piggercode/protocol';

import type { TranslationKey } from '@/text';

export type ActionSettingsTargetCategory = 'app' | 'voice' | 'integrations';
export type ActionSettingsTargetId =
    | 'contextual_ui'
    | 'voice_tool'
    | 'voice_action_block'
    | 'session_agent'
    | 'mcp'
    | 'cli';

export type ActionSettingsTargetDefinition = Readonly<{
    id: ActionSettingsTargetId;
    surface: keyof ActionSurfaces;
    titleKey: Extract<TranslationKey, `settingsActions.targets.${string}.title`>;
    subtitleKey: Extract<TranslationKey, `settingsActions.targets.${string}.subtitle`>;
    icon: string;
    category: ActionSettingsTargetCategory;
    /** Whether an action can wait for approval there; elsewhere it is only on or off. */
    asksForApproval: boolean;
    /** For which of the actions with this surface something reads the setting; without it, for all of them. */
    isObeyedFor?: (actionId: ActionId) => boolean;
}>;

const TARGETS: readonly ActionSettingsTargetDefinition[] = [
    {
        id: 'voice_tool',
        surface: 'voice_tool',
        titleKey: 'settingsActions.targets.voice_tool.title',
        subtitleKey: 'settingsActions.targets.voice_tool.subtitle',
        icon: 'microphone',
        category: 'voice',
        asksForApproval: false,
        isObeyedFor: isActionInLocalVoiceAgentPrompt,
    },
    {
        id: 'voice_action_block',
        surface: 'voice_action_block',
        titleKey: 'settingsActions.targets.voice_action_block.title',
        subtitleKey: 'settingsActions.targets.voice_action_block.subtitle',
        icon: 'chat-circle-dots',
        category: 'voice',
        asksForApproval: false,
        isObeyedFor: (actionId) => MEMORY_RECALL_GUIDANCE_REQUIRED_ACTION_IDS.some((id) => id === actionId),
    },
    {
        id: 'session_agent',
        surface: 'session_agent',
        titleKey: 'settingsActions.targets.session_agent.title',
        subtitleKey: 'settingsActions.targets.session_agent.subtitle',
        icon: 'sparkle',
        category: 'integrations',
        asksForApproval: true,
    },
    {
        id: 'mcp',
        surface: 'mcp',
        titleKey: 'settingsActions.targets.mcp.title',
        subtitleKey: 'settingsActions.targets.mcp.subtitle',
        icon: 'cube',
        category: 'integrations',
        asksForApproval: true,
    },
    {
        id: 'cli',
        surface: 'cli',
        titleKey: 'settingsActions.targets.cli.title',
        subtitleKey: 'settingsActions.targets.cli.subtitle',
        icon: 'terminal',
        category: 'integrations',
        asksForApproval: true,
    },
    {
        id: 'contextual_ui',
        surface: 'ui_button',
        titleKey: 'settingsActions.targets.contextual_ui.title',
        subtitleKey: 'settingsActions.targets.contextual_ui.subtitle',
        icon: 'lightning',
        category: 'app',
        asksForApproval: true,
        // The archive buttons ask resolveSessionArchiveActionPolicy; no other button asks anything.
        isObeyedFor: (actionId) => actionId === 'session.archive' || actionId === 'session.unarchive',
    },
];

/** Where a setting of this action counts. Every place shown, searched and counted comes from here. */
export function listActionSettingsTargetDefinitions(spec: ActionSpec): readonly ActionSettingsTargetDefinition[] {
    return TARGETS.filter((target) => spec.surfaces[target.surface] === true && target.isObeyedFor?.(spec.id) !== false);
}

export function getActionSettingsTargetDefinition(actionId: ActionId, targetId: ActionSettingsTargetId): ActionSettingsTargetDefinition {
    const spec = getActionSpec(actionId);
    const target = listActionSettingsTargetDefinitions(spec).find((entry) => entry.id === targetId);
    if (!target) {
        throw new Error(`Unsupported action settings target: ${actionId}:${targetId}`);
    }
    return target;
}

export function isVoiceTargetId(targetId: ActionSettingsTargetId): boolean {
    return targetId === 'voice_tool' || targetId === 'voice_action_block';
}
