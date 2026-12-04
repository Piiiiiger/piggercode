import type {
    ScmBackendDescribeRequest,
    ScmBackendDescribeResponse,
    ScmBranchIntegrationRequest,
    ScmBranchIntegrationResponse,
    ScmBranchOperationControlRequest,
    ScmBranchCheckoutRequest,
    ScmBranchCheckoutResponse,
    ScmBranchCreateRequest,
    ScmBranchCreateResponse,
    ScmBranchListRequest,
    ScmBranchListResponse,
    ScmChangeApplyRequest,
    ScmChangeApplyResponse,
    ScmChangeDiscardRequest,
    ScmChangeDiscardResponse,
    ScmCommitBackoutRequest,
    ScmCommitBackoutResponse,
    ScmCommitCreateRequest,
    ScmCommitCreateResponse,
    ScmDiffCommitRequest,
    ScmDiffCommitResponse,
    ScmDiffFileRequest,
    ScmDiffFileResponse,
    ScmLogListRequest,
    ScmLogListResponse,
    ScmRemoteAddRequest,
    ScmRemoteManagementResponse,
    ScmRemoteRemoveRequest,
    ScmRemotePublishRequest,
    ScmRemotePublishResponse,
    ScmRemoteRequest,
    ScmRemoteResponse,
    ScmRemoteSetUrlRequest,
    ScmStashApplyRequest,
    ScmStashApplyResponse,
    ScmStashDropRequest,
    ScmStashDropResponse,
    ScmStashListRequest,
    ScmStashListResponse,
    ScmStashPopRequest,
    ScmStashPopResponse,
    ScmStashShowRequest,
    ScmStashShowResponse,
    ScmStatusSnapshotRequest,
    ScmStatusSnapshotResponse,
    ScmWorktreeCreateRequest,
    ScmWorktreeCreateResponse,
    ScmWorktreePruneRequest,
    ScmWorktreePruneResponse,
    ScmWorktreeRemoveRequest,
    ScmWorktreeRemoveResponse,
    ScmSharedFolderReadInnerRequest,
    ScmSharedFolderReadMethod,
    ScmSharedFolderReadResponse,
    ScmWorktreesEnrichmentRequest,
    ScmWorktreesEnrichmentResponse,
} from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import {
    createNonRepositoryScmSnapshotResponse,
    notRepositoryResponse,
    runScmRoute,
} from '@/scm/rpc/dispatch';
import type { ScmSharedFolderRouting } from '@/scm/rpc/sharedFolderForward';
import {
    serveScmSharedFolderRead,
    type ScmSharedFolderReadRunner,
    type ScmSharedFolderReadScope,
} from '@/scm/rpc/sharedFolderServe';
import type { ScmFilesystemAccessPolicy } from '@/scm/runtime';
import type { ScmConnectedAccountCredentialResolver } from '@/scm/types';

import { registerScmPullRequestHandlers } from './scm/registerScmPullRequestHandlers';
import { registerScmRepositoryProvisioningHandlers } from './scm/registerScmRepositoryProvisioningHandlers';
import type { ScmHandlerRouteBase } from './scm/scmHandlerRouteBase';

type ScmReadRouteBase = ScmHandlerRouteBase & Partial<ScmSharedFolderReadScope>;

