import {
    DaemonTerminalCloseRequestSchema,
    DaemonTerminalCloseResponseSchema,
    DaemonTerminalEnsureRequestSchema,
    DaemonTerminalEnsureResponseSchema,
    DaemonTerminalInputRequestSchema,
    DaemonTerminalInputResponseSchema,
    DaemonTerminalRepaintRequestSchema,
    DaemonTerminalRepaintResponseSchema,
    DaemonTerminalResizeRequestSchema,
    DaemonTerminalResizeResponseSchema,
    DaemonTerminalRestartRequestSchema,
    DaemonTerminalRestartResponseSchema,
    DaemonTerminalStreamReadRequestSchema,
    DaemonTerminalStreamReadResponseSchema,
    type DaemonTerminalCloseRequest,
    type DaemonTerminalCloseResponse,
    type DaemonTerminalEnsureRequest,
    type DaemonTerminalEnsureResponse,
    type DaemonTerminalInputRequest,
    type DaemonTerminalInputResponse,
    type DaemonTerminalRepaintRequest,
    type DaemonTerminalRepaintResponse,
    type DaemonTerminalResizeRequest,
    type DaemonTerminalResizeResponse,
    type DaemonTerminalRestartRequest,
    type DaemonTerminalRestartResponse,
    type DaemonTerminalStreamReadRequest,
    type DaemonTerminalStreamReadResponse,
} from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { UNSUPPORTED_MACHINE_RPC_RESPONSE_ERROR } from '@/sync/runtime/sessionMachineRpcErrorCodes';

export const DEFAULT_MACHINE_TERMINAL_CONTROL_TIMEOUT_MS = 12_000;
export const DEFAULT_MACHINE_TERMINAL_REPAINT_TIMEOUT_MS = 8_000;

type MachineTerminalOpts = Readonly<{
    serverId?: string | null;
    timeoutMs?: number | null;
    onIssued?: () => void;
}>;

function resolveTimeoutMs(explicit: number | null | undefined, fallbackMs: number): number | undefined {
    if (explicit === null) return undefined;
    return typeof explicit === 'number' ? explicit : fallbackMs;
}

function throwUnsupportedResponse(method: string): never {
    throw new Error(`${UNSUPPORTED_MACHINE_RPC_RESPONSE_ERROR} (${method})`);
}

export async function machineTerminalEnsure(
    machineId: string,
    input: DaemonTerminalEnsureRequest,
    opts?: MachineTerminalOpts,
): Promise<DaemonTerminalEnsureResponse> {
    const payload = DaemonTerminalEnsureRequestSchema.parse(input);
    const response = await machineRpcWithServerScope<unknown, DaemonTerminalEnsureRequest>({
        machineId,
        serverId: opts?.serverId,
        timeoutMs: resolveTimeoutMs(opts?.timeoutMs, DEFAULT_MACHINE_TERMINAL_CONTROL_TIMEOUT_MS),
        method: RPC_METHODS.DAEMON_TERMINAL_ENSURE,
        payload,
    });
    const parsed = DaemonTerminalEnsureResponseSchema.safeParse(response);
    if (!parsed.success) {
        throwUnsupportedResponse(RPC_METHODS.DAEMON_TERMINAL_ENSURE);
    }
    return parsed.data;
}

export async function machineTerminalStreamRead(
    machineId: string,
    input: DaemonTerminalStreamReadRequest,
    opts?: MachineTerminalOpts,
): Promise<DaemonTerminalStreamReadResponse> {
    const payload = DaemonTerminalStreamReadRequestSchema.parse(input);
    const response = await machineRpcWithServerScope<unknown, DaemonTerminalStreamReadRequest>({
        machineId,
        serverId: opts?.serverId,
        timeoutMs: opts?.timeoutMs ?? undefined,
        method: RPC_METHODS.DAEMON_TERMINAL_STREAM_READ,
        payload,
    });
    const parsed = DaemonTerminalStreamReadResponseSchema.safeParse(response);
    if (!parsed.success) {
        throwUnsupportedResponse(RPC_METHODS.DAEMON_TERMINAL_STREAM_READ);
    }
    return parsed.data;
}

