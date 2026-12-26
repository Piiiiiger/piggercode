import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createExpoRouterMock, createModalModuleMock, renderScreen, standardCleanup } from '@/dev/testkit';
import { builtInThemeSkin } from '@/dev/testkit/fixtures/themeSkinFixtures';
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
