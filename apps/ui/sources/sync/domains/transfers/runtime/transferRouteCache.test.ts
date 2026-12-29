import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('transferRouteCache', () => {
    beforeEach(() => {
        vi.resetModules();
        delete process.env.EXPO_PUBLIC_PIGGERCODE_MACHINE_TRANSFER_ROUTE_CACHE_POSITIVE_TTL_MS;
        delete process.env.EXPO_PUBLIC_PIGGERCODE_MACHINE_TRANSFER_ROUTE_CACHE_NEGATIVE_TTL_MS;
    });

    it('uses server scope and machine id when caching machine-rpc-direct unavailability', async () => {
        const {
            readCachedMachineRpcDirectRoute,
            recordCachedMachineRpcDirectRouteUnavailable,
        } = await import('./transferRouteCache');

        recordCachedMachineRpcDirectRouteUnavailable(
            {
                serverId: 'server-a',
                remoteMachineId: 'machine-target',
            },
            'machine_rpc_direct_unavailable',
        );

        expect(readCachedMachineRpcDirectRoute({
            serverId: 'server-b',
            remoteMachineId: 'machine-target',
        })).toEqual({ status: 'unknown' });

        expect(readCachedMachineRpcDirectRoute({
            serverId: 'server-a',
            remoteMachineId: 'machine-other',
        })).toEqual({ status: 'unknown' });

        expect(readCachedMachineRpcDirectRoute({
            serverId: 'server-a',
            remoteMachineId: 'machine-target',
        })).toEqual(expect.objectContaining({
            status: 'unavailable',
            failureReason: 'machine_rpc_direct_unavailable',
        }));
    });
});
