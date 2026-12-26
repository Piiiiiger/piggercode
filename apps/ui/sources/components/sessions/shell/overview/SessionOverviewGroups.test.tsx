import React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { builtInThemeSkin } from '@/dev/testkit/fixtures/themeSkinFixtures';
import { STANDARD_THEME_SKIN, type ThemeSkin } from '@/theme/skins/themeSkin';
import { ThemeSkinContext } from '@/theme/skins/ThemeSkinContext';

import type { SessionListRowPresentationSettings } from '../row/sessionListRowModelTypes';
import { installSessionShellCommonModuleMocks } from '../sessionShellTestHelpers';
import { MINUTE, overviewTestRow, overviewTestSession } from './sessionOverview.testkit';
import type { SessionOverviewRowProps } from './SessionOverviewGroups';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let deviceType: 'phone' | 'tablet' = 'tablet';
let platformOs: 'web' | 'ios' = 'web';

vi.mock('react-native-reanimated', () => ({ default: { View: 'Animated.View' } }));
vi.mock('react-native-gesture-handler', () => ({
    Swipeable: 'Swipeable',
    GestureDetector: (props: { children: React.ReactNode }) => React.createElement('GestureDetector', null, props.children),
}));
// The row's drag machinery is a gesture boundary; these rows do not drag.
vi.mock('../useSessionInlineDrag', () => ({ useSessionInlineDrag: () => ({ gesture: {}, animatedStyle: {} }) }));
installSessionShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({ Platform: { get OS() { return platformOs; } } as never });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key: string, params?: Record<string, unknown>) => params ? `${key}(${Object.values(params).join(',')})` : key,
        });
    },
    storage: async (importOriginal) => importOriginal(),
});
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: any) => React.createElement('DropdownMenu', props),
}));
vi.mock('@/agents/registry/AgentIcon', () => ({ AgentIcon: 'AgentIcon' }));
vi.mock('@/agents/catalog/catalog', () => ({
    DEFAULT_AGENT_ID: 'codex',
    getAgentCore: (agentId: string) => ({ displayNameKey: `agentInput.agent.${agentId}`, resume: { vendorResumeIdField: null } }),
    getAgentPickerIconScale: () => 1,
    getAgentTile: (agentId: string) => ({ fill: `fill of ${agentId}`, logo: `logo of ${agentId}` }),
    resolveAgentIdFromFlavor: () => null,
}));
vi.mock('@/hooks/session/useNavigateToSession', () => ({ useNavigateToSession: () => vi.fn() }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/responsive')>(),
    useDeviceType: () => deviceType,
    useIsTablet: () => deviceType === 'tablet',
}));

const NOW = 1_800_000_000_000;

const SETTINGS: SessionListRowPresentationSettings = {
    currentUserId: 'u1',
    density: 'compact',
    compact: true,
    compactMinimal: false,
    identityDisplay: 'agentLogo',
    activeColorMode: 'activityAndAttention',
    workingIndicatorMode: 'spinner',
    workingTextMode: 'static',
    statusColors: { connected: '#1', connecting: '#2', actionRequired: '#3', disconnected: '#4', error: '#5', default: '#6' },
    hideInactiveSessions: false,
    showServerBadge: false,
    showPinnedServerBadge: false,
    agentActivityCountEnabled: false,
    tagsEnabled: true,
    sessionTagsByKey: {},
    allKnownTags: [],
    pinnedSessionKeys: [],
    attentionStandingEnabled: false,
    attentionStandingPolicy: { defaultStanding: false, overridesBySessionKey: {} },
    // The list names machines, and only of the rows it shows: a group's row must not depend on either.
    hasMultipleMachines: true,
    reachableSessionDisplayByKey: {},
    folderViewEnabled: true,
    relativeNowMs: NOW,
    runtimeNowMs: NOW,
};

const openChange = vi.fn();
const ROW_PROPS: SessionOverviewRowProps = {
    activeServerId: 'server-1',
    dataActive: true,
    folderViewEnabled: true,
    getRowNativeContextMenuOpenChangeHandler: (sessionKey) => (next) => openChange(sessionKey, next),
    getRowSetTagsHandler: () => () => {},
    getRowTogglePinnedHandler: () => () => {},
    nativeContextMenuSessionKey: null,
    onDragCancel: () => {},
    onDropResult: () => {},
    overlayShared: {} as never,
    resolveDropResult: () => ({}) as never,
    rowStoreSubscriptionMode: 'all' as never,
};

