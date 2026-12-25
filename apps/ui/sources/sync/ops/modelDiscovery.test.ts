import { beforeEach, expect, it, vi } from 'vitest';

import { resetDynamicModelProbeCacheForTests } from '@/sync/domains/models/dynamicModelProbeCache';
import { t } from '@/text';

import { discoverMachineModels } from './modelDiscovery';

const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => {
    const { installServerScopedMachineRpcModuleMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return installServerScopedMachineRpcModuleMock({ machineRpcWithServerScope: machineRpc })(importOriginal);
});

beforeEach(() => {
    resetDynamicModelProbeCacheForTests();
});

it('says why a computer gives no models: its reason in the language of the app, or its own words under the sentence', async () => {
    const discover = async (error: Readonly<Record<string, unknown>>) => {
        machineRpc.mockResolvedValueOnce({ ok: false, error });
        const entry = await discoverMachineModels({
            cacheKey: 'key',
            agentType: 'claude',
            machineId: 'm1',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            capabilityParams: {},
            bypassCache: true,
        });
        return entry?.errorMessage;
    };

    expect(await discover({ message: 'The shared folder is away.', failureReason: { code: 'shared_computer_unavailable', params: { computer: 'Mac' } } }))
        .toBe(t('failureReasons.shared_computer_unavailable', { computer: 'Mac' }));
    expect(await discover({ message: 'No account can run this.' })).toBe(`${t('modelPickerOverlay.loadFailed')}\n\nNo account can run this.`);
});
