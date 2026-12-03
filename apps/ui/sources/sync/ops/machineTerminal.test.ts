import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@piggercode/protocol/rpc';

const machineRpcWithServerScopeMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpcWithServerScopeMock,
}));

describe('machine terminal ops (server-scoped routing)', () => {
    beforeEach(() => {
        machineRpcWithServerScopeMock.mockReset();
    });

    it('routes daemon terminal ensure through server-scoped machine rpc', async () => {
        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: true, terminalId: 't1', reused: false });
        const { machineTerminalEnsure } = await import('./machineTerminal');

        const res = await machineTerminalEnsure(
            'machine-1',
            { terminalKey: 'k', cwd: '/tmp', cols: 80, rows: 24 },
            { serverId: 'server-a' },
        );

        expect(res).toEqual({ ok: true, terminalId: 't1', reused: false });
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-a',
            method: RPC_METHODS.DAEMON_TERMINAL_ENSURE,
            payload: expect.objectContaining({ terminalKey: 'k', cwd: '/tmp', cols: 80, rows: 24 }),
        }));
    });

    it('routes daemon terminal stream reads through server-scoped machine rpc', async () => {
        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: true, terminalId: 't1', events: [], nextCursor: 1, done: false });
        const { machineTerminalStreamRead } = await import('./machineTerminal');

        const res = await machineTerminalStreamRead(
            'machine-1',
            { terminalId: 't1', cursor: 0, maxBytes: 123, maxEvents: 10 },
            { serverId: 'server-a' },
        );

        expect(res).toEqual({ ok: true, terminalId: 't1', events: [], nextCursor: 1, done: false });
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-a',
            method: RPC_METHODS.DAEMON_TERMINAL_STREAM_READ,
            payload: expect.objectContaining({ terminalId: 't1', cursor: 0, maxBytes: 123, maxEvents: 10 }),
        }));
    });

    it('routes terminal restart with an initial command through server-scoped machine rpc', async () => {
        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: true, terminalId: 't2', reused: false });
        const { machineTerminalRestart } = await import('./machineTerminal');

        const res = await machineTerminalRestart(
            'machine-1',
            { terminalKey: 'provider-login:codex', cwd: '/tmp', cols: 100, rows: 30, initialCommand: 'codex login' },
            { serverId: 'server-a' },
        );

        expect(res).toEqual({ ok: true, terminalId: 't2', reused: false });
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-a',
            method: RPC_METHODS.DAEMON_TERMINAL_RESTART,
            payload: expect.objectContaining({
                terminalKey: 'provider-login:codex',
                cwd: '/tmp',
                cols: 100,
                rows: 30,
                initialCommand: 'codex login',
            }),
        }));
    });

    it('answers where a repainted screen starts, and fails for a machine too old to know the call', async () => {
        const { machineTerminalRepaint } = await import('./machineTerminal');
        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: true, cursor: 4321 });
        await expect(machineTerminalRepaint('machine-1', { terminalId: 't1' })).resolves.toEqual({ ok: true, cursor: 4321 });
        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            method: RPC_METHODS.DAEMON_TERMINAL_REPAINT,
            payload: { terminalId: 't1' },
        }));

        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: false, errorCode: 'terminal_repaint_unsupported', error: 'terminal_repaint_unsupported' });
        await expect(machineTerminalRepaint('machine-1', { terminalId: 't1' })).resolves.toMatchObject({ ok: false, errorCode: 'terminal_repaint_unsupported' });

        // An older CLI has no such method and answers with an RPC error instead of a terminal result.
        machineRpcWithServerScopeMock.mockResolvedValueOnce({ error: 'Method not found' });
        await expect(machineTerminalRepaint('machine-1', { terminalId: 't1' })).rejects.toThrow('daemon.terminal.repaint');
    });

    it('applies bounded default RPC timeouts to ensure, restart, repaint, and close unless overridden', async () => {
        const mod = await import('./machineTerminal') as Record<string, any>;
        expect(mod.DEFAULT_MACHINE_TERMINAL_CONTROL_TIMEOUT_MS).toBe(12_000);
        expect(mod.DEFAULT_MACHINE_TERMINAL_REPAINT_TIMEOUT_MS).toBe(8_000);

        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: true, terminalId: 't1', reused: false });
        await mod.machineTerminalEnsure('machine-1', { terminalKey: 'k', cwd: '/tmp', cols: 80, rows: 24 });
        expect(machineRpcWithServerScopeMock).toHaveBeenLastCalledWith(expect.objectContaining({
            timeoutMs: 12_000,
        }));

        const onIssuedSpy = vi.fn();
        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: true, terminalId: 't1', reused: false });
        await mod.machineTerminalRestart(
            'machine-1',
            { terminalKey: 'k', cwd: '/tmp', cols: 80, rows: 24 },
            { timeoutMs: 5_000, onIssued: onIssuedSpy },
        );
        expect(machineRpcWithServerScopeMock).toHaveBeenLastCalledWith(expect.objectContaining({
            timeoutMs: 5_000,
            onIssued: expect.any(Function),
        }));
        const restartCall = machineRpcWithServerScopeMock.mock.calls.at(-1)?.[0] as { onIssued?: () => void };
        restartCall.onIssued?.();
        expect(onIssuedSpy).toHaveBeenCalledTimes(1);

        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: true, cursor: 10 });
        await mod.machineTerminalRepaint('machine-1', { terminalId: 't1' });
        expect(machineRpcWithServerScopeMock).toHaveBeenLastCalledWith(expect.objectContaining({
            timeoutMs: 8_000,
        }));

        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: true });
        await mod.machineTerminalClose('machine-1', { terminalId: 't1' });
        expect(machineRpcWithServerScopeMock).toHaveBeenLastCalledWith(expect.objectContaining({
            timeoutMs: 8_000,
        }));
    });

    it('forwards onIssued for machineTerminalInput while keeping its default server-scoped timeout', async () => {
        const { machineTerminalInput } = await import('./machineTerminal');
        const onIssuedSpy = vi.fn();
        machineRpcWithServerScopeMock.mockResolvedValueOnce({ ok: true });

        await machineTerminalInput(
            'machine-1',
            { terminalId: 't1', data: 'ls\r' },
            { serverId: 'server-a', onIssued: onIssuedSpy },
        );

        expect(machineRpcWithServerScopeMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-a',
            timeoutMs: undefined,
            method: RPC_METHODS.DAEMON_TERMINAL_INPUT,
            payload: { terminalId: 't1', data: 'ls\r' },
            onIssued: expect.any(Function),
        }));
        const call = machineRpcWithServerScopeMock.mock.calls.at(-1)?.[0] as { onIssued?: () => void };
        call.onIssued?.();
        expect(onIssuedSpy).toHaveBeenCalledTimes(1);
    });
});
