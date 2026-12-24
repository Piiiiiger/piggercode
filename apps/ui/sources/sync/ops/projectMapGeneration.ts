import {
    ProjectMapGenerationResponseV1Schema,
    type ProjectMapGenerationStartRequestV1,
    type ProjectMapGenerationStopRequestV1,
    type ProjectMapGenerationV1,
} from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError } from '@piggercode/protocol/rpcErrors';

import { log } from '@/log';
import { sanitizeEndpointErrorMessage } from '@/sync/runtime/connectivity/sanitizeEndpointErrorMessage';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';

const METHOD = {
    start: RPC_METHODS.DAEMON_PROJECT_MAP_GENERATION_START,
    get: RPC_METHODS.DAEMON_PROJECT_MAP_GENERATION_GET,
    stop: RPC_METHODS.DAEMON_PROJECT_MAP_GENERATION_STOP,
} as const;

export type ProjectMapGenerationRequest =
    | Readonly<{ kind: 'get' }>
    | Readonly<{ kind: 'start' } & Omit<ProjectMapGenerationStartRequestV1, 'directory'>>
    | Readonly<{ kind: 'stop' } & Omit<ProjectMapGenerationStopRequestV1, 'directory'>>;

export type ProjectMapGenerationAnswer =
    /** How the last one in the folder stands; null when its computer knows of none. */
    | Readonly<{ kind: 'ok'; generation: ProjectMapGenerationV1 | null }>
    /** Nobody takes this request there: its PiggerCode is too old for it, or it is away. The relay cannot tell which. */
    | Readonly<{ kind: 'notTaken' }>
    | Readonly<{ kind: 'unanswered' }>;

/** Asks a project's own computer to generate its map, how that stands, or to stop it. */
export async function askForProjectMapGeneration(
    target: Readonly<{ serverId: string | null; machineId: string; folder: string }>,
    { kind, ...request }: ProjectMapGenerationRequest,
): Promise<ProjectMapGenerationAnswer> {
    try {
        const parsed = ProjectMapGenerationResponseV1Schema.safeParse(await machineRpcWithServerScope({
            serverId: target.serverId,
            machineId: target.machineId,
            method: METHOD[kind],
            payload: { directory: target.folder, ...request },
        }));
        if (parsed.success && parsed.data.ok) return { kind: 'ok', generation: parsed.data.generation };
        log.log(`[project-map] ${kind} not understood: ${parsed.success && !parsed.data.ok ? parsed.data.errorCode : 'invalid_response'}`);
        return { kind: 'notTaken' };
    } catch (error) {
        log.log(`[project-map] ${kind} not answered: ${sanitizeEndpointErrorMessage(error) ?? 'machine_rpc_failed'}`);
        return { kind: isRpcMethodNotAvailableError(error) || isRpcMethodNotFoundError(error) ? 'notTaken' : 'unanswered' };
    }
}
