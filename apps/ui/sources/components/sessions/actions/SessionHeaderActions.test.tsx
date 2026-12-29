import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY,
    SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY,
    type SessionAuditDiscussionSummaryV1,
} from '@piggercode/protocol';

import { AppPaneProvider, useAppPaneContext } from '@/components/appShell/panes/AppPaneProvider';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { getSessionReviewSection } from '@/components/sessions/panes/sessionPaneActions';
import { createSessionFixture, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const environment = vi.hoisted(() => ({
    deviceType: 'tablet' as 'phone' | 'tablet',
    terminalFeature: true,
    toggleAudit: vi.fn(async () => true),
}));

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
vi.mock('@/utils/platform/responsive', () => ({
    useDeviceType: () => environment.deviceType,
    useIsTablet: () => environment.deviceType === 'tablet',
}));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (id: string) => id === 'terminal.embeddedPty' && environment.terminalFeature,
}));
// Asks the session's machine.
vi.mock('@/components/sessions/auditDiscussion/toggleSessionAuditEnabled', () => ({ toggleSessionAuditEnabled: environment.toggleAudit }));
// Each has its own test; here only which of them the bar shows, and what it hands to the menu.
vi.mock('./SessionHeaderActionMenu', () => ({
    SessionHeaderActionMenu: (props: Record<string, unknown>) => React.createElement('SessionHeaderActionMenu', props),
}));
vi.mock('./SessionHeaderAccountMenu', () => ({
    SessionHeaderAccountMenu: (props: Record<string, unknown>) => React.createElement('SessionHeaderAccountMenu', props),
}));
vi.mock('@/components/inbox/actionOperations/ActionOperationActivityButton', () => ({
    ActionOperationActivityButton: (props: Record<string, unknown>) => React.createElement('ActionOperationActivityButton', props),
}));

const SCOPE = 'session:s1';
const terminalActions = { refresh: vi.fn(), clear: vi.fn(), focus: vi.fn() };
const onOpenSessionInfo = vi.fn();

type Scene = Readonly<{
    /** The session's terminal is on the page. */
    terminal?: boolean;
    /** The icon rail is beside the page. */
    rail?: boolean;
    /** The phone's own session page with its tabs, and whether one of them is the terminal panel. */
    cockpit?: 'withTerminalTab' | 'withoutTerminalTab';
    audit?: Readonly<{ status: 'running' | 'awaiting_user' | null }>;
}>;

async function renderBar(scene: Scene = {}) {
    const { SessionHeaderActions } = await import('./SessionHeaderActions');
    const { SessionTerminalActionsProvider, useOfferSessionTerminalActions } = await import('@/components/sessions/nativeTerminal/sessionTerminalActions');
    const { SessionCockpitChromeRegistryProvider, useSessionCockpitChromeRegister } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
    const base = createSessionFixture({ id: 's1', active: true });
    const session = {
        ...base,
        metadata: {
            ...base.metadata!,
            nativeTerminal: true,
            ...(scene.audit ? {
                [SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY]: { v: 1, mode: 'on', updatedAt: 1 },
                [SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY]: {
                    v: 1, mode: 'on', discussionId: 'audit_1', ledgerRevision: 3, status: scene.audit.status, tier: 'standard',
                    round: 1, maxRounds: 4, openPointsCount: 0,
                    pendingUserDecisionCount: scene.audit.status === 'awaiting_user' ? 2 : 0,
                    pendingUserReason: scene.audit.status === 'awaiting_user' ? 'disagreement' : null,
                    hasUnackedDirective: false, badges: [], updatedAt: 1,
                } satisfies SessionAuditDiscussionSummaryV1,
            } : null),
        },
    };
    storage.setState({ sessions: { s1: session } } as never);

    let pane!: ReturnType<typeof useAppPaneScope>;
    function Page() {
        const { registerDriver } = useAppPaneContext();
        const registerCockpit = useSessionCockpitChromeRegister();
        pane = useAppPaneScope(SCOPE);
        React.useEffect(() => registerDriver({ scopeId: SCOPE, ...(scene.rail ? { renderActionRail: () => null } : null) } as never), [registerDriver]);
        React.useEffect(() => scene.cockpit ? registerCockpit({
            sessionId: 's1', activeSurface: 'chat', terminalTabAvailable: scene.cockpit === 'withTerminalTab', openDetailsTabCount: 0, switchSurface: () => {},
        }) : undefined, [registerCockpit]);
        return null;
    }
    function Terminal() {
        useOfferSessionTerminalActions(terminalActions);
        return null;
    }
    const screen = await renderScreen(
        <AppPaneProvider>
            <SessionCockpitChromeRegistryProvider>
                <SessionTerminalActionsProvider>
                    <Page />
                    <SessionHeaderActions sessionId="s1" session={session} serverId="server-1" paneScopeId={SCOPE} onOpenSessionInfo={onOpenSessionInfo} />
                    {scene.terminal === false ? null : <Terminal />}
                </SessionTerminalActionsProvider>
            </SessionCockpitChromeRegistryProvider>
        </AppPaneProvider>,
    );
    const menu = () => screen.tree.root.findByType('SessionHeaderActionMenu' as never).props as unknown as {
        extraItems: readonly { id: string; title: string }[];
        onSelectExtraItem: (id: string) => boolean;
    };
    return {
        screen,
        pane: () => pane,
        menuIds: () => menu().extraItems.map((item) => item.id),
        choose: async (id: string) => {
            let handled = false;
            await act(async () => { handled = menu().onSelectExtraItem(id); });
            return handled;
        },
        has: (type: string) => screen.tree.root.findAllByType(type as never).length > 0,
    };
}

