import React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { installAgentAssetLoader } from '@/dev/testkit/mocks/agentAssets';
import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';
import { builtInThemeSkin } from '@/dev/testkit/fixtures/themeSkinFixtures';
import { STANDARD_THEME_SKIN } from '@/theme/skins/themeSkin';
import { ThemeSkinContext } from '@/theme/skins/ThemeSkinContext';
import { peekTempData, type NewSessionData } from '@/utils/sessions/tempDataStore';

import { MINUTE, overviewTestSession } from './overview/sessionOverview.testkit';
import { clearSessionListHeaderFilterRetentionForTests } from './search/useSessionListHeaderFilterRetention';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const push = vi.hoisted(() => vi.fn());

// The list, its groups and its rows are real; the store holds the sessions.
installSessionShellCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { push } }).module;
    },
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        const { createCapturingFlatListMock } = await import('@/dev/testkit/mocks/flashList');
        return createReactNativeWebMock({ FlatList: createCapturingFlatListMock().module.FlatList });
    },
    storage: async (importOriginal) => importOriginal(),
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string) => key });
    },
});
vi.mock('react-native-safe-area-context', async (importOriginal) => ({
    ...await importOriginal<typeof import('react-native-safe-area-context')>(),
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});
vi.mock('@/hooks/server/useEffectiveServerSelection', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/hooks/server/useEffectiveServerSelection')>(),
    useResolvedActiveServerSelection: () => ({
        enabled: true,
        presentation: 'grouped',
        activeServerId: 'server-1',
        allowedServerIds: ['server-1'],
    }),
}));
vi.mock('@/agents/registry/AgentIcon', () => ({ AgentIcon: 'AgentIcon' }));
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: any) => React.createElement('DropdownMenu', props, props.trigger?.({ open: false, toggle: () => {} }) ?? null),
}));

const NOW = 1_800_000_000_000;
const HOME_FOLDER = 'explorer:server-1:m1:/home/u';
const CODE_FOLDER = 'explorer:server-1:m1:/home/u/code';

function session(id: string, flavor: 'claude' | 'codex', fields: Parameters<typeof overviewTestSession>[2] = {}) {
    return overviewTestSession(id, NOW, {
        meaningfulActivityAt: NOW - 5 * MINUTE,
        metadata: { name: `Title of ${id}`, path: '/home/u/code', homeDir: '/home/u', host: 'vm', machineId: 'm1', flavor } as never,
        ...fields,
    });
}

const SESSIONS = [
    session('claude-quiet', 'claude'),
    session('codex-asks', 'codex', { createdAt: NOW - 10 * MINUTE, hasPendingPermissionRequests: true, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: NOW }),
];

async function renderList(skin = STANDARD_THEME_SKIN) {
    const { SessionsListContent } = await import('./SessionsList');
    const { useSessionListSearch } = await import('./sessionListSearchHost');
    const { storage } = await import('@/sync/domains/state/storageStore');
    storage.setState({
        sessionListRenderables: Object.fromEntries(SESSIONS.map((entry) => [entry.id, entry])),
        sessions: Object.fromEntries(SESSIONS.map((entry) => [entry.id, entry])),
        isDataReady: true,
        machines: { m1: createMachineFixture({ id: 'm1', activeAt: NOW, metadata: { host: 'vm', platform: 'linux', homeDir: '/home/u' } as never }) },
    } as never);
    const data: SessionListViewItem[] = [
        { type: 'header', headerKind: 'sessions', title: 'Sessions', groupKey: 'sessions', serverId: 'server-1' } as never,
        ...SESSIONS.map((entry) => ({ type: 'session', serverId: 'server-1', groupKey: 'sessions', session: entry }) as never),
    ];
    let openSearch: ReturnType<typeof useSessionListSearch> = null;
    const Bar = () => {
        openSearch = useSessionListSearch();
        return null;
    };
    const element = (activeSkin: typeof skin) => (
        <ThemeSkinContext.Provider value={activeSkin}>
            <Bar />
            <SessionsListContent
                storageKind="all"
                data={data}
                pathname="/"
                surfaceOwnership={{ ownerKey: 'sidebar', visible: true, dataActive: true, interactive: true }}
            />
        </ThemeSkinContext.Provider>
    );
    const screen = await renderScreen(element(skin));
    /** The sessions whose rows stand in the folders, not in the groups. */
    const folderRows = () => screen.root
        .findAll((node) => /^session-list-item-/.test(node.props?.testID ?? '') && typeof node.type === 'string' && !inOverview(node))
        .map((node) => String(node.props.testID).slice('session-list-item-'.length));
    const folder = (key: string) => screen.findByTestId(`session-list-header:${key}`);
    return {
        screen,
        folder,
        folderRows,
        useSkin: async (next: typeof skin) => { await act(async () => { await screen.update(element(next)); }); },
        openSearch: async () => { await act(async () => { openSearch?.(); }); },
        search: async (text: string) => {
            await act(async () => { openSearch?.(); });
            await act(async () => { screen.findByTestId('session-list-search-input')?.props.onChangeText(text); });
        },
    };
}

