import * as React from 'react';
import { Platform, View } from 'react-native';
import { useRouter } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useLocalSettingMutable } from '@/sync/domains/state/storage';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { t } from '@/text';
import { IconAction } from '@/components/ui/buttons/IconAction';
import { SidebarExpandIcon } from './SidebarIcons';
import { SidebarLogoButton } from './SidebarLogoButton';
import {
    DESKTOP_SIDEBAR_CHROME_COLLAPSED_HORIZONTAL_PADDING_PX,
    DESKTOP_SIDEBAR_CHROME_COLLAPSED_VERTICAL_GAP_PX,
    DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX,
} from './desktopChrome/desktopChromeMetrics';
import { DesktopShellWindowControlsHost } from './desktopChrome/DesktopShellWindowControlsHost';
import { useResolvedDesktopWindowControls } from './desktopChrome/useResolvedDesktopWindowControls';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { ActionOperationActivityButton } from '@/components/inbox/actionOperations/ActionOperationActivityButton';
import { InboxPopoverButton } from '@/components/inbox/InboxPopoverButton';
import { UpdatesEntry } from '@/components/updates/UpdatesPopoverButton';
import type { InboxSummary } from '@/hooks/inbox/useInboxSummary';

export type CollapsedSidebarViewProps = Readonly<{
    desktopWindowControls?: React.ReactNode;
    focusModeActive?: boolean;
    onExitFocusMode?: () => void;
    onRequestExpand?: () => void;
    inboxSummary?: InboxSummary | null;
    inboxEnabled?: boolean;
}>;

const styles = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
        backgroundColor: theme.colors.background.canvas,
        paddingHorizontal: DESKTOP_SIDEBAR_CHROME_COLLAPSED_HORIZONTAL_PADDING_PX,
        gap: DESKTOP_SIDEBAR_CHROME_COLLAPSED_VERTICAL_GAP_PX,
    },
    chrome: {
        alignItems: 'center',
        gap: DESKTOP_SIDEBAR_CHROME_COLLAPSED_VERTICAL_GAP_PX,
        paddingTop: DESKTOP_SIDEBAR_CHROME_COLLAPSED_VERTICAL_GAP_PX,
    },
    controlsHost: {
        minWidth: 0,
        alignSelf: 'stretch',
        alignItems: 'center',
    },
    controlsSlot: {
        minWidth: 0,
        alignSelf: 'stretch',
    },
    controlsContent: {
        justifyContent: 'center',
    },
}));

export const CollapsedSidebarView = React.memo((props: CollapsedSidebarViewProps) => {
    const { focusModeActive = false, onExitFocusMode, onRequestExpand } = props;
    const [, setSidebarCollapsed] = useLocalSettingMutable('sidebarCollapsed');
    const router = useRouter();
    const safeArea = useChromeSafeAreaInsets();
    const { theme } = useUnistyles();
    const resolvedDesktopWindowControls = useResolvedDesktopWindowControls({
        variant: 'collapsed',
        desktopWindowControls: props.desktopWindowControls,
        hasDesktopWindowControlsOverride: Object.prototype.hasOwnProperty.call(props, 'desktopWindowControls'),
    });

    const handleExpand = React.useCallback(() => {
        if (onRequestExpand) {
            onRequestExpand();
            return;
        }
        setSidebarCollapsed(false);
    }, [onRequestExpand, setSidebarCollapsed]);

    const handleHome = React.useCallback(() => {
        if (focusModeActive) {
            onExitFocusMode?.();
        }
        const result = runGuardedNavigation(() => router.push('/'));
        if (result !== true) {
            fireAndForget(result, { tag: 'CollapsedSidebarView.nav.home' });
        }
    }, [focusModeActive, onExitFocusMode, router]);

    return (
        <View style={[styles.container, { paddingTop: safeArea.top }]}>
            <View testID="desktop-collapsed-shell-chrome" style={styles.chrome}>
                <DesktopShellWindowControlsHost
                    style={styles.controlsHost}
                    slotStyle={styles.controlsSlot}
                    contentStyle={styles.controlsContent}
                >
                    {resolvedDesktopWindowControls}
                </DesktopShellWindowControlsHost>
                <SidebarLogoButton
                    testID="collapsed-sidebar-home-button"
                    size="md"
                    tooltipPlacement="right"
                    onPress={handleHome}
                />
                {props.inboxEnabled && props.inboxSummary ? (
                    <InboxPopoverButton
                        summary={props.inboxSummary}
                        size="md"
                        iconSize={DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX}
                        testID="collapsed-sidebar-inbox-button"
                    />
                ) : null}
                <UpdatesEntry variant="icon" size="md" tooltipPlacement="right" iconSize={DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX} testID="collapsed-sidebar-updates-button" />
                <ActionOperationActivityButton
                    testID="collapsed-sidebar-action-operations"
                    size="md"
                    iconSize={DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX}
                />
                {Platform.OS === 'web' ? (
                    <IconAction
                        testID="sidebar-expand-button"
                        size="md"
                        tooltipPlacement="right"
                        onPress={handleExpand}
                        accessibilityLabel={t('common.expand')}
                    >
                        {/* The rail IS the collapsed state, so this button expands. It used to
                            take the collapse glyph and the component's default size, which made it
                            both the wrong icon and a different size from the same control in the
                            expanded chrome. */}
                        <SidebarExpandIcon
                            size={DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX}
                            color={theme.colors.text.secondary}
                        />
                    </IconAction>
                ) : null}
            </View>
        </View>
    );
});
