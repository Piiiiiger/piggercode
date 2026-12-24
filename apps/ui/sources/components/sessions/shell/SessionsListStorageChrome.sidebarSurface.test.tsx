import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import type { SessionListViewItem } from '@/sync/domains/state/storage';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routerState = vi.hoisted(() => ({
    push: vi.fn(),
}));
const state = vi.hoisted(() => ({ directSessions: true, layout: 'list' as 'list' | 'explorer' }));

installSessionShellCommonModuleMocks({
    router: async () => ({
        useRouter: () => routerState,
    }),
    featureEnabled: async () => ({
        useFeatureEnabled: (featureId: string) => featureId === 'sessions.direct' && state.directSessions,
    }),
    storage: async () => {
        const { createStorageModuleStub, createUseSettingMock } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({
            useSetting: createUseSettingMock({ fallback: (key) => (key === 'sessionListLayoutV1' ? state.layout : undefined) as never }),
        });
    },
    // The agent picker renders translated labels with parameters, which must stay strings.
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key: string) => key,
        });
    },
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

// Agent marks are SVG/image leaves the test renderer cannot draw.
vi.mock('@/agents/registry/AgentIcon', () => ({
    AgentIcon: (props: Record<string, unknown>) => React.createElement('AgentIcon', props),
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: Record<string, unknown>) => React.createElement('Item', props),
}));

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('ItemGroup', props, props.children),
}));

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return Object.assign({}, ...style.map((entry) => flattenStyle(entry)));
    }
    if (style && typeof style === 'object') return style as Record<string, unknown>;
    return {};
}

const SESSIONS = [
    { type: 'header', headerKind: 'sessions', title: 'Sessions', groupKey: 'sessions:s1', serverId: 's1' },
    { type: 'session', serverId: 's1', groupKey: 'g1', section: 'sessions', session: { id: 'a', updatedAt: 1, metadata: { flavor: 'codex' } } },
] as unknown as SessionListViewItem[];

async function renderChrome(data: ReadonlyArray<SessionListViewItem> | null, listShown: boolean) {
    const { SessionsListStorageChrome } = await import('./SessionsListStorageChrome');
    return renderScreen(<SessionsListStorageChrome data={data} listShown={listShown} />);
}

describe('SessionsListStorageChrome sidebar surface', () => {
    beforeEach(() => {
        state.directSessions = true;
        state.layout = 'list';
        routerState.push.mockClear();
    });

    it('offers only opening provider sessions, as a row, while there is no agent to pick', async () => {
        const screen = await renderChrome([], false);

        expect(screen.findByTestId('session-list-agent-picker')).toBeNull();
        const itemGroups = screen.findAllByType('ItemGroup' as never);
        expect(itemGroups).toHaveLength(1);
        expect(itemGroups[0]?.props.constrainToContentWidth).toBe(false);

        const browseContainerStyle = flattenStyle(itemGroups[0]?.props.style);
        expect(browseContainerStyle.marginTop).toBe(-4);
        expect(browseContainerStyle.maxWidth).toBeUndefined();
        expect(browseContainerStyle.backgroundColor).toBeUndefined();

        const browseSurfaceStyle = flattenStyle(itemGroups[0]?.props.containerStyle);
        expect(browseSurfaceStyle.backgroundColor).toBe('transparent');
        expect(browseSurfaceStyle.boxShadow).toBe('none');
        expect(browseSurfaceStyle.shadowOpacity).toBe(0);
        expect(browseSurfaceStyle.elevation).toBe(0);
    });

    it('is the agent picker with a browse button above the grouped list', async () => {
        const screen = await renderChrome(SESSIONS, true);

        expect(screen.findAllByType('ItemGroup' as never)).toHaveLength(0);
        expect(screen.findByTestId('session-list-agent-picker')).not.toBeNull();
        await screen.pressByTestIdAsync('session-list-browse-provider-sessions');
        expect(routerState.push).toHaveBeenCalledWith('/direct/browse');

        state.directSessions = false;
        const withoutProviderSessions = await renderChrome(SESSIONS, true);
        expect(withoutProviderSessions.findByTestId('session-list-agent-picker')).not.toBeNull();
        expect(withoutProviderSessions.findByTestId('session-list-browse-provider-sessions')).toBeNull();
    });

    it('stands above the folder explorer only when that is empty: its title row has the picker otherwise', async () => {
        state.layout = 'explorer';

        expect((await renderChrome(SESSIONS, true)).findByTestId('session-list-agent-picker')).toBeNull();
        expect((await renderChrome(null, false)).findAllByType('ItemGroup' as never)).toHaveLength(0);
        expect((await renderChrome(SESSIONS, false)).findByTestId('session-list-agent-picker')).not.toBeNull();
        expect((await renderChrome([], false)).findAllByType('ItemGroup' as never)).toHaveLength(1);
    });

    it('shows nothing when there is no agent to pick and provider sessions cannot be opened', async () => {
        state.directSessions = false;
        const screen = await renderChrome([], false);

        expect(screen.findByTestId('session-list-agent-picker')).toBeNull();
        expect(screen.findAllByType('ItemGroup' as never)).toHaveLength(0);
    });
});
