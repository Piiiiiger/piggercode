import type { AgentId } from '@/agents/catalog/catalog';

/** Before the first detection every agent can be chosen; afterwards only those the machine has. */
export function isAgentSelectableForNewSession(params: Readonly<{
    agentId: AgentId;
    detectionTimestamp: number;
    availabilityById: Readonly<Partial<Record<AgentId, boolean | null>>>;
}>): boolean {
    return params.detectionTimestamp <= 0 || params.availabilityById[params.agentId] === true;
}
