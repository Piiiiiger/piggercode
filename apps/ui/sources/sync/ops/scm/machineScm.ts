import type {
    ScmBranchListRequest,
    ScmBranchListResponse,
    ScmStatusSnapshotRequest,
    ScmStatusSnapshotResponse,
    ScmWorktreeCreateRequest,
    ScmWorktreeCreateResponse,
    ScmWorktreePruneRequest,
    ScmWorktreePruneResponse,
    ScmWorktreeRemoveRequest,
    ScmWorktreeRemoveResponse,
    ScmWorktreesEnrichmentRequest,
    ScmWorktreesEnrichmentResponse,
} from '@piggercode/protocol';
import { SCM_OPERATION_ERROR_CODES, resolveScmRpcTimeoutMs } from '@piggercode/protocol';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError, type RpcErrorCarrier } from '@piggercode/protocol/rpcErrors';
import { RPC_ERROR_MESSAGES, RPC_METHODS } from '@piggercode/protocol/rpc';

import { storage } from '@/sync/domains/state/storage';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';

const SCM_UNSUPPORTED_RESPONSE_ERROR = 'SCM_UNSUPPORTED_RESPONSE_ERROR';

export function scmFallbackError<T extends { success: boolean; error?: string; errorCode?: string }>(error: unknown): T {
    if (error instanceof Error && error.message === SCM_UNSUPPORTED_RESPONSE_ERROR) {
        return {
            success: false,
            error: RPC_ERROR_MESSAGES.METHOD_NOT_FOUND,
            errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
        } as T;
    }
    if (error && typeof error === 'object') {
        const rpcError: RpcErrorCarrier = {
            rpcErrorCode:
                typeof (error as { rpcErrorCode?: unknown }).rpcErrorCode === 'string'
                    ? (error as { rpcErrorCode: string }).rpcErrorCode
                    : undefined,
            message:
                typeof (error as { message?: unknown }).message === 'string'
                    ? (error as { message: string }).message
                    : undefined,
        };

        if (isRpcMethodNotAvailableError(rpcError)) {
            return {
                success: false,
                error: RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE,
                errorCode: SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE,
            } as T;
        }
        if (isRpcMethodNotFoundError(rpcError)) {
            return {
                success: false,
                error: RPC_ERROR_MESSAGES.METHOD_NOT_FOUND,
                errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
            } as T;
        }
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    return {
        success: false,
        error: message,
        errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
    } as T;
}

export function assertScmResponse<T extends { success: boolean; error?: string; errorCode?: string }>(value: unknown): T {
    if (
        !value
        || typeof value !== 'object'
        || typeof (value as { success?: unknown }).success !== 'boolean'
    ) {
        throw new Error(SCM_UNSUPPORTED_RESPONSE_ERROR);
    }
    return value as T;
}

export function withScmBackendPreference<T extends { backendPreference?: unknown }>(request: T): T {
    const preferredBackend = storage.getState().settings.scmGitRepoPreferredBackend;
    if (preferredBackend === 'sapling') {
        return {
            ...request,
            backendPreference: {
                kind: 'prefer',
                backendId: 'sapling',
            },
        };
    }
    return request;
}

export async function runMachineScmRpc<
    T extends { success: boolean; error?: string; errorCode?: string },
    R extends { cwd?: string; backendPreference?: unknown }
>(
    machineId: string,
    method: string,
    request: R,
): Promise<T> {
    const payload = withScmBackendPreference(request);
    const timeoutMs = resolveScmRpcTimeoutMs(method);
    const response = await machineRpcWithServerScope<T, R>({
        machineId,
        method,
        payload: payload as R,
        timeoutMs,
    });
    return assertScmResponse<T>(response);
}

async function callMachineScm<
    T extends { success: boolean; error?: string; errorCode?: string },
    R extends { cwd?: string; backendPreference?: unknown }
>(
    machineId: string,
    method: string,
    request: R,
): Promise<T> {
    try {
        return await runMachineScmRpc<T, R>(machineId, method, request);
    } catch (error) {
        return scmFallbackError<T>(error);
    }
}

export async function machineScmStatusSnapshot(
    machineId: string,
    request: ScmStatusSnapshotRequest,
): Promise<ScmStatusSnapshotResponse> {
    return await callMachineScm<ScmStatusSnapshotResponse, ScmStatusSnapshotRequest>(machineId, RPC_METHODS.SCM_STATUS_SNAPSHOT, request);
}

export async function machineScmWorktreesEnrichment(
    machineId: string,
    request: ScmWorktreesEnrichmentRequest,
): Promise<ScmWorktreesEnrichmentResponse> {
    return await callMachineScm<ScmWorktreesEnrichmentResponse, ScmWorktreesEnrichmentRequest>(
        machineId,
        RPC_METHODS.SCM_WORKTREES_ENRICHMENT,
        request,
    );
}

export async function machineScmBranchList(
    machineId: string,
    request: ScmBranchListRequest,
): Promise<ScmBranchListResponse> {
    return await callMachineScm<ScmBranchListResponse, ScmBranchListRequest>(machineId, RPC_METHODS.SCM_BRANCH_LIST, request);
}

export async function machineScmWorktreeCreate(
    machineId: string,
    request: ScmWorktreeCreateRequest,
): Promise<ScmWorktreeCreateResponse> {
    return await callMachineScm<ScmWorktreeCreateResponse, ScmWorktreeCreateRequest>(machineId, RPC_METHODS.SCM_WORKTREE_CREATE, request);
}

export async function machineScmWorktreeRemove(
    machineId: string,
    request: ScmWorktreeRemoveRequest,
): Promise<ScmWorktreeRemoveResponse> {
    return await callMachineScm<ScmWorktreeRemoveResponse, ScmWorktreeRemoveRequest>(machineId, RPC_METHODS.SCM_WORKTREE_REMOVE, request);
}

export async function machineScmWorktreePrune(
    machineId: string,
    request: ScmWorktreePruneRequest,
): Promise<ScmWorktreePruneResponse> {
    return await callMachineScm<ScmWorktreePruneResponse, ScmWorktreePruneRequest>(machineId, RPC_METHODS.SCM_WORKTREE_PRUNE, request);
}
