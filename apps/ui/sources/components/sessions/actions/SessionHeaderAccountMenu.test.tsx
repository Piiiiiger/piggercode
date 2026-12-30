import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderHook, renderScreen } from '@/dev/testkit';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const routerPushSpy = vi.hoisted(() => vi.fn());
const assignAgySpy = vi.hoisted(() => vi.fn(async () => 'done' as const));
const assignTerminalSpy = vi.hoisted(() => vi.fn(async () => 'done' as const));
const modalAlertSpy = vi.hoisted(() => vi.fn());
const useMachineAgyAccountsSpy = vi.hoisted(() => vi.fn((_machineId?: string | null, enabled = true) => (
    enabled ? mockState.agyAccounts : []
)));
const ensureSessionVisibleSpy = vi.hoisted(() => vi.fn(async () => ({ kind: 'available' })));

const mockState = vi.hoisted(() => ({
    session: null as any,
    agyAccounts: [] as any[],
    profile: { connectedServicesV2: [] as any[] },
    labelsByKey: {} as Record<string, string | undefined>,
    prioritiesByKey: {} as Record<string, number | undefined>,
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

vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: any) => React.createElement('Item', props, props.children),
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
        props.itemTrigger
            ? React.createElement('ItemTrigger', {
                title: props.itemTrigger.title,
                detail: props.itemTrigger.detailFormatter ? props.itemTrigger.detailFormatter(null) : null,
                testID: props.itemTrigger.itemProps?.testID,
            })
            : typeof props.trigger === 'function'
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
    useSession: (sessionId: string) => (sessionId ? mockState.session : null),
    useSetting: (key: string) => {
        if (key === 'connectedServicesProfileLabelByKey') return mockState.labelsByKey;
        if (key === 'connectedServicesProfilePriorityByKey') return mockState.prioritiesByKey;
        return null;
    },
    useProfile: () => mockState.profile,
}));

vi.mock('@/sync/store/hooks', () => ({
    useProfile: () => mockState.profile,
}));

vi.mock('@/sync/runtime/getSyncSingleton', () => ({
    getSyncSingleton: () => ({
        ensureSessionVisibleForMessageRoute: ensureSessionVisibleSpy,
    }),
}));

