import type { AgentCoreConfig } from '@/agents/registry/registryCore';
import {
    AGENT_IDS,
    DEFAULT_AGENT_ID,
    getAgentCore as getExpoAgentCore,
    isAgentId,
    resolveAgentIdFromCliDetectKey,
    resolveAgentIdFromConnectedServiceId,
    resolveAgentIdFromFlavor,
    type AgentId,
} from '@/agents/registry/registryCore';

type RegistryUiModule = typeof import('@/agents/registry/registryUi');
type AgentIconTintTheme = Parameters<RegistryUiModule['getAgentIconTintColor']>[1];

import type { AgentUiBehavior } from '@/agents/registry/registryUiBehavior';
import {
    AGENTS_UI_BEHAVIOR,
    buildSpawnSessionExtrasFromUiState,
    getNewSessionInstallableDepKeys,
} from '@/agents/registry/registryUiBehavior';

export { AGENT_IDS, DEFAULT_AGENT_ID };
export type { AgentId };

function registryUi() {
    // Lazily load UI assets so Node-side tests can import `@/agents/catalog`
    // without requiring image files.
    return require('@/agents/registry/registryUi') as typeof import('@/agents/registry/registryUi');
}

export function getAgentCore(id: AgentId): AgentCoreConfig {
    return getExpoAgentCore(id);
}

export function getAgentIconSource(agentId: AgentId): ReturnType<RegistryUiModule['getAgentIconSource']> {
    return registryUi().getAgentIconSource(agentId);
}

export function getAgentIconSvgXml(
    agentId: AgentId,
    theme: Parameters<RegistryUiModule['getAgentIconSvgXml']>[1],
): ReturnType<RegistryUiModule['getAgentIconSvgXml']> {
    return registryUi().getAgentIconSvgXml(agentId, theme);
}

export function getAgentIconTintColor(
    agentId: AgentId,
    theme: AgentIconTintTheme,
): ReturnType<RegistryUiModule['getAgentIconTintColor']> {
    return registryUi().getAgentIconTintColor(agentId, theme);
}

export function getAgentAvatarOverlaySizes(
    agentId: AgentId,
    size: number,
): ReturnType<RegistryUiModule['getAgentAvatarOverlaySizes']> {
    return registryUi().getAgentAvatarOverlaySizes(agentId, size);
}

export function getAgentPickerIconScale(agentId: AgentId): ReturnType<RegistryUiModule['getAgentPickerIconScale']> {
    return registryUi().getAgentPickerIconScale(agentId);
}

export function getAgentTile(agentId: AgentId): ReturnType<RegistryUiModule['getAgentTile']> {
    return registryUi().getAgentTile(agentId);
}

export function getAgentCliGlyph(agentId: AgentId): ReturnType<RegistryUiModule['getAgentCliGlyph']> {
    return registryUi().getAgentCliGlyph(agentId);
}

export function getAgentBehavior(id: AgentId): AgentUiBehavior {
    return AGENTS_UI_BEHAVIOR[id];
}

export {
    isAgentId,
    resolveAgentIdFromFlavor,
    resolveAgentIdFromCliDetectKey,
    resolveAgentIdFromConnectedServiceId,
    getNewSessionInstallableDepKeys,
    buildSpawnSessionExtrasFromUiState,
};
