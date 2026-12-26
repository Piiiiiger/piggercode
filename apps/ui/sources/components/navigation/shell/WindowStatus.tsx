import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { useRouter } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ActionOperationActivityButton } from '@/components/inbox/actionOperations/ActionOperationActivityButton';
import { ConnectionStatusControl } from '@/components/navigation/ConnectionStatusControl';
import { IconAction } from '@/components/ui/buttons/IconAction';
import { Icon } from '@/components/ui/icons/Icon';
import { TabBadge } from '@/components/ui/navigation/tabBadge/TabBadge';
import { Text } from '@/components/ui/text/Text';
import { UpdatesEntry } from '@/components/updates/UpdatesPopoverButton';
import { config } from '@/config';
import { Typography } from '@/constants/Typography';
import { useFriendsEnabled } from '@/hooks/server/useFriendsEnabled';
import { isUsingCustomServer } from '@/sync/domains/server/serverConfig';
import { isStackContext } from '@/sync/domains/server/serverContext';
import { useFriendRequestCount, useSetting } from '@/sync/domains/state/storage';
import { resolveVisibleAppEnvironmentBadge } from '@/sync/runtime/appVariant';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { BAR_ICON_ACTION } from './barIconAction';
import { DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX as GLYPH } from './desktopChrome/desktopChromeMetrics';
import { SidebarLogoButton } from './SidebarLogoButton';

function useOpenPage() {
    const router = useRouter();
    return React.useCallback((pathname: '/' | '/settings' | '/(app)/friends') => {
        const result = runGuardedNavigation(() => router.push(pathname));
        if (result !== true) fireAndForget(result, { tag: `WindowStatus.open:${pathname}` });
    }, [router]);
}

export const WindowHomeButton = React.memo(function WindowHomeButton() {
    const open = useOpenPage();
    return <SidebarLogoButton {...BAR_ICON_ACTION} testID="desktop-sidebar-brand-button" tooltipPlacement="top" onPress={() => open('/')} />;
});

/** The connection, then the things that are not about one session: the end of the window's last line. */
export const WindowStatus = React.memo(function WindowStatus(props: Readonly<{ connectionStyle?: StyleProp<ViewStyle> }>) {
    const { theme } = useUnistyles();
    const open = useOpenPage();
    const friendsEnabled = useFriendsEnabled();
    const friendRequestCount = useFriendRequestCount();
    const showEnvironmentBadge = useSetting('showEnvironmentBadge');
    const environmentBadge = resolveVisibleAppEnvironmentBadge({
        showEnvironmentBadge,
        appVariant: config.variant,
        envAppEnv: process.env.APP_ENV,
        envExpoPublicAppEnv: process.env.EXPO_PUBLIC_APP_ENV,
        isStackContext: isStackContext(),
        isUsingCustomServer: isUsingCustomServer(),
    });

    return (
        <>
            <View style={[styles.connection, props.connectionStyle]}>
                <ConnectionStatusControl variant="sidebar" />
                {environmentBadge ? (
                    <Text testID="sidebar-environment-badge" style={styles.badge} numberOfLines={1}>{environmentBadge}</Text>
                ) : null}
            </View>
            <ActionOperationActivityButton {...BAR_ICON_ACTION} testID="desktop-sidebar-action-operations" iconSize={GLYPH} />
            <UpdatesEntry {...BAR_ICON_ACTION} variant="icon" testID="desktop-sidebar-updates-button" iconSize={GLYPH} tooltipPlacement="top" />
            {friendsEnabled ? (
                <IconAction
                    {...BAR_ICON_ACTION}
                    testID="nav-friends"
                    accessibilityLabel={friendRequestCount > 0 ? `${t('tabs.friends')} (${friendRequestCount})` : t('tabs.friends')}
                    tooltipPlacement="top"
                    onPress={() => open('/(app)/friends')}
                >
                    <Icon name="users" size={GLYPH} color={theme.colors.text.secondary} />
                    {friendRequestCount > 0 ? (
                        <TabBadge variant="count" tone="alert" value={friendRequestCount} style={styles.count} />
                    ) : null}
                </IconAction>
            ) : null}
            <IconAction
                {...BAR_ICON_ACTION}
                testID="nav-settings"
                accessibilityLabel={t('settings.title')}
                tooltipPlacement="top"
                onPress={() => open('/settings')}
            >
                <Icon name="sliders-horizontal" size={GLYPH} color={theme.colors.text.secondary} />
            </IconAction>
        </>
    );
});

const styles = StyleSheet.create((theme) => ({
    connection: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
    },
    badge: {
        flexShrink: 0,
        paddingHorizontal: 5,
        borderRadius: 4,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
        fontSize: 10,
        lineHeight: 14,
        color: theme.colors.text.tertiary,
        ...Typography.default(),
    },
    count: {
        position: 'absolute',
        top: -6,
        right: -9,
    },
}));
