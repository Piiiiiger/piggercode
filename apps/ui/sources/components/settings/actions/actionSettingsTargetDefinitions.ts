import type { IconName } from '@/components/ui/icons/Icon';
import {
    getActionSpec,
    type ActionId,
    type ActionSpec,
    type ActionSurfaces,
} from '@piggercode/protocol';

import type { TranslationKey } from '@/text';

export type ActionSettingsTargetCategory = 'app' | 'integrations';
export type ActionSettingsTargetId =
    | 'contextual_ui'
    | 'session_agent'
    | 'mcp'
    | 'cli';

export type ActionSettingsTargetDefinition = Readonly<{
    id: ActionSettingsTargetId;
    surface: keyof ActionSurfaces;
    titleKey: Extract<TranslationKey, `settingsActions.targets.${string}.title`>;
    subtitleKey: Extract<TranslationKey, `settingsActions.targets.${string}.subtitle`>;
    icon: IconName;
    category: ActionSettingsTargetCategory;
    /** For which of the actions with this surface something reads the setting; without it, for all of them. */
    isObeyedFor?: (actionId: ActionId) => boolean;
}>;

const TARGETS: readonly ActionSettingsTargetDefinition[] = [
    {
        id: 'session_agent',
        surface: 'session_agent',
        titleKey: 'settingsActions.targets.session_agent.title',
        subtitleKey: 'settingsActions.targets.session_agent.subtitle',
        icon: 'sparkle',
        category: 'integrations',
    },
    {
        id: 'mcp',
        surface: 'mcp',
        titleKey: 'settingsActions.targets.mcp.title',
        subtitleKey: 'settingsActions.targets.mcp.subtitle',
        icon: 'cube',
        category: 'integrations',
    },
    {
        id: 'cli',
        surface: 'cli',
        titleKey: 'settingsActions.targets.cli.title',
        subtitleKey: 'settingsActions.targets.cli.subtitle',
        icon: 'terminal',
        category: 'integrations',
    },
    {
        id: 'contextual_ui',
        surface: 'ui_button',
        titleKey: 'settingsActions.targets.contextual_ui.title',
        subtitleKey: 'settingsActions.targets.contextual_ui.subtitle',
        icon: 'lightning',
        category: 'app',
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
