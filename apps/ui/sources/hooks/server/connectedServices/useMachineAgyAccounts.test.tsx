import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const readUsageSpy = vi.hoisted(() => vi.fn());
const scopeState = vi.hoisted(() => ({
    serverId: 'server-1',
    profileId: 'acct-1',
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('@/sync/domains/server/serverRuntime', () => ({
    getActiveServerSnapshot: () => ({ serverId: scopeState.serverId }),
}));

vi.mock('@/sync/domains/state/storageStore', () => ({
    storage: {
        getState: () => ({ profile: { id: scopeState.profileId } }),
    },
}));

vi.mock('@/sync/ops/agyAccountUsage', () => ({
    readAgyAccountUsage: readUsageSpy,
}));

vi.mock('@/utils/runtime/isRuntimeActive', () => ({
    isRuntimeActive: () => true,
    subscribeToRuntimeActiveChange: () => () => {},
}));

import {
    resetMachineAgyAccountsCacheForTests,
    useCachedMachineAgyAccounts,
    useMachineAgyAccounts,
} from './useMachineAgyAccounts';

function PassiveConsumer(props: Readonly<{ machineId: string; id: string }>) {
    const accounts = useCachedMachineAgyAccounts(props.machineId);
    return React.createElement('PassiveConsumer', {
        testID: props.id,
        count: accounts.length,
        emails: accounts.map((a) => a.email ?? '').join(','),
    });
}

function Consumer(props: Readonly<{ machineId: string; id: string }>) {
    const accounts = useMachineAgyAccounts(props.machineId, true);
    return React.createElement('Consumer', {
        testID: props.id,
        count: accounts.length,
        emails: accounts.map((a) => a.email ?? '').join(','),
    });
}

describe('useMachineAgyAccounts', () => {
    beforeEach(() => {
        resetMachineAgyAccountsCacheForTests();
        scopeState.serverId = 'server-1';
        scopeState.profileId = 'acct-1';
        readUsageSpy.mockReset();
        readUsageSpy.mockResolvedValue({
            kind: 'ok',
            canAddLogins: true,
            accounts: [
                { accountId: 'a', email: 'a@x.com', observedAtMs: 1, meters: [] },
                { accountId: 'b', email: 'b@x.com', observedAtMs: 1, meters: [] },
            ],
        });
    });

    it('shares a single initial RPC across multiple mounted consumers for the same machine', async () => {
        const screen = await renderScreen(
            React.createElement(
                React.Fragment,
                null,
                React.createElement(Consumer, { machineId: 'm-1', id: 'c-1' }),
                React.createElement(Consumer, { machineId: 'm-1', id: 'c-2' }),
                React.createElement(Consumer, { machineId: 'm-1', id: 'c-3' }),
            ),
        );

        await act(async () => {
            await Promise.resolve();
        });

        expect(readUsageSpy).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId('c-1')?.props.count).toBe(2);
        expect(screen.findByTestId('c-2')?.props.count).toBe(2);
        expect(screen.findByTestId('c-3')?.props.count).toBe(2);
    });

    it('isolates cached accounts across server/account scopes and clears on view_on_machine', async () => {
        const firstScreen = await renderScreen(
            React.createElement(Consumer, { machineId: 'm-1', id: 'c-1' }),
        );
        await act(async () => {
            await Promise.resolve();
        });
        expect(firstScreen.findByTestId('c-1')?.props.emails).toBe('a@x.com,b@x.com');
        firstScreen.tree.unmount();

        // Switching to a different account scope never leaks the prior account's cached emails.
        scopeState.profileId = 'acct-2';
        readUsageSpy.mockResolvedValueOnce({ kind: 'view_on_machine' });
        const secondScreen = await renderScreen(
            React.createElement(Consumer, { machineId: 'm-1', id: 'c-2' }),
        );
        expect(secondScreen.findByTestId('c-2')?.props.count).toBe(0);
        await act(async () => {
            await Promise.resolve();
        });
        expect(secondScreen.findByTestId('c-2')?.props.count).toBe(0);
        secondScreen.tree.unmount();

        // Returning to acct-1 after unmounting forces a fresh read immediately (0 -> 1 subscribers).
        scopeState.profileId = 'acct-1';
        readUsageSpy.mockResolvedValueOnce({ kind: 'view_on_machine' });
        const thirdScreen = await renderScreen(
            React.createElement(Consumer, { machineId: 'm-1', id: 'c-3' }),
        );
        await act(async () => {
            await Promise.resolve();
        });
        expect(thirdScreen.findByTestId('c-3')?.props.count).toBe(0);
    });

    it('keeps useCachedMachineAgyAccounts passive on mount and updates when an active consumer refreshes', async () => {
        const passiveOnly = await renderScreen(
            React.createElement(PassiveConsumer, { machineId: 'm-passive', id: 'p-1' }),
        );
        await act(async () => {
            await Promise.resolve();
        });
        expect(readUsageSpy).not.toHaveBeenCalled();
        expect(passiveOnly.findByTestId('p-1')?.props.count).toBe(0);
        passiveOnly.tree.unmount();

        const combined = await renderScreen(
            React.createElement(
                React.Fragment,
                null,
                React.createElement(PassiveConsumer, { machineId: 'm-passive', id: 'p-live' }),
                React.createElement(Consumer, { machineId: 'm-passive', id: 'c-live' }),
            ),
        );
        await act(async () => {
            await Promise.resolve();
        });
        expect(readUsageSpy).toHaveBeenCalledTimes(1);
        expect(combined.findByTestId('p-live')?.props.emails).toBe('a@x.com,b@x.com');
    });
});
