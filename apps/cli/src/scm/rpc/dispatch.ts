import type { FailureReason, FailureReasonWire, ScmBackendPreference } from '@piggercode/protocol';
import { SCM_OPERATION_ERROR_CODES } from '@piggercode/protocol';

import { resolveFilesystemPolicyDefaultDirectory } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { defaultScmBackendRegistry } from '@/scm/defaultRegistry';
import type { ScmBackendRegistry } from '@/scm/registry';
import type { ScmBackendSelection, ScmProvisioningBackendSelection } from '@/scm/registry';
import { resolveScmSelection } from '@/scm/resolveScmSelection';
import {
    createNonRepositorySnapshot,
    resolveCwd,
    resolveTildePath,
    scmProjectKey,
    type ScmFilesystemAccessPolicy,
} from '@/scm/runtime';
import type { ScmBackendContext, ScmConnectedAccountCredentialResolver, ScmRepoDetection } from '@/scm/types';

import { routeScmInSharedFolder, type ScmSharedFolderRouting } from './sharedFolderForward';

type ScmRequestBase = {
    cwd?: string;
    backendPreference?: ScmBackendPreference;
};

type ScmErrorResponse = {
    success: boolean;
    error?: string;
    errorCode?: string;
    failureReason?: FailureReasonWire;
};

/** Asked once a call's repository is known, before the call runs in it: a refusal to answer with, or null to go on. */
export type ScmRepositoryGuard = (args: Readonly<{
    cwd: string;
    detection: ScmRepoDetection;
}>) => Promise<ScmErrorResponse | null>;

function fallbackError<TResponse extends ScmErrorResponse>(error: unknown): TResponse {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return {
        success: false,
        error: message,
        errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
    } as TResponse;
}

function invalidPathResponse<TResponse extends ScmErrorResponse>(refusal: Readonly<{
    error: string;
    failureReason?: FailureReason;
}>): TResponse {
    return {
        success: false,
        errorCode: SCM_OPERATION_ERROR_CODES.INVALID_PATH,
        error: refusal.error,
        ...(refusal.failureReason ? { failureReason: refusal.failureReason } : {}),
    } as TResponse;
}

function backendUnavailableResponse<TResponse extends ScmErrorResponse>(input: {
    requestedBackendId: string;
    selectedBackendId: string;
}): TResponse {
    return {
        success: false,
        errorCode: SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE,
        error: `Requested backend "${input.requestedBackendId}" is unavailable for this repository (selected: "${input.selectedBackendId}").`,
    } as TResponse;
}

export function notRepositoryResponse<TResponse extends ScmErrorResponse>(
    message = 'The selected path is not a source-control repository.'
): TResponse {
    return {
        success: false,
        errorCode: SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY,
        error: message,
    } as TResponse;
}