function inOverview(node: ReactTestInstance): boolean {
    for (let parent = node.parent; parent; parent = parent.parent) {
        if (parent.props?.testID === 'session-list-overview') return true;
    }
    return false;
}

describe('SessionsList with the groups above the explorer', () => {
    beforeEach(async () => {
        await installAgentAssetLoader();
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
        push.mockClear();
        clearSessionListHeaderFilterRetentionForTests();
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().applyLocalSettings({ sessionListAgentFilterV1: 'claude', sessionListExplorerModeV1: 'sessions' } as never);
    });
    afterEach(() => {
        vi.useRealTimers();
        standardCleanup();
    });

    it('groups the sessions of every agent above the folders, which show the picked one', async () => {
        const { folderRows, screen } = await renderList();

        expect(screen.findByTestId('session-overview-line-codex-asks')).not.toBeNull();
        expect(screen.findByTestId('session-overview-line-claude-quiet')).not.toBeNull();
        expect(folderRows()).toEqual(['claude-quiet']);
        // The folders' title row picks the agent.
        expect(screen.findByTestId('session-list-agent-picker')).not.toBeNull();
    });

    it.each(['terminalDark', 'floatingDark'] as const)('draws the box of the explorer in %s around every row, open under its title where that has a line, and closed under the last one, without mounting a row again', async (presetId) => {
        const skin = builtInThemeSkin(presetId);
        const { cell, titleLine } = skin.sessionList!.explorer;
        const { folder, folderRows, screen, useSkin } = await renderList();
        const style = (node: ReactTestInstance | null) => Object.assign({}, ...[node?.props.style].flat(Infinity).filter(Boolean));
        /** The piece of the box around a row, found from the row. */
        const piece = (node: ReactTestInstance | null) => {
            for (let parent = node?.parent ?? null; parent; parent = parent.parent) {
                if (parent.props?.testID === 'session-explorer-frame-row' && typeof parent.type === 'string') return style(parent);
            }
            return null;
        };
        const quietRow = () => screen.root.findAll((node) => (
            node.props?.testID === 'session-list-item-claude-quiet' && typeof node.type === 'string' && !inOverview(node)
        ))[0] ?? null;
        expect(folderRows()).toEqual(['claude-quiet']);
        expect(piece(quietRow())).toEqual({});
        expect(screen.findByTestId('session-explorer-frame-title')).toBeNull();
        const row = quietRow();

        await useSkin(skin);
        const pieces = screen.root.findAll((node) => node.props?.testID === 'session-explorer-frame-row' && typeof node.type === 'string').map(style);
        expect(pieces.length).toBeGreaterThan(2);
        for (const each of pieces) expect(each).toMatchObject({ borderLeftWidth: 1, borderRightWidth: 1, borderColor: cell.borderColor });
        // Open under the title that has a line behind it; closed under the last row, and only there.
        expect(pieces.map((each) => Boolean(each.borderTopWidth))).toEqual(pieces.map((_, index) => index === 0 && !titleLine));
        expect(pieces.map((each) => Boolean(each.borderBottomWidth))).toEqual(pieces.map((_, index) => index === pieces.length - 1));
        expect(screen.findByTestId('session-explorer-frame-title') !== null).toBe(titleLine !== null);
        expect(piece(folder(CODE_FOLDER))).not.toBeNull();
        expect(quietRow()).toBe(row);
    });

    it('tells the list that the first and the last row of the explorer are higher than others of their kind can be', async () => {
        const { screen } = await renderList(builtInThemeSkin('terminalDark'));
        const list = screen.root.findAll((node) => String(node.type) === 'FlatList' && Array.isArray(node.props.data))[0]!;
        const { data, getItemType } = list.props as { data: SessionListViewItem[]; getItemType: (item: SessionListViewItem, index: number) => string };
        const types = data.map((item, index) => getItemType(item, index));
        const [first, ...others] = types.slice(1);
        const last = others.pop();

        expect(others.length).toBeGreaterThan(0);
        expect(types.filter((type) => type === first)).toHaveLength(1);
        expect(types.filter((type) => type === last)).toHaveLength(1);
    });

    it('puts the groups away while the user searches, which looks through every agent', async () => {
        const { folderRows, openSearch, screen } = await renderList();
        await openSearch();

        expect(screen.findByTestId('session-list-overview')).toBeNull();
        expect(screen.findByTestId('session-list-agent-picker')).toBeNull();
        await act(async () => { screen.findByTestId('session-list-search-input')?.props.onChangeText('codex-asks'); });
        expect(folderRows()).toEqual(['codex-asks']);

        await screen.pressByTestIdAsync('session-list-search-clear');
        expect(screen.findByTestId('session-list-overview')).not.toBeNull();
        expect(folderRows()).toEqual(['claude-quiet']);
    });

    it('has no groups in the Files view, and leaves it for a search', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().applyLocalSettings({ sessionListExplorerModeV1: 'files' } as never);
        const { openSearch, screen } = await renderList();
        expect(screen.findByTestId('session-list-overview')).toBeNull();
        expect(screen.findByTestId('session-list-agent-picker')).toBeNull();

        await openSearch();
        expect(storage.getState().localSettings.sessionListExplorerModeV1).toBe('sessions');
        expect(screen.findByTestId('session-list-search-input')).not.toBeNull();
    });

    it('shows every file folder whatever was searched for, and the search again with the sessions', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { folder, folderRows, search, screen } = await renderList();
        const showView = async (mode: 'files' | 'sessions') => {
            await act(async () => { storage.getState().applyLocalSettings({ sessionListExplorerModeV1: mode } as never); });
        };
        await search('no-such-session');
        expect(folderRows()).toEqual([]);

        await showView('files');
        expect(screen.findByTestId('session-list-search-input')).toBeNull();
        expect(folder(HOME_FOLDER)).not.toBeNull();

        await showView('sessions');
        expect(screen.findByTestId('session-list-search-input')?.props.value).toBe('no-such-session');
        expect(folderRows()).toEqual([]);
    });

    it('starts a folder session with the last choices only of a session of the same agent', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().applySettingsLocal({ rememberLastProjectSessionSelections: true } as never);
        const { folder, search, screen } = await renderList();
        const startInFolder = async () => {
            push.mockClear();
            expect(folder(CODE_FOLDER)).not.toBeNull();
            await screen.pressByTestIdAsync(`session-list-header:${CODE_FOLDER}:new-session`);
            const params = push.mock.calls[0]?.[0]?.params ?? {};
            return { agent: params.agentType, choicesOf: params.dataId ? peekTempData<NewSessionData>(params.dataId)?.agentType : null };
        };
        expect(await startInFolder()).toEqual({ agent: 'claude', choicesOf: 'claude' });

        // A search looks through every agent, so the folder's newest session is Codex's; the agent picked is still Claude.
        await search('codex-asks');
        expect(await startInFolder()).toEqual({ agent: 'claude', choicesOf: null });
    });
});
