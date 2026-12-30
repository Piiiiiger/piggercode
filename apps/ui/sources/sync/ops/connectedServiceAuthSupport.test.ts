import { beforeEach, describe, expect, it, vi } from 'vitest';

import { machineSupportsConnectedServiceAuthSelection } from './connectedServiceAuthSupport';

const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => {
    const { installServerScopedMachineRpcModuleMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return installServerScopedMachineRpcModuleMock({ machineRpcWithServerScope: machineRpc })(importOriginal);
});

describe('machineSupportsConnectedServiceAuthSelection', () => {
    beforeEach(() => machineRpc.mockReset());

    const connectedTo = (serviceId: string) => ({
        v: 1, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId: 'work' } },
    });
    const assignedTo = (serviceId: string) => ({ v: 1, mode: 'profile', serviceId, profileId: 'work', assignedAtMs: 1 });
    const canStart = (selection: Readonly<{ connectedServices?: unknown; terminalAccountAssignmentV1?: unknown }>) => (
        machineSupportsConnectedServiceAuthSelection({
            machineId: 'm1', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, connectedServices: undefined, ...selection,
        })
    );
    const machineKnows = (...supportedServiceIds: string[]) => machineRpc.mockResolvedValue({ ok: true, result: { supportedServiceIds } });

    it('asks the machine whether it can use a third-party account, wherever the session names it', async () => {
        for (const selection of [
            { connectedServices: connectedTo('anthropic-compatible') },
            // Chosen for the next start while the session still remembers the account it ran on.
            { connectedServices: connectedTo('claude-subscription'), terminalAccountAssignmentV1: assignedTo('anthropic-compatible') },
        ]) {
            machineKnows('claude-subscription', 'anthropic');
            await expect(canStart(selection)).resolves.toBe(false);
            machineKnows('claude-subscription', 'anthropic', 'anthropic-compatible');
            await expect(canStart(selection)).resolves.toBe(true);
        }
    });

    it('starts at once with an account every machine can use', async () => {
        await expect(canStart({
            connectedServices: connectedTo('anthropic'), terminalAccountAssignmentV1: assignedTo('claude-subscription'),
        })).resolves.toBe(true);
        await expect(canStart({ terminalAccountAssignmentV1: { v: 1, mode: 'auto', assignedAtMs: 1 } })).resolves.toBe(true);
        expect(machineRpc).not.toHaveBeenCalled();
    });
});
