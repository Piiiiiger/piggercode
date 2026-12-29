import type { FeaturesResponse as ServerFeatures } from '@piggercode/protocol';
import { RPC_ERROR_CODES } from '@piggercode/protocol/rpc';
import { INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR } from '@/sync/runtime/sessionMachineRpcFallback';
import {
    resolveAppSessionTransferAvailability,
    SERVER_ROUTED_TRANSFER_DISABLED_ERROR,
    SERVER_TRANSFER_POLICY_UNAVAILABLE_ERROR as TRANSFERS_SERVER_TRANSFER_POLICY_UNAVAILABLE_ERROR,
} from '@piggercode/transfers';
export { INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR } from '@/sync/runtime/sessionMachineRpcFallback';

export { SERVER_ROUTED_TRANSFER_DISABLED_ERROR };
export const SERVER_TRANSFER_POLICY_UNAVAILABLE_ERROR = TRANSFERS_SERVER_TRANSFER_POLICY_UNAVAILABLE_ERROR;

type TransferRpcFailure = Readonly<{ success: false; error: string; errorCode?: string }>;

type SessionFileTransferRouteSelection =
    | Readonly<{
        kind: 'machine_rpc_direct';
    }>
    | Readonly<{
        kind: 'server_routed_stream';
        serverId: string | undefined;
    }>;

type SessionFileTransferRouteAvailability =
    | Readonly<{
        kind: 'selected';
        route: SessionFileTransferRouteSelection;
    }>
    | Readonly<{
        kind: 'unavailable';
        response: TransferRpcFailure;
    }>;

type SessionRelayTransferAvailability =
    | Readonly<{
        kind: 'selected';
        route: Readonly<{
            kind: 'server_routed_stream';
            serverId: string | undefined;
        }>;
    }>
    | Readonly<{
        kind: 'unavailable';
        response: TransferRpcFailure;
    }>;

function mapUnavailableSessionTransferAvailabilityToFailure(
    route: Readonly<{
        kind: 'unavailable';
        reasonCode: 'inactive_session_rpc_unavailable' | 'transfer_disabled' | 'transfer_policy_unavailable' | 'transfer_too_large';
        errorMessage: string;
    }>,
): TransferRpcFailure {
    if (route.reasonCode === 'inactive_session_rpc_unavailable' || route.reasonCode === 'transfer_too_large') {
        return {
            success: false,
            error: route.errorMessage,
            errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        };
    }

    if (route.reasonCode === 'transfer_policy_unavailable') {
        return {
            success: false,
            error: SERVER_TRANSFER_POLICY_UNAVAILABLE_ERROR,
            errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        };
    }

    return {
        success: false,
        error: SERVER_ROUTED_TRANSFER_DISABLED_ERROR,
        errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
    };
}

export function resolveSessionFileTransferRouteAvailability(input: Readonly<{
    serverId?: string | null;
    machineTargetAvailable: boolean;
    sessionRpcAvailable: boolean;
    sessionRpcTransferSizeBytes?: number | null;
    serverFeatures?: ServerFeatures | null;
}>): SessionFileTransferRouteAvailability {
    if (!input.machineTargetAvailable && !input.sessionRpcAvailable) {
        return {
            kind: 'unavailable',
            response: {
                success: false,
                error: INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR,
                errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
            },
        };
    }

    const route = resolveAppSessionTransferAvailability({
        machineTargetAvailable: input.machineTargetAvailable,
        sessionRpcAvailable: input.sessionRpcAvailable,
        serverFeatures: input.serverFeatures,
        sessionRpcTransferSizeBytes: input.sessionRpcTransferSizeBytes,
    });
    if (route.kind === 'unavailable') {
        return {
            kind: 'unavailable',
            response: mapUnavailableSessionTransferAvailabilityToFailure(route),
        };
    }

    if (route.route === 'machine_rpc_direct') {
        return {
            kind: 'selected',
            route: {
                kind: 'machine_rpc_direct',
            },
        };
    }

    return {
        kind: 'selected',
        route: {
            kind: 'server_routed_stream',
            serverId: typeof input.serverId === 'string' ? input.serverId : undefined,
        },
    };
}

export function resolveSessionRelayTransferAvailability(input: Readonly<{
    serverId?: string | null;
    sessionRpcAvailable: boolean;
    sessionRpcTransferSizeBytes?: number | null;
    serverFeatures?: ServerFeatures | null;
}>): SessionRelayTransferAvailability {
    const route = resolveSessionFileTransferRouteAvailability({
        ...input,
        machineTargetAvailable: false,
    });
    if (route.kind === 'unavailable') {
        return route;
    }
    if (route.route.kind !== 'server_routed_stream') {
        return {
            kind: 'unavailable',
            response: {
                success: false,
                error: SERVER_ROUTED_TRANSFER_DISABLED_ERROR,
                errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
            },
        };
    }

    const serverRoute = route.route;

    return {
        kind: 'selected',
        route: {
            kind: 'server_routed_stream',
            serverId: serverRoute.serverId,
        },
    };
}
