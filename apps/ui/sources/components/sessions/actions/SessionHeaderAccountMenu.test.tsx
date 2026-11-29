import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const routerPushSpy = vi.hoisted(() => vi.fn());
const assignAgySpy = vi.hoisted(() => vi.fn(async () => 'done' as const));
const assignTerminalSpy = vi.hoisted(() => vi.fn(async () => 'done' as const));
const modalAlertSpy = vi.hoisted(() => vi.fn());

const mockState = vi.hoisted(() => ({
    session: null as any,
    agyAccounts: [] as any[],
    profile: { connectedServicesV2: [] as any[] },
    labelsByKey: {} as Record<string, string | undefined>,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('expo-router', () => ({
    useRouter: () => ({ push: routerPushSpy }),
}));

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string, params?: Record<string, unknown>) => (
            params ? `${key}:${JSON.stringify(params)}` : key
        ),
    });
});

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
}));

vi.mock('@/components/ui/icons/Icon', () => ({
    ICON_SIZE: { xs: 14, sm: 16, md: 20, lg: 24, xl: 29 },
    Icon: (props: any) => React.createElement('Icon', props),
}));

vi.mock('@/components/settings/connectedServices/ConnectedServiceQuotaBadgesView', () => ({
    ConnectedServiceQuotaBadgesView: (props: any) => React.createElement('QuotaBadges', props),
}));

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: any) => React.createElement(
        'DropdownMenu',
        props,
        typeof props.trigger === 'function'
            ? props.trigger({
                open: props.open,
                toggle: () => props.onOpenChange(!props.open),
                openMenu: () => props.onOpenChange(true),
                closeMenu: () => props.onOpenChange(false),
                selectedItem: null,
            })
            : props.trigger,
    ),
}));

vi.mock('@/sync/domains/state/storage', () => ({
    useSession: () => mockState.session,
    useSetting: (key: string) => (key === 'connectedServicesProfileLabelByKey' ? mockState.labelsByKey : null),
}));

vi.mock('@/sync/store/hooks', () => ({
    useProfile: () => mockState.profile,
}));

vi.mock('@/hooks/server/connectedServices/useMachineAgyAccounts', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/hooks/server/connectedServices/useMachineAgyAccounts')>();
    return {
        ...actual,
        useMachineAgyAccounts: () => mockState.agyAccounts,
    };
});

vi.mock('@/hooks/server/connectedServices/useConnectedServiceQuotaBadges', () => ({
    useConnectedServiceQuotaBadges: () => ({}),
}));

vi.mock('@/sync/ops/sessionMachineTarget', () => ({
    readDisplayMachineTargetForSession: () => ({ machineId: 'm1', basePath: '/proj' }),
}));

vi.mock('@/sync/ops/agyAccountSwitch', () => ({
    assignAgySessionAccount: assignAgySpy,
}));

vi.mock('@/sync/ops/terminalAccountSwitch', () => ({
    assignTerminalSessionAccount: assignTerminalSpy,
}));

vi.mock('@/modal', () => ({
    Modal: { alert: modalAlertSpy },
}));

import { SessionHeaderAccountMenu } from './SessionHeaderAccountMenu';

describe('SessionHeaderAccountMenu', () => {
    beforeEach(() => {
        routerPushSpy.mockReset();
        assignAgySpy.mockReset();
        assignAgySpy.mockResolvedValue('done');
        assignTerminalSpy.mockReset();
        assignTerminalSpy.mockResolvedValue('done');
        modalAlertSpy.mockReset();
        mockState.agyAccounts = [];
        mockState.profile = { connectedServicesV2: [] };
        mockState.labelsByKey = {};
        mockState.session = null;
    });

    it('shows auto + current agy account on active session and switches account on selection', async () => {
        mockState.agyAccounts = [
            { accountId: 'a', email: 'alice@x.com', meters: [{ id: 'm1', label: '5h', remainingFraction: 0.8 }] },
            { accountId: 'b', email: 'bob@x.com', meters: [{ id: 'm1', label: '5h', remainingFraction: 0.9 }] },
        ];
        const base = createSessionFixture({ id: 's-agy', active: true });
        mockState.session = {
            ...base,
            active: true,
            metadata: { ...base.metadata!, nativeTerminal: true, flavor: 'agy', machineId: 'm1', agyAccountId: 'a' },
        };

        const screen = await renderScreen(<SessionHeaderAccountMenu sessionId="s-agy" session={mockState.session} />);
        expect(screen.findByTestId('session-header-account-menu-label')?.props.children).toContain('a · alice@x.com');

        const dropdown = screen.root.findByType('DropdownMenu' as any);
        expect(dropdown.props.items.map((i: any) => i.id)).toEqual(['agy:auto', 'agy:a', 'agy:b', 'agy:manage']);

        await act(async () => {
            dropdown.props.onSelect('agy:b');
        });
        expect(assignAgySpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 's-agy',
            active: true,
            assignment: expect.objectContaining({ v: 1, mode: 'account', accountId: 'b' }),
        }));
    });

    it('persists stopped codex session assignment and supports profile, native, and auto choices', async () => {
        mockState.profile = {
            connectedServicesV2: [
                {
                    serviceId: 'openai-codex',
                    profiles: [
                        { profileId: 'work', status: 'connected', providerEmail: 'dev@co.io' },
                    ],
                },
            ],
        };
        mockState.labelsByKey = { 'openai-codex/work': 'Work' };
        const base = createSessionFixture({ id: 's-codex', active: false });
        mockState.session = {
            ...base,
            active: false,
            metadata: {
                ...base.metadata!,
                flavor: 'codex',
                machineId: 'm1',
                terminalAccountAssignmentV1: {
                    v: 1,
                    mode: 'profile',
                    serviceId: 'openai-codex',
                    profileId: 'work',
                    assignedAtMs: 100,
                },
            },
        };

        const screen = await renderScreen(<SessionHeaderAccountMenu sessionId="s-codex" session={mockState.session} />);
        expect(screen.findByTestId('session-header-account-menu-label')?.props.children).toBe('Work · dev@co.io');

        const dropdown = screen.root.findByType('DropdownMenu' as any);
        expect(dropdown.props.items.map((i: any) => i.id)).toEqual([
            'terminal:auto',
            'terminal:profile:openai-codex:work',
            'terminal:native',
            'terminal:manage:codex',
        ]);

        await act(async () => {
            dropdown.props.onSelect('terminal:native');
        });
        expect(assignTerminalSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 's-codex',
            active: false,
            agentId: 'codex',
            assignment: expect.objectContaining({ v: 1, mode: 'native' }),
        }));
    });

    it('hides the switcher for read-only shared sessions', async () => {
        mockState.agyAccounts = [{ accountId: 'a', email: 'alice@x.com', meters: [] }];
        const base = createSessionFixture({ id: 's-ro', active: true });
        mockState.session = {
            ...base,
            accessLevel: 'view',
            metadata: { ...base.metadata!, flavor: 'agy', machineId: 'm1', agyAccountId: 'a' },
        };
        const screen = await renderScreen(<SessionHeaderAccountMenu sessionId="s-ro" session={mockState.session} />);
        expect(screen.findByTestId('session-header-account-menu-trigger')).toBeNull();
    });
});
