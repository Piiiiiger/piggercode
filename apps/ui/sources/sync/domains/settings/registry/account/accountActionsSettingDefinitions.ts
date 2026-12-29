import {
    ActionsSettingsV1Schema,
    DEFAULT_ACTIONS_SETTINGS_V1,
    DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
    SessionAgentSpawnPolicyV1Schema,
    defineSettingDefinitions,
} from '@piggercode/protocol';

export const ACCOUNT_ACTIONS_SETTING_DEFINITIONS = defineSettingDefinitions({
    actionsSettingsV1: {
        schema: ActionsSettingsV1Schema,
        default: DEFAULT_ACTIONS_SETTINGS_V1,
        description: 'Global action settings (enablement + surface/placement overrides)',
        storageScope: 'account',
    },
    sessionAgentSpawnPolicyV1: {
        schema: SessionAgentSpawnPolicyV1Schema,
        default: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        description: 'Session-agent create-session override policy',
        storageScope: 'account',
    },
});
