import * as React from 'react';
import { Keyboard, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useAppPaneActionRailVisible } from '@/components/appShell/panes/hooks/useAppPaneActionRailVisible';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { ActionOperationActivityButton } from '@/components/inbox/actionOperations/ActionOperationActivityButton';
import { BAR_ICON_ACTION, PHONE_BAR_ICON_ACTION } from '@/components/navigation/shell/barIconAction';
import { SessionAuditToolbarControl } from '@/components/sessions/auditDiscussion/SessionAuditToolbarControl';
import { useSessionAuditSwitch } from '@/components/sessions/auditDiscussion/useSessionAuditSwitch';
import { useSessionTerminalActions } from '@/components/sessions/nativeTerminal/sessionTerminalActions';
import { useSessionOpenLayout } from '@/components/sessions/panes/open/useSessionOpenLayout';
import { useSessionTerminalAction } from '@/components/sessions/terminal/useSessionTerminalAction';
import { IconAction } from '@/components/ui/buttons/IconAction';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { resolveMobileWorkspaceExperienceToggleActionId } from '@/components/workspaceCockpit/mobileWorkspaceExperience';
import { useSessionCockpitChromeRegistration } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { useMobileWorkspaceExperienceState } from '@/components/workspaceCockpit/useMobileWorkspaceExperienceState';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { useSessionBarSkin } from '@/theme/skins/ThemeSkinContext';
import { useIsTablet } from '@/utils/platform/responsive';

import { SessionHeaderAccountMenu } from './SessionHeaderAccountMenu';
import { SessionHeaderActionMenu } from './SessionHeaderActionMenu';

/** The right side of a session's bar: its account and what its terminal can do, and the rest behind the last button. */
export const SessionHeaderActions = React.memo(function SessionHeaderActions(props: Readonly<{
    sessionId: string;
    session: Session;
    serverId: string;
    paneScopeId: string;
    onOpenSessionInfo: () => void;
}>) {
    const { theme } = useUnistyles();
    const { onOpenSessionInfo } = props;
    const phone = !useIsTablet();
    const ground = useSessionBarSkin()?.ground;
    const button = phone ? PHONE_BAR_ICON_ACTION : BAR_ICON_ACTION;
    const glyphSize = phone ? ICON_SIZE.md : ICON_SIZE.sm;

    const terminal = useSessionTerminalActions();
    const audit = useSessionAuditSwitch({ sessionId: props.sessionId, serverId: props.serverId });
    const shell = useSessionTerminalAction({ sessionId: props.sessionId, scopeId: props.paneScopeId, serverId: props.serverId });
    const workspace = useMobileWorkspaceExperienceState();

    // The icon rail beside a session opens its panes. Without it their way in is the menu, for what this layout can show.
    const actionRailVisible = useAppPaneActionRailVisible(props.paneScopeId);
    const cockpit = useSessionCockpitChromeRegistration();
    const cockpitOwnsSession = cockpit?.sessionId === props.sessionId;
    const layout = useSessionOpenLayout();
    const pane = useAppPaneScope(props.paneScopeId);
    const { openRight, setRightTab } = pane;
    const panesAvailable = layout.multiPaneEnabled && layout.deviceType !== 'phone' && !cockpitOwnsSession;
    const openAuditPanel = React.useMemo(() => panesAvailable ? () => {
        openRight({ tabId: 'audit' });
        setRightTab('audit');
    } : null, [openRight, panesAvailable, setRightTab]);

    const workspaceToggleId = resolveMobileWorkspaceExperienceToggleActionId(workspace.mobileWorkspaceExperience);
    const showShell = shell.available && !actionRailVisible && !(cockpitOwnsSession && cockpit?.terminalTabAvailable);
    const menuActions = React.useMemo(() => {
        const actions: { id: string; title: string; icon: IconName; disabled?: boolean; run: () => void }[] = [
            { id: 'header.sessionInfo', title: t('sessionInfo.title'), icon: 'info', run: onOpenSessionInfo },
        ];
        if (terminal && phone) {
            actions.push({ id: 'header.audit', title: audit.label, icon: 'shield-check', disabled: audit.switching, run: audit.toggle });
        }
        if (terminal && openAuditPanel && !actionRailVisible) {
            actions.push({ id: 'header.auditPanel', title: t('auditDiscussion.toolbar.openSettings'), icon: 'sliders-horizontal', run: openAuditPanel });
        }
        if (terminal) {
            actions.push({ id: 'header.clearTerminal', title: t('sessionNativeTerminal.clearScreen'), icon: 'backspace', run: terminal.clear });
        }
        if (showShell) {
            actions.push({ id: 'header.shell', title: t('sessionNativeTerminal.openShell'), icon: 'terminal', run: shell.onPress });
        }
        if (workspace.showWorkspaceExperienceToggle) {
            actions.push({
                id: workspaceToggleId,
                title: t(workspace.workspaceExperienceToggleLabelKey),
                icon: 'device-mobile',
                run: () => {
                    if (workspaceToggleId === 'header.openMobileWorkspaceCockpit') Keyboard.dismiss();
                    workspace.toggleWorkspaceExperience();
                },
            });
        }
        return actions;
    }, [actionRailVisible, audit.label, audit.switching, audit.toggle, onOpenSessionInfo, openAuditPanel, phone, shell.onPress, showShell, terminal, workspace, workspaceToggleId]);
    const menuItems = React.useMemo((): readonly DropdownMenuItem[] => menuActions.map((action) => ({
        id: action.id,
        title: action.title,
        disabled: action.disabled,
        icon: <Icon name={action.icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
    })), [menuActions, theme.colors.text.secondary]);
    const runMenuAction = React.useCallback((id: string) => {
        const action = menuActions.find((candidate) => candidate.id === id);
        action?.run();
        return action !== undefined;
    }, [menuActions]);

    return (
        <View style={styles.row}>
            {phone ? null : <SessionHeaderAccountMenu sessionId={props.sessionId} session={props.session} />}
            {terminal && (!phone || audit.enabled) ? (
                <SessionAuditToolbarControl {...button} glyphSize={glyphSize} audit={audit} iconOnly={phone} onOpenAuditPanel={openAuditPanel} />
            ) : null}
            <ActionOperationActivityButton
                {...button}
                iconSize={glyphSize}
                preferredSessionId={props.sessionId}
                testID="session-header-action-operations"
            />
            {terminal ? (
                <IconAction
                    {...button}
                    fills={ground?.fills}
                    testID="session-native-terminal-restart"
                    accessibilityLabel={t('common.refresh')}
                    onPress={terminal.refresh}
                >
                    <Icon name="arrow-clockwise" size={glyphSize} color={ground?.buttons ?? theme.colors.text.secondary} />
                </IconAction>
            ) : null}
            <SessionHeaderActionMenu
                {...button}
                glyphSize={glyphSize}
                sessionId={props.sessionId}
                session={props.session}
                extraItems={menuItems}
                onSelectExtraItem={runMenuAction}
            />
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    row: {
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
    },
}));
