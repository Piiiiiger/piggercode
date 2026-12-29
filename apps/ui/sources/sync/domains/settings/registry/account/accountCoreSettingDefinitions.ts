import {
    DEFAULT_USAGE_LIMIT_RECOVERY_SETTINGS_V1,
    SessionSubagentLimitSchema,
    SessionIdleStopAfterMinutesSchema,
    SESSION_IDLE_STOP_DEFAULT_MINUTES,
    UsageLimitRecoverySettingsV1Schema as ProtocolUsageLimitRecoverySettingsV1Schema,
    defineSettingDefinitions,
} from '@piggercode/protocol';
import { z } from 'zod';
import { AvatarStyleIdSchema, DEFAULT_AVATAR_STYLE_ID } from './avatarStyleSetting';
import { SessionFolderViewModeV1Schema } from '@/sync/domains/session/folders';
import { SESSION_LIST_BACKGROUND_WORK_ATTENTION_MODE_VALUES } from '@/sync/domains/session/listing/sessionListBackgroundWorkAttention';
import {
    SESSION_LIST_ATTENTION_PROMOTION_MODE_VALUES,
    SESSION_LIST_WORKING_PLACEMENT_MODE_VALUES,
} from '@/sync/domains/session/listing/attentionPromotion/sessionListAttentionPromotionTypes';
import {
    SESSION_LIST_ORDERING_MODE_DEFAULT_V1,
    SESSION_LIST_ORDERING_MODES_V1,
} from '@/sync/domains/session/listing/sessionListOrderingRules';

export const SessionListDensitySchema = z.preprocess((raw) => {
    if (raw === 'compact') return 'cozy';
    return raw;
}, z.enum(['detailed', 'cozy', 'narrow']));
export const SessionListIdentityDisplaySchema = z.enum(['avatar', 'agentLogo', 'none']);

export const UsageLimitRecoverySettingsV1Schema = ProtocolUsageLimitRecoverySettingsV1Schema;

