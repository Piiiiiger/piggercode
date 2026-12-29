import type React from 'react';
import type { SettingDefinitionMap } from '@piggercode/protocol';

import type { AgentId } from '@/agents/registry/registryCore';
import type { TranslationKeyNoParams } from '@/text';

export type TranslationRef = Readonly<{ key: TranslationKeyNoParams }>;

export type TranslatableText = string | TranslationRef;

export type ProviderSettingsIconColorToken = keyof NonNullable<(typeof import('@/theme'))['lightTheme']['colors']['accent']>;
export type ProviderSettingsIconColor = string | Readonly<{ kind: 'theme'; token: ProviderSettingsIconColorToken }>;

export type ProviderSettingFieldKind = 'boolean' | 'enum' | 'multiEnum';

export type ProviderSettingEnumOption = Readonly<{
    id: string;
    title: TranslatableText;
    subtitle?: TranslatableText;
}>;

export type ProviderSettingFieldDef = Readonly<{
    key: string;
    kind: ProviderSettingFieldKind;
    title: TranslatableText;
    subtitle?: TranslatableText;
    enumOptions?: readonly ProviderSettingEnumOption[];
}>;

export type ProviderSettingsSectionDef = Readonly<{
    id: string;
    title: TranslatableText;
    footer?: TranslatableText;
    fields: readonly ProviderSettingFieldDef[];
}>;

export type ProviderSettingsPlugin = Readonly<{
    providerId: AgentId;
    title: TranslatableText;
    icon: Readonly<{ ionName: string; color: ProviderSettingsIconColor }>;
    ExtraSectionsComponent?: React.ComponentType<Readonly<{ providerId: AgentId }>>;
    /**
     * Provider-owned setting definitions (flat keys only).
     * Keys must be globally unique across all settings.
     */
    settings: SettingDefinitionMap;
    /**
     * UI sections rendered by the generic provider-settings screen.
     */
    uiSections: readonly ProviderSettingsSectionDef[];
}>;
