import * as z from 'zod';
import { describe, expect, it } from 'vitest';
import type { SettingDefinitionMap } from '@piggercode/protocol';
import { getAllProviderSettingsDefinitions } from '@piggercode/agents';

import { AGENT_IDS } from '@/agents/catalog/catalog';
import type { ProviderSettingsPlugin } from '@/agents/providers/shared/providerSettingsPlugin';
import { PROVIDER_SETTINGS_DEFAULTS, PROVIDER_SETTINGS_SHAPE } from '@/agents/providers/registry/providerSettingArtifacts';
import { PROVIDER_SETTINGS_PLUGINS, assertProviderSettingsPluginsValid, getProviderSettingsPlugin } from '@/agents/providers/registry/providerSettingsRegistry';
import { assertProviderSettingKeysCompatible } from '@/sync/domains/settings/registry/provider/assertProviderSettingKeysCompatible';

function makePlugin(overrides: Partial<ProviderSettingsPlugin>): ProviderSettingsPlugin {
    const settings = {
        foo: {
            schema: z.boolean(),
            default: false,
            description: 'Foo',
            storageScope: 'account',
        },
    } satisfies SettingDefinitionMap;
    const base: ProviderSettingsPlugin = {
        providerId: 'claude',
        title: { key: 'settingsProviders.notFoundTitle' },
        icon: { ionName: 'bug-outline', color: '#000' },
        settings,
        uiSections: [
            {
                id: 'main',
                title: { key: 'settingsProviders.cliConnection' },
                fields: [{ key: 'foo', kind: 'boolean', title: { key: 'settingsProviders.targetMachineTitle' } }],
            },
        ],
    };
    return { ...base, ...overrides };
}

describe('assertProviderSettingsPluginsValid', () => {
    it('rejects duplicate provider ids', () => {
        const a = makePlugin({ providerId: 'claude' as any });
        const b = makePlugin({
            providerId: 'claude' as any,
            settings: {
                b: {
                    schema: z.string(),
                    default: '',
                    description: 'B',
                    storageScope: 'account',
                },
            },
        });
        expect(() => assertProviderSettingsPluginsValid([a, b])).toThrow(/duplicate providerId/i);
    });

    it('rejects fields referenced by UI sections that are missing from provider settings', () => {
        const a = makePlugin({
            providerId: 'claude' as any,
            settings: {
                a: {
                    schema: z.string(),
                    default: '',
                    description: 'A',
                    storageScope: 'account',
                },
            },
            uiSections: [
                {
                    id: 'main',
                    title: 'Main',
                    fields: [{ key: 'b', kind: 'boolean', title: 'B' }],
                },
            ],
        });
        expect(() => assertProviderSettingsPluginsValid([a])).toThrow(/missing from settings/i);
    });

    it('rejects raw strings for user-visible provider settings text', () => {
        const plugin = makePlugin({
            title: 'Raw title',
            uiSections: [
                {
                    id: 'main',
                    title: { key: 'settingsProviders.cliConnection' },
                    fields: [{ key: 'foo', kind: 'boolean', title: 'Raw field title' }],
                },
            ],
        });

        expect(() => assertProviderSettingsPluginsValid([plugin])).toThrow(/translation key/i);
    });
});

describe('getProviderSettingsPlugin', () => {
    it('resolves plugins case-insensitively', () => {
        expect(getProviderSettingsPlugin('CLAUDE' as any)).not.toBeNull();
    });

    it('covers shared provider-settings definitions from @piggercode/agents', () => {
        for (const def of getAllProviderSettingsDefinitions()) {
            const plugin = getProviderSettingsPlugin(def.providerId);
            expect(plugin, `missing UI provider settings plugin for ${def.providerId}`).not.toBeNull();
            if (!plugin) continue;

            const pluginKeys = new Set(Object.keys(plugin.settings));
            for (const key of Object.keys(def.fields)) {
                expect(pluginKeys.has(key), `missing provider setting "${key}" for ${def.providerId}`).toBe(true);
            }
        }
    });

    it('has a plugin entry for every registered backend', () => {
        for (const agentId of AGENT_IDS) {
            expect(getProviderSettingsPlugin(agentId)).not.toBeNull();
        }
    });

    it('offers only the Claude settings that something still reads', () => {
        const fields = getProviderSettingsPlugin('claude')?.uiSections.flatMap((section) => section.fields) ?? [];

        expect(fields.map((field) => field.key)).toEqual([
            'claudeDynamicModelProbeEnabled',
            'claudeRemoteSettingSourcesV2',
            'claudeCodeIncludeInNativeHistory',
        ]);
    });

    it('uses translation refs for first-party provider settings UI text', () => {
        const expectTranslationRef = (value: unknown) => {
            expect(value).toEqual({ key: expect.any(String) });
        };

        for (const plugin of PROVIDER_SETTINGS_PLUGINS) {
            expectTranslationRef(plugin.title);

            for (const section of plugin.uiSections) {
                expectTranslationRef(section.title);
                if (section.footer) expectTranslationRef(section.footer);

                for (const field of section.fields) {
                    expectTranslationRef(field.title);
                    if (field.subtitle) expectTranslationRef(field.subtitle);

                    for (const option of field.enumOptions ?? []) {
                        expectTranslationRef(option.title);
                        if (option.subtitle) expectTranslationRef(option.subtitle);
                    }
                }
            }
        }
    });

    it('exposes provider setting artifacts without a registry initialization cycle', () => {
        expect(PROVIDER_SETTINGS_SHAPE).toBeTruthy();
        expect(PROVIDER_SETTINGS_DEFAULTS).toBeTruthy();
    });
});

describe('assertProviderSettingKeysCompatible', () => {
    it('rejects provider settings that collide with canonical core account settings', () => {
        const plugin = makePlugin({
            settings: {
                useMachinePickerSearch: {
                    schema: z.boolean(),
                    default: false,
                    description: 'Shadowed key',
                    storageScope: 'account',
                },
            },
            uiSections: [
                {
                    id: 'main',
                    title: 'Main',
                    fields: [{ key: 'useMachinePickerSearch', kind: 'boolean', title: 'Machine search' }],
                },
            ],
        });

        expect(() =>
            assertProviderSettingKeysCompatible({
                coreSettingKeys: ['useMachinePickerSearch'],
                plugins: [plugin],
            }),
        ).toThrow(/collides with core setting/i);
    });
});
