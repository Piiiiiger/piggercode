import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useThemeSkin } from '@/theme/skins/ThemeSkinContext';

import { WINDOW_BAR_HEIGHT_PX } from './desktopChrome/desktopChromeMetrics';
import { WindowHomeButton, WindowStatus } from './WindowStatus';

/** The line under the session list: home, the connection, and the things that are not about one session. */
export const SidebarFoot = React.memo(function SidebarFoot() {
    const safeArea = useChromeSafeAreaInsets();
    const skin = useThemeSkin().sidebar;
    return (
        <View testID="sidebar-foot" style={[styles.foot, { height: WINDOW_BAR_HEIGHT_PX + safeArea.bottom, paddingBottom: safeArea.bottom }, skin?.foot]}>
            <WindowHomeButton />
            <WindowStatus />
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
}));
