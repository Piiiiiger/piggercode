import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@piggercode/protocol/rpc';

const machineRpc = vi.hoisted(() => vi.fn());

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpc,
}));

const { machineStatPath, machineWriteFile } = await import('./machines');

beforeEach(() => {
    machineRpc.mockReset();
});

describe('machineStatPath', () => {
    it('tells nothing there, a file and a folder apart, asking the machine on its own server', async () => {
        machineRpc.mockResolvedValueOnce({ success: true, exists: false });
        expect(await machineStatPath('m1', '/w/a', { serverId: 's2' })).toEqual({ success: true, exists: false });
        expect(machineRpc).toHaveBeenCalledWith({ machineId: 'm1', method: RPC_METHODS.STAT_FILE, payload: { path: '/w/a' }, serverId: 's2' });

        machineRpc.mockResolvedValueOnce({ success: true, exists: true, kind: 'directory', sizeBytes: 1, modifiedMs: 1 });
        expect(await machineStatPath('m1', '/w')).toEqual({ success: true, exists: true, kind: 'directory' });
    });

    it('never takes a path it could not look at for one with nothing there', async () => {
        machineRpc.mockResolvedValueOnce({ success: false, error: 'EACCES: permission denied' });
        expect(await machineStatPath('m1', '/w/a')).toMatchObject({ success: false, error: 'EACCES: permission denied' });
        machineRpc.mockRejectedValueOnce(new Error('machine offline'));
        expect(await machineStatPath('m1', '/w/a')).toMatchObject({ success: false, error: 'machine offline' });
        machineRpc.mockResolvedValueOnce({});
        expect(await machineStatPath('m1', '/w/a')).toMatchObject({ success: false });
    });
});

describe('machineWriteFile', () => {
    it('sends what the file must look like now, also when it must not be there yet', async () => {
        machineRpc.mockResolvedValue({ success: true, hash: 'new' });
        expect(await machineWriteFile('m1', '/w/a', 'QQ==', { serverId: 's2', expectedHash: 'old' })).toEqual({ success: true });
        await machineWriteFile('m1', '/w/a', 'QQ==', { expectedHash: null });
        expect(machineRpc.mock.calls.map(([call]) => [call.method, call.payload, call.serverId])).toEqual([
            [RPC_METHODS.WRITE_FILE, { path: '/w/a', content: 'QQ==', expectedHash: 'old' }, 's2'],
            [RPC_METHODS.WRITE_FILE, { path: '/w/a', content: 'QQ==', expectedHash: null }, undefined],
        ]);
    });

    it.each([
        'File hash mismatch. Expected: a, Actual: b',
        'File does not exist but hash was provided',
        'File already exists but was expected to be new',
    ])('says the file was not as expected: %s', async (error) => {
        machineRpc.mockResolvedValueOnce({ success: false, error });
        expect(await machineWriteFile('m1', '/w/a', 'QQ==', { expectedHash: 'a' })).toMatchObject({ success: false, conflict: true });
    });

    it('keeps every other failure apart from that', async () => {
        const full = { success: false, error: 'ENOSPC: no space left on device', failureReason: { code: 'disk_full' } };
        machineRpc.mockResolvedValueOnce(full);
        expect(await machineWriteFile('m1', '/w/a', 'QQ==', { expectedHash: 'a' })).toEqual({ ...full, conflict: false });
        machineRpc.mockRejectedValueOnce(new Error('machine offline'));
        expect(await machineWriteFile('m1', '/w/a', 'QQ==', { expectedHash: 'a' })).toMatchObject({ success: false, conflict: false, error: 'machine offline' });
    });
});
