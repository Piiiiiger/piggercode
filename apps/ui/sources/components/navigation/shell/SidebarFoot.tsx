import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ActionOperationActivityButton } from '@/components/inbox/actionOperations/ActionOperationActivityButton';
import { ConnectionStatusControl } from '@/components/navigation/ConnectionStatusControl';
import { IconAction } from '@/components/ui/buttons/IconAction';
import { Icon } from '@/components/ui/icons/Icon';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { TabBadge } from '@/components/ui/navigation/tabBadge/TabBadge';
import { Text } from '@/components/ui/text/Text';
import { UpdatesEntry } from '@/components/updates/UpdatesPopoverButton';
import { Typography } from '@/constants/Typography';
import { useFriendsEnabled } from '@/hooks/server/useFriendsEnabled';
import { useFriendRequestCount } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { BAR_ICON_ACTION } from './barIconAction';
import { DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX as GLYPH, WINDOW_BAR_HEIGHT_PX } from './desktopChrome/desktopChromeMetrics';
import { SidebarLogoButton } from './SidebarLogoButton';

/** The line under the session list: home, the connection, and the things that are not about one session. */
export const SidebarFoot = React.memo(function SidebarFoot(props: Readonly<{ environmentBadge: string | null }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const safeArea = useChromeSafeAreaInsets();
    const friendsEnabled = useFriendsEnabled();
    const friendRequestCount = useFriendRequestCount();
    const open = React.useCallback((pathname: '/' | '/settings' | '/(app)/friends') => {
        const result = runGuardedNavigation(() => router.push(pathname));
        if (result !== true) fireAndForget(result, { tag: `SidebarFoot.open:${pathname}` });
    }, [router]);

    return (
        <View testID="sidebar-foot" style={[styles.foot, { height: WINDOW_BAR_HEIGHT_PX + safeArea.bottom, paddingBottom: safeArea.bottom }]}>
            <SidebarLogoButton {...BAR_ICON_ACTION} testID="desktop-sidebar-brand-button" tooltipPlacement="top" onPress={() => open('/')} />
            <View style={styles.status}>
                <ConnectionStatusControl variant="sidebar" />
                {props.environmentBadge ? (
                    <Text testID="sidebar-environment-badge" style={styles.badge} numberOfLines={1}>{props.environmentBadge}</Text>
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
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    foot: {
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        paddingLeft: 12,
        paddingRight: 10,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
    },
    status: {
        flex: 1,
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
