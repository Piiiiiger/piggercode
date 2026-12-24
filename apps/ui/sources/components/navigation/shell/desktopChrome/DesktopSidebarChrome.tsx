import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { InboxPopoverButton } from '@/components/inbox/InboxPopoverButton';
import { useDesktopWindowDragMouseProps } from '@/components/navigation/desktopWindowChrome/DesktopWindowDragRegion';
import { SessionListBarButtons } from '@/components/sessions/shell/SessionListBarButtons';
import { IconAction } from '@/components/ui/buttons/IconAction';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { InboxSummary } from '@/hooks/inbox/useInboxSummary';
import { t } from '@/text';

import { BAR_ICON_ACTION } from '../barIconAction';
import { SidebarCollapseIcon } from '../SidebarIcons';
import {
    DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX as GLYPH,
    DESKTOP_WINDOW_CONTROLS_INSET_PX,
    WINDOW_BAR_HEIGHT_PX,
} from './desktopChromeMetrics';
import { DesktopShellWindowControlsHost } from './DesktopShellWindowControlsHost';

type DesktopSidebarChromeProps = Readonly<{
    /** The window's own buttons, in the desktop app. A browser has its own, and its own way back. */
    desktopWindowControls: React.ReactNode;
    onPressCollapse: () => void;
    onPressBack: () => void;
    onPressForward: () => void;
    canNavigateBack: boolean;
    canNavigateForward: boolean;
    inboxSummary?: InboxSummary | null;
    inboxEnabled?: boolean;
}>;

/** The bar over the session list. In the desktop app it is also the window's title bar, and drags it. */
export const DesktopSidebarChrome = React.memo((props: DesktopSidebarChromeProps) => {
    const { theme } = useUnistyles();
    const dragProps = useDesktopWindowDragMouseProps();
    const isAppWindow = props.desktopWindowControls != null;
    const tint = theme.colors.text.secondary;

    return (
        <View {...dragProps} testID="desktop-sidebar-chrome" style={[styles.bar, isAppWindow ? styles.appWindowBar : null]}>
            {isAppWindow ? (
                <DesktopShellWindowControlsHost>{props.desktopWindowControls}</DesktopShellWindowControlsHost>
            ) : (
                <Text testID="desktop-sidebar-title-text" style={styles.title} numberOfLines={1}>{t('sidebar.sessionsTitle')}</Text>
            )}
            {/* Only the web and desktop rail can open the sidebar again. */}
            {Platform.OS === 'web' ? (
                <IconAction
                    {...BAR_ICON_ACTION}
                    testID="sidebar-collapse-button"
                    accessibilityLabel={t('common.collapse')}
                    tooltipPlacement="bottom"
                    onPress={props.onPressCollapse}
                >
                    <SidebarCollapseIcon size={GLYPH} color={tint} />
                </IconAction>
            ) : null}
            {isAppWindow ? (
                <>
                    <IconAction
                        {...BAR_ICON_ACTION}
                        testID="sidebar-back-button"
                        accessibilityLabel={t('common.back')}
                        tooltipPlacement="bottom"
                        disabled={!props.canNavigateBack}
                        onPress={props.onPressBack}
                    >
                        <Icon name="arrow-left" size={GLYPH} color={tint} />
                    </IconAction>
                    <IconAction
                        {...BAR_ICON_ACTION}
                        testID="sidebar-forward-button"
                        accessibilityLabel={t('sidebar.goForward')}
                        tooltipPlacement="bottom"
                        disabled={!props.canNavigateForward}
                        onPress={props.onPressForward}
                    >
                        <Icon name="arrow-right" size={GLYPH} color={tint} />
                    </IconAction>
                </>
            ) : null}
            <View style={styles.space} />
            <SessionListBarButtons {...BAR_ICON_ACTION} glyphSize={GLYPH} />
            {props.inboxEnabled && props.inboxSummary ? (
                <InboxPopoverButton {...BAR_ICON_ACTION} testID="sidebar-inbox-button" summary={props.inboxSummary} iconSize={GLYPH} />
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    bar: {
        flexShrink: 0,
        height: WINDOW_BAR_HEIGHT_PX,
        flexDirection: 'row',
        alignItems: 'center',
        paddingLeft: 18,
        paddingRight: 10,
        zIndex: 100,
    },
    appWindowBar: {
        paddingLeft: DESKTOP_WINDOW_CONTROLS_INSET_PX,
    },
    title: {
        flexShrink: 1,
        minWidth: 0,
        marginRight: 4,
        fontSize: 14,
        lineHeight: 20,
        color: theme.colors.text.primary,
        ...Typography.default('semiBold'),
    },
    space: {
        flex: 1,
        minWidth: 0,
    },
}));
