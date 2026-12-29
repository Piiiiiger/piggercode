import type { AccountProfile, DirectSessionsProviderId, DirectSessionsSource } from '@piggercode/protocol';

import { getAgentBehavior, getAgentCore, type AgentId } from '@/agents/catalog/catalog';
import type { Settings } from '@/sync/domains/settings/settings';

import { resolveDirectBrowseSourceOptions } from './resolveDirectBrowseSourceOptions';

/** Whether the resume-id picker can browse the provider's own sessions. */
export function canBrowseDirectSessions(agentId: AgentId): boolean {
    return getAgentCore(agentId).sessionStorage.direct === true
        && typeof getAgentBehavior(agentId).directSessions?.browse?.getSourceOptions === 'function';
}

export function resolveDirectBrowseLockedSource(params: Readonly<{
    providerId: DirectSessionsProviderId;
    agentOptionState?: Record<string, unknown> | null;
    profile: Pick<AccountProfile, 'connectedServicesV2'> | null | undefined;
    settings: Pick<Settings, 'connectedServicesProfileLabelByKey'>;
    directory?: string | null;
}>): DirectSessionsSource | null {
    const sourceOptions = resolveDirectBrowseSourceOptions({
        providerId: params.providerId,
        profile: params.profile,
        settings: params.settings,
        directory: params.directory ?? null,
    });
    if (sourceOptions.length === 0) return null;

    const resolver = getAgentBehavior(params.providerId as unknown as AgentId).directSessions?.browse?.resolveLockedSourceOption;
    const resolvedOption = resolver
        ? resolver({
            agentId: params.providerId as unknown as AgentId,
            sourceOptions,
            agentOptionState: params.agentOptionState ?? null,
            profile: params.profile,
            settings: params.settings as Settings,
        })
        : null;

    return (resolvedOption ?? sourceOptions[0])?.source ?? null;
}
