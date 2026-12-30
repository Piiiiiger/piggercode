import {
    ConnectedServiceBindingsV1Schema,
    RELEASED_CONNECTED_SERVICE_IDS,
    TerminalAccountAssignmentV1Schema,
    type BackendTargetRefV1,
} from '@piggercode/protocol';

import { machineCapabilitiesInvoke } from './capabilities';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import type { ServerScopedMachineRpcParams } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';
import { t } from '@/text';

const releasedServiceIds: ReadonlySet<string> = new Set(RELEASED_CONNECTED_SERVICE_IDS);

/** Where a start names its account: as it stands in the session, or as it was last assigned. */
type AccountSelection = Readonly<{ connectedServices: unknown; terminalAccountAssignmentV1?: unknown }>;

export class ConnectedServiceAuthSelectionUnsupportedError extends Error {
    constructor() {
        super(t('newSession.launchErrors.accountUnsupported'));
        this.name = 'ConnectedServiceAuthSelectionUnsupportedError';
    }
}

export async function requireMachineConnectedServiceAuthSelection(params: Parameters<typeof machineSupportsConnectedServiceAuthSelection>[0]): Promise<void> {
    if (!await machineSupportsConnectedServiceAuthSelection(params)) {
        throw new ConnectedServiceAuthSelectionUnsupportedError();
    }
}

/** Every session creator/adopter sends through the same connected-account admission boundary. */
export async function machineRpcWithConnectedServiceAuthAdmission<A>(
    params: ServerScopedMachineRpcParams<A>,
    auth: AccountSelection & Readonly<{ backendTarget: BackendTargetRefV1 }>,
): Promise<unknown> {
    await requireMachineConnectedServiceAuthSelection({
        machineId: params.machineId,
        serverId: params.serverId,
        accountId: params.accountId,
        ...auth,
    });
    return await machineRpcWithServerScope<unknown, A>(params);
}

async function getMachineConnectedServiceAuthSupportedServiceIds(params: Readonly<{
    machineId: string;
    serverId?: string | null;
    accountId?: string | null;
    agentId: string;
}>): Promise<readonly string[]> {
    const response = await machineCapabilitiesInvoke(params.machineId, {
        id: `cli.${params.agentId}`,
        method: 'connectedServiceAuthSupport',
        params: {},
    }, { serverId: params.serverId, accountId: params.accountId });
    if (!response.supported || !response.response.ok) return [];
    const result = response.response.result;
    if (!result || typeof result !== 'object' || Array.isArray(result)) return [];
    const supportedServiceIds = (result as Record<string, unknown>).supportedServiceIds;
    return Array.isArray(supportedServiceIds) && supportedServiceIds.every((id) => typeof id === 'string') ? supportedServiceIds : [];
}

/** The daemon's registered materializer owns launch support, independently of UI catalogs. */
export async function machineSupportsConnectedServiceAuthSelection(params: AccountSelection & Readonly<{
    machineId: string;
    serverId?: string | null;
    accountId?: string | null;
    backendTarget: BackendTargetRefV1;
}>): Promise<boolean> {
    const bindings = ConnectedServiceBindingsV1Schema.nullish().safeParse(params.connectedServices);
    const assignment = TerminalAccountAssignmentV1Schema.nullish().safeParse(params.terminalAccountAssignmentV1);
    if (!bindings.success || !assignment.success) return false;
    const requiredServiceIds = [
        ...Object.entries(bindings.data?.bindingsByServiceId ?? {})
            .flatMap(([serviceId, binding]) => (binding.source === 'connected' ? [serviceId] : [])),
        ...(assignment.data?.mode === 'profile' ? [assignment.data.serviceId] : []),
    ].filter((serviceId) => !releasedServiceIds.has(serviceId));
    if (requiredServiceIds.length === 0) return true;
    if (params.backendTarget.kind !== 'builtInAgent') return false;
    const supportedServiceIds = await getMachineConnectedServiceAuthSupportedServiceIds({
        machineId: params.machineId,
        serverId: params.serverId,
        accountId: params.accountId,
        agentId: params.backendTarget.agentId,
    });
    return requiredServiceIds.every((id) => supportedServiceIds.includes(id));
}
