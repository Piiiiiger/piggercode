import type { AgentId } from '@/agents/registry/registryCore';
import { isProfileCompatibleWithAgent, type AIBackendProfile, type ProfileCompatibilitySummary } from './profileCompatibility';
import { getBuiltInProfile } from './profileCatalog';

export type BuiltInProfileId =
    | 'anthropic'
    | 'deepseek'
    | 'zai'
    | 'minimax'
    | 'minimax-cn'
    | 'codex'
    | 'openai'
    | 'azure-openai';

export type BuiltInProfileNameKey =
    | 'profiles.builtInNames.anthropic'
    | 'profiles.builtInNames.deepseek'
    | 'profiles.builtInNames.zai'
    | 'profiles.builtInNames.minimax'
    | 'profiles.builtInNames.minimaxCn'
    | 'profiles.builtInNames.codex'
    | 'profiles.builtInNames.openai'
    | 'profiles.builtInNames.azureOpenai';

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
        case 'deepseek':
            return 'profiles.builtInNames.deepseek';
        case 'zai':
            return 'profiles.builtInNames.zai';
        case 'minimax':
            return 'profiles.builtInNames.minimax';
        case 'minimax-cn':
            return 'profiles.builtInNames.minimaxCn';
        case 'codex':
            return 'profiles.builtInNames.codex';
        case 'openai':
            return 'profiles.builtInNames.openai';
        case 'azure-openai':
            return 'profiles.builtInNames.azureOpenai';
        default:
            return null;
    }
}

export function resolveProfileById(id: string, customProfiles: AIBackendProfile[]): AIBackendProfile | null {
    const custom = customProfiles.find((p) => p.id === id);
    return custom ?? getBuiltInProfile(id);
}
