import type { AgentId } from '@/agents/registry/registryCore';

import type { ProviderSettingsPlugin } from '../shared/providerSettingsPlugin';
import { buildProviderSettingArtifactEntries } from './buildProviderSettingArtifactEntries';
import { CLAUDE_PROVIDER_SETTINGS_PLUGIN } from '../claude/settings/plugin';
import { CODEX_PROVIDER_SETTINGS_PLUGIN } from '../codex/settings/plugin';
import { AGY_PROVIDER_SETTINGS_PLUGIN } from '../agy/settings/plugin';

function isTranslationRef(value: unknown): value is Readonly<{ key: string }> {
    return Boolean(
        value
        && typeof value === 'object'
        && !Array.isArray(value)
        && typeof (value as { key?: unknown }).key === 'string'
        && (value as { key: string }).key.trim().length > 0,
    );
}

export function assertProviderSettingsPluginsValid(plugins: readonly ProviderSettingsPlugin[]): void {
    const errors: string[] = [];
    const providerIds = new Set<string>();
    const globalSettingKeys = new Map<string, string>();
    const artifactEntries = buildProviderSettingArtifactEntries(plugins);

    for (const { plugin, artifacts } of artifactEntries) {
        const providerId = String(plugin.providerId).trim().toLowerCase();
        if (!providerId) {
            errors.push('Provider settings plugin has an empty providerId');
            continue;
        }
        if (providerIds.has(providerId)) {
            errors.push(`Duplicate providerId "${providerId}" in provider settings plugins`);
        } else {
            providerIds.add(providerId);
        }

        if (!isTranslationRef(plugin.title)) {
            errors.push(`Provider "${providerId}" title must use a translation key`);
        }

        const shapeKeys = new Set(Object.keys(artifacts.shape));

        for (const key of shapeKeys) {
            const owner = globalSettingKeys.get(key);
            if (owner && owner !== providerId) {
                errors.push(`Duplicate settings key "${key}" across providers "${owner}" and "${providerId}"`);
            } else {
                globalSettingKeys.set(key, providerId);
            }
        }

        for (const section of plugin.uiSections) {
            if (!isTranslationRef(section.title)) {
                errors.push(`Provider "${providerId}" section "${section.id}" title must use a translation key`);
            }
            if (section.footer && !isTranslationRef(section.footer)) {
                errors.push(`Provider "${providerId}" section "${section.id}" footer must use a translation key`);
            }

            for (const field of section.fields) {
                if (!shapeKeys.has(field.key)) {
                    errors.push(`Provider "${providerId}" field "${field.key}" is missing from settings`);
                    continue;
                }

                if (!isTranslationRef(field.title)) {
                    errors.push(`Provider "${providerId}" field "${field.key}" title must use a translation key`);
                }
                if (field.subtitle && !isTranslationRef(field.subtitle)) {
                    errors.push(`Provider "${providerId}" field "${field.key}" subtitle must use a translation key`);
                }
                for (const option of field.enumOptions ?? []) {
                    if (!isTranslationRef(option.title)) {
                        errors.push(`Provider "${providerId}" field "${field.key}" option "${option.id}" title must use a translation key`);
                    }
                    if (option.subtitle && !isTranslationRef(option.subtitle)) {
                        errors.push(`Provider "${providerId}" field "${field.key}" option "${option.id}" subtitle must use a translation key`);
                    }
                }
            }
        }
    }

    if (errors.length > 0) {
        throw new Error(`Invalid provider settings plugin registry:\n- ${errors.join('\n- ')}`);
    }
}

export const PROVIDER_SETTINGS_PLUGINS = [
    CLAUDE_PROVIDER_SETTINGS_PLUGIN,
    CODEX_PROVIDER_SETTINGS_PLUGIN,
    AGY_PROVIDER_SETTINGS_PLUGIN,
] as const satisfies readonly ProviderSettingsPlugin[];

assertProviderSettingsPluginsValid(PROVIDER_SETTINGS_PLUGINS);

export function getProviderSettingsPlugin(providerId: AgentId): ProviderSettingsPlugin | null {
    const normalizedProviderId = String(providerId ?? '').trim().toLowerCase();
    if (!normalizedProviderId) return null;
    for (const plugin of PROVIDER_SETTINGS_PLUGINS) {
        const normalizedPluginProviderId = String(plugin.providerId ?? '').trim().toLowerCase();
        if (normalizedPluginProviderId === normalizedProviderId) return plugin;
    }
    return null;
}
