import { createHash } from 'node:crypto';

import { RPC_METHODS } from '@piggercode/protocol/rpc';
import { vi } from 'vitest';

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

    const rpc = vi.fn(async (request: { machineId: string; method: string; payload: { path: string }; serverId?: string | null }) => {
        calls.push({ method: request.method, path: request.payload.path, serverId: request.serverId, machineId: request.machineId });
        await Promise.resolve();
        const planned = next.get(request.method)?.shift()?.();
        return planned === undefined ? answer(request.method, request.payload) : planned;
    });

    return {
        rpc,
        calls,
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