const waiting = { hasPendingPermissionRequests: true, latestTurnStatus: 'in_progress' as const };

function session(id: string, minutesAgo: number, fields: Partial<SessionListRenderableSession> = {}) {
    return overviewTestSession(id, NOW, {
        meaningfulActivityAt: NOW - minutesAgo * MINUTE,
        metadata: { name: `Title of ${id}`, path: '/home/u/code/piggercode', homeDir: '/home/u', host: 'vm', flavor: 'claude' } as never,
        ...(fields.latestTurnStatus === 'in_progress' ? { latestTurnStatusObservedAt: NOW } : null),
        ...fields,
    });
}

function read(node: ReactTestInstance | string): string {
    return typeof node === 'string' ? node : node.children.map(read).join('');
}

async function renderGroups(
    sessions: ReadonlyArray<SessionListRenderableSession>,
    props: Readonly<{ collapsedKeys?: Record<string, boolean>; pathname?: string; rowProps?: Partial<SessionOverviewRowProps>; skin?: ThemeSkin }> = {},
) {
    const { SessionOverviewGroups } = await import('./SessionOverviewGroups');
    const { storage } = await import('@/sync/domains/state/storageStore');
    storage.setState({ sessionListRenderables: Object.fromEntries(sessions.map((entry) => [entry.id, entry])) } as never);
    const candidateRows = sessions.map(overviewTestRow);
    const onToggleCollapsed = vi.fn();
    const element = (next: typeof props) => (
        <ThemeSkinContext.Provider value={next.skin ?? STANDARD_THEME_SKIN}>
            <SessionOverviewGroups
                candidateRows={candidateRows}
                collapsedKeys={next.collapsedKeys ?? {}}
                machinesById={{}}
                onToggleCollapsed={onToggleCollapsed}
                pathname={next.pathname ?? '/'}
                rowProps={{ ...ROW_PROPS, ...next.rowProps }}
                selectable
                settings={SETTINGS}
                workspaceLabelsV1={{}}
            />
        </ThemeSkinContext.Provider>
    );
    const screen = await renderScreen(element(props));
    const text = (testID: string) => {
        const node = screen.findByTestId(testID);
        return node ? read(node) : null;
    };
    return {
        screen,
        onToggleCollapsed,
        text,
        header: (group: string) => text(`session-overview-header-${group}`),
        /** The titles of a group's rows, in order. */
        rows: (group: string) => {
            const node = screen.findByTestId(`session-overview-group-${group}`);
            return node ? Array.from(read(node).matchAll(/Title of ([\w-]+?)(?=project|status|agentInput|time|$|\W)/g), (match) => match[1]) : null;
        },
        update: async (next: typeof props) => { await act(async () => { await screen.update(element(next)); }); },
    };
}