export function registerScmHandlers(
    rpcHandlerManager: RpcHandlerRegistrar,
    workingDirectory: string,
    deps?: Readonly<{
        accessPolicy?: ScmFilesystemAccessPolicy;
        connectedAccounts?: ScmConnectedAccountCredentialResolver;
        sharedFolders?: ScmSharedFolderRouting;
    }>
): void {
    const routeBase: ScmHandlerRouteBase = {
        workingDirectory,
        accessPolicy: deps?.accessPolicy,
        connectedAccounts: deps?.connectedAccounts,
        sharedFolders: deps?.sharedFolders,
    };
    /**
     * The reads, by method. Each read handler below runs its own route; a computer runs the same route, with that
     * place's guard, for a folder it shares with a server (`scm.sharedFolder.read`).
     */
    const readRoutes = {
        [RPC_METHODS.SCM_BACKEND_DESCRIBE]: (request: ScmBackendDescribeRequest, base: ScmReadRouteBase) =>
            runScmRoute<ScmBackendDescribeRequest, ScmBackendDescribeResponse>({
                request,
                method: RPC_METHODS.SCM_BACKEND_DESCRIBE,
                ...base,
                onNonRepository: async () => ({ success: true, isRepo: false }),
                runWithBackend: ({ context, selection }) =>
                    selection.backend.describeBackend({ context, request }),
            }),
        [RPC_METHODS.SCM_STATUS_SNAPSHOT]: (request: ScmStatusSnapshotRequest, base: ScmReadRouteBase) =>
            runScmRoute<ScmStatusSnapshotRequest, ScmStatusSnapshotResponse>({
                request,
                method: RPC_METHODS.SCM_STATUS_SNAPSHOT,
                ...base,
                onNonRepository: async ({ cwd }) =>
                    createNonRepositoryScmSnapshotResponse({
                        workingDirectory: base.workingDirectory,
                        cwd,
                    }),
                runWithBackend: ({ context, selection }) =>
                    selection.backend.statusSnapshot({ context, request }),
            }),
        [RPC_METHODS.SCM_DIFF_FILE]: (request: ScmDiffFileRequest, base: ScmReadRouteBase) =>
            runScmRoute<ScmDiffFileRequest, ScmDiffFileResponse>({
                request,
                method: RPC_METHODS.SCM_DIFF_FILE,
                ...base,
                onNonRepository: async () => notRepositoryResponse<ScmDiffFileResponse>(),
                runWithBackend: ({ context, selection }) =>
                    selection.backend.diffFile({ context, request }),
            }),
        [RPC_METHODS.SCM_DIFF_COMMIT]: (request: ScmDiffCommitRequest, base: ScmReadRouteBase) =>
            runScmRoute<ScmDiffCommitRequest, ScmDiffCommitResponse>({
                request,
                method: RPC_METHODS.SCM_DIFF_COMMIT,
                ...base,
                onNonRepository: async () => notRepositoryResponse<ScmDiffCommitResponse>(),
                runWithBackend: ({ context, selection }) =>
                    selection.backend.diffCommit({ context, request }),
            }),
        [RPC_METHODS.SCM_LOG_LIST]: (request: ScmLogListRequest, base: ScmReadRouteBase) =>
            runScmRoute<ScmLogListRequest, ScmLogListResponse>({
                request,
                method: RPC_METHODS.SCM_LOG_LIST,
                ...base,
                onNonRepository: async () => notRepositoryResponse<ScmLogListResponse>(),
                runWithBackend: ({ context, selection }) =>
                    selection.backend.logList({ context, request }),
            }),
        [RPC_METHODS.SCM_BRANCH_LIST]: (request: ScmBranchListRequest, base: ScmReadRouteBase) =>
            runScmRoute<ScmBranchListRequest, ScmBranchListResponse>({
                request,
                method: RPC_METHODS.SCM_BRANCH_LIST,
                ...base,
                onNonRepository: async () => notRepositoryResponse<ScmBranchListResponse>(),
                runWithBackend: ({ context, selection }) =>
                    selection.backend.branchList({ context, request }),
            }),
        [RPC_METHODS.SCM_STASH_LIST]: (request: ScmStashListRequest, base: ScmReadRouteBase) =>
            runScmRoute<ScmStashListRequest, ScmStashListResponse>({
                request,
                method: RPC_METHODS.SCM_STASH_LIST,
                ...base,
                onNonRepository: async () => notRepositoryResponse<ScmStashListResponse>(),
                runWithBackend: ({ context, selection }) =>
                    selection.backend.stashList({ context, request }),
            }),
        [RPC_METHODS.SCM_STASH_SHOW]: (request: ScmStashShowRequest, base: ScmReadRouteBase) =>
            runScmRoute<ScmStashShowRequest, ScmStashShowResponse>({
                request,
                method: RPC_METHODS.SCM_STASH_SHOW,
                ...base,
                onNonRepository: async () => notRepositoryResponse<ScmStashShowResponse>(),
                runWithBackend: ({ context, selection }) =>
                    selection.backend.stashShow({ context, request }),
            }),
        [RPC_METHODS.SCM_WORKTREES_ENRICHMENT]: (request: ScmWorktreesEnrichmentRequest, base: ScmReadRouteBase) =>
            runScmRoute<ScmWorktreesEnrichmentRequest, ScmWorktreesEnrichmentResponse>({
                request,
                method: RPC_METHODS.SCM_WORKTREES_ENRICHMENT,
                ...base,
                onNonRepository: async () => ({ success: true, worktrees: [] }),
                runWithBackend: ({ context, selection }) =>
                    selection.backend.worktreesEnrichment({ context, request }),
            }),
    } satisfies Record<ScmSharedFolderReadMethod, unknown>;
    const statusSnapshotInFlight = new Map<string, Promise<ScmStatusSnapshotResponse>>();
    const statusSnapshotCache = new Map<string, { value: ScmStatusSnapshotResponse; expiresAtMs: number }>();
    const statusSnapshotCacheTtlMs = (() => {
        const raw = (process.env.PIGGERCODE_SCM_STATUS_SNAPSHOT_CACHE_TTL_MS ?? '').trim();
        if (!raw) return 1_000;
        const parsed = Number.parseInt(raw, 10);
        return Number.isFinite(parsed) && parsed >= 0 ? parsed : 1_000;
    })();
    let statusSnapshotCacheGeneration = 0;
    const invalidateStatusSnapshotCache = (): void => {
        statusSnapshotCacheGeneration += 1;
        statusSnapshotCache.clear();
        statusSnapshotInFlight.clear();
    };
    const runWithStatusSnapshotCacheInvalidation = async <TResponse,>(
        run: () => Promise<TResponse>,
    ): Promise<TResponse> => {
        invalidateStatusSnapshotCache();
        try {
            return await run();
        } finally {
            invalidateStatusSnapshotCache();
        }
    };
    const statusSnapshotKey = (request: ScmStatusSnapshotRequest): string => JSON.stringify({
        cwd: request.cwd ?? null,
        backendPreference: request.backendPreference ?? null,
        includeWorktreeStatus: request.includeWorktreeStatus === true,
    });
    const runStatusSnapshot = (request: ScmStatusSnapshotRequest): Promise<ScmStatusSnapshotResponse> => {
        const key = statusSnapshotKey(request);
        const cached = statusSnapshotCache.get(key);
        if (cached && cached.expiresAtMs > Date.now()) {
            return Promise.resolve(cached.value);
        }
        const existing = statusSnapshotInFlight.get(key);
        if (existing) return existing;
        const cacheGeneration = statusSnapshotCacheGeneration;
        const promise = readRoutes[RPC_METHODS.SCM_STATUS_SNAPSHOT](request, routeBase).then((value) => {
            if (statusSnapshotCacheTtlMs > 0 && cacheGeneration === statusSnapshotCacheGeneration) {
                statusSnapshotCache.set(key, { value, expiresAtMs: Date.now() + statusSnapshotCacheTtlMs });
            }
            return value;
        });
        statusSnapshotInFlight.set(key, promise);
        void promise.finally(() => {
            if (statusSnapshotInFlight.get(key) === promise) {
                statusSnapshotInFlight.delete(key);
            }
        });
        return promise;
    };

    rpcHandlerManager.registerHandler<ScmBackendDescribeRequest, ScmBackendDescribeResponse>(
        RPC_METHODS.SCM_BACKEND_DESCRIBE,
        async (request) => readRoutes[RPC_METHODS.SCM_BACKEND_DESCRIBE](request, routeBase),
    );

    rpcHandlerManager.registerHandler<ScmStatusSnapshotRequest, ScmStatusSnapshotResponse>(
        RPC_METHODS.SCM_STATUS_SNAPSHOT,
        async (request) => runStatusSnapshot(request)
    );

    rpcHandlerManager.registerHandler<ScmDiffFileRequest, ScmDiffFileResponse>(
        RPC_METHODS.SCM_DIFF_FILE,
        async (request) => readRoutes[RPC_METHODS.SCM_DIFF_FILE](request, routeBase),
    );

    rpcHandlerManager.registerHandler<ScmDiffCommitRequest, ScmDiffCommitResponse>(
        RPC_METHODS.SCM_DIFF_COMMIT,
        async (request) => readRoutes[RPC_METHODS.SCM_DIFF_COMMIT](request, routeBase),
    );

    rpcHandlerManager.registerHandler<ScmChangeApplyRequest, ScmChangeApplyResponse>(
        RPC_METHODS.SCM_CHANGE_INCLUDE,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmChangeApplyRequest, ScmChangeApplyResponse>({
                    request,
                    method: RPC_METHODS.SCM_CHANGE_INCLUDE,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmChangeApplyResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.changeInclude({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmChangeApplyRequest, ScmChangeApplyResponse>(
        RPC_METHODS.SCM_CHANGE_EXCLUDE,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmChangeApplyRequest, ScmChangeApplyResponse>({
                    request,
                    method: RPC_METHODS.SCM_CHANGE_EXCLUDE,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmChangeApplyResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.changeExclude({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmChangeDiscardRequest, ScmChangeDiscardResponse>(
        RPC_METHODS.SCM_CHANGE_DISCARD,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmChangeDiscardRequest, ScmChangeDiscardResponse>({
                    request,
                    method: RPC_METHODS.SCM_CHANGE_DISCARD,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmChangeDiscardResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.changeDiscard({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmCommitCreateRequest, ScmCommitCreateResponse>(
        RPC_METHODS.SCM_COMMIT_CREATE,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmCommitCreateRequest, ScmCommitCreateResponse>({
                    request,
                    method: RPC_METHODS.SCM_COMMIT_CREATE,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmCommitCreateResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.commitCreate({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmLogListRequest, ScmLogListResponse>(
        RPC_METHODS.SCM_LOG_LIST,
        async (request) => readRoutes[RPC_METHODS.SCM_LOG_LIST](request, routeBase),
    );

    rpcHandlerManager.registerHandler<ScmBranchListRequest, ScmBranchListResponse>(
        RPC_METHODS.SCM_BRANCH_LIST,
        async (request) => readRoutes[RPC_METHODS.SCM_BRANCH_LIST](request, routeBase),
    );

    rpcHandlerManager.registerHandler<ScmBranchCreateRequest, ScmBranchCreateResponse>(
        RPC_METHODS.SCM_BRANCH_CREATE,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmBranchCreateRequest, ScmBranchCreateResponse>({
                    request,
                    method: RPC_METHODS.SCM_BRANCH_CREATE,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmBranchCreateResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.branchCreate({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmBranchCheckoutRequest, ScmBranchCheckoutResponse>(
        RPC_METHODS.SCM_BRANCH_CHECKOUT,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmBranchCheckoutRequest, ScmBranchCheckoutResponse>({
                    request,
                    method: RPC_METHODS.SCM_BRANCH_CHECKOUT,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmBranchCheckoutResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.branchCheckout({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmBranchIntegrationRequest, ScmBranchIntegrationResponse>(
        RPC_METHODS.SCM_BRANCH_MERGE,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmBranchIntegrationRequest, ScmBranchIntegrationResponse>({
                    request,
                    method: RPC_METHODS.SCM_BRANCH_MERGE,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmBranchIntegrationResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.branchMerge({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmBranchIntegrationRequest, ScmBranchIntegrationResponse>(
        RPC_METHODS.SCM_BRANCH_REBASE,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmBranchIntegrationRequest, ScmBranchIntegrationResponse>({
                    request,
                    method: RPC_METHODS.SCM_BRANCH_REBASE,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmBranchIntegrationResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.branchRebase({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmBranchOperationControlRequest, ScmBranchIntegrationResponse>(
        RPC_METHODS.SCM_BRANCH_OPERATION_CONTINUE,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmBranchOperationControlRequest, ScmBranchIntegrationResponse>({
                    request,
                    method: RPC_METHODS.SCM_BRANCH_OPERATION_CONTINUE,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmBranchIntegrationResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.branchOperationContinue({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmBranchOperationControlRequest, ScmBranchIntegrationResponse>(
        RPC_METHODS.SCM_BRANCH_OPERATION_ABORT,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmBranchOperationControlRequest, ScmBranchIntegrationResponse>({
                    request,
                    method: RPC_METHODS.SCM_BRANCH_OPERATION_ABORT,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmBranchIntegrationResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.branchOperationAbort({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmWorktreeCreateRequest, ScmWorktreeCreateResponse>(
        RPC_METHODS.SCM_WORKTREE_CREATE,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmWorktreeCreateRequest, ScmWorktreeCreateResponse>({
                    request,
                    method: RPC_METHODS.SCM_WORKTREE_CREATE,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmWorktreeCreateResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.worktreeCreate({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmWorktreeRemoveRequest, ScmWorktreeRemoveResponse>(
        RPC_METHODS.SCM_WORKTREE_REMOVE,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmWorktreeRemoveRequest, ScmWorktreeRemoveResponse>({
                    request,
                    method: RPC_METHODS.SCM_WORKTREE_REMOVE,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmWorktreeRemoveResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.worktreeRemove({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmWorktreePruneRequest, ScmWorktreePruneResponse>(
        RPC_METHODS.SCM_WORKTREE_PRUNE,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmWorktreePruneRequest, ScmWorktreePruneResponse>({
                    request,
                    method: RPC_METHODS.SCM_WORKTREE_PRUNE,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmWorktreePruneResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.worktreePrune({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmWorktreesEnrichmentRequest, ScmWorktreesEnrichmentResponse>(
        RPC_METHODS.SCM_WORKTREES_ENRICHMENT,
        async (request) => readRoutes[RPC_METHODS.SCM_WORKTREES_ENRICHMENT](request, routeBase),
    );

    rpcHandlerManager.registerHandler<ScmCommitBackoutRequest, ScmCommitBackoutResponse>(
        RPC_METHODS.SCM_COMMIT_BACKOUT,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmCommitBackoutRequest, ScmCommitBackoutResponse>({
                    request,
                    method: RPC_METHODS.SCM_COMMIT_BACKOUT,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmCommitBackoutResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.commitBackout({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmRemoteAddRequest, ScmRemoteManagementResponse>(
        RPC_METHODS.SCM_REMOTE_ADD,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmRemoteAddRequest, ScmRemoteManagementResponse>({
                    request,
                    method: RPC_METHODS.SCM_REMOTE_ADD,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmRemoteManagementResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.remoteAdd({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmRemoteSetUrlRequest, ScmRemoteManagementResponse>(
        RPC_METHODS.SCM_REMOTE_SET_URL,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmRemoteSetUrlRequest, ScmRemoteManagementResponse>({
                    request,
                    method: RPC_METHODS.SCM_REMOTE_SET_URL,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmRemoteManagementResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.remoteSetUrl({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmRemoteRemoveRequest, ScmRemoteManagementResponse>(
        RPC_METHODS.SCM_REMOTE_REMOVE,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmRemoteRemoveRequest, ScmRemoteManagementResponse>({
                    request,
                    method: RPC_METHODS.SCM_REMOTE_REMOVE,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmRemoteManagementResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.remoteRemove({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmRemoteRequest, ScmRemoteResponse>(
        RPC_METHODS.SCM_REMOTE_FETCH,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmRemoteRequest, ScmRemoteResponse>({
                    request,
                    method: RPC_METHODS.SCM_REMOTE_FETCH,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmRemoteResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.remoteFetch({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmRemoteRequest, ScmRemoteResponse>(
        RPC_METHODS.SCM_REMOTE_PUSH,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmRemoteRequest, ScmRemoteResponse>({
                    request,
                    method: RPC_METHODS.SCM_REMOTE_PUSH,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmRemoteResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.remotePush({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmRemoteRequest, ScmRemoteResponse>(
        RPC_METHODS.SCM_REMOTE_PULL,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmRemoteRequest, ScmRemoteResponse>({
                    request,
                    method: RPC_METHODS.SCM_REMOTE_PULL,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmRemoteResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.remotePull({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmRemotePublishRequest, ScmRemotePublishResponse>(
        RPC_METHODS.SCM_REMOTE_PUBLISH,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmRemotePublishRequest, ScmRemotePublishResponse>({
                    request,
                    method: RPC_METHODS.SCM_REMOTE_PUBLISH,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmRemotePublishResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.remotePublish({ context, request }),
                })
            )
    );

    registerScmRepositoryProvisioningHandlers(
        rpcHandlerManager,
        routeBase,
        runWithStatusSnapshotCacheInvalidation
    );
    registerScmPullRequestHandlers(
        rpcHandlerManager,
        routeBase,
        runWithStatusSnapshotCacheInvalidation
    );

    rpcHandlerManager.registerHandler<ScmStashListRequest, ScmStashListResponse>(
        RPC_METHODS.SCM_STASH_LIST,
        async (request) => readRoutes[RPC_METHODS.SCM_STASH_LIST](request, routeBase),
    );

    rpcHandlerManager.registerHandler<ScmStashDropRequest, ScmStashDropResponse>(
        RPC_METHODS.SCM_STASH_DROP,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmStashDropRequest, ScmStashDropResponse>({
                    request,
                    method: RPC_METHODS.SCM_STASH_DROP,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmStashDropResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.stashDrop({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmStashPopRequest, ScmStashPopResponse>(
        RPC_METHODS.SCM_STASH_POP,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmStashPopRequest, ScmStashPopResponse>({
                    request,
                    method: RPC_METHODS.SCM_STASH_POP,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmStashPopResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.stashPop({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmStashApplyRequest, ScmStashApplyResponse>(
        RPC_METHODS.SCM_STASH_APPLY,
        async (request) =>
            runWithStatusSnapshotCacheInvalidation(() =>
                runScmRoute<ScmStashApplyRequest, ScmStashApplyResponse>({
                    request,
                    method: RPC_METHODS.SCM_STASH_APPLY,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmStashApplyResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.stashApply({ context, request }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmStashShowRequest, ScmStashShowResponse>(
        RPC_METHODS.SCM_STASH_SHOW,
        async (request) => readRoutes[RPC_METHODS.SCM_STASH_SHOW](request, routeBase),
    );

    // A computer's answer for a folder it shares with a server: the reads above, run here with the folder's guard and
    // never passed on again.
    const { sharedFolders: _passedOn, ...localRouteBase } = routeBase;
    const runSharedFolderRead: ScmSharedFolderReadRunner = (method, request, scope) => {
        // `readRoutes` pairs each method with the route that answers its request; the compiler sees a union of them.
        const run = readRoutes[method] as unknown as (
            request: ScmSharedFolderReadInnerRequest<typeof method>,
            base: ScmReadRouteBase,
        ) => Promise<ScmSharedFolderReadResponse<typeof method>>;
        return run(request, { ...localRouteBase, ...scope });
    };
    // The server stops waiting (CANCEL) when its own deadline passes: the read then ends its commands here too.
    rpcHandlerManager.registerHandler<unknown, unknown>(
        RPC_METHODS.SCM_SHARED_FOLDER_READ,
        async (request: unknown, _legacyLocalOptions?: undefined, context?: RpcHandlerContext) =>
            serveScmSharedFolderRead(request, runSharedFolderRead, context?.signal),
    );
}
