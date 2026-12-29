import { CLAUDE_REMOTE_PROVIDER_FIELDS } from '@piggercode/agents';

import type { ProviderSettingsPlugin } from '@/agents/providers/shared/providerSettingsPlugin';

export const CLAUDE_PROVIDER_SETTINGS_PLUGIN: ProviderSettingsPlugin = {
    providerId: 'claude',
    title: { key: 'settingsProviders.plugins.claude.title' },
    icon: { ionName: 'sparkles-outline', color: { kind: 'theme', token: 'orange' } },
    settings: CLAUDE_REMOTE_PROVIDER_FIELDS,
    uiSections: [
        {
            id: 'claudeOptions',
            title: { key: 'settingsProviders.plugins.claude.sections.options.title' },
            fields: [
                {
                    key: 'claudeDynamicModelProbeEnabled',
                    kind: 'boolean',
                    title: { key: 'settingsProviders.plugins.claude.fields.claudeDynamicModelProbeEnabled.title' },
                    subtitle: { key: 'settingsProviders.plugins.claude.fields.claudeDynamicModelProbeEnabled.subtitle' },
                },
                {
                    key: 'claudeRemoteSettingSourcesV2',
                    kind: 'multiEnum',
                    title: { key: 'settingsProviders.plugins.claude.fields.claudeRemoteSettingSourcesV2.title' },
                    subtitle: { key: 'settingsProviders.plugins.claude.fields.claudeRemoteSettingSourcesV2.subtitle' },
                    enumOptions: [
                        {
                            id: 'user',
                            title: { key: 'settingsProviders.plugins.claude.fields.claudeRemoteSettingSourcesV2.options.user.title' },
                            subtitle: { key: 'settingsProviders.plugins.claude.fields.claudeRemoteSettingSourcesV2.options.user.subtitle' },
                        },
                        {
                            id: 'project',
                            title: { key: 'settingsProviders.plugins.claude.fields.claudeRemoteSettingSourcesV2.options.project.title' },
                            subtitle: { key: 'settingsProviders.plugins.claude.fields.claudeRemoteSettingSourcesV2.options.project.subtitle' },
                        },
                        {
                            id: 'local',
                            title: { key: 'settingsProviders.plugins.claude.fields.claudeRemoteSettingSourcesV2.options.local.title' },
                            subtitle: { key: 'settingsProviders.plugins.claude.fields.claudeRemoteSettingSourcesV2.options.local.subtitle' },
                        },
                    ],
                },
                {
                    key: 'claudeCodeIncludeInNativeHistory',
                    kind: 'boolean',
                    title: { key: 'settingsProviders.plugins.claude.fields.claudeCodeIncludeInNativeHistory.title' },
                    subtitle: { key: 'settingsProviders.plugins.claude.fields.claudeCodeIncludeInNativeHistory.subtitle' },
                },
            ],
        },
    ],
};
