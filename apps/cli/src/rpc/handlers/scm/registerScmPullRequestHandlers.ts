import type {
    ScmPullRequestCheckoutRequest,
    ScmPullRequestCheckoutResponse,
    ScmPullRequestGetRequest,
    ScmPullRequestGetResponse,
    ScmPullRequestListRequest,
    ScmPullRequestListResponse,
    ScmPullRequestOpenComposeRequest,
    ScmPullRequestOpenComposeResponse,
    ScmPullRequestOpenOrReuseRequest,
    ScmPullRequestOpenOrReuseResponse,
    ScmPullRequestPrepareWorktreeRequest,
    ScmPullRequestPrepareWorktreeResponse,
    ScmPullRequestRunStackedRequest,
    ScmPullRequestRunStackedResponse,
} from '@piggercode/protocol';
import { SCM_OPERATION_ERROR_CODES } from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { notRepositoryResponse, runScmRoute } from '@/scm/rpc/dispatch';

import type { ScmHandlerRouteBase, ScmMutatingRouteRunner } from './scmHandlerRouteBase';

export function registerScmPullRequestHandlers(
    rpcHandlerManager: RpcHandlerRegistrar,
    routeBase: ScmHandlerRouteBase,
    runMutatingRoute: ScmMutatingRouteRunner
): void {
    rpcHandlerManager.registerHandler<ScmPullRequestListRequest, ScmPullRequestListResponse>(
        RPC_METHODS.SCM_PULL_REQUEST_LIST,
        async (request) =>
            runScmRoute<ScmPullRequestListRequest, ScmPullRequestListResponse>({
                request,
                method: RPC_METHODS.SCM_PULL_REQUEST_LIST,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<ScmPullRequestListResponse>(),
                runWithBackend: ({ context, selection }) =>
                    selection.backend.pullRequests?.list({ context, request }) ?? Promise.resolve({
                        success: false,
                        errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
                        error: 'Pull request operations are not supported by the selected source-control backend.',
                    }),
            })
    );

    rpcHandlerManager.registerHandler<ScmPullRequestGetRequest, ScmPullRequestGetResponse>(
        RPC_METHODS.SCM_PULL_REQUEST_GET,
        async (request) =>
            runScmRoute<ScmPullRequestGetRequest, ScmPullRequestGetResponse>({
                request,
                method: RPC_METHODS.SCM_PULL_REQUEST_GET,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<ScmPullRequestGetResponse>(),
                runWithBackend: ({ context, selection }) =>
                    selection.backend.pullRequests?.get({ context, request }) ?? Promise.resolve({
                        success: false,
                        errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
                        error: 'Pull request operations are not supported by the selected source-control backend.',
                    }),
            })
    );

    rpcHandlerManager.registerHandler<ScmPullRequestOpenComposeRequest, ScmPullRequestOpenComposeResponse>(
        RPC_METHODS.SCM_PULL_REQUEST_OPEN_COMPOSE,
        // Compose only describes the draft PR payload; opening/reusing the PR is the mutating route below.
        async (request) =>
            runScmRoute<ScmPullRequestOpenComposeRequest, ScmPullRequestOpenComposeResponse>({
                request,
                method: RPC_METHODS.SCM_PULL_REQUEST_OPEN_COMPOSE,
                ...routeBase,
                onNonRepository: async () => notRepositoryResponse<ScmPullRequestOpenComposeResponse>(),
                runWithBackend: ({ context, selection }) =>
                    selection.backend.pullRequests?.openCompose({ context, request }) ?? Promise.resolve({
                        success: false,
                        errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
                        error: 'Pull request operations are not supported by the selected source-control backend.',
                    }),
            })
    );

    rpcHandlerManager.registerHandler<ScmPullRequestOpenOrReuseRequest, ScmPullRequestOpenOrReuseResponse>(
        RPC_METHODS.SCM_PULL_REQUEST_OPEN_OR_REUSE,
        async (request) =>
            runMutatingRoute(() =>
                runScmRoute<ScmPullRequestOpenOrReuseRequest, ScmPullRequestOpenOrReuseResponse>({
                    request,
                    method: RPC_METHODS.SCM_PULL_REQUEST_OPEN_OR_REUSE,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmPullRequestOpenOrReuseResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.pullRequests?.openOrReuse({ context, request }) ?? Promise.resolve({
                            success: false,
                            errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
                            error: 'Pull request operations are not supported by the selected source-control backend.',
                        }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmPullRequestCheckoutRequest, ScmPullRequestCheckoutResponse>(
        RPC_METHODS.SCM_PULL_REQUEST_CHECKOUT,
        async (request) =>
            runMutatingRoute(() =>
                runScmRoute<ScmPullRequestCheckoutRequest, ScmPullRequestCheckoutResponse>({
                    request,
                    method: RPC_METHODS.SCM_PULL_REQUEST_CHECKOUT,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmPullRequestCheckoutResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.pullRequests?.checkout({ context, request }) ?? Promise.resolve({
                            success: false,
                            errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
                            error: 'Pull request operations are not supported by the selected source-control backend.',
                        }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmPullRequestPrepareWorktreeRequest, ScmPullRequestPrepareWorktreeResponse>(
        RPC_METHODS.SCM_PULL_REQUEST_PREPARE_WORKTREE,
        async (request) =>
            runMutatingRoute(() =>
                runScmRoute<ScmPullRequestPrepareWorktreeRequest, ScmPullRequestPrepareWorktreeResponse>({
                    request,
                    method: RPC_METHODS.SCM_PULL_REQUEST_PREPARE_WORKTREE,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmPullRequestPrepareWorktreeResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.pullRequests?.prepareWorktree({ context, request }) ?? Promise.resolve({
                            success: false,
                            errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
                            error: 'Pull request operations are not supported by the selected source-control backend.',
                        }),
                })
            )
    );

    rpcHandlerManager.registerHandler<ScmPullRequestRunStackedRequest, ScmPullRequestRunStackedResponse>(
        RPC_METHODS.SCM_PULL_REQUEST_RUN_STACKED,
        async (request) =>
            runMutatingRoute(() =>
                runScmRoute<ScmPullRequestRunStackedRequest, ScmPullRequestRunStackedResponse>({
                    request,
                    method: RPC_METHODS.SCM_PULL_REQUEST_RUN_STACKED,
                    ...routeBase,
                    onNonRepository: async () => notRepositoryResponse<ScmPullRequestRunStackedResponse>(),
                    runWithBackend: ({ context, selection }) =>
                        selection.backend.pullRequests?.runStacked?.({ context, request }) ?? Promise.resolve({
                            success: false,
                            errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
                            error: 'Pull request stacked operations are not supported by the selected source-control backend.',
                            events: [],
                        }),
                })
            )
    );
}
