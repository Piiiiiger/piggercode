import {
    SCM_OPERATION_ERROR_CODES,
    isScmSharedFolderReadMethod,
    mapScmSharedFolderRequestPaths,
    mapScmSharedFolderResponsePaths,
    parseScmSharedFolderInnerRequest,
    parseScmSharedFolderResponse,
    restrictScmSharedFolderResponse,
    type ScmStatusSnapshotResponse,
} from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

import {
    askSharingComputer,
    refuseUnderRestrictedAccess,
    sharedFolderDeadline,
    sharingComputerAt,
    type MachineCall,
} from '@/integrations/folderShare/askSharingComputer';
import { locateSharedFolderPath, type SharedFolderLocation } from '@/integrations/folderShare/sharedFolderHealth';
import { fromSharedFolderPath, toSharedFolderPath } from '@/integrations/folderShare/sharedFolderPaths';
import { refuseSharedFolderRequest as refused } from '@/integrations/folderShare/sharedFolderRefusal';
import type { Credentials } from '@/persistence';
import { resolveScmTargetPath, scmProjectKey, type ScmFilesystemAccessPolicy } from '@/scm/runtime';

const READ_ONLY_MESSAGE =
    'This folder is shared here by another computer, so source control here can show it but not change it. Change the repository on that computer, or ask the agent.';
const SHARED_PLACE_CHANGE_MESSAGE =
    'This would change a folder another computer shares here, and source control here does not change shared folders. Ask the agent instead.';

/**
 * The places a change acts on besides its own: the worktree it removes, the checkout a pull request's worktree is
 * made from (a local checkout of a pull request uses only its own place). A change whose own place is elsewhere is
 * still refused when one of these lies in a shared folder.
 */
const OTHER_CHANGED_PLACES: Readonly<Partial<Record<string, (request: Readonly<Record<string, unknown>>) => unknown>>> = {
    [RPC_METHODS.SCM_WORKTREE_REMOVE]: (request) => request.worktreePath,
    [RPC_METHODS.SCM_PULL_REQUEST_PREPARE_WORKTREE]: (request) => (request.mode === 'worktree' ? request.sourcePath : undefined),
};

export type ScmSharedFolderRouting = Readonly<{
    credentials: Credentials;
    /** Test seams: where a path lies (`locateSharedFolderPath`), the call to the computer, the clock. */
    locate?: (path: string) => SharedFolderLocation | null;
    callMachine?: MachineCall;
    now?: () => number;
}>;

/**
 * A source control call whose place lies in a folder another computer shares here, where git over the mount would
 * take minutes: a read is answered by that computer (`scm.sharedFolder.read`), anything else is refused, and
 * nothing touches the mount. A change elsewhere that would act on a place in a shared folder is refused as well.
 * Null for a call this machine serves itself.
 */
export async function routeScmInSharedFolder<TResponse>(input: Readonly<{
    method: string;
    request: Readonly<{ cwd?: string }>;
    /** The route's working directory, `~` and policy already applied. */
    workingDirectory: string;
    accessPolicy: ScmFilesystemAccessPolicy;
    routing: ScmSharedFolderRouting;
}>): Promise<TResponse | null> {
    const startedAtMs = (input.routing.now ?? Date.now)();
    const locate = input.routing.locate ?? locateSharedFolderPath;
    const target = resolveScmTargetPath(input.request.cwd, input.workingDirectory);
    const location = target === null ? null : locate(target);
    if (target === null || location === null) {
        const fields: Readonly<Record<string, unknown>> = input.request;
        const other = OTHER_CHANGED_PLACES[input.method]?.(fields);
        // As the backend takes it: trimmed, and relative to the call's own place.
        const otherTarget = typeof other === 'string' && other.trim()
            ? resolveScmTargetPath(other.trim(), target ?? input.workingDirectory)
            : null;
        return otherTarget !== null && locate(otherTarget) !== null
            ? refused(
                SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
                SHARED_PLACE_CHANGE_MESSAGE,
                { code: 'scm_shared_change_blocked' },
            ) as TResponse
            : null;
    }

    const restrictedAccess = refuseUnderRestrictedAccess(input.accessPolicy);
    if (restrictedAccess) return restrictedAccess as TResponse;
    const method = input.method;
    if (!isScmSharedFolderReadMethod(method)) {
        return refused(
            SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
            READ_ONLY_MESSAGE,
            { code: 'scm_shared_read_only' },
        ) as TResponse;
    }
    const computer = sharingComputerAt(location);
    if (computer.refusal) return computer.refusal as TResponse;
    const { mount } = computer;

    const { cwd: _cwd, ...rest } = input.request;
    const inner = parseScmSharedFolderInnerRequest(method, rest);
    if (inner === null) {
        return refused(SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, 'Invalid source control request.') as TResponse;
    }
    const request = await mapScmSharedFolderRequestPaths(method, inner, (path) => {
        const pathTarget = resolveScmTargetPath(path, input.workingDirectory);
        const pathLocation = pathTarget === null ? null : locate(pathTarget);
        return pathLocation?.kind === 'mounted' && pathLocation.mount.path === mount.path
            ? toSharedFolderPath(mount.path, pathLocation.path)
            : null;
    });

    const asked = await askSharingComputer({
        computer,
        credentials: input.routing.credentials,
        method: RPC_METHODS.SCM_SHARED_FOLDER_READ,
        request: { folder: mount.folder, path: toSharedFolderPath(mount.path, computer.path), method, request },
        parse: (answer) => parseScmSharedFolderResponse(method, answer),
        deadlineAtMs: sharedFolderDeadline(method, startedAtMs),
        ...(input.routing.callMachine ? { callMachine: input.routing.callMachine } : {}),
    });
    if (asked.refusal) return asked.refusal as TResponse;
    const mapped = await mapScmSharedFolderResponsePaths(method, asked.answer, (path) => fromSharedFolderPath(mount.path, path));
    if (mapped === null) {
        return refused(
            SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
            `The computer ${mount.label} answered with a repository outside the folder it shares.`,
            { code: 'shared_repository_outside' },
        ) as TResponse;
    }
    const restricted = restrictScmSharedFolderResponse(method, mapped);
    if (method === RPC_METHODS.SCM_STATUS_SNAPSHOT) {
        // The app files a snapshot under the key this machine would give the place itself.
        const snapshotAnswer = restricted as ScmStatusSnapshotResponse;
        if (snapshotAnswer.snapshot) {
            return {
                ...snapshotAnswer,
                snapshot: { ...snapshotAnswer.snapshot, projectKey: scmProjectKey(input.workingDirectory, target) },
            } as TResponse;
        }
    }
    return restricted as TResponse;
}
