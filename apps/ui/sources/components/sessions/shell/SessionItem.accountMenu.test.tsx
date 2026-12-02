import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';

import { createSessionItemTestRowModel, installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const testState = vi.hoisted(() => ({
    platformOs: 'web' as 'web' | 'ios',
    storedSession: null as any,
    agyAccounts: [] as any[],
    profile: {
        id: 'u1',
        timestamp: 0,
        firstName: null,
        lastName: null,
        username: null,
        avatar: null,
        linkedProviders: [],
        connectedServices: [],
        connectedServicesV2: [] as any[],
        connectedServiceCredentialRevisionsV1: [],
    },
    labelsByKey: {} as Record<string, string | undefined>,
    assignAgySpy: vi.fn(async () => 'done' as const),
    assignTerminalSpy: vi.fn(async () => 'saved_for_reopen' as const),
    useMachineAgyAccountsSpy: vi.fn((_machineId?: string | null, enabled = true) => (
        enabled ? testState.agyAccounts : []
    )),
    ensureSessionVisibleSpy: vi.fn(async () => ({ kind: 'available' })),
}));

vi.mock('react-native-reanimated', () => ({}));

installSessionShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                get OS() {
                    return testState.platformOs;
                },
                select: (spec: Record<string, unknown>) => spec[testState.platformOs] ?? spec.default,
            },
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key: string, params?: Record<string, unknown>) => (
                params ? `${key}:${JSON.stringify(params)}` : key
            ),
        });
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock().module;
    },
    storage: async (importOriginal) => {
        const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleMock({
            importOriginal,
            overrides: {
                useHasUnreadMessages: () => false,
                useProfile: () => testState.profile,
                useSession: (sessionId: string) => (sessionId ? testState.storedSession : null),
                useSetting: (key: string) => (
                    key === 'connectedServicesProfileLabelByKey' ? testState.labelsByKey : undefined
                ),
            },
        });
    },
});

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

vi.mock('@/components/ui/forms/dropdown/ContextMenu', () => ({
    ContextMenu: (props: any) => React.createElement('ContextMenu', props),
}));

vi.mock('react-native-gesture-handler', () => ({
    Swipeable: (props: any) => React.createElement('Swipeable', props, props.children),
    GestureDetector: (props: any) => React.createElement('GestureDetector', props, props.children),
}));

vi.mock('@/components/ui/avatar/Avatar', () => ({
    Avatar: 'Avatar',
}));
vi.mock('@/agents/registry/AgentIcon', () => ({
    AgentIcon: 'AgentIcon',
}));
vi.mock('@/components/ui/status/StatusDot', () => ({
    StatusDot: 'StatusDot',
}));
vi.mock('@/hooks/session/useNavigateToSession', () => ({
    useNavigateToSession: () => vi.fn(),
}));
vi.mock('@/utils/platform/responsive', () => ({
    useIsTablet: () => false,
}));
vi.mock('@/hooks/ui/useHappyAction', () => ({
    useHappyAction: (fn: unknown) => [false, fn],
}));
vi.mock('@/hooks/server/connectedServices/useMachineAgyAccounts', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/hooks/server/connectedServices/useMachineAgyAccounts')>();
    return {
        ...actual,
        useMachineAgyAccounts: (machineId?: string | null, enabled?: boolean) => testState.useMachineAgyAccountsSpy(machineId, enabled),
    };
});
vi.mock('@/hooks/server/connectedServices/useConnectedServiceQuotaBadges', () => ({
    useConnectedServiceQuotaBadges: () => ({}),
}));
vi.mock('@/sync/ops/sessionMachineTarget', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/ops/sessionMachineTarget')>();
    return {
        ...actual,
        readDisplayMachineTargetForSession: () => ({ machineId: 'machine-1', basePath: '/repo' }),
    };
});
vi.mock('@/sync/ops/agyAccountSwitch', () => ({
    assignAgySessionAccount: testState.assignAgySpy,
}));
vi.mock('@/sync/ops/terminalAccountSwitch', () => ({
    assignTerminalSessionAccount: testState.assignTerminalSpy,
}));
vi.mock('@/sync/runtime/getSyncSingleton', () => ({
    getSyncSingleton: () => ({
        ensureSessionVisibleForMessageRoute: testState.ensureSessionVisibleSpy,
    }),
}));

let SessionItem: (typeof import('./SessionItem'))['SessionItem'];
let buildSessionListRenderableFromSession: (typeof import('@/sync/domains/session/listing/sessionListRenderable'))['buildSessionListRenderableFromSession'];
let SESSION_ROW_ACCOUNT_MENU_ITEM_ID: string;

