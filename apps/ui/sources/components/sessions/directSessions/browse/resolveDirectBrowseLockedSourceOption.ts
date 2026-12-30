import type { DirectSessionsSource } from '@piggercode/protocol';

import { getAgentBehavior, getAgentCore, type AgentId } from '@/agents/catalog/catalog';

import { resolveDirectBrowseSourceOptions } from './resolveDirectBrowseSourceOptions';

/** Whether the resume-id picker can browse the provider's own sessions. */
export function canBrowseDirectSessions(agentId: AgentId): boolean {
    return getAgentCore(agentId).sessionStorage.direct === true
        && typeof getAgentBehavior(agentId).directSessions?.browse?.getSourceOptions === 'function';
}

/** The conversations the resume-id picker lists: those of the user's own home. */
export function resolveDirectBrowseLockedSource(params: Parameters<typeof resolveDirectBrowseSourceOptions>[0]): DirectSessionsSource | null {
    return resolveDirectBrowseSourceOptions(params)[0]?.source ?? null;
}
