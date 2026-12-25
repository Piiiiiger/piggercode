import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { flushHookEffects, renderHook } from '@/dev/testkit';
import * as cache from '@/sync/domains/models/dynamicModelProbeCache';
import { buildDynamicModelProbeCacheKey } from '@/sync/domains/models/dynamicModelProbeCacheKey';
import { t } from '@/text';
import { useNewSessionPreflightModelsState } from './useNewSessionPreflightModelsState';

const { machineCapabilitiesInvokeMock } = vi.hoisted(() => ({ machineCapabilitiesInvokeMock: vi.fn() }));
vi.mock('@/sync/ops/capabilities', () => ({ machineCapabilitiesInvoke: machineCapabilitiesInvokeMock }));

it('synchronizes exact-key consumers after refresh without probing unrelated subscribers', async () => {
    cache.resetDynamicModelProbeCacheForTests();
    machineCapabilitiesInvokeMock.mockReset();
    const key = buildDynamicModelProbeCacheKey({ machineId: 'shared-machine', targetKey: 'agent:claude', serverId: 'shared-server', cwd: '/repo' })!;
    cache.writeDynamicModelProbeCacheSuccess(key, { availableModels: [{ id: 'before', name: 'Before' }], supportsFreeform: false });
    machineCapabilitiesInvokeMock.mockResolvedValue({ supported: true, response: { ok: true, result: {
        availableModels: [{ id: 'after', name: 'After' }], supportsFreeform: false,
    } } });
    const render = (cwd: string, enabled = true) => renderHook(() => useNewSessionPreflightModelsState({
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, selectedMachineId: 'shared-machine',
        capabilityServerId: 'shared-server', cwd, enabled,
    }));
    const screen = await render('/repo');
    const detail = await render('/repo');
    const other = await render('/other', false);
    expect(machineCapabilitiesInvokeMock).not.toHaveBeenCalled();
    const otherOptions = other.getCurrent().modelOptions;
    await act(async () => { detail.getCurrent().probe.onRefresh?.(); });
    await flushHookEffects();
    expect(screen.getCurrent().preflightModels?.availableModels.map((model) => model.id)).toEqual(['after']);
    expect(screen.getCurrent().preflightModels).toBe(detail.getCurrent().preflightModels);
    expect(other.getCurrent().modelOptions).toBe(otherOptions);
    expect(machineCapabilitiesInvokeMock).toHaveBeenCalledTimes(1);
    await screen.unmount();
    await detail.unmount();
    await other.unmount();
});

it("shows the machine's own reason for a failed probe until a probe succeeds", async () => {
    cache.resetDynamicModelProbeCacheForTests();
    machineCapabilitiesInvokeMock.mockReset();
    machineCapabilitiesInvokeMock.mockResolvedValueOnce({ supported: true, response: {
        ok: false, error: { code: 'connected-service-preflight-failed', message: 'No account can run this.' },
    } });
    machineCapabilitiesInvokeMock.mockResolvedValue({ supported: true, response: { ok: true, result: {
        availableModels: [{ id: 'after', name: 'After' }], supportsFreeform: false,
    } } });
    const hook = await renderHook(() => useNewSessionPreflightModelsState({
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, selectedMachineId: 'reason-machine',
        capabilityServerId: 'reason-server', cwd: '/repo', enabled: true,
    }));
    await flushHookEffects();
    expect(hook.getCurrent().probe).toMatchObject({ error: true, errorMessage: `${t('modelPickerOverlay.loadFailed')}\n\nNo account can run this.` });
    // The built-in list stays usable meanwhile.
    expect(hook.getCurrent().modelOptions.length).toBeGreaterThan(1);

    await act(async () => { hook.getCurrent().probe.onRefresh?.(); });
    await flushHookEffects();
    expect(hook.getCurrent().probe.error).toBe(false);
    expect(hook.getCurrent().probe.errorMessage).toBeUndefined();
    await hook.unmount();
});