vi.mock('@/hooks/server/connectedServices/useMachineAgyAccounts', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/hooks/server/connectedServices/useMachineAgyAccounts')>();
    return {
        ...actual,
        useMachineAgyAccounts: (machineId?: string | null, enabled?: boolean) => useMachineAgyAccountsSpy(machineId, enabled),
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

import {
    SessionHeaderAccountMenu,
    SessionInfoAccountItem,
    useSessionAccountMenuModel,
} from './SessionHeaderAccountMenu';

describe('SessionHeaderAccountMenu', () => {
    beforeEach(() => {
        routerPushSpy.mockReset();
        assignAgySpy.mockReset();
        assignAgySpy.mockResolvedValue('done');
        assignTerminalSpy.mockReset();
        assignTerminalSpy.mockResolvedValue('done');
        modalAlertSpy.mockReset();
        useMachineAgyAccountsSpy.mockClear();
        ensureSessionVisibleSpy.mockClear();
        mockState.agyAccounts = [];
        mockState.profile = { connectedServicesV2: [] };
        mockState.labelsByKey = {};
        mockState.prioritiesByKey = {};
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
        expect(screen.findByTestId('session-header-account-menu-label')?.props.children).toContain('alice@x.com');
        expect(screen.findByTestId('session-header-account-menu-label')?.props.children).not.toContain('a · ');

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

    it('names the account on the page of an ended session, under its own testIDs', async () => {
        mockState.agyAccounts = [
            { accountId: 'a', email: 'alice@x.com', meters: [] },
        ];
        const base = createSessionFixture({ id: 's-ended', active: false });
        mockState.session = {
            ...base,
            active: false,
            metadata: { ...base.metadata!, nativeTerminal: true, flavor: 'agy', machineId: 'm1', agyAccountId: 'a' },
        };

        const endedScreen = await renderScreen(
            <SessionHeaderAccountMenu
                sessionId="s-ended"
                variant="ended"
                testID="session-ended-account-menu-trigger"
                labelTestID="session-ended-account-menu-label"
            />,
        );
        expect(endedScreen.findByTestId('session-ended-account-menu-trigger')).not.toBeNull();
        expect(endedScreen.findByTestId('session-ended-account-menu-label')?.props.children).toContain('alice@x.com');
        expect(endedScreen.findByTestId('session-ended-account-menu-label')?.props.children).not.toContain('a · ');
    });

    it('persists stopped codex session assignment and offers only PiggerCode accounts: a fixed one or automatic', async () => {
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
        expect(screen.findByTestId('session-header-account-menu-label')?.props.children).toBe('Work');

        const dropdown = screen.root.findByType('DropdownMenu' as any);
        expect(dropdown.props.items.map((i: any) => i.id)).toEqual([
            'terminal:auto',
            'terminal:profile:openai-codex:work',
            'terminal:manage:codex',
        ]);

        await act(async () => {
            dropdown.props.onSelect('terminal:auto');
        });
        expect(assignTerminalSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 's-codex',
            active: false,
            agentId: 'codex',
            assignment: expect.objectContaining({ v: 1, mode: 'auto' }),
        }));
    });

    it('shows a session without accounts as not connected, and an older one still running on the machine login as it is', async () => {
        const base = createSessionFixture({ id: 's-no-accounts', active: false });
        mockState.session = {
            ...base,
            active: false,
            metadata: { ...base.metadata!, flavor: 'claude', machineId: 'm1' },
        };
        const stopped = await renderHook(() => useSessionAccountMenuModel({ sessionId: 's-no-accounts' }));
        expect(stopped.getCurrent().pillLabel).toBe('connectedServices.authModal.notConnectedTitle');
        expect(stopped.getCurrent().items.map((item) => item.id)).toEqual(['terminal:manage:claude']);

        mockState.session = {
            ...base,
            id: 's-machine-login',
            active: true,
            metadata: {
                ...base.metadata!,
                flavor: 'claude',
                machineId: 'm1',
                nativeTerminal: true,
                connectedServices: { v: 1, bindingsByServiceId: { 'claude-subscription': { source: 'native' } } },
            },
        };
        const running = await renderHook(() => useSessionAccountMenuModel({ sessionId: 's-machine-login' }));
        expect(running.getCurrent().pillLabel).toBe('sessionInfo.accountNative');
        expect(running.getCurrent().items.map((item) => item.id)).not.toContain('terminal:native');
    });

    it('ticks the account a session was started with although nobody assigned it, and offers those of every service', async () => {
        mockState.profile = {
            connectedServicesV2: [
                { serviceId: 'anthropic', profiles: [{ profileId: 'key', status: 'connected', kind: 'token' }] },
                {
                    serviceId: 'anthropic-compatible',
                    profiles: [{
                        profileId: 'other', status: 'connected', kind: 'token', providerAccountId: 'https://api.example.com/anthropic',
                    }],
                },
            ],
        };
        const base = createSessionFixture({ id: 's-key', active: true });
        const withMetadata = (metadata: Record<string, unknown>) => ({
            ...base,
            metadata: {
                ...base.metadata!,
                flavor: 'claude',
                machineId: 'm1',
                nativeTerminal: true,
                connectedServices: {
                    v: 1,
                    bindingsByServiceId: {
                        'claude-subscription': { source: 'native' },
                        anthropic: { source: 'connected', selection: 'profile', profileId: 'key' },
                    },
                },
                ...metadata,
            },
        });
        const tickedIds = (model: ReturnType<typeof useSessionAccountMenuModel>) => model.items
            .filter((item) => (item.icon as React.ReactElement<{ name: string }>).props.name === 'check-circle')
            .map((item) => item.id);

        mockState.session = withMetadata({});
        const started = (await renderHook(() => useSessionAccountMenuModel({ sessionId: 's-key' }))).getCurrent();
        expect(started.pillLabel).toBe('key');
        expect(tickedIds(started)).toEqual(['terminal:profile:anthropic:key']);
        expect(started.selectedId).toBe('terminal:profile:anthropic:key');
        expect(started.items.map((item) => [item.id, item.title])).toContainEqual(
            ['terminal:profile:anthropic-compatible:other', 'api.example.com'],
        );

        mockState.session = withMetadata({
            terminalAccountAssignmentV1: { v: 1, mode: 'profile', serviceId: 'anthropic-compatible', profileId: 'other', assignedAtMs: 1 },
        });
        const reassigned = (await renderHook(() => useSessionAccountMenuModel({ sessionId: 's-key' }))).getCurrent();
        expect(tickedIds(reassigned)).toEqual(['terminal:profile:anthropic-compatible:other']);
    });

    it('renders SessionInfoAccountItem as an interactive dropdown when mutable and read-only Item when view-only', async () => {
        mockState.agyAccounts = [{ accountId: 'a', email: 'alice@x.com', meters: [] }];
        const base = createSessionFixture({ id: 's-info', active: true });
        mockState.session = {
            ...base,
            active: true,
            metadata: { ...base.metadata!, nativeTerminal: true, flavor: 'agy', machineId: 'm1', agyAccountId: 'a' },
        };

        const editableScreen = await renderScreen(
            <SessionInfoAccountItem
                sessionId="s-info"
                session={mockState.session}
                agentIcon={null}
                fallbackRow={{ title: 'sessionInfo.sessionAccount', detail: 'a' }}
                showDivider={false}
            />,
        );
        expect(editableScreen.findByTestId('session-info-account-trigger')).not.toBeNull();
        const dropdown = editableScreen.root.findByType('DropdownMenu' as any);
        expect(dropdown.props.itemTrigger.itemProps.showDivider).toBe(false);
        await act(async () => {
            dropdown.props.onSelect('agy:a');
        });
        expect(assignAgySpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 's-info',
            active: true,
            assignment: expect.objectContaining({ mode: 'account', accountId: 'a' }),
        }));

        mockState.session = { ...mockState.session, accessLevel: 'view' };
        const readOnlyScreen = await renderScreen(
            <SessionInfoAccountItem
                sessionId="s-info"
                session={mockState.session}
                agentIcon={null}
                fallbackRow={{ title: 'sessionInfo.sessionAccount', detail: 'a' }}
                showDivider={false}
            />,
        );
        expect(readOnlyScreen.findByTestId('session-info-account-trigger')).toBeNull();
        const item = readOnlyScreen.root.findByType('Item' as any);
        expect(item.props.detail).toBe('a');
        expect(item.props.showChevron).toBe(false);
        expect(item.props.showDivider).toBe(false);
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

    it('keeps closed sidebar rows inert and hydrates unvisited light rows only when enabled', async () => {
        mockState.agyAccounts = [
            { accountId: 'a', email: 'alice@x.com', meters: [] },
            { accountId: 'b', email: 'bob@x.com', meters: [] },
        ];
        const fullSession = createSessionFixture({
            id: 's-light-agy',
            active: true,
            metadata: { path: '/proj', host: 'box', flavor: 'agy', machineId: 'm1', nativeTerminal: true } as any,
        });
        const lightRow = buildSessionListRenderableFromSession(fullSession);
        mockState.session = null;

        let enabled = false;
        const hook = await renderHook(() => useSessionAccountMenuModel({
            sessionId: 's-light-agy',
            session: lightRow,
            serverId: 'server-2',
            enabled,
        }));

        expect(hook.getCurrent().available).toBe(false);
        expect(useMachineAgyAccountsSpy).toHaveBeenLastCalledWith(null, false);
        expect(ensureSessionVisibleSpy).not.toHaveBeenCalled();

        enabled = true;
        await hook.rerender();

        expect(ensureSessionVisibleSpy).toHaveBeenCalledWith('s-light-agy', { serverId: 'server-2' });
        expect(useMachineAgyAccountsSpy).toHaveBeenLastCalledWith('m1', true);
        expect(hook.getCurrent().available).toBe(true);
        expect(hook.getCurrent().items.map((item) => item.id)).toEqual(['agy:auto', 'agy:a', 'agy:b', 'agy:manage']);

        await act(async () => {
            hook.getCurrent().onSelectItem('agy:b');
        });
        expect(assignAgySpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 's-light-agy',
            serverId: 'server-2',
            active: true,
            assignment: expect.objectContaining({ v: 1, mode: 'account', accountId: 'b' }),
        }));
    });

    it('orders agy and terminal accounts by descending priority and annotates non-zero priority in subtitles', async () => {
        mockState.agyAccounts = [
            { accountId: 'a', email: 'alice@x.com', priority: 0, meters: [{ meterId: 'gemini-5h', remainingFraction: 0.8, resetAtMs: null }] },
            { accountId: 'b', email: 'bob@x.com', priority: 10, meters: [{ meterId: 'gemini-5h', remainingFraction: 0.4, resetAtMs: null }] },
        ];
        const agySession = createSessionFixture({
            id: 's-prio-agy',
            active: true,
            metadata: { path: '/proj', host: 'box', flavor: 'agy', machineId: 'm1', nativeTerminal: true, agyAccountId: 'b' } as any,
        });
        mockState.session = agySession;

        const agyHook = await renderHook(() => useSessionAccountMenuModel({ sessionId: 's-prio-agy' }));
        expect(agyHook.getCurrent().items.map((item) => item.id)).toEqual(['agy:auto', 'agy:b', 'agy:a', 'agy:manage']);
        expect(agyHook.getCurrent().items.find((item) => item.id === 'agy:b')?.subtitle).toContain('connectedServices.overview.priorityBadge');
        expect(agyHook.getCurrent().items.find((item) => item.id === 'agy:a')?.subtitle)
            .toBe('connectedServices.quota.remaining:{"percent":"80%"}');

        mockState.profile = {
            connectedServicesV2: [{
                serviceId: 'openai-codex',
                profiles: [
                    { profileId: 'first', status: 'connected', providerEmail: 'first@x.com' },
                    { profileId: 'second', status: 'connected', providerEmail: 'second@x.com' },
                ],
            }],
        };
        mockState.prioritiesByKey = { 'openai-codex/second': 7 };
        const codexSession = createSessionFixture({
            id: 's-prio-codex',
            active: false,
            metadata: { path: '/proj', host: 'box', flavor: 'codex', machineId: 'm1' } as any,
        });
        mockState.session = codexSession;

        const codexHook = await renderHook(() => useSessionAccountMenuModel({ sessionId: 's-prio-codex' }));
        expect(codexHook.getCurrent().items.map((item) => item.id)).toEqual([
            'terminal:auto',
            'terminal:profile:openai-codex:second',
            'terminal:profile:openai-codex:first',
            'terminal:manage:codex',
        ]);
        expect(codexHook.getCurrent().items.find((item) => item.id === 'terminal:profile:openai-codex:second')?.subtitle)
            .toContain('connectedServices.overview.priorityBadge');
        expect(codexHook.getCurrent().items.find((item) => item.id === 'terminal:profile:openai-codex:first')?.subtitle)
            .toBeUndefined();
    });

    it('uses custom remarks for agy accounts when set, defaults to email without a/b prefix, and disambiguates duplicate remarks', async () => {
        mockState.agyAccounts = [
            { accountId: 'a', accountEntry: 'uid-a', email: 'alice@x.com', priority: 10, meters: [{ meterId: 'gemini-5h', remainingFraction: 0.68, resetAtMs: null }] },
            { accountId: 'b', accountEntry: 'uid-b', email: 'bob@x.com', priority: 0, meters: [{ meterId: 'gemini-5h', remainingFraction: 0.52, resetAtMs: null }] },
        ];
        mockState.labelsByKey = {
            'agy/m1%3Auid-a': '主力号',
        };
        const base = createSessionFixture({ id: 's-remark', active: true });
        mockState.session = {
            ...base,
            active: true,
            metadata: { ...base.metadata!, nativeTerminal: true, flavor: 'agy', machineId: 'm1', agyAccountId: 'a' },
        };

        const hook = await renderHook(() => useSessionAccountMenuModel({ sessionId: 's-remark' }));
        expect(hook.getCurrent().pillLabel).toContain('主力号');
        expect(hook.getCurrent().pillLabel).not.toContain('alice@x.com');
        expect(hook.getCurrent().items.find((item) => item.id === 'agy:a')?.title).toBe('主力号');
        expect(hook.getCurrent().items.find((item) => item.id === 'agy:b')?.title).toBe('bob@x.com');

        // When two accounts share the same remark, disambiguate with email in subtitle.
        mockState.labelsByKey = {
            'agy/m1%3Auid-a': '工作号',
            'agy/m1%3Auid-b': '工作号',
        };
        await hook.rerender();
        expect(hook.getCurrent().items.find((item) => item.id === 'agy:a')?.subtitle).toContain('alice@x.com');
        expect(hook.getCurrent().items.find((item) => item.id === 'agy:b')?.subtitle).toContain('bob@x.com');
    });
});