describe('SessionOverviewGroups', () => {
    beforeEach(() => {
        deviceType = 'tablet';
        platformOs = 'web';
        openChange.mockClear();
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    });
    afterEach(async () => {
        vi.useRealTimers();
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.setState({ sessionListRenderables: {} } as never);
        await standardCleanup();
    });

    it('shows a title with the number of sessions over each group that holds one, and no other group', async () => {
        const groups = await renderGroups([
            session('asks', 4, waiting),
            session('quiet', 2),
            session('older', 90),
        ]);

        expect(groups.header('needsYou')).toBe('sessionsList.attentionSectionTitle1');
        expect(groups.header('working')).toBeNull();
        expect(groups.header('idle')).toBe('sessionsList.idleSectionTitle2');
        expect(groups.text('session-overview-line-asks')).toContain('Title of asks');
        expect(groups.text('session-overview-second-line-asks')).toBe('status.permissionRequired · agentInput.agent.claude · piggercode');
        expect(groups.text('session-overview-line-quiet')).toContain('Title of quiet');
    });

    it('shows five of a long group, and more of them on request', async () => {
        const groups = await renderGroups(Array.from({ length: 28 }, (_, index) => session(`ask${index}`, index + 1, waiting)));
        const shown = () => Array.from({ length: 28 }, (_, index) => groups.text(`session-overview-line-ask${index}`) !== null).filter(Boolean).length;

        expect(groups.header('needsYou')).toBe('sessionsList.attentionSectionTitle28');
        expect(shown()).toBe(5);
        expect(groups.text('session-overview-more-needsYou')).toBe('sessionsList.overviewShowMore(20)');

        await groups.screen.pressByTestIdAsync('session-overview-more-needsYou');
        expect(shown()).toBe(25);
        expect(groups.text('session-overview-more-needsYou')).toBe('sessionsList.overviewShowMore(3)');

        await groups.screen.pressByTestIdAsync('session-overview-more-needsYou');
        expect(shown()).toBe(28);
        expect(groups.text('session-overview-more-needsYou')).toBeNull();
    });

    it('counts every idle session in the title, also those it does not list at first', async () => {
        const groups = await renderGroups(Array.from({ length: 7 }, (_, index) => session(`quiet${index}`, index + 1)));

        expect(groups.header('idle')).toBe('sessionsList.idleSectionTitle7');
        expect(groups.text('session-overview-line-quiet4')).not.toBeNull();
        expect(groups.text('session-overview-line-quiet5')).toBeNull();
        expect(groups.text('session-overview-more-idle')).toBe('sessionsList.overviewShowMore(2)');
    });

    it('folds a group on its title, which keeps saying how many it holds', async () => {
        const groups = await renderGroups(Array.from({ length: 7 }, (_, index) => session(`ask${index}`, index + 1, waiting)));
        await groups.screen.pressByTestIdAsync('session-overview-header-needsYou');
        expect(groups.onToggleCollapsed).toHaveBeenCalledWith('overview:needs-you');

        await groups.update({ collapsedKeys: { 'overview:needs-you': true } });
        expect(groups.header('needsYou')).toBe('sessionsList.attentionSectionTitle7');
        expect(groups.screen.findByTestId('session-overview-header-needsYou')?.props.accessibilityState).toEqual({ expanded: false });
        expect(groups.text('session-overview-line-ask0')).toBeNull();
        expect(groups.text('session-overview-more-needsYou')).toBeNull();
    });

    it('marks the open session in its group', async () => {
        const groups = await renderGroups([session('open', 2), session('other', 5)], { pathname: '/session/open' });
        const selected = (id: string) => groups.screen.findByTestId(`session-list-item-${id}`)?.props.accessibilityState?.selected
            ?? groups.screen.findByTestId(`session-list-item-${id}`)?.props['aria-selected'];

        expect(selected('open')).toBe(true);
        expect(selected('other')).not.toBe(true);
    });

    it('stands the rows of each group in a frame of its colour in the terminal skin, folded a line behind its title only', async () => {
        const skin = builtInThemeSkin('terminalDark');
        const { needsYou, idle } = skin.sessionList!.sections;
        const sessions = [session('asks', 4, waiting), session('quiet', 2)];
        const frame = (groups: Awaited<ReturnType<typeof renderGroups>>, group: string) => {
            const node = groups.screen.findByTestId(`session-overview-frame-${group}`)!;
            return { style: Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean)), text: read(node) };
        };

        const groups = await renderGroups(sessions);
        expect(frame(groups, 'needsYou').style).toEqual({});
        expect(frame(groups, 'needsYou').text).toContain('Title of asks');
        const row = groups.screen.findByTestId('session-list-item-asks');

        await groups.update({ skin });
        expect(frame(groups, 'needsYou').style).toMatchObject({ borderLeftColor: needsYou.color, borderBottomWidth: 1 });
        expect(frame(groups, 'idle').style).toMatchObject({ borderLeftColor: idle.color, borderBottomWidth: 1 });
        // A change of the theme mounts no row again.
        expect(groups.screen.findByTestId('session-list-item-asks')).toBe(row);

        await groups.update({ skin, collapsedKeys: { 'overview:needs-you': true } });
        expect(frame(groups, 'needsYou')).toMatchObject({ text: '', style: { borderTopWidth: 1, borderBottomWidth: 0, borderLeftWidth: 0 } });
    });

    it('opens the long-press menu of the row in the group, not the one of the same session in its folder', async () => {
        deviceType = 'phone';
        platformOs = 'ios';
        const menuOpen = (groups: Awaited<ReturnType<typeof renderGroups>>) => groups.screen.root
            .findAll((node) => String(node.type) === 'DropdownMenu' && node.props.open === true).length > 0;
        const groups = await renderGroups([session('quiet', 2)], { rowProps: { nativeContextMenuSessionKey: 'server-1:quiet' } });
        expect(menuOpen(groups)).toBe(false);

        await groups.update({ rowProps: { nativeContextMenuSessionKey: 'overview:server-1:quiet' } });
        expect(menuOpen(groups)).toBe(true);
    });
});
