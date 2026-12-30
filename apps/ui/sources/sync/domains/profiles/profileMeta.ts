import type { AgentId } from '@/agents/registry/registryCore';
import { isProfileCompatibleWithAgent, type AIBackendProfile, type ProfileCompatibilitySummary } from './profileCompatibility';
import { getBuiltInProfile } from './profileCatalog';

export type BuiltInProfileId = 'anthropic' | 'codex';

export type BuiltInProfileNameKey = `profiles.builtInNames.${BuiltInProfileId}`;

export function getProfileCompatibleAgentIds(
    profile: ProfileCompatibilitySummary | null | undefined,
    agentIds: readonly AgentId[],
): AgentId[] {
    if (!profile) return [];
    return agentIds.filter((agentId) => isProfileCompatibleWithAgent(profile, agentId));
}

export function getBuiltInProfileNameKey(id: string): BuiltInProfileNameKey | null {
    switch (id as BuiltInProfileId) {
        case 'anthropic':
            return 'profiles.builtInNames.anthropic';
        case 'codex':
            return 'profiles.builtInNames.codex';
        default:
            return null;
    }
}

export function resolveProfileById(id: string, customProfiles: AIBackendProfile[]): AIBackendProfile | null {
    const custom = customProfiles.find((p) => p.id === id);
    return custom ?? getBuiltInProfile(id);
}