describe('SessionHeaderActions', () => {
    const originalState = storage.getState();

    beforeEach(() => {
        environment.deviceType = 'tablet';
        environment.terminalFeature = true;
        environment.toggleAudit.mockClear();
        terminalActions.refresh.mockReset();
        terminalActions.clear.mockReset();
        onOpenSessionInfo.mockReset();
    });

    afterEach(() => {
        storage.setState(originalState, true);
    });

    it('has the terminal\'s own actions only while its terminal is on the page', async () => {
        const running = await renderBar({ rail: true });
        await running.screen.pressByTestIdAsync('session-native-terminal-restart');
        expect(terminalActions.refresh).toHaveBeenCalledOnce();
        expect(running.screen.findByTestId('session-native-terminal-audit-toggle')).not.toBeNull();
        expect(running.menuIds()).toEqual(['header.sessionInfo', 'header.clearTerminal']);
        expect(await running.choose('header.clearTerminal')).toBe(true);
        expect(terminalActions.clear).toHaveBeenCalledOnce();

        const ended = await renderBar({ rail: true, terminal: false });
        expect(ended.screen.findByTestId('session-native-terminal-restart')).toBeNull();
        expect(ended.screen.findByTestId('session-native-terminal-audit-toggle')).toBeNull();
        expect(ended.menuIds()).toEqual(['header.sessionInfo']);
        expect(ended.has('SessionHeaderAccountMenu')).toBe(true);
    });

    it('opens the session\'s info from the menu, and leaves the session\'s own actions to it', async () => {
        const bar = await renderBar({ rail: true });
        expect(await bar.choose('header.sessionInfo')).toBe(true);
        expect(onOpenSessionInfo).toHaveBeenCalledOnce();
        expect(await bar.choose('session.rename')).toBe(false);
    });

    it('puts what the icon rail opens into the menu where there is no rail', async () => {
        const bar = await renderBar();
        expect(bar.menuIds()).toEqual(['header.sessionInfo', 'header.review', 'header.clearTerminal', 'header.shell']);

        await bar.choose('header.review');
        expect(bar.pane().scopeState?.details).toMatchObject({ isOpen: true, activeTabKey: 'scmReview:working' });
        expect(getSessionReviewSection(bar.pane())).toBe('changes');

        environment.terminalFeature = false;
        expect((await renderBar()).menuIds()).not.toContain('header.shell');
        // An ended session has no terminal on its page, and still its changes and what was said about them.
        expect((await renderBar({ terminal: false })).menuIds()).toContain('header.review');
    });

    it('keeps a phone\'s bar to a few icons: the account and the audit switch are in the menu', async () => {
        environment.deviceType = 'phone';
        const bar = await renderBar({ cockpit: 'withTerminalTab' });
        expect(bar.has('SessionHeaderAccountMenu')).toBe(false);
        expect(bar.screen.findByTestId('session-native-terminal-audit-toggle')).toBeNull();
        expect(bar.screen.findByTestId('session-native-terminal-restart')).not.toBeNull();
        // Its page has a tab for the terminal panel.
        expect(bar.menuIds()).toEqual(['header.sessionInfo', 'header.review', 'header.audit', 'header.clearTerminal', 'header.openMobileWorkspaceClassic']);

        await bar.choose('header.audit');
        expect(environment.toggleAudit).toHaveBeenCalledExactlyOnceWith({ sessionId: 's1', enabled: true, serverId: 'server-1' });

        expect((await renderBar({ cockpit: 'withoutTerminalTab' })).menuIds()).toContain('header.shell');
    });

    it('shows a phone that the audit is on, without words', async () => {
        environment.deviceType = 'phone';
        const bar = await renderBar({ cockpit: 'withTerminalTab', audit: { status: 'awaiting_user' } });
        expect(bar.screen.findByTestId('session-native-terminal-audit-toggle')?.props.accessibilityState).toMatchObject({ selected: true });
        expect(bar.screen.findByTestId('session-native-terminal-audit-activity')).toBeNull();
    });

    it('says what the audit is at only while one runs or waits, and opens it from there', async () => {
        expect((await renderBar({ rail: true, audit: { status: null } })).screen.findByTestId('session-native-terminal-audit-activity')).toBeNull();
        expect((await renderBar({ rail: true, audit: { status: 'running' } })).screen.findByTestId('session-native-terminal-audit-activity')?.props.accessibilityLabel)
            .toBe('auditDiscussion.toolbar.discussing');

        const waiting = await renderBar({ rail: true, audit: { status: 'awaiting_user' } });
        expect(waiting.screen.findByTestId('session-native-terminal-audit-activity')?.props.accessibilityLabel).toBe('auditDiscussion.toolbar.awaitingDecision');
        await waiting.screen.pressByTestIdAsync('session-native-terminal-audit-activity');
        expect(waiting.pane().scopeState?.details).toMatchObject({ isOpen: true, activeTabKey: 'scmReview:working' });
        expect(getSessionReviewSection(waiting.pane())).toBe('models');
        expect(environment.toggleAudit).not.toHaveBeenCalled();
    });
});