export const ACCOUNT_CORE_SETTING_DEFINITIONS = defineSettingDefinitions({
    experiments: {
        schema: z.boolean(),
        default: false,
        description: 'Whether to enable experimental features',
        storageScope: 'account',
    },
    useEnhancedSessionWizard: {
        schema: z.boolean(),
        default: false,
        description: 'A/B test flag: Use enhanced profile-based session wizard UI',
        storageScope: 'account',
    },
    useProfiles: {
        schema: z.boolean(),
        default: false,
        description: 'Whether to enable AI backend profiles feature',
        storageScope: 'account',
    },
    sessionUseTmux: {
        schema: z.boolean(),
        default: false,
        description: 'Whether new sessions should start in tmux by default',
        storageScope: 'account',
    },
    sessionTerminalHost: {
        schema: z.enum(['legacy', 'none', 'tmux', 'zellij', 'herdr']),
        default: 'legacy',
        description: 'The tmux new sessions open in: `tmux` the one named in the settings, `none` the one PiggerCode manages. `legacy` follows `sessionUseTmux`; `zellij` and `herdr`, choices of earlier versions, count as `none`',
        storageScope: 'account',
    },
    useMachinePickerSearch: {
        schema: z.boolean(),
        default: false,
        description: 'Whether to show search in machine picker UIs',
        storageScope: 'account',
    },
    projectMapAutoUpdate: {
        schema: z.boolean(),
        default: true,
        description: 'Whether an open project map is updated by itself when its project has changed',
        storageScope: 'account',
    },
    agentInputEnterToSend: {
        schema: z.boolean(),
        default: true,
        description: 'Whether pressing Enter submits/sends in the agent input (web)',
        storageScope: 'account',
    },
    agentInputEnterToSendNative: {
        schema: z.boolean(),
        default: false,
        description: 'Whether pressing Enter submits/sends in the agent input (native)',
        storageScope: 'account',
    },
    agentInputHistoryScope: {
        schema: z.enum(['perSession', 'global']),
        default: 'perSession',
        description: 'Whether web arrow-key history should cycle per-session or globally',
        storageScope: 'account',
    },
    agentInputActionBarLayout: {
        schema: z.enum(['auto', 'wrap', 'scroll', 'collapsed']),
        default: 'auto',
        description: 'Agent input action bar layout',
        storageScope: 'account',
    },
    agentInputChipDensity: {
        schema: z.enum(['auto', 'labels', 'icons']),
        default: 'auto',
        description: 'Agent input action chip density',
        storageScope: 'account',
    },
    sessionListDensity: {
        schema: SessionListDensitySchema,
        default: 'narrow',
        description: 'Session list density: detailed (full), cozy (smaller), narrow (minimal)',
        storageScope: 'account',
    },
    sessionListIdentityDisplay: {
        schema: SessionListIdentityDisplaySchema,
        default: 'agentLogo',
        description: 'Session list identity marker: generated avatar, agent logo, or none',
        storageScope: 'account',
    },
    sessionHeaderIdentityDisplay: {
        // Same three choices, same schema as the session list's marker: the in-session header asks
        // the user the identical question, so it must not invent a second vocabulary for it.
        schema: SessionListIdentityDisplaySchema,
        default: 'none',
        description: 'In-session header identity marker: generated avatar, agent logo, or none',
        storageScope: 'account',
    },
    sessionFolderViewModeV1: {
        schema: SessionFolderViewModeV1Schema,
        default: 'off',
        description: 'Session folder display mode for the session list',
        storageScope: 'account',
    },
    sessionListOrderingModeV1: {
        schema: z.enum(SESSION_LIST_ORDERING_MODES_V1),
        default: SESSION_LIST_ORDERING_MODE_DEFAULT_V1,
        description: 'Session list ordering mode',
        storageScope: 'account',
    },
    workspacePathDisplayModeV1: {
        schema: z.enum(['name', 'path']),
        default: 'name',
        description: 'How workspace paths are displayed in the session list',
        storageScope: 'account',
    },
    workspaceFaviconsEnabled: {
        schema: z.boolean(),
        default: true,
        description: 'Show detected workspace favicons in the session list',
        storageScope: 'account',
    },
    workspaceMachineSubtitlesEnabled: {
        schema: z.boolean(),
        default: true,
        description: 'Show machine names below workspace names in the session list',
        storageScope: 'account',
    },
    showEnvironmentBadge: {
        schema: z.boolean(),
        default: true,
        description: 'Show current app environment badge near the sidebar title',
        storageScope: 'account',
    },
    showFlavorIcons: {
        schema: z.boolean(),
        default: true,
        description: 'Whether to show AI provider icons in avatars',
        storageScope: 'account',
    },
    avatarStyle: {
        schema: AvatarStyleIdSchema,
        default: DEFAULT_AVATAR_STYLE_ID,
        description: 'Avatar display style',
        storageScope: 'account',
    },
    hideInactiveSessions: {
        schema: z.boolean(),
        default: false,
        description: 'Hide inactive sessions in the main list',
        storageScope: 'account',
    },
    groupInactiveSessionsByProject: {
        schema: z.boolean(),
        default: false,
        description: 'Group inactive sessions by project in the main list',
        storageScope: 'account',
    },
    sessionListLayoutV1: {
        // `explorer` shows each machine's folders with every session under the folder it started in;
        // `list` is the grouped list that the grouping settings below shape.
        schema: z.enum(['explorer', 'list']),
        default: 'explorer',
        description: 'Whether the sidebar shows sessions in a folder explorer or as a grouped list',
        storageScope: 'account',
    },
    sessionListExplorerRootsV1: {
        // Keyed by `<serverId>:<machineId>` (sessionExplorerMachineKey); the explorer starts at `~` otherwise.
        schema: z.record(z.string(), z.string()),
        default: {},
        description: 'The folder the session explorer opens at on each machine, like Open Folder in an editor',
        storageScope: 'account',
    },
    sessionListActiveGroupingV1: {
        // `directory` (the folder tree of 0.2.19-pigger.10, now the explorer layout) groups like `project`.
        schema: z.enum(['project', 'date', 'directory']),
        default: 'project',
        description: 'How to group active sessions in the session list',
        storageScope: 'account',
    },
    sessionListInactiveGroupingV1: {
        schema: z.enum(['project', 'date', 'directory']),
        default: 'date',
        description: 'How to group inactive sessions in the session list',
        storageScope: 'account',
    },
    sessionListSectionModeV1: {
        schema: z.enum(['activity', 'single']),
        default: 'single',
        description: 'Whether the session list separates active and inactive sessions or shows one combined section',
        storageScope: 'account',
    },
    sessionListActiveColorModeV1: {
        schema: z.enum(['activityAndAttention', 'attentionOnly', 'allActive']),
        // Running sessions keep the active color, so stopped ones read as dimmed in the one-section tree.
        default: 'allActive',
        description: 'Which session rows use the active title color in the session list',
        storageScope: 'account',
    },
    sessionListAttentionPromotionModeV1: {
        schema: z.enum(SESSION_LIST_ATTENTION_PROMOTION_MODE_VALUES),
        default: 'global',
        description: 'Where sessions waiting for the user or ready to review appear in the session list',
        storageScope: 'account',
    },
    sessionListBackgroundWorkAttentionModeV1: {
        schema: z.enum(SESSION_LIST_BACKGROUND_WORK_ATTENTION_MODE_VALUES),
        default: 'keepWorking',
        description: 'How unread replies appear while background work continues',
        storageScope: 'account',
    },
    sessionListAttentionStandingDefaultV1: {
        schema: z.boolean(),
        default: false,
        description: 'Whether sessions stay in the session list attention section until the user removes them',
        storageScope: 'account',
    },
    sessionListWorkingPlacementModeV1: {
        schema: z.enum(SESSION_LIST_WORKING_PLACEMENT_MODE_VALUES),
        default: 'off',
        description: 'Where currently working sessions appear in the session list',
        storageScope: 'account',
    },
    sessionSubagentLimit: {
        schema: SessionSubagentLimitSchema,
        default: null,
        description: 'The most subagents one session may run at the same time; null keeps the provider default, 0 turns subagents off',
        storageScope: 'account',
    },
    sessionIdleStopAfterMinutes: {
        schema: SessionIdleStopAfterMinutesSchema,
        default: SESSION_IDLE_STOP_DEFAULT_MINUTES,
        description: 'Minutes a terminal session may sit unused before its runner stops it; null never stops one',
        storageScope: 'account',
    },
    usageLimitRecoverySettingsV1: {
        schema: UsageLimitRecoverySettingsV1Schema,
        default: DEFAULT_USAGE_LIMIT_RECOVERY_SETTINGS_V1,
        description: 'Global usage-limit wait/resume preference',
        storageScope: 'account',
    },
});
