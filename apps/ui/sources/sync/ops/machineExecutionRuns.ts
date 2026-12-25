import type { DaemonExecutionRunEntry } from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';
import { readRpcErrorCode } from '@piggercode/protocol/rpcErrors';

import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { UNSUPPORTED_MACHINE_RPC_RESPONSE_ERROR } from '@/sync/runtime/sessionMachineRpcErrorCodes';

export type MachineExecutionRunsListResult =
    | { ok: true; runs: readonly DaemonExecutionRunEntry[] }
    | { ok: false; error: string; errorCode?: string };

export async function machineExecutionRunsList(
    machineId: string,
    opts?: Readonly<{ serverId?: string | null }>,
): Promise<MachineExecutionRunsListResult> {
    try {
        const response = await machineRpcWithServerScope<unknown, {}>({
            machineId,
            serverId: opts?.serverId,
            method: RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST,
            payload: {},
        });
        if (!response || typeof response !== 'object' || !Array.isArray((response as any).runs)) {
            return { ok: false, error: UNSUPPORTED_MACHINE_RPC_RESPONSE_ERROR };
        }
        return { ok: true, runs: (response as any).runs ?? [] };
    } catch (error) {
        return {
            ok: false,
            error: error instanceof Error ? error.message : 'Unknown error',
            errorCode: readRpcErrorCode(error),
        };
    }
}