describe('SessionItem conversation account menu', () => {
    beforeAll(async () => {
        ({ SessionItem } = await import('./SessionItem'));
        ({ buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable'));
        ({ SESSION_ROW_ACCOUNT_MENU_ITEM_ID } = await import('./row/actionMenu/buildSessionRowActionMenuItems'));
    }, 120_000);
    beforeEach(() => {
        testState.platformOs = 'web';
        testState.storedSession = null;
        testState.agyAccounts = [];
        testState.profile.connectedServicesV2 = [];
        testState.labelsByKey = {};
        testState.assignAgySpy.mockClear();
        testState.assignTerminalSpy.mockClear();
        testState.useMachineAgyAccountsSpy.mockClear();
        testState.ensureSessionVisibleSpy.mockClear();
    });

    afterEach(() => {
        standardCleanup();
    });

    it('does not poll accounts or hydrate sessions on closed/hovered rows, and switches agy account when the ⋯ menu opens', async () => {
        testState.agyAccounts = [
            { accountId: 'a', email: 'alice@x.com', meters: [{ id: 'm1', label: '5h', remainingFraction: 0.8 }] },
            { accountId: 'b', email: 'bob@x.com', meters: [{ id: 'm1', label: '5h', remainingFraction: 0.9 }] },
        ];
        const fullSession = createSessionFixture({
            id: 'sess_agy_1',
            active: true,
            metadata: { path: '/repo', host: 'box', flavor: 'agy', machineId: 'machine-1', nativeTerminal: true, agyAccountId: 'a' } as any,
        });
        const renderable = buildSessionListRenderableFromSession(fullSession);
        const rowModel = createSessionItemTestRowModel({
            session: renderable,
            serverId: 'server_a',
            attentionStandingEnabled: true,
            attentionStanding: false,
        });

        const screen = await renderScreen(<SessionItem session={renderable} rowModel={rowModel} />);

        // Closed & unhovered row mounts zero account menu hooks.
        expect(testState.useMachineAgyAccountsSpy).not.toHaveBeenCalled();
        expect(testState.ensureSessionVisibleSpy).not.toHaveBeenCalled();

        // Hovering the row reveals ⋯ without enabling machine RPCs or session hydration.
        const row = screen.findByTestId('session-list-item-sess_agy_1') as any;
        await act(async () => {
            row.parent.props.onPointerEnter?.();
        });
        expect(testState.ensureSessionVisibleSpy).not.toHaveBeenCalled();
        expect(
            testState.useMachineAgyAccountsSpy.mock.calls.every(([, enabled]) => enabled === false),
        ).toBe(true);

        // Opening the ⋯ menu activates the account menu model and renders the conversation account submenu.
        testState.storedSession = fullSession;
        const moreTrigger = screen.findByTestId('session-item-more-menu') as any;
        await act(async () => {
            moreTrigger.props.onPress({ stopPropagation: vi.fn(), preventDefault: vi.fn() });
        });

        const moreMenu = screen.root.findAll((node) => String(node.type) === 'DropdownMenu')
            .find((node) => Array.isArray(node.props?.items)
                && node.props.items.some((entry: any) => entry?.id === SESSION_ROW_ACCOUNT_MENU_ITEM_ID));
        expect(moreMenu).toBeDefined();

        const accountItem = moreMenu!.props.items.find((entry: any) => entry.id === SESSION_ROW_ACCOUNT_MENU_ITEM_ID);
        expect(accountItem.subtitle).toContain('alice@x.com');
        expect(accountItem.subtitle).not.toContain('a · ');
        expect(accountItem.submenu.items.map((entry: any) => entry.id)).toEqual([
            'agy:auto',
            'agy:a',
            'agy:b',
            'agy:manage',
        ]);

        await act(async () => {
            moreMenu!.props.onSelect('agy:b');
        });
        expect(testState.assignAgySpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'sess_agy_1',
            serverId: 'server_a',
            active: true,
            assignment: expect.objectContaining({ v: 1, mode: 'account', accountId: 'b' }),
        }));
    });

    it('offers conversation account switching in the native mobile long-press context menu', async () => {
        testState.platformOs = 'ios';
        testState.profile.connectedServicesV2 = [
            {
                serviceId: 'openai-codex',
                profiles: [
                    { profileId: 'work', status: 'connected', providerEmail: 'dev@co.io' },
                ],
            },
        ];
        testState.labelsByKey = { 'openai-codex/work': 'Work' };
        const fullSession = createSessionFixture({
            id: 'sess_codex_mobile',
            active: false,
            metadata: { path: '/repo', host: 'box', flavor: 'codex', machineId: 'machine-1', nativeTerminal: true } as any,
        });
        testState.storedSession = fullSession;
        const renderable = buildSessionListRenderableFromSession(fullSession);
        const rowModel = createSessionItemTestRowModel({
            session: renderable,
            serverId: 'server_mobile',
            attentionStandingEnabled: true,
            attentionStanding: false,
        });
        const onNativeContextMenuOpenChange = vi.fn();

        const screen = await renderScreen(
            <SessionItem
                session={renderable}
                rowModel={rowModel}
                nativeContextMenuOpen={true}
                onNativeContextMenuOpenChange={onNativeContextMenuOpenChange}
            />,
        );

        const contextMenus = screen.root.findAll((node) => String(node.type) === 'ContextMenu');
        const menu = contextMenus.find((node) => Array.isArray(node.props?.items)
            && node.props.items.some((entry: any) => entry?.id === SESSION_ROW_ACCOUNT_MENU_ITEM_ID));
        expect(menu).toBeDefined();

        const accountItem = menu!.props.items.find((entry: any) => entry.id === SESSION_ROW_ACCOUNT_MENU_ITEM_ID);
        expect(accountItem.submenu.items.map((entry: any) => entry.id)).toEqual([
            'terminal:auto',
            'terminal:profile:openai-codex:work',
            'terminal:native',
            'terminal:manage:codex',
        ]);

        await act(async () => {
            menu!.props.onSelect('terminal:profile:openai-codex:work');
        });
        expect(onNativeContextMenuOpenChange).toHaveBeenCalledWith(false);
        expect(testState.assignTerminalSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'sess_codex_mobile',
            serverId: 'server_mobile',
            active: false,
            agentId: 'codex',
            assignment: expect.objectContaining({
                v: 1,
                mode: 'profile',
                serviceId: 'openai-codex',
                profileId: 'work',
            }),
        }));
    });
});
