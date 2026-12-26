import React from 'react';
import { StyleSheet } from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { lightTheme } from '@/theme';
import { builtInThemeSkin } from '@/dev/testkit/fixtures/themeSkinFixtures';
import { STANDARD_THEME_SKIN, type ThemeSkin } from '@/theme/skins/themeSkin';
import { ThemeSkinContext } from '@/theme/skins/ThemeSkinContext';

import { MINUTE, overviewTestRow, overviewTestSession } from './overview/sessionOverview.testkit';
import type { SessionOverviewGroup } from './overview/sessionOverviewGroupIds';
import type { SessionListRowPresentationSettings } from './row/sessionListRowModelTypes';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let deviceType: 'phone' | 'tablet' = 'tablet';

vi.mock('react-native-reanimated', () => ({}));
vi.mock('react-native-gesture-handler', () => ({ Swipeable: 'Swipeable' }));
installSessionShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({ Platform: { OS: 'web' } });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key: string, params?: Record<string, unknown>) => params ? `${key}(${Object.values(params).join(',')})` : key,
        });
    },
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
const SESSION_ID = 's1';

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
    hasMultipleMachines: false,
    reachableSessionDisplayByKey: { [`server-1:${SESSION_ID}`]: { workspaceSubtitle: 'piggercode' } },
    folderViewEnabled: true,
    relativeNowMs: NOW,
    runtimeNowMs: NOW,
};

