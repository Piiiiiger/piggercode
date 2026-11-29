import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderHook } from '@/dev/testkit';

import { requestAgyAccountUsageRead, useAgyAccountUsage } from './useAgyAccountUsage';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { machines, answers, machineRpcSpy } = vi.hoisted(() => {
    const answers: Array<(value: unknown) => void> = [];
    return {
        machines: [{ id: 'vm', active: true, activeAt: 0, metadata: { host: 'vm', platform: 'linux' } }],
        answers,
        // The machine RPC is the boundary: each read waits until the test answers it.
        machineRpcSpy: vi.fn(() => new Promise((resolve) => { answers.push(resolve); })),
    };
});

vi.mock('@/sync/store/hooks', async () => ({
    ...await vi.importActual<typeof import('@/sync/store/hooks')>('@/sync/store/hooks'),
    useAllMachines: () => machines,
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpcSpy,
}));

const account = (accountId: string) => ({ accountId, email: `${accountId}@example.com`, planTier: null, observedAtMs: 1, meters: [] });

describe('useAgyAccountUsage', () => {
    afterEach(() => {
        machineRpcSpy.mockClear();
        answers.splice(0);
    });

    it('reads a machine once more when asked to while a read is out, so a removed login does not linger', async () => {
        const hook = await renderHook(() => useAgyAccountUsage());
        expect(machineRpcSpy).toHaveBeenCalledTimes(1);

        // The removal lands while the first read is out: that read may still list the login.
        requestAgyAccountUsageRead();
        await act(async () => {
            answers.shift()!({ ok: true, accounts: [account('default'), account('a')] });
            await flushHookEffects();
        });
        expect(machineRpcSpy).toHaveBeenCalledTimes(2);

        await act(async () => {
            answers.shift()!({ ok: true, accounts: [account('default')] });
            await flushHookEffects();
        });
        expect(hook.getCurrent().machines[0]?.accounts.map((entry) => entry.accountId)).toEqual(['default']);
        // Asked once: no further read until the page's next turn.
        expect(machineRpcSpy).toHaveBeenCalledTimes(2);
        await hook.unmount();
    });

    it('never lets an older refresh overwrite a newer read with stale priority, failure, or a replaced account\'s email', async () => {
        const hook = await renderHook(() => useAgyAccountUsage());
        await act(async () => {
            answers.shift()!({
                ok: true,
                accounts: [{ ...account('a'), accountEntry: 'u-alice', email: 'alice@example.com' }],
                canAddLogins: true,
            });
            await flushHookEffects();
        });

        // Start two slow manual refreshes (`a` and `b`) before a priority save and replacement read land.
        let refreshDone: Promise<void> | undefined;
        let failedRefreshDone: Promise<void> | undefined;
        act(() => {
            refreshDone = hook.getCurrent().refreshAccount('vm', 'a');
            failedRefreshDone = hook.getCurrent().refreshAccount('vm', 'b');
        });
        expect(answers).toHaveLength(2);

        // Priority is saved to 10 and the post-save read starts and lands first (answers[2]), with the same quota timestamp.
        requestAgyAccountUsageRead();
        expect(answers).toHaveLength(3);
        await act(async () => {
            answers[2]!({
                ok: true,
                accounts: [{ ...account('a'), accountEntry: 'u-alice', email: 'alice@example.com', priority: 10 }],
                canAddLogins: true,
            });
            await flushHookEffects();
        });
        expect(hook.getCurrent().machines[0]?.accounts[0]?.priority).toBe(10);

        // Older `ok` refresh (answers[0]) and older `unavailable` refresh failure (answers[1]) never revert priority or `canAddLogins`.
        await act(async () => {
            answers[0]!({
                ok: true,
                accounts: [{ ...account('a'), accountEntry: 'u-alice', email: 'alice@example.com' }],
                refreshed: false,
                canAddLogins: true,
            });
            answers[1]!({ ok: false, errorCode: 'agy_account_usage_read_failed' });
            await refreshDone;
            await failedRefreshDone;
            await flushHookEffects();
        });
        expect(hook.getCurrent().machines[0]).toMatchObject({
            status: 'ok',
            canAddLogins: true,
            accounts: [expect.objectContaining({ accountId: 'a', priority: 10, email: 'alice@example.com' })],
        });

        // Replacing `a` with an unprobed login (`u-bob`, `observedAtMs: null`) shows clean state, never Alice's email,
        // and an in-flight refresh started for Alice (`u-alice`) does not mark Bob (`u-bob`) as failed when it settles.
        let aliceLateRefreshDone: Promise<void> | undefined;
        act(() => {
            aliceLateRefreshDone = hook.getCurrent().refreshAccount('vm', 'a');
        });
        requestAgyAccountUsageRead();
        await act(async () => {
            answers[4]!({
                ok: true,
                accounts: [{ accountId: 'a', accountEntry: 'u-bob', email: null, planTier: null, observedAtMs: null, meters: [] }],
                canAddLogins: true,
            });
            await flushHookEffects();
        });
        await act(async () => {
            answers[3]!({
                ok: true,
                accounts: [{ accountId: 'a', accountEntry: 'u-bob', email: null, planTier: null, observedAtMs: null, meters: [] }],
                refreshed: false,
                canAddLogins: true,
            });
            await aliceLateRefreshDone;
            await flushHookEffects();
        });
        const bob = hook.getCurrent().machines[0]?.accounts[0]!;
        expect(bob).toEqual({
            accountId: 'a',
            accountEntry: 'u-bob',
            email: null,
            planTier: null,
            observedAtMs: null,
            meters: [],
        });
        expect(hook.getCurrent().didRefreshFail('vm', bob)).toBe(false);
        await hook.unmount();
    });
});
