import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ActionOperationActivityButton } from '@/components/inbox/actionOperations/ActionOperationActivityButton';
import { ConnectionStatusControl } from '@/components/navigation/ConnectionStatusControl';
import { useDesktopWindowDragMouseProps } from '@/components/navigation/desktopWindowChrome/DesktopWindowDragRegion';
import { useOpenNewSession } from '@/components/sessions/new/navigation/useOpenNewSession';
import { SessionListBarButtons } from '@/components/sessions/shell/SessionListBarButtons';
import { IconAction } from '@/components/ui/buttons/IconAction';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useFriendsIdentityReadiness } from '@/hooks/server/useFriendsIdentityReadiness';
import { isUsingCustomServer } from '@/sync/domains/server/serverConfig';
import { t } from '@/text';
import { trackFriendsSearch } from '@/track';

import { PHONE_BAR_ICON_ACTION } from './barIconAction';
import { useNarrowWindowControlsInsetPx } from './desktopChrome/useNarrowWindowControlsInsetPx';

export type PhoneMainTab = 'sessions' | 'inbox' | 'friends' | 'settings';

const TITLES = {
    sessions: 'tabs.sessions',
    inbox: 'tabs.inbox',
    friends: 'tabs.friends',
    settings: 'tabs.settings',
} as const;

const BAR_HEIGHT_PX = 50;

function PhoneMainBarTabActions({ activeTab }: Readonly<{ activeTab: PhoneMainTab }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const openNewSession = useOpenNewSession();
    const friendsIdentityReady = useFriendsIdentityReadiness().isReady;
    const tint = theme.colors.text.primary;

    if (activeTab === 'sessions') {
        return (
            <>
                <SessionListBarButtons {...PHONE_BAR_ICON_ACTION} glyphSize={ICON_SIZE.md} />
                <IconAction
                    {...PHONE_BAR_ICON_ACTION}
                    testID="main-header-start-new-session"
                    accessibilityLabel={t('sidebar.newSession')}
                    onPress={openNewSession}
                >
                    <Icon name="plus" size={ICON_SIZE.md} color={tint} />
                </IconAction>
            </>
        );
    }
    if (activeTab === 'friends') {
        return (
            <IconAction
                {...PHONE_BAR_ICON_ACTION}
                testID="main-header-friends-search"
                accessibilityLabel={t('friends.searchTitle')}
                disabled={!friendsIdentityReady}
                onPress={() => {
                    trackFriendsSearch();
                    router.push('/friends/search');
                }}
            >
                <Icon name="user-plus" size={ICON_SIZE.md} color={tint} />
            </IconAction>
        );
    }
    if (activeTab === 'settings' && isUsingCustomServer()) {
        return (
            <IconAction
                {...PHONE_BAR_ICON_ACTION}
                testID="main-header-server-settings"
                accessibilityLabel={t('connectionStatus.labels.server')}
                onPress={() => router.push('/settings/server')}
            >
                <Icon name="hard-drives" size={ICON_SIZE.md} color={tint} />
            </IconAction>
        );
    }
    return null;
}

/** The phone's one bar over its main lists: where you are, the connection, and what this list can do. */
export const PhoneMainBar = React.memo(function PhoneMainBar({ activeTab }: Readonly<{ activeTab: PhoneMainTab }>) {
    const insets = useSafeAreaInsets();
    const dragProps = useDesktopWindowDragMouseProps();
    const windowControlsInsetPx = useNarrowWindowControlsInsetPx();
    return (
        <View
            {...dragProps}
            testID="phone-main-bar"
            style={[
                styles.bar,
                { height: BAR_HEIGHT_PX + insets.top, paddingTop: insets.top },
                windowControlsInsetPx > 0 ? { paddingLeft: windowControlsInsetPx } : null,
            ]}
        >
            <Text style={styles.title} accessibilityRole="header" numberOfLines={1}>{t(TITLES[activeTab])}</Text>
            <View style={styles.status}>
                <ConnectionStatusControl variant="header" />
            </View>
            <ActionOperationActivityButton {...PHONE_BAR_ICON_ACTION} testID="main-header-action-operations" />
            <PhoneMainBarTabActions activeTab={activeTab} />
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    bar: {
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        paddingLeft: 16,
        paddingRight: 7,
        backgroundColor: theme.colors.background.canvas,
    },
    title: {
        flexShrink: 0,
        marginRight: 4,
        fontSize: 19,
        lineHeight: 26,
        color: theme.colors.text.primary,
        ...Typography.default('semiBold'),
    },
    status: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
    },
}));
