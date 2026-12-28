import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY,
    SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY,
    type SessionAuditDiscussionSummaryV1,
} from '@piggercode/protocol';

import { createExpoRouterMock, createModalModuleMock, createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { builtInThemeSkin } from '@/dev/testkit/fixtures/themeSkinFixtures';
import { storage } from '@/sync/domains/state/storage';
import { PageSkinContext } from '@/theme/skins/ThemeSkinContext';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('expo-router', () => createExpoRouterMock().module);
vi.mock('@/modal', () => createModalModuleMock().module);

const { AppPaneProvider, useAppPaneContext } = await import('@/components/appShell/panes/AppPaneProvider');
const { SessionActionRail } = await import('./SessionActionRail');

let panes: ReturnType<typeof useAppPaneContext>['state'];
function Panes() {
    panes = useAppPaneContext().state;
    return null;
}

afterEach(() => standardCleanup());

describe('the icons at the right of a session', () => {
    it('are one for each page, and Review counts what the models in it wait for', async () => {
        const originalState = storage.getState();
        const base = createSessionFixture({ id: 's1', active: true });
        const session = {
            ...base,
            metadata: {
                ...base.metadata!,
                [SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY]: { v: 1, mode: 'on', updatedAt: 1 },
                [SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY]: {
                    v: 1, mode: 'on', discussionId: 'audit_1', ledgerRevision: 3, status: 'awaiting_user', tier: 'standard',
                    round: 1, maxRounds: 4, openPointsCount: 0, pendingUserDecisionCount: 2, pendingUserReason: 'disagreement',
                    hasUnackedDirective: false, badges: [], updatedAt: 1,
                } satisfies SessionAuditDiscussionSummaryV1,
            },
        };
        storage.setState({ sessions: { s1: session } } as never);
        try {
            const screen = await renderScreen(<AppPaneProvider><SessionActionRail sessionId="s1" scopeId="session:s1" /></AppPaneProvider>);
            const icons = screen.findAll((node) => typeof node.type === 'string' && /^session-action-rail:[a-zA-Z]+$/.test(node.props.testID ?? ''));
            expect(icons.map((icon) => icon.props.testID)).toEqual([
                'session-action-rail:git', 'session-action-rail:review', 'session-action-rail:files', 'session-action-rail:projectMap',
            ]);
            expect(screen.findByTestId('session-action-rail:review:badge')).not.toBeNull();
        } finally {
            storage.setState(originalState, true);
        }
    });

    it('has one that opens the project map beside the session and closes it again', async () => {
        const screen = await renderScreen(
            <AppPaneProvider><SessionActionRail sessionId="s1" scopeId="session:s1" /><Panes /></AppPaneProvider>,
        );
        const isSelected = (id: string) => screen.findByTestId(`session-action-rail:${id}`)?.props.accessibilityState.selected;
        const details = () => panes.scopes['session:s1']?.details;
        expect([isSelected('projectMap'), isSelected('review')]).toEqual([false, false]);

        await screen.pressByTestIdAsync('session-action-rail:review');
        await screen.pressByTestIdAsync('session-action-rail:projectMap');
        expect(details()).toMatchObject({ isOpen: true, activeTabKey: 'projectMap' });
        expect([isSelected('projectMap'), isSelected('review')]).toEqual([true, false]);

        await screen.pressByTestIdAsync('session-action-rail:projectMap');
        expect(details()).toMatchObject({ isOpen: false });
        expect([isSelected('projectMap'), isSelected('review')]).toEqual([false, false]);
    });

    it('are drawn in the colours that read where a skin lays them on a ground of its own', async () => {
        const { page } = builtInThemeSkin('floatingLight').window!;
        const { active, buttons } = page.sessionRail!.ground!;
        const screen = await renderScreen(
            <PageSkinContext.Provider value={page}>
                <AppPaneProvider><SessionActionRail sessionId="s1" scopeId="session:s1" /></AppPaneProvider>
            </PageSkinContext.Provider>,
        );
        const inks = (id: string) => screen.findByTestId(`session-action-rail:${id}`)!.findAll((node) => node.props.color).map((node) => node.props.color);
        expect(new Set(inks('review'))).toEqual(new Set([buttons]));

        await screen.pressByTestIdAsync('session-action-rail:review');
        expect(new Set(inks('review'))).toEqual(new Set([active]));
    });
});
