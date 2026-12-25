import { createHash } from 'node:crypto';

import type { ProjectMapGenerationV1 } from '@piggercode/protocol';
import { RPC_ERROR_CODES, RPC_METHODS } from '@piggercode/protocol/rpc';
import { vi } from 'vitest';

const {
    DAEMON_PROJECT_MAP_GENERATION_START: START,
    DAEMON_PROJECT_MAP_GENERATION_GET: GET,
    DAEMON_PROJECT_MAP_GENERATION_STOP: STOP,
    DAEMON_PROJECT_MAP_UPDATE_GET: UPDATE,
    DAEMON_PROJECT_MAP_UPDATE_TAKEN: TAKEN,
} = RPC_METHODS;

type GenerationRequest = Readonly<{ directory: string; agentId?: ProjectMapGenerationV1['agentId']; language?: string; generationId?: string }>;
type UpdateRequest = Readonly<{ directory: string; text?: string; updateId?: string }>;

type Call = Readonly<{ method: string; path: string; serverId: string | null | undefined; machineId: string }>;

/**
 * A computer that answers file requests from memory the way the daemon's handlers do
 * (`apps/cli/src/rpc/handlers/fileSystem`): the same answers, the same words for the same refusals. It stands in
 * for the network behind `machineRpcWithServerScope`, so everything above it runs for real.
 */
export function createProjectMapTestMachine(initial: Readonly<{ folders?: readonly string[]; files?: Readonly<Record<string, string>> }> = {}) {
    const folders = new Set<string>(['/', ...(initial.folders ?? [])]);
    const files = new Map<string, Buffer>();
    const calls: Call[] = [];
    /** Runs right before the next request of that kind is answered; what it returns replaces the answer. */
    const next = new Map<string, Array<() => unknown>>();

    const addFolders = (path: string) => {
        for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) folders.add(path.slice(0, at));
    };
    const setFile = (path: string, text: string | Buffer) => {
        addFolders(path);
        files.set(path, Buffer.from(text));
    };
    for (const folder of initial.folders ?? []) addFolders(`${folder}/x`);
    for (const [path, text] of Object.entries(initial.files ?? {})) setFile(path, text);

    /** How the last generation stands there, and what was asked of it. Null `generation`: there was none. */
    const maps = {
        generation: null as ProjectMapGenerationV1 | null,
        asked: [] as Array<GenerationRequest & Readonly<{ method: string; serverId: string | null | undefined }>>,
        /** `old`: its PiggerCode has no such request yet; `away`: it does not answer; `slow`: it has not answered so far. */
        computer: 'ready' as 'ready' | 'old' | 'away' | 'slow',
    };
    /** What has changed in the project since its map was last right: the map as it should be, or why that cannot be told. */
    const updates = {
        answer: null as string | Readonly<{ errorCode: string }> | null,
        /** What the map said each time it was compared. */
        asked: [] as string[],
        taken: [] as string[],
    };
    const answerAboutUpdates = (method: string, { text = '', updateId = '' }: UpdateRequest): unknown => {
        const { answer: should } = updates;
        if (method === TAKEN) {
            updates.taken.push(updateId);
            updates.answer = null;
            return { ok: true, update: null };
        }
        if (typeof should === 'object' && should !== null) return { ok: false, ...should };
        return { ok: true, update: should === null || should === text ? null : { updateId: `u${updates.asked.length}`, text: should } };
    };
    const answerAboutMaps = (method: string, request: GenerationRequest): unknown => {
        if (maps.computer === 'old') throw Object.assign(new Error('RPC method not available'), { rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
        if (maps.computer === 'away') throw new Error('timeout');
        if (maps.computer === 'slow') return new Promise(() => {});
        if (method === UPDATE || method === TAKEN) return answerAboutUpdates(method, request);
        const isUnderWay = maps.generation?.state === 'running';
        if (method === START && !isUnderWay) {
            maps.generation = { generationId: `g${maps.asked.length}`, agentId: request.agentId!, state: 'running', elapsedMs: 0 };
        }
        if (method === STOP && isUnderWay && request.generationId === maps.generation?.generationId) {
            maps.generation = { ...maps.generation!, state: 'stopping' };
        }
        return { ok: true, generation: maps.generation };
    };

    const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    const answer = (method: string, payload: { path: string; content?: string; expectedHash?: string | null }): unknown => {
        const { path } = payload;
        const file = files.get(path);
        if (method === RPC_METHODS.STAT_FILE) {
            if (!file && !folders.has(path)) return { success: true, exists: false };
            return { success: true, exists: true, kind: file ? 'file' : 'directory', sizeBytes: file?.length ?? 0, modifiedMs: 1 };
        }
        if (method === RPC_METHODS.READ_FILE) {
            if (folders.has(path)) return { success: false, error: 'Path is a directory' };
            if (!file) return { success: false, error: `ENOENT: no such file or directory, stat '${path}'` };
            return { success: true, content: file.toString('base64') };
        }
        if (method === RPC_METHODS.WRITE_FILE) {
            if (typeof payload.expectedHash === 'string') {
                if (!file) return { success: false, error: 'File does not exist but hash was provided' };
                if (hash(file) !== payload.expectedHash) {
                    return { success: false, error: `File hash mismatch. Expected: ${payload.expectedHash}, Actual: ${hash(file)}` };
                }
            } else if (payload.expectedHash === null && file) {
                return { success: false, error: 'File already exists but was expected to be new' };
            }
            const bytes = Buffer.from(payload.content ?? '', 'base64');
            setFile(path, bytes); // makes the folders above it too, like the daemon does
            return { success: true, hash: hash(bytes) };
        }
        throw new Error(`Unexpected request ${method}`);
    };

    const rpc = vi.fn(async (request: { machineId: string; method: string; payload: { path: string } | GenerationRequest | UpdateRequest; serverId?: string | null }) => {
        const { method, payload, machineId, serverId } = request;
        if (method === UPDATE) updates.asked.push((payload as UpdateRequest).text!);
        else if ('path' in payload) calls.push({ method, path: payload.path, serverId, machineId });
        else if (method !== TAKEN) maps.asked.push({ ...payload, method, serverId });
        await Promise.resolve();
        const planned = next.get(method)?.shift()?.();
        if (planned !== undefined) return planned;
        return 'path' in payload ? answer(method, payload) : answerAboutMaps(method, payload);
    });

    return {
        rpc,
        calls,
        maps,
        updates,
        readText: (path: string) => files.get(path)?.toString('utf8') ?? null,
        setFile,
        hasFolder: (path: string) => folders.has(path),
        removeFile: (path: string) => { files.delete(path); },
        removeFolder: (path: string) => {
            for (const folder of [...folders]) if (folder === path || folder.startsWith(`${path}/`)) folders.delete(folder);
            for (const file of [...files.keys()]) if (file.startsWith(`${path}/`)) files.delete(file);
        },
        /** Before the next `method` request: run `action`, and answer with what it returns unless that is undefined. */
        beforeNext: (method: string, action: () => unknown) => {
            next.set(method, [...(next.get(method) ?? []), action]);
        },
        writes: () => calls.filter((call) => call.method === RPC_METHODS.WRITE_FILE).map((call) => call.path),
    };
}
