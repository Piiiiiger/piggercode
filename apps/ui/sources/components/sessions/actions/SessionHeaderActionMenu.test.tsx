import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { createMachineFixture, createSessionFixture, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const machineRPC = vi.hoisted(() => vi.fn(async () => ({ type: 'success', sessionId: 's1' })));
const alertSpy = vi.hoisted(() => vi.fn());

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({}).module;
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { alert: alertSpy } }).module;
});
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: Record<string, unknown>) => React.createElement('DropdownMenu', props),
}));
// The network.
vi.mock('@/sync/api/session/apiSocket', () => ({ apiSocket: { machineRPC } }));

it('opens a stopped session again', async () => {
    const machine = createMachineFixture({ id: 'm1', active: true });
    const session = createSessionFixture({
        id: 's1',
        active: false,
        metadata: { path: '/repo', host: 'server', machineId: 'm1', flavor: 'claude', claudeSessionId: 'claude-1' },
    });
    storage.setState({
        sessions: { s1: session },
        machines: { m1: { ...machine, metadata: { ...machine.metadata!, daemonNativeTerminalSessionsSupported: true } } },
    } as never);

    const { SessionHeaderActionMenu } = await import('./SessionHeaderActionMenu');
    const screen = await renderScreen(
        <SessionHeaderActionMenu sessionId="s1" session={session} glyphSize={16} extraItems={[]} onSelectExtraItem={() => false} />,
    );
    const menu = screen.tree.root.findByType('DropdownMenu' as never).props as unknown as {
        items: readonly { id: string }[];
        onSelect: (id: string) => void;
    };
    expect(menu.items.map((item) => item.id)).toContain('ui.session.resume');

    await act(async () => menu.onSelect('ui.session.resume'));
    await vi.waitFor(() => expect(machineRPC.mock.calls.length + alertSpy.mock.calls.length).toBeGreaterThan(0));

    expect(alertSpy).not.toHaveBeenCalled();
    expect(machineRPC).toHaveBeenCalledWith('m1', 'spawn-happy-session', expect.objectContaining({
        type: 'resume-session', sessionId: 's1', directory: '/repo', resume: 'claude-1',
    }), expect.anything());
});
