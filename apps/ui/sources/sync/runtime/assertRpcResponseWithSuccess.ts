import { RPC_ERROR_CODES } from '@piggercode/protocol/rpc';
import { createRpcCallError } from './rpcErrors';
import { UNSUPPORTED_RPC_RESPONSE_ERROR } from './sessionMachineRpcErrorCodes';

export function assertRpcResponseWithSuccess<T extends { success: boolean }>(value: unknown): T {
    if (!value || typeof value !== 'object' || typeof (value as { success?: unknown }).success !== 'boolean') {
        // Treat as incompatibility with older daemons/CLIs: callers expect a `{ success }` envelope.
        throw createRpcCallError({
            error: UNSUPPORTED_RPC_RESPONSE_ERROR,
            errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });
    }
    return value as T;
}