export async function runScmRoute<TRequest extends ScmRequestBase, TResponse extends ScmErrorResponse>(input: {
    request: TRequest;
    /** The RPC method the call came as: in a folder another computer shares here, only reads are passed on. */
    method: string;
    workingDirectory: string;
    accessPolicy?: ScmFilesystemAccessPolicy;
    connectedAccounts?: ScmConnectedAccountCredentialResolver;
    /** How this machine reaches the computers whose folders are mounted here; without it every call runs here. */
    sharedFolders?: ScmSharedFolderRouting;
    repositoryGuard?: ScmRepositoryGuard;
    /** The worktrees besides its own place the call may look at (`ScmBackendContext.readableWorktree`). */
    readableWorktree?: (worktreePath: string) => Promise<boolean>;
    onNonRepository: (args: { cwd: string; workingDirectory: string }) => Promise<TResponse> | TResponse;
    runWithBackend: (args: {
        context: ScmBackendContext;
        selection: ScmBackendSelection;
    }) => Promise<TResponse>;
    registry?: ScmBackendRegistry;
}): Promise<TResponse> {
    try {
        const accessPolicy = input.accessPolicy ?? { kind: 'osUser' };
        const normalizedWorkingDirectory = resolveFilesystemPolicyDefaultDirectory({
            defaultDirectory: resolveTildePath(input.workingDirectory),
            accessPolicy,
        });
        const routed = input.sharedFolders
            ? await routeScmInSharedFolder<TResponse>({
                method: input.method,
                request: input.request,
                workingDirectory: normalizedWorkingDirectory,
                accessPolicy,
                routing: input.sharedFolders,
            })
            : null;
        if (routed) return routed;
        const cwdResult = await resolveCwd(input.request.cwd, normalizedWorkingDirectory, accessPolicy);
        if (!cwdResult.ok) {
            return invalidPathResponse<TResponse>(cwdResult);
        }

        const resolved = await resolveScmSelection({
            workingDirectory: normalizedWorkingDirectory,
            cwd: cwdResult.cwd,
            backendPreference: input.request.backendPreference,
            registry: input.registry ?? defaultScmBackendRegistry,
            connectedAccounts: input.connectedAccounts,
        });
        if (!resolved) {
            return await input.onNonRepository({
                cwd: cwdResult.cwd,
                workingDirectory: normalizedWorkingDirectory,
            });
        }
        if (
            input.request.backendPreference?.kind === 'prefer'
            && resolved.selection.backend.id !== input.request.backendPreference.backendId
        ) {
            return backendUnavailableResponse<TResponse>({
                requestedBackendId: input.request.backendPreference.backendId,
                selectedBackendId: resolved.selection.backend.id,
            });
        }
        const refusal = input.repositoryGuard
            ? await input.repositoryGuard({ cwd: cwdResult.cwd, detection: resolved.context.detection })
            : null;
        if (refusal) return refusal as TResponse;

        return await input.runWithBackend({
            context: input.readableWorktree
                ? { ...resolved.context, readableWorktree: input.readableWorktree }
                : resolved.context,
            selection: resolved.selection,
        });
    } catch (error) {
        return fallbackError<TResponse>(error);
    }
}

export async function runScmProvisioningRoute<TRequest extends ScmRequestBase, TResponse extends ScmErrorResponse>(input: {
    request: TRequest;
    /** As for `runScmRoute`: a call in a folder another computer shares here is refused, as it is not a read. */
    method: string;
    workingDirectory: string;
    accessPolicy?: ScmFilesystemAccessPolicy;
    connectedAccounts?: ScmConnectedAccountCredentialResolver;
    sharedFolders?: ScmSharedFolderRouting;
    runWithBackend: (args: {
        context: ScmBackendContext;
        selection: ScmProvisioningBackendSelection;
    }) => Promise<TResponse>;
    registry?: ScmBackendRegistry;
}): Promise<TResponse> {
    try {
        const accessPolicy = input.accessPolicy ?? { kind: 'osUser' };
        const normalizedWorkingDirectory = resolveFilesystemPolicyDefaultDirectory({
            defaultDirectory: resolveTildePath(input.workingDirectory),
            accessPolicy,
        });
        const routed = input.sharedFolders
            ? await routeScmInSharedFolder<TResponse>({
                method: input.method,
                request: input.request,
                workingDirectory: normalizedWorkingDirectory,
                accessPolicy,
                routing: input.sharedFolders,
            })
            : null;
        if (routed) return routed;
        const cwdResult = await resolveCwd(input.request.cwd, normalizedWorkingDirectory, accessPolicy);
        if (!cwdResult.ok) {
            return invalidPathResponse<TResponse>(cwdResult);
        }

        const registry = input.registry ?? defaultScmBackendRegistry;
        const selection = await registry.selectProvisioningBackend({
            workingDirectory: normalizedWorkingDirectory,
            cwd: cwdResult.cwd,
            backendPreference: input.request.backendPreference,
        });
        if (!selection) {
            return {
                success: false,
                errorCode: SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE,
                error: 'No source-control backend is available for repository provisioning.',
            } as TResponse;
        }

        const context: ScmBackendContext = {
            cwd: cwdResult.cwd,
            projectKey: scmProjectKey(normalizedWorkingDirectory, cwdResult.cwd),
            detection: selection.detection,
            ...(input.connectedAccounts ? { connectedAccounts: input.connectedAccounts } : {}),
        };
        return await input.runWithBackend({ context, selection });
    } catch (error) {
        return fallbackError<TResponse>(error);
    }
}

export function createNonRepositoryScmSnapshotResponse(input: {
    workingDirectory: string;
    cwd: string;
    fetchedAt?: number;
}) {
    return {
        success: true,
        snapshot: createNonRepositorySnapshot({
            projectKey: scmProjectKey(input.workingDirectory, input.cwd),
            fetchedAt: input.fetchedAt ?? Date.now(),
        }),
    };
}