/** The row of a group, or of the explorer without one, drawn from the model the list builds for it; its texts in reading order. */
async function renderRow(
    group: SessionOverviewGroup | null,
    fields: Partial<SessionListRenderableSession>,
    settings: Partial<SessionListRowPresentationSettings> = {},
    { skin = STANDARD_THEME_SKIN, selected }: Readonly<{ skin?: ThemeSkin; selected?: boolean }> = {},
) {
    // Imported after the mocks, so the model and the row read the same texts.
    const { SessionItem } = await import('./SessionItem');
    const { toSessionOverviewRow } = await import('./overview/sessionOverviewGroups');
    const { buildSessionListRowModel } = await import('./row/buildSessionListRowModel');
    const renderable = overviewTestSession(SESSION_ID, NOW, {
        meaningfulActivityAt: NOW - 4 * MINUTE,
        metadata: { name: 'Fix the login', path: '/home/u/code/piggercode', homeDir: '/home/u', host: 'vm', flavor: 'claude' } as never,
        ...fields,
    });
    const rowModel = buildSessionListRowModel({
        item: group ? toSessionOverviewRow(overviewTestRow(renderable), group) : overviewTestRow(renderable),
        state: { renderable },
        isFirst: true,
        isLast: true,
        isSingle: true,
        settings: { ...SETTINGS, ...settings },
    });
    const screen = await renderScreen(
        <ThemeSkinContext.Provider value={skin}>
            <SessionItem session={renderable} serverId="server-1" rowModel={rowModel} selected={selected} onTogglePinned={() => {}} onSetTags={() => {}} />
        </ThemeSkinContext.Provider>,
    );
    const read = (node: ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(read).join('');
    const text = (testID: string) => {
        const node = screen.findByTestId(testID);
        return node ? read(node) : null;
    };
    return {
        screen,
        line: () => text(`session-overview-line-${SESSION_ID}`),
        second: () => text(`session-overview-second-line-${SESSION_ID}`),
        project: () => text(`session-overview-project-${SESSION_ID}`),
        time: () => text(`session-overview-time-${SESSION_ID}`),
        sign: () => screen.findByTestId(`session-overview-sign-${SESSION_ID}`),
        kind: (kind: string) => screen.findByTestId(`session-overview-sign-${kind}-${SESSION_ID}`),
        pig: () => screen.findByTestId(`session-overview-sign-spinner-${SESSION_ID}:pig`),
        pointer: () => screen.findByTestId(`session-list-pointer-${SESSION_ID}`),
        /** Its agent's logo on a tile, and the label with what it waits for. */
        tile: () => screen.findByTestId(`session-overview-tile-${SESSION_ID}`),
        reason: () => text(`session-overview-reason-${SESSION_ID}`),
        /** Every colour the row draws with: its texts, its mark and its buttons. */
        inks: () => [...new Set(screen.findByTestId(`session-list-item-${SESSION_ID}`)!.findAll((node) => typeof node.type === 'string').flatMap((node) => {
            const { color } = { ...StyleSheet.flatten(node.props.style as never) as Readonly<{ color?: string }>, ...(node.props.color ? { color: node.props.color } : null) };
            return color ? [color] : [];
        }))],
        /** The colours of everything its menus draw beside their words. */
        menuInks: () => screen.root.findAllByType('DropdownMenu' as never).map(({ props }) => [
            ...props.items.flatMap((item: DropdownMenuItem) => [item.icon, item.rightElement]),
            props.createItemDisplay?.('new').icon,
        ].flatMap((element) => element?.props.color ?? [])),
        hover: () => act(async () => {
            screen.root.findAll((node) => typeof node.type === 'string' && node.props.onPointerEnter)[0]!.props.onPointerEnter({});
        }),
        titleColor: () => {
            const title = screen.findByTestId(`session-overview-line-${SESSION_ID}`)?.findAll((node) => (
                node.children.length === 1 && node.children[0] === 'Fix the login'
            ))[0];
            return StyleSheet.flatten(title?.props.style as never as Readonly<{ color?: string }>)?.color;
        },
    };
}

const online = { presence: 'online' as const, activeAt: NOW - MINUTE / 4 };

describe('SessionItem as a row of the groups above the explorer', () => {
    beforeEach(() => {
        deviceType = 'tablet';
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    });
    afterEach(async () => {
        vi.useRealTimers();
        await standardCleanup();
    });

    it('says what a waiting session waits for, by which agent and where, under its title', async () => {
        const row = await renderRow('needsYou', { ...online, hasPendingPermissionRequests: true, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: NOW });

        expect(row.line()).toContain('Fix the login');
        expect(row.second()).toBe('status.permissionRequired · agentInput.agent.claude · piggercode');
        expect(row.kind('dot')).not.toBeNull();
        // Its project is in the second line, so it has no column of its own.
        expect(row.project()).toBeNull();
        expect(row.time()).toBe('time.minutesShort(4)');
    });

    it('gives a finished turn to review a check instead of the dot', async () => {
        const row = await renderRow('needsYou', { ...online, seq: 4, latestReadyEventSeq: 4, lastViewedSessionSeq: 1 });

        expect(row.second()).toContain('status.readyForReview');
        expect(row.kind('check')).not.toBeNull();
        expect(row.kind('dot')).toBeNull();
    });

    it('never fades what waits for the user, though its session is offline', async () => {
        const offline = { active: false, presence: NOW - 60 * MINUTE, activeAt: NOW - 60 * MINUTE, seq: 4, latestReadyEventSeq: 4 };

        const toReview = await renderRow('needsYou', { ...offline, lastViewedSessionSeq: 1 });
        expect(toReview.titleColor()).toBe(lightTheme.colors.text.primary);

        const failed = await renderRow('needsYou', {
            ...offline,
            latestTurnStatus: 'failed',
            latestTurnStatusObservedAt: NOW - 60 * MINUTE,
            lastRuntimeIssue: { kind: 'provider_error', message: 'boom' } as never,
        });
        expect(failed.titleColor()).toBe(lightTheme.colors.text.primary);

        const seen = await renderRow('idle', { ...offline, lastViewedSessionSeq: 4 });
        expect(seen.titleColor()).toBe(lightTheme.colors.text.tertiary);
    });

    it('names the state itself where the session status says something else', async () => {
        // A message that could not be delivered waits for the user while the session itself is only online.
        const row = await renderRow('needsYou', { ...online, pendingCount: 1, pendingBlockedCount: 1 } as never);

        expect(row.second()).toContain('status.actionRequired');
    });

    it('shows a running session on one line: its project and how long the turn has run', async () => {
        const row = await renderRow('working', { ...online, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: NOW - 12 * MINUTE - 51_000 });

        expect(row.second()).toBeNull();
        expect(row.project()).toBe('piggercode');
        expect(row.time()).toBe('12:51');
        expect(row.kind('spinner')).not.toBeNull();
        // With no words on the row, the mark says it to a screen reader.
        expect(row.sign()?.props.accessibilityLabel).toBe('status.running');
    });

    it('shows an idle session on one line, with its agent for a mark and how long ago it was used', async () => {
        const row = await renderRow('idle', { ...online, seq: 4, latestReadyEventSeq: 4, lastViewedSessionSeq: 4 });

        expect(row.second()).toBeNull();
        expect(row.project()).toBe('piggercode');
        expect(row.time()).toBe('time.minutesShort(4)');
        expect(row.kind('agent')).not.toBeNull();

        const noLogo = await renderRow('idle', online, { identityDisplay: 'none' });
        expect(noLogo.kind('agent')).toBeNull();
        expect(noLogo.kind('idle')).not.toBeNull();
    });

    it.each([
        ['needsYou', { ...online, hasPendingPermissionRequests: true, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: NOW }],
        ['working', { ...online, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: NOW }],
        ['idle', { ...online, seq: 4, latestReadyEventSeq: 4, lastViewedSessionSeq: 4 }],
    ] as const)('draws all of an open %s session in the one colour that reads on its fill', async (group, fields) => {
        const skin = builtInThemeSkin('terminalDark');
        const { ink } = skin.sessionList!.selected;

        const open = await renderRow(group, fields, {}, { skin, selected: true });
        expect(open.inks()).toEqual([ink]);
        await open.hover();
        expect(open.inks()).toEqual([ink]);

        const closed = await renderRow(group, fields, {}, { skin });
        expect(closed.inks()).not.toContain(ink);
        expect(closed.inks().length).toBeGreaterThan(1);
    });

    it('gives every row its second line on a phone', async () => {
        deviceType = 'phone';
        const running = await renderRow('working', { ...online, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: NOW - 42_000 });
        expect(running.second()).toBe('status.running · agentInput.agent.claude · piggercode');
        expect(running.project()).toBeNull();
        expect(running.time()).toBe('0:42');

        const seen = await renderRow('idle', { ...online, seq: 4, latestReadyEventSeq: 4, lastViewedSessionSeq: 4 });
        expect(seen.second()).toBe('status.reviewed · agentInput.agent.claude · piggercode');

        const quiet = await renderRow('idle', online);
        expect(quiet.second()).toBe('agentInput.agent.claude · piggercode');
    });

    it('says what the work is when no turn runs', async () => {
        deviceType = 'phone';
        const row = await renderRow('working', {
            ...online,
            latestTurnStatus: 'completed',
            runtimeActivityState: 'active',
            runtimeActivityActiveCount: 2,
            runtimeActivityObservedAt: NOW,
        } as never);

        expect(row.second()).toContain('status.backgroundActive(2)');
        // Its last activity is not how long the work has run.
        expect(row.time()).toBeNull();
    });
});

describe('SessionItem as a row of the groups in a skin that leads it with its agent', () => {
    beforeEach(() => {
        deviceType = 'tablet';
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    });
    afterEach(async () => {
        vi.useRealTimers();
        await standardCleanup();
    });
    const running = { ...online, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: NOW - 12 * MINUTE - 51_000 } as const;

    it.each(['tablet', 'phone'] as const)('says what a waiting session waits for on a label at the end of its row on a %s', async (device) => {
        deviceType = device;
        const row = await renderRow('needsYou', { ...running, hasPendingPermissionRequests: true }, {}, { skin: builtInThemeSkin('floatingDark') });

        expect(row.tile()).not.toBeNull();
        expect(row.reason()).toBe('status.permissionRequired');
        // Said once: neither under the title nor by a mark.
        expect(row.second()).toBe('agentInput.agent.claude · piggercode');
        expect(row.sign()).toBeNull();
        expect(row.time()).toBe('time.minutesShort(4)');
        expect(row.line()).toBe('Fix the login');
    });

    it('turns a ring around the agent of a running session, or shows the running mark beside its time', async () => {
        const ringed = await renderRow('working', running, {}, { skin: builtInThemeSkin('floatingDark') });
        expect(ringed.kind('ring')).not.toBeNull();
        expect(ringed.sign()).toBeNull();
        expect(ringed.tile()?.props.accessibilityLabel).toBe('status.running');
        expect(ringed.second()).toBe('agentInput.agent.claude · piggercode');
        expect(ringed.time()).toBe('12:51');

        const marked = await renderRow('working', running, {}, { skin: builtInThemeSkin('boldDark') });
        expect(marked.kind('ring')).toBeNull();
        expect(marked.kind('spinner')).not.toBeNull();
        expect(marked.sign()?.props.accessibilityLabel).toBe('status.running');
        expect(marked.tile()?.props.accessibilityLabel).toBeUndefined();
    });

    it('lets the pig walk before a running session in a skin that has it for a mark, and points at the open one', async () => {
        const skin = builtInThemeSkin('pixelDark');
        const open = await renderRow('working', running, {}, { skin, selected: true });
        expect(open.pig()).not.toBeNull();
        expect(open.sign()?.props.accessibilityLabel).toBe('status.running');
        expect(open.pointer()).not.toBeNull();

        const closed = await renderRow('working', running, {}, { skin });
        expect(closed.pointer()).toBeNull();
        const usual = await renderRow('working', running, {}, { selected: true });
        expect(usual.kind('spinner')).not.toBeNull();
        expect(usual.pig()).toBeNull();
        expect(usual.pointer()).toBeNull();
    });

    it('shows an idle session on one line, its agent for a mark whatever the list shows elsewhere', async () => {
        const row = await renderRow('idle', { ...online, seq: 4, latestReadyEventSeq: 4, lastViewedSessionSeq: 4 }, { identityDisplay: 'none' }, { skin: builtInThemeSkin('floatingDark') });

        expect(row.tile()).not.toBeNull();
        expect(row.sign()).toBeNull();
        expect(row.second()).toBeNull();
        expect(row.project()).toBe('piggercode');
        expect(row.time()).toBe('time.minutesShort(4)');
        // With no words on the row, the tile says it to a screen reader.
        expect(row.tile()?.props.accessibilityLabel).toBe('status.reviewed');
    });

    it('puts the actions of the row under the mouse in the place of its label and time', async () => {
        const row = await renderRow('needsYou', { ...running, hasPendingPermissionRequests: true }, {}, { skin: builtInThemeSkin('floatingDark') });
        await row.hover();

        expect(row.reason()).toBeNull();
        expect(row.time()).toBeNull();
        expect(row.tile()).not.toBeNull();
        expect(row.second()).toBe('agentInput.agent.claude · piggercode');
    });
});

describe('SessionItem as a session of the explorer', () => {
    it.each([
        ['waits', { density: 'compact' }, { hasPendingPermissionRequests: true }],
        ['runs', { density: 'compact' }, {}],
        ['runs, in one line', { density: 'minimal', compactMinimal: true }, {}],
    ] as const)('draws all of an open session that %s in the one colour that reads on its fill', async (_name, size, fields) => {
        const skin = builtInThemeSkin('terminalDark');
        const { ink } = skin.sessionList!.selected;
        const turn = { latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: NOW, ...fields } as const;

        const open = await renderRow(null, turn, size, { skin, selected: true });
        expect(open.inks()).toEqual([ink]);
        await open.hover();
        expect(open.inks()).toEqual([ink]);
        expect((await renderRow(null, turn, size, { skin })).inks()).not.toContain(ink);
    });

    it('gives the menus of an open session the colours that read on a menu, not the one for its fill', async () => {
        const tagged = { sessionTagsByKey: { [`server-1:${SESSION_ID}`]: ['work'] }, allKnownTags: ['work', 'home'] };
        const skin = builtInThemeSkin('pixelLight');
        const open = await renderRow(null, {}, tagged, { skin, selected: true });
        await open.hover();
        const [tags, more] = open.menuInks();

        // The check of the tag it has, and the plus of a new one.
        expect(tags).toEqual([lightTheme.colors.text.secondary, lightTheme.colors.text.secondary]);
        expect(more!.length).toBeGreaterThan(0);
        expect(more).not.toContain(skin.sessionList!.selected.ink);
    });

    /** The row, from the edge of the list to what stands on it. */
    const measure = async (skin: ThemeSkin, settings: Partial<SessionListRowPresentationSettings> = {}) => {
        const { screen } = await renderRow(null, {}, settings, { skin, selected: true });
        const row = screen.findByTestId(`session-list-item-${SESSION_ID}`)!;
        const style = (node: ReactTestInstance) => StyleSheet.flatten(node.props.style as never) as Readonly<Record<string, number | undefined>> ?? {};
        let space = 0;
        for (let node: ReactTestInstance | null = row; node; node = node.parent) {
            if (typeof node.type === 'string') space += style(node).marginLeft ?? 0;
        }
        const { borderLeftWidth = 0, paddingLeft = 0, height } = style(row);
        return { space, height, words: space + borderLeftWidth + paddingLeft };
    };

    it('fills the explorer from side to side in a skin of filled lines, its words still under their folder', async () => {
        const usual = await measure(STANDARD_THEME_SKIN);
        expect(usual.space).toBeGreaterThan(0);

        expect(await measure(builtInThemeSkin('terminalDark'))).toMatchObject({ space: 0, words: usual.words });
        // The same where the rows stand in a box and keep some room from its edge.
        const { rowMargin } = builtInThemeSkin('floatingDark').sessionList!.explorer;
        expect(rowMargin).toBeGreaterThan(0);
        expect(await measure(builtInThemeSkin('floatingDark'))).toMatchObject({ space: rowMargin, words: usual.words });
    });

    it('stands closer under a mouse in that skin, and keeps the size chosen for the list', async () => {
        const skin = builtInThemeSkin('terminalDark');
        const sizes = [
            { density: 'default', compact: false, compactMinimal: false },
            { density: 'compact', compact: true, compactMinimal: false },
            { density: 'minimal', compact: true, compactMinimal: true },
        ] as const;
        for (const size of sizes) {
            const usual = (await measure(STANDARD_THEME_SKIN, size)).height!;
            const skinned = (await measure(skin, size)).height!;
            expect(skinned < usual, size.density).toBe(size.density !== 'default');
        }
    });
});
