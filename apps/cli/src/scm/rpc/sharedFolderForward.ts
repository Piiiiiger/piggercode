import {
    SCM_OPERATION_ERROR_CODES,
    isScmSharedFolderReadMethod,
    mapScmSharedFolderRequestPaths,
    mapScmSharedFolderResponsePaths,
    parseScmSharedFolderInnerRequest,
    parseScmSharedFolderResponse,
    resolveScmRpcTimeoutMs,
    restrictScmSharedFolderResponse,
    type FailureReason,
    type ScmStatusSnapshotResponse,
} from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError } from '@piggercode/protocol/rpcErrors';

import { locateSharedFolderPath, type SharedFolderLocation } from '@/integrations/folderShare/sharedFolderHealth';
import type { Credentials } from '@/persistence';
import { resolveScmTargetPath, scmProjectKey, type ScmFilesystemAccessPolicy } from '@/scm/runtime';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { logger } from '@/ui/logger';

import { fromSharedFolderPath, toSharedFolderPath } from './sharedFolderPaths';

/** Left for an answer to travel back to the app before the app stops waiting for it (`resolveScmRpcTimeoutMs`). */
const ANSWER_RETURN_MS = 5_000;

const READ_ONLY_MESSAGE =
    'This folder is shared here by another computer, so source control here can show it but not change it. Change the repository on that computer, or ask the agent.';
const RESTRICTED_ACCESS_MESSAGE =
    'This server limits the folders its sessions may use, so it shows no source control for folders other computers share here.';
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
    callMachine?: (params: Parameters<typeof callExactMachineRpc>[0]) => Promise<unknown>;
    now?: () => number;
}>;

type ScmRefusal = Readonly<{ success: false; errorCode: string; error: string; failureReason?: FailureReason }>;

function refused(errorCode: string, error: string, failureReason?: FailureReason): ScmRefusal {
    return { success: false, errorCode, error, ...(failureReason ? { failureReason } : {}) };
}

function unreachable(computer: string, error: unknown): ScmRefusal {
    const errorCode = SCM_OPERATION_ERROR_CODES.COMMAND_FAILED;
    if (isRpcMethodNotAvailableError(error) || isRpcMethodNotFoundError(error)) {
        return refused(
            errorCode,
            `The computer ${computer}, which shares this folder, cannot answer now: it is asleep or offline, or its PiggerCode is too old for this (update it there).`,
            { code: 'shared_computer_unavailable', params: { computer } },
        );
    }
    if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'MACHINE_RPC_TIMEOUT') {
        return refused(
            errorCode,
            `The computer ${computer}, which shares this folder, did not answer in time. Try again.`,
            { code: 'shared_computer_timeout', params: { computer } },
        );
    }
    const message = error instanceof Error ? error.message : String(error);
    return refused(errorCode, `The computer ${computer}, which shares this folder, could not be asked: ${message.replace(/\s+/g, ' ').trim()}`);
}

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

    if (input.accessPolicy.kind !== 'osUser') {
        return refused(
            SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
            RESTRICTED_ACCESS_MESSAGE,
            { code: 'scm_shared_restricted' },
        ) as TResponse;
    }
    const method = input.method;
    if (!isScmSharedFolderReadMethod(method)) {
        return refused(
            SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
            READ_ONLY_MESSAGE,
            { code: 'scm_shared_read_only' },
        ) as TResponse;
    }
    if (location.kind === 'notConnected') {
        return refused(SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, location.problem, location.failureReason) as TResponse;
    }
    const { mount, machineId } = location;
    if (machineId === null) {
        return refused(
            SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
            `The computer ${mount.label}, which shares this folder, is not one this server knows. Share the folder again from it.`,
            { code: 'shared_computer_unknown', params: { computer: mount.label } },
        ) as TResponse;
    }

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

    let answer: unknown;
    try {
        answer = await (input.routing.callMachine ?? callExactMachineRpc)({
            credentials: input.routing.credentials,
            machineId,
            method: RPC_METHODS.SCM_SHARED_FOLDER_READ,
            request: { folder: mount.folder, path: toSharedFolderPath(mount.path, location.path), method, request },
            timeoutMs: null,
            deadlineAtMs: startedAtMs + resolveScmRpcTimeoutMs(method) - ANSWER_RETURN_MS,
        });
    } catch (error) {
        logger.debug(`[scm] ${method} in a folder ${mount.label} shares could not be asked of it`, error);
        return unreachable(mount.label, error) as TResponse;
    }

    const parsed = parseScmSharedFolderResponse(method, answer);
    if (parsed === null) {
        return refused(
            SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
            `The computer ${mount.label} answered in a form this server cannot read. Update PiggerCode on both.`,
            { code: 'shared_computer_outdated', params: { computer: mount.label } },
        ) as TResponse;
    }
    const mapped = await mapScmSharedFolderResponsePaths(method, parsed, (path) => fromSharedFolderPath(mount.path, path));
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