export async function machineTerminalInput(
    machineId: string,
    input: DaemonTerminalInputRequest,
    opts?: MachineTerminalOpts,
): Promise<DaemonTerminalInputResponse> {
    const payload = DaemonTerminalInputRequestSchema.parse(input);
    const response = await machineRpcWithServerScope<unknown, DaemonTerminalInputRequest>({
        machineId,
        serverId: opts?.serverId,
        timeoutMs: opts?.timeoutMs ?? undefined,
        method: RPC_METHODS.DAEMON_TERMINAL_INPUT,
        payload,
        ...(opts?.onIssued
            ? {
                onIssued: () => {
                    opts.onIssued?.();
                },
            }
            : {}),
    });
    const parsed = DaemonTerminalInputResponseSchema.safeParse(response);
    if (!parsed.success) {
        throwUnsupportedResponse(RPC_METHODS.DAEMON_TERMINAL_INPUT);
    }
    return parsed.data;
}

export async function machineTerminalResize(
    machineId: string,
    input: DaemonTerminalResizeRequest,
    opts?: MachineTerminalOpts,
): Promise<DaemonTerminalResizeResponse> {
    const payload = DaemonTerminalResizeRequestSchema.parse(input);
    const response = await machineRpcWithServerScope<unknown, DaemonTerminalResizeRequest>({
        machineId,
        serverId: opts?.serverId,
        timeoutMs: opts?.timeoutMs ?? undefined,
        method: RPC_METHODS.DAEMON_TERMINAL_RESIZE,
        payload,
    });
    const parsed = DaemonTerminalResizeResponseSchema.safeParse(response);
    if (!parsed.success) {
        throwUnsupportedResponse(RPC_METHODS.DAEMON_TERMINAL_RESIZE);
    }
    return parsed.data;
}

export async function machineTerminalClose(
    machineId: string,
    input: DaemonTerminalCloseRequest,
    opts?: MachineTerminalOpts,
): Promise<DaemonTerminalCloseResponse> {
    const payload = DaemonTerminalCloseRequestSchema.parse(input);
    const response = await machineRpcWithServerScope<unknown, DaemonTerminalCloseRequest>({
        machineId,
        serverId: opts?.serverId,
        timeoutMs: resolveTimeoutMs(opts?.timeoutMs, DEFAULT_MACHINE_TERMINAL_REPAINT_TIMEOUT_MS),
        method: RPC_METHODS.DAEMON_TERMINAL_CLOSE,
        payload,
    });
    const parsed = DaemonTerminalCloseResponseSchema.safeParse(response);
    if (!parsed.success) {
        throwUnsupportedResponse(RPC_METHODS.DAEMON_TERMINAL_CLOSE);
    }
    return parsed.data;
}

/**
 * Has a full-screen program's view drawn whole again in place (CLI 0.3.35+). A machine that cannot answers with an
 * error code, and one too old to know the call fails it: either way the caller attaches afresh instead.
 */
export async function machineTerminalRepaint(
    machineId: string,
    input: DaemonTerminalRepaintRequest,
    opts?: MachineTerminalOpts,
): Promise<DaemonTerminalRepaintResponse> {
    const payload = DaemonTerminalRepaintRequestSchema.parse(input);
    const response = await machineRpcWithServerScope<unknown, DaemonTerminalRepaintRequest>({
        machineId,
        serverId: opts?.serverId,
        timeoutMs: resolveTimeoutMs(opts?.timeoutMs, DEFAULT_MACHINE_TERMINAL_REPAINT_TIMEOUT_MS),
        method: RPC_METHODS.DAEMON_TERMINAL_REPAINT,
        payload,
    });
    const parsed = DaemonTerminalRepaintResponseSchema.safeParse(response);
    if (!parsed.success) {
        throwUnsupportedResponse(RPC_METHODS.DAEMON_TERMINAL_REPAINT);
    }
    return parsed.data;
}

export async function machineTerminalRestart(
    machineId: string,
    input: DaemonTerminalRestartRequest,
    opts?: MachineTerminalOpts,
): Promise<DaemonTerminalRestartResponse> {
    const payload = DaemonTerminalRestartRequestSchema.parse(input);
    const response = await machineRpcWithServerScope<unknown, DaemonTerminalRestartRequest>({
        machineId,
        serverId: opts?.serverId,
        timeoutMs: resolveTimeoutMs(opts?.timeoutMs, DEFAULT_MACHINE_TERMINAL_CONTROL_TIMEOUT_MS),
        method: RPC_METHODS.DAEMON_TERMINAL_RESTART,
        payload,
        onIssued: () => {
            opts?.onIssued?.();
        },
    });
    const parsed = DaemonTerminalRestartResponseSchema.safeParse(response);
    if (!parsed.success) {
        throwUnsupportedResponse(RPC_METHODS.DAEMON_TERMINAL_RESTART);
    }
    return parsed.data;
}

