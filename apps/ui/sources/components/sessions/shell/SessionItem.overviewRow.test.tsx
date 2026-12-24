import React from 'react';
import { StyleSheet } from 'react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { lightTheme } from '@/theme';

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

/** The row of a group, drawn from the model the list builds for it; its texts in reading order. */
async function renderRow(
    group: SessionOverviewGroup,
    fields: Partial<SessionListRenderableSession>,
    settings: Partial<SessionListRowPresentationSettings> = {},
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
        item: toSessionOverviewRow(overviewTestRow(renderable), group),
        state: { renderable },
        isFirst: true,
        isLast: true,
        isSingle: true,
        settings: { ...SETTINGS, ...settings },
    });
    const screen = await renderScreen(<SessionItem session={renderable} serverId="server-1" rowModel={rowModel} onTogglePinned={() => {}} />);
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

        const seen = await renderRow('recent', { ...offline, lastViewedSessionSeq: 4 });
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

    it('shows a recent session on one line, with its agent for a mark and how long ago it was used', async () => {
        const row = await renderRow('recent', { ...online, seq: 4, latestReadyEventSeq: 4, lastViewedSessionSeq: 4 });

        expect(row.second()).toBeNull();
        expect(row.project()).toBe('piggercode');
        expect(row.time()).toBe('time.minutesShort(4)');
        expect(row.kind('agent')).not.toBeNull();

        const noLogo = await renderRow('recent', online, { identityDisplay: 'none' });
        expect(noLogo.kind('agent')).toBeNull();
        expect(noLogo.kind('idle')).not.toBeNull();
    });

    it('gives every row its second line on a phone', async () => {
        deviceType = 'phone';
        const running = await renderRow('working', { ...online, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: NOW - 42_000 });
        expect(running.second()).toBe('status.running · agentInput.agent.claude · piggercode');
        expect(running.project()).toBeNull();
        expect(running.time()).toBe('0:42');

        const seen = await renderRow('recent', { ...online, seq: 4, latestReadyEventSeq: 4, lastViewedSessionSeq: 4 });
        expect(seen.second()).toBe('status.reviewed · agentInput.agent.claude · piggercode');

        const quiet = await renderRow('recent', online);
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
