import { act } from 'react-test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { t } from '@/text';

import { useMachineCapabilityInvokeWithAlerts } from './useMachineCapabilityInvokeWithAlerts';

const machineRpc = vi.hoisted(() => vi.fn());
const alertSpy = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => {
    const { installServerScopedMachineRpcModuleMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return installServerScopedMachineRpcModuleMock({ machineRpcWithServerScope: machineRpc })(importOriginal);
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { alert: alertSpy } }).module;
});

beforeEach(() => {
    alertSpy.mockReset();
    machineRpc.mockReset();
});

async function install(): Promise<void> {
    const hook = await renderHook(() => useMachineCapabilityInvokeWithAlerts());
    await act(async () => {
        await hook.getCurrent().invokeWithAlerts({
            machineId: 'm1',
            request: { id: 'cli.claude', method: 'install' },
            alerts: { errorTitle: 'Not installed', successTitle: 'Installed', unsupportedMessage: (reason) => reason },
        });
    });
    await hook.unmount();
}

it('says why a computer refused, in the language of the app when the reason is known', async () => {
    machineRpc.mockResolvedValueOnce({ ok: false, error: { message: 'ENOSPC: no space left', failureReason: { code: 'disk_full' } } });
    await install();
    expect(alertSpy).toHaveBeenLastCalledWith('Not installed', t('failureReasons.disk_full'));

    machineRpc.mockResolvedValueOnce({ ok: false, error: { message: 'npm is not installed' } });
    await install();
    expect(alertSpy).toHaveBeenLastCalledWith('Not installed', 'npm is not installed');
});
