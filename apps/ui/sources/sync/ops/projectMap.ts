import {
    PROJECT_MAP_UPDATE_TIMEOUT_MS,
    ProjectMapGenerationResponseV1Schema,
    ProjectMapUpdateResponseV1Schema,
    type ProjectMapGenerationStartRequestV1,
    type ProjectMapGenerationStopRequestV1,
    type ProjectMapGenerationV1,
    type ProjectMapUpdateResponseV1,
} from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError } from '@piggercode/protocol/rpcErrors';

import { log } from '@/log';
import { sanitizeEndpointErrorMessage } from '@/sync/runtime/connectivity/sanitizeEndpointErrorMessage';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';

/** A project's folder on one of the user's computers. */
type ProjectFolder = Readonly<{ serverId: string | null; machineId: string; folder: string }>;

/**
 * Why there is no answer. `notTaken`: nobody takes this request there: its PiggerCode is too old for it, or it is away.
 * The relay cannot tell which.
 */
export type ProjectMapNoAnswer = 'notTaken' | 'unanswered';

/** Asks a project's own computer something about its map. */
async function askComputer<Answer>(
    { serverId, machineId, folder }: ProjectFolder,
    method: string,
    request: Readonly<Record<string, string>>,
    schema: Readonly<{ safeParse: (raw: unknown) => { success: true; data: Answer } | { success: false } }>,
    timeoutMs?: number,
): Promise<Answer | ProjectMapNoAnswer> {
    try {
        const answer = schema.safeParse(await machineRpcWithServerScope({
            serverId, machineId, method, payload: { directory: folder, ...request }, ...(timeoutMs === undefined ? {} : { timeoutMs }),
        }));
        if (answer.success) return answer.data;
        log.log(`[project-map] ${method} not understood`);
        return 'notTaken';
    } catch (error) {
        log.log(`[project-map] ${method} not answered: ${sanitizeEndpointErrorMessage(error) ?? 'machine_rpc_failed'}`);
        return isRpcMethodNotAvailableError(error) || isRpcMethodNotFoundError(error) ? 'notTaken' : 'unanswered';
    }
}

const GENERATION_METHOD = {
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
    | Readonly<{ kind: ProjectMapNoAnswer }>;

/** Has a project's own computer generate its map, say how that stands, or stop it. */
export async function askForProjectMapGeneration(
    target: ProjectFolder,
    { kind, ...request }: ProjectMapGenerationRequest,
): Promise<ProjectMapGenerationAnswer> {
    const answer = await askComputer(target, GENERATION_METHOD[kind], request, ProjectMapGenerationResponseV1Schema);
    if (typeof answer === 'string') return { kind: answer };
    if (answer.ok) return { kind: 'ok', generation: answer.generation };
    log.log(`[project-map] ${kind} refused: ${answer.errorCode}`);
    return { kind: 'notTaken' };
}

/** Has a project's own computer say what its map, which says `text` now, should say since the project changed. */
export async function askForProjectMapUpdate(target: ProjectFolder, text: string): Promise<ProjectMapUpdateResponseV1> {
    const answer = await askComputer(
        target, RPC_METHODS.DAEMON_PROJECT_MAP_UPDATE_GET, { text }, ProjectMapUpdateResponseV1Schema, PROJECT_MAP_UPDATE_TIMEOUT_MS,
    );
    return typeof answer === 'string' ? { ok: false, errorCode: answer } : answer;
}

/** Tells it that its update is in the file. Should that get lost, the next update looks at the same changes once more. */
export async function reportProjectMapUpdateTaken(target: ProjectFolder, updateId: string): Promise<void> {
    await askComputer(target, RPC_METHODS.DAEMON_PROJECT_MAP_UPDATE_TAKEN, { updateId }, ProjectMapUpdateResponseV1Schema);
}
