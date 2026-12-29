import type { AgentCoreConfig } from '@/agents/registry/registryCore';
import { buildCatalogProviderCliUiConfig } from '@/agents/providers/shared/buildCatalogProviderCliUiConfig';
import { buildAgentConnectedServicesUiConfig } from '@/agents/registry/buildAgentConnectedServicesUiConfig';
import { buildAgentResumeUiConfig } from '@/agents/registry/buildAgentResumeUiConfig';
import { buildAgentSessionStorageUiConfig } from '@/agents/registry/buildAgentSessionStorageUiConfig';
import { buildAgentToolsUiConfig } from '@/agents/registry/buildAgentToolsUiConfig';
import { getAgentModelConfig, getAgentSessionModesKind } from '@piggercode/agents';

/** Google's Antigravity CLI: its sessions are terminals only, with dynamic model selection from `agy models`. */
export const AGY_CORE: AgentCoreConfig = {
    id: 'agy',
    displayNameKey: 'agentInput.agent.agy',
    nativeTerminalSessions: true,
    subtitleKey: 'profiles.aiBackend.agySubtitle',
    permissionModeI18nPrefix: 'agentInput.codexPermissionMode',
    availability: { experimental: false },
    connectedServices: buildAgentConnectedServicesUiConfig({ agentId: 'agy' }),
    uiConnectedService: { serviceId: null, label: 'Google Antigravity', connectRoute: null },
    flavorAliases: ['agy'],
    cli: buildCatalogProviderCliUiConfig('agy'),
    permissions: {
        modeGroup: 'codexLike',
    },
    sessionModes: {
        kind: getAgentSessionModesKind('agy'),
    },
    model: getAgentModelConfig('agy'),
    resume: buildAgentResumeUiConfig({
        agentId: 'agy',
        uiVendorResumeIdLabelKey: 'sessionInfo.agySessionId',
        uiVendorResumeIdCopiedKey: 'sessionInfo.agySessionIdCopied',
    }),
    tools: buildAgentToolsUiConfig({ agentId: 'agy' }),
    sessionStorage: buildAgentSessionStorageUiConfig({ agentId: 'agy' }),
    ui: {
        agentPickerIconName: 'rocket-outline',
        profileCompatibilityGlyphScale: 0.92,
    },
};
