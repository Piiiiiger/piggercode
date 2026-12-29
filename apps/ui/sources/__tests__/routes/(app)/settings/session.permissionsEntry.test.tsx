import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { renderSettingsView, standardCleanup } from '@/dev/testkit';
import {
    installSessionSettingsEntryModuleMocks,
    resetSessionSettingsEntryState,
    sessionSettingsEntryState,
} from './sessionSettingsEntryTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installSessionSettingsEntryModuleMocks();

afterEach(() => {
    standardCleanup();
    resetSessionSettingsEntryState();
});

describe('Session settings (Permissions entry)', () => {
    it('renders explicit hub entries for detailed session behavior areas', async () => {
        const mod = await import('@/app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));

        expect(screen.findRowByTitle('settingsSession.composer.title')).toBeTruthy();
        expect(screen.findRowByTitle('settingsSession.providerLimits.title')).toBeTruthy();
        expect(screen.findRowByTitle('settingsSession.runtime.title')).toBeTruthy();

        screen.pressRowByTitle('settingsSession.composer.title');
        screen.pressRowByTitle('settingsSession.providerLimits.title');
        screen.pressRowByTitle('settingsSession.runtime.title');

        expect(sessionSettingsEntryState.routerPushSpy).toHaveBeenCalledWith('/settings/session/composer');
        expect(sessionSettingsEntryState.routerPushSpy).toHaveBeenCalledWith('/settings/session/provider-limits');
        expect(sessionSettingsEntryState.routerPushSpy).toHaveBeenCalledWith('/settings/session/runtime');
    });

    it('shows the detailed behavior hub before legacy session controls', async () => {
        const mod = await import('@/app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));

        const groupTitles = screen.findAllByType('ItemGroup' as any).map((group) => group.props.title);

        expect(groupTitles.indexOf('settingsSession.detailedBehavior.title')).toBeLessThan(
            groupTitles.indexOf('settingsSession.rootGroups.launchDefaults.title'),
        );
        expect(groupTitles.indexOf('settingsSession.detailedBehavior.title')).toBeLessThan(
            groupTitles.indexOf('settingsSession.rootGroups.listOrganization.title'),
        );
    });

    it('regroups root settings by user intent instead of one large session list section', async () => {
        const mod = await import('@/app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));

        const groupTitles = screen.findAllByType('ItemGroup' as any).map((group) => group.props.title);

        // The settings of the audits follow these groups.
        expect(groupTitles.slice(0, 6)).toEqual([
            'settingsSession.detailedBehavior.title',
            'settingsSession.rootGroups.launchDefaults.title',
            'settingsSession.rootGroups.listOrganization.title',
            'settingsSession.rootGroups.rowDetails.title',
            'settingsSession.rootGroups.activitySignals.title',
            'settingsSession.rootGroups.mobileLayout.title',
        ]);
    });

    it('places session list controls into focused root groups', async () => {
        const mod = await import('@/app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));

        const groupTitleForRow = (title: string) => {
            const row = screen.findRowByTitle(title);
            let current = row?.parent;
            while (current) {
                if ((current.type as unknown) === 'ItemGroup') return current.props?.title;
                current = current.parent;
            }
            return null;
        };

        const expectedPlacements = new Map<string, string>([
            ['settingsSession.sessionCreation.wizardModeTitle', 'settingsSession.rootGroups.launchDefaults.title'],
            ['settingsSession.sessionCreation.defaultWorktreeTitle', 'settingsSession.rootGroups.launchDefaults.title'],
            ['settingsSession.sessionCreation.rememberLastProjectSelectionsTitle', 'settingsSession.rootGroups.launchDefaults.title'],
            ['settingsSession.sessionCreation.rememberLastEngineSelectionsTitle', 'settingsSession.rootGroups.launchDefaults.title'],
            ['settingsAppearance.sessionListDensity.title', 'settingsSession.rootGroups.listOrganization.title'],
            ['sessionsList.orderingMode.title', 'settingsSession.rootGroups.listOrganization.title'],
            ['settingsSession.sessionList.folderSortModeTitle', 'settingsSession.rootGroups.listOrganization.title'],
            ['settingsSession.sessionList.sectionModeTitle', 'settingsSession.rootGroups.listOrganization.title'],
            ['settingsFeatures.sessionListActiveGrouping', 'settingsSession.rootGroups.listOrganization.title'],
            ['settingsFeatures.sessionListInactiveGrouping', 'settingsSession.rootGroups.listOrganization.title'],
            ['settingsFeatures.hideInactiveSessions', 'settingsSession.rootGroups.listOrganization.title'],
            ['settingsAppearance.sessionsRightPaneDefaultOpen', 'settingsSession.rootGroups.listOrganization.title'],
            ['settingsSession.sessionList.tagsTitle', 'settingsSession.rootGroups.rowDetails.title'],
            ['settingsSession.sessionList.identityDisplayTitle', 'settingsSession.rootGroups.rowDetails.title'],
            ['settingsSession.sessionList.activeColorTitle', 'settingsSession.rootGroups.rowDetails.title'],
            ['settingsSession.sessionList.workspacePathDisplayTitle', 'settingsSession.rootGroups.rowDetails.title'],
            ['settingsSession.sessionList.workspaceFaviconsTitle', 'settingsSession.rootGroups.rowDetails.title'],
            ['settingsSession.sessionList.workspaceMachineSubtitlesTitle', 'settingsSession.rootGroups.rowDetails.title'],
            ['settingsSession.sessionList.workingStatusAnimatedTextTitle', 'settingsSession.rootGroups.activitySignals.title'],
            ['settingsSession.sessionList.attentionPromotionModeTitle', 'settingsSession.rootGroups.activitySignals.title'],
            ['settingsSession.sessionList.attentionStandingDefaultTitle', 'settingsSession.rootGroups.activitySignals.title'],
            ['settingsSession.sessionList.workingPlacementModeTitle', 'settingsSession.rootGroups.activitySignals.title'],
            ['settingsSession.sessionList.workingIndicatorTitle', 'settingsSession.rootGroups.activitySignals.title'],
            ['settingsSession.mobileWorkspaceExperience.title', 'settingsSession.rootGroups.mobileLayout.title'],
        ]);

        for (const [rowTitle, expectedGroupTitle] of expectedPlacements) {
            expect(groupTitleForRow(rowTitle)).toBe(expectedGroupTitle);
        }
    });

    it('does not render detailed composer, provider-limit, or runtime controls on the root session settings screen', async () => {
        const mod = await import('@/app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));

        expect(screen.findRowByTitle('settingsFeatures.enterToSend')).toBeNull();
        expect(screen.findRowByTitle('settingsSession.usageLimitRecovery.resumePromptTitle')).toBeNull();
        expect(screen.findRowByTitle('settingsSession.terminalConnect.legacySecretExportTitle')).toBeNull();
    });

    it('does not render a permissions entry or inline permission controls on the root session settings screen', async () => {
        const mod = await import('@/app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));

        const titles = screen.findAllByType('Item' as any).map((item) => item.props.title);

        expect(titles).not.toContain('settings.permissions');
    });

    it('renders wizard mode as a toggle in the new-session modal group', async () => {
        const mod = await import('@/app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));

        expect(screen.findRowByTitle('settingsSession.sessionCreation.wizardModeTitle')).toBeTruthy();
        expect(screen.findRowByTitle('settingsSession.sessionCreation.wizardDispositionTitle')).toBeNull();

        screen.pressRowByTitle('settingsSession.sessionCreation.wizardModeTitle');
        expect(sessionSettingsEntryState.settingsState.useEnhancedSessionWizard).toBe(true);
    });

    it('shows the wizard disposition link only when wizard modal mode is selected', async () => {
        sessionSettingsEntryState.settingsState.useEnhancedSessionWizard = true;
        const mod = await import('@/app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));

        expect(screen.findRowByTitle('settingsSession.sessionCreation.wizardDispositionTitle')).toBeTruthy();
        screen.pressRowByTitle('settingsSession.sessionCreation.wizardDispositionTitle');
        expect(sessionSettingsEntryState.routerPushSpy).toHaveBeenCalledWith('/settings/session/new-session-wizard');
    });

    it('shows the default worktree setting even when wizard mode is disabled', async () => {
        const mod = await import('@/app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));

        expect(screen.findRowByTitle('settingsSession.sessionCreation.defaultWorktreeTitle')).toBeTruthy();
        screen.pressRowByTitle('settingsSession.sessionCreation.defaultWorktreeTitle');
        expect(sessionSettingsEntryState.settingsState.newSessionDefaultCheckoutModeV1).toBe('git_worktree');
    });

    it('renders remembered project session selections in the new-session modal group', async () => {
        const mod = await import('@/app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));

        const row = screen.findRowByTitle('settingsSession.sessionCreation.rememberLastProjectSelectionsTitle');
        expect(row).toBeTruthy();

        let current = row?.parent;
        let groupTitle: unknown;
        while (current) {
            if ((current.type as unknown) === 'ItemGroup') {
                groupTitle = current.props?.title;
                break;
            }
            current = current.parent;
        }

        expect(groupTitle).toBe('settingsSession.rootGroups.launchDefaults.title');

        screen.pressRowByTitle('settingsSession.sessionCreation.rememberLastProjectSelectionsTitle');
        expect(sessionSettingsEntryState.settingsState.rememberLastProjectSessionSelections).toBe(false);
    });

    it('renders remembered engine selections in the new-session modal group', async () => {
        const mod = await import('@/app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));

        const row = screen.findRowByTitle('settingsSession.sessionCreation.rememberLastEngineSelectionsTitle');
        expect(row).toBeTruthy();

        screen.pressRowByTitle('settingsSession.sessionCreation.rememberLastEngineSelectionsTitle');
        expect(sessionSettingsEntryState.settingsState.rememberLastEngineSelectionsV1).toBe(false);
    });

    it('offers what a session goes on with after a usage limit whatever the relay offers, and keeps the rest of the stored setting', async () => {
        sessionSettingsEntryState.settingsState.usageLimitRecoverySettingsV1 = { v: 1, mode: 'auto_wait', promptMode: 'standard', resumePromptMode: 'standard' };
        sessionSettingsEntryState.options.featureEnabled = () => false;
        const mod = await import('@/app/(app)/settings/session/provider-limits');
        const ProviderLimitsSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(ProviderLimitsSettingsScreen));

        const dropdowns = screen.findAllByType('DropdownMenu' as any)
            .filter((node) => String(node.props.itemTrigger?.itemProps?.testID).includes('usageLimitRecovery'));
        expect(dropdowns.map((node) => node.props.items.map((item: { id: string }) => item.id))).toEqual([['standard', 'custom', 'off']]);
        expect(dropdowns[0]?.props.selectedId).toBe('standard');

        dropdowns[0]?.props.onSelect('off');

        expect(sessionSettingsEntryState.settingsState.usageLimitRecoverySettingsV1).toEqual({
            v: 1,
            mode: 'auto_wait',
            promptMode: 'standard',
            resumePromptMode: 'off',
        });
    });

    it('renders animated working status text as a session list setting', async () => {
        const mod = await import('@/app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));

        const row = screen.findRowByTitle('settingsSession.sessionList.workingStatusAnimatedTextTitle');
        expect(row).toBeTruthy();

        let current = row?.parent;
        let groupTitle: unknown;
        while (current) {
            if ((current.type as unknown) === 'ItemGroup') {
                groupTitle = current.props?.title;
                break;
            }
            current = current.parent;
        }

        expect(groupTitle).toBe('settingsSession.rootGroups.activitySignals.title');

        screen.pressRowByTitle('settingsSession.sessionList.workingStatusAnimatedTextTitle');
        expect(sessionSettingsEntryState.settingsState.sessionListWorkingStatusAnimatedTextEnabled).toBe(false);
    });

    it('renders working indicator style as a session list setting', async () => {
        const mod = await import('@/app/(app)/settings/session');
        const SessionSettingsScreen = mod.default;
        const screen = await renderSettingsView(React.createElement(SessionSettingsScreen));

        const dropdown = screen.findAllByType('DropdownMenu' as any).find((node) =>
            node.props.itemTrigger?.itemProps?.testID === 'settings-session-workingIndicator-trigger'
        );
        expect(dropdown).toBeTruthy();
        expect(dropdown?.props.selectedId).toBe('spinner');

        dropdown?.props.onSelect('pulse');

        expect(sessionSettingsEntryState.settingsState.sessionListNarrowWorkingIndicatorStyle).toBe('pulse');
    });
});
