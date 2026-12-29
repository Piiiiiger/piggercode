import {
    AuditDiscussionSettingsV1Schema,
    DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
    defineSettingDefinitions,
} from '@piggercode/protocol';
import { z } from 'zod';

export const SessionTmuxMachineOverrideSchema = z.object({
    useTmux: z.boolean(),
    sessionName: z.string(),
    isolated: z.boolean(),
    tmpDir: z.string().nullable(),
});

export const InstallableAutoUpdateModeSchema = z.enum(['off', 'notify', 'auto']);

export const InstallablePolicySchema = z.object({
    autoInstallWhenNeeded: z.boolean().optional(),
    autoUpdateMode: InstallableAutoUpdateModeSchema.optional(),
});

export const InstallablesPolicyByMachineIdSchema = z.record(
    z.string(),
    z.record(z.string(), InstallablePolicySchema).default({}),
).default({});

export const ACCOUNT_RUNTIME_SETTING_DEFINITIONS = defineSettingDefinitions({
    sessionTmuxByMachineId: {
        schema: z.record(z.string(), SessionTmuxMachineOverrideSchema).default({}),
        default: {},
        description: 'Machines with their own choice: `useTmux` opens new sessions in the tmux named here, otherwise in the one PiggerCode manages',
        storageScope: 'account',
    },
    sessionTmuxSessionName: {
        schema: z.string(),
        default: 'happy',
        description: 'Default tmux session name for new sessions',
        storageScope: 'account',
    },
    sessionTmuxIsolated: {
        schema: z.boolean(),
        default: true,
        description: 'Whether to use an isolated tmux server for new sessions',
        storageScope: 'account',
    },
    sessionTmuxTmpDir: {
        schema: z.string().nullable(),
        default: null,
        description: 'Optional TMUX_TMPDIR override for isolated tmux server',
        storageScope: 'account',
    },
    installablesPolicyByMachineId: {
        schema: InstallablesPolicyByMachineIdSchema,
        default: {},
        description: 'Per-machine installables policy overrides (auto-install / auto-update)',
        storageScope: 'account',
    },
    auditDiscussionSettingsV1: {
        schema: AuditDiscussionSettingsV1Schema,
        default: DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
        description: 'Per-tier (standard / high) model and reasoning effort presets across Claude, Codex, and Antigravity for adversarial audit discussion',
        storageScope: 'account',
    },
});
