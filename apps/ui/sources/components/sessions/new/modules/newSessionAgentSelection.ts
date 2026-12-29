import type { BackendTargetRefV1 } from '@piggercode/protocol';
import type { AgentId } from '@/agents/catalog/catalog';

type AgentAvailabilityById = Readonly<Partial<Record<AgentId, boolean | null>>>;
export type NewSessionSelectableBackendEntry = Readonly<{
    target: BackendTargetRefV1;
    targetKey: string;
    builtInAgentId: AgentId | null;
    family: 'builtInAgent';
}>;

export type NewSessionProfileAvailabilityReason =
    | 'no-supported-cli'
    | 'cli-not-detected:any'
    | `cli-not-detected:${AgentId}`;

function resolveAgentUnavailabilityReasonForNewSession(params: Readonly<{
    agentId: AgentId;
    detectionTimestamp: number;
    availabilityById: AgentAvailabilityById;
}>): `cli-not-detected:${AgentId}` | null {
    if (params.detectionTimestamp <= 0) return null;
    if (params.availabilityById[params.agentId] === true) return null;
    return `cli-not-detected:${params.agentId}`;
}

function resolveBackendEntryUnavailabilityReasonForNewSession(params: Readonly<{
    entry: NewSessionSelectableBackendEntry;
    detectionTimestamp: number;
    availabilityById: AgentAvailabilityById;
}>): `cli-not-detected:${AgentId}` | null {
    if (!params.entry.builtInAgentId) {
        return null;
    }
    return resolveAgentUnavailabilityReasonForNewSession({
        agentId: params.entry.builtInAgentId,
        detectionTimestamp: params.detectionTimestamp,
        availabilityById: params.availabilityById,
    });
}

export function isAgentSelectableForNewSession(params: Readonly<{
    agentId: AgentId;
    detectionTimestamp: number;
    availabilityById: AgentAvailabilityById;
}>): boolean {
    return resolveAgentUnavailabilityReasonForNewSession(params) === null;
}

export function isBackendEntrySelectableForNewSession(params: Readonly<{
    entry: NewSessionSelectableBackendEntry;
    detectionTimestamp: number;
    availabilityById: AgentAvailabilityById;
}>): boolean {
    return resolveBackendEntryUnavailabilityReasonForNewSession(params) === null;
}

export function getSelectableBackendEntriesForNewSession(params: Readonly<{
    candidateBackendEntries: ReadonlyArray<NewSessionSelectableBackendEntry>;
    detectionTimestamp: number;
    availabilityById: AgentAvailabilityById;
}>): NewSessionSelectableBackendEntry[] {
    return params.candidateBackendEntries.filter((entry) => isBackendEntrySelectableForNewSession({
        entry,
        detectionTimestamp: params.detectionTimestamp,
        availabilityById: params.availabilityById,
    }));
}

export function resolveProfileAvailabilityForNewSession(params: Readonly<{
    candidateBackendEntries: ReadonlyArray<NewSessionSelectableBackendEntry>;
    detectionTimestamp: number;
    availabilityById: AgentAvailabilityById;
}>): { available: boolean; reason?: NewSessionProfileAvailabilityReason } {
    if (params.candidateBackendEntries.length === 0) {
        return { available: false, reason: 'no-supported-cli' };
    }
    if (params.candidateBackendEntries.length === 1) {
        const requiredEntry = params.candidateBackendEntries[0];
        const unavailabilityReason = resolveBackendEntryUnavailabilityReasonForNewSession({
            entry: requiredEntry,
            detectionTimestamp: params.detectionTimestamp,
            availabilityById: params.availabilityById,
        });
        if (unavailabilityReason) {
            return { available: false, reason: unavailabilityReason };
        }
        return { available: true };
    }

    const anySelectable = params.candidateBackendEntries.some((entry) => isBackendEntrySelectableForNewSession({
        entry,
        detectionTimestamp: params.detectionTimestamp,
        availabilityById: params.availabilityById,
    }));
    return anySelectable ? { available: true } : { available: false, reason: 'cli-not-detected:any' };
}

export function resolveNextSelectableBackendEntryForNewSession(params: Readonly<{
    candidateBackendEntries: ReadonlyArray<NewSessionSelectableBackendEntry>;
    currentTargetKey: string;
    detectionTimestamp: number;
    availabilityById: AgentAvailabilityById;
}>): NewSessionSelectableBackendEntry | null {
    const candidates = params.candidateBackendEntries;
    if (candidates.length === 0) return null;

    const selectableEntries = getSelectableBackendEntriesForNewSession({
        candidateBackendEntries: candidates,
        detectionTimestamp: params.detectionTimestamp,
        availabilityById: params.availabilityById,
    });
    if (selectableEntries.length === 0) return null;

    const currentIndex = selectableEntries.findIndex((entry) => entry.targetKey === params.currentTargetKey);
    if (currentIndex < 0) {
        return selectableEntries[0] ?? null;
    }
    return selectableEntries[(currentIndex + 1) % selectableEntries.length] ?? null;
}
