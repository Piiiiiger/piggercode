import { useLocalSettingMutable } from '@/sync/domains/state/storage';
import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { MainView } from './MainView';
import { StyleSheet } from 'react-native-unistyles';
import { PopoverScope } from '@/components/ui/popover';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { DesktopSidebarChrome } from './desktopChrome/DesktopSidebarChrome';
import { useResolvedDesktopWindowControls } from './desktopChrome/useResolvedDesktopWindowControls';
import { useDesktopSidebarHistoryNavigationAvailability } from './desktopChrome/useDesktopSidebarHistoryNavigationAvailability';
import { SidebarFoot } from './SidebarFoot';
import { SidebarMasthead } from './SidebarMasthead';
import { SidebarNewSessionRow } from './SidebarNewSessionRow';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import type { InboxSummary } from '@/hooks/inbox/useInboxSummary';

export type SidebarViewProps = Readonly<{
    desktopWindowControls?: React.ReactNode;
    inboxSummary?: InboxSummary | null;
    inboxEnabled?: boolean;
    /** The window ends with a line of keys: it offers new sessions, home, the connection and settings. */
    windowKeyBar?: boolean;
}>;

const stylesheet = StyleSheet.create(() => ({
    // The page beside it draws the one line between them.
    container: {
        flex: 1,
        overflow: 'visible',
    },
}));

export const SidebarView = React.memo((props: SidebarViewProps) => {
    const styles = stylesheet;
    const safeArea = useChromeSafeAreaInsets();
    const router = useRouter();
    const popoverBoundaryRef = React.useRef<any>(null);
    const [, setSidebarCollapsed] = useLocalSettingMutable('sidebarCollapsed');
    const navigationAvailability = useDesktopSidebarHistoryNavigationAvailability();
    const resolvedDesktopWindowControls = useResolvedDesktopWindowControls({
        variant: 'expanded',
        desktopWindowControls: props.desktopWindowControls,
        hasDesktopWindowControlsOverride: Object.prototype.hasOwnProperty.call(props, 'desktopWindowControls'),
    });

    const handleCollapseSidebar = React.useCallback(() => {
        setSidebarCollapsed(true);
    }, [setSidebarCollapsed]);

    const handleNavigateBack = React.useCallback(() => {
        const result = runGuardedNavigation(() => router.back());
        if (result !== true) {
            fireAndForget(result, { tag: 'SidebarView.nav.back' });
        }
    }, [router]);

    const handleNavigateForward = React.useCallback(() => {
        const result = runGuardedNavigation(() => {
            const historyLike = (globalThis as { history?: { forward?: () => void } }).history;
            historyLike?.forward?.();
        });
        if (result !== true) {
            fireAndForget(result, { tag: 'SidebarView.nav.forward' });
        }
    }, []);

    return (
        <View testID="sidebar-view" ref={popoverBoundaryRef} style={[styles.container, { paddingTop: safeArea.top }]}>
            <PopoverScope boundaryRef={popoverBoundaryRef}>
                <DesktopSidebarChrome
                    desktopWindowControls={resolvedDesktopWindowControls}
                    onPressCollapse={handleCollapseSidebar}
                    onPressBack={handleNavigateBack}
                    onPressForward={handleNavigateForward}
                    canNavigateBack={navigationAvailability.canNavigateBack}
                    canNavigateForward={navigationAvailability.canNavigateForward}
                    inboxSummary={props.inboxSummary}
                    inboxEnabled={props.inboxEnabled}
                />
                <SidebarMasthead />
                {props.windowKeyBar ? null : <SidebarNewSessionRow />}
                <MainView variant="sidebar" />
                {props.windowKeyBar ? null : <SidebarFoot />}
            </PopoverScope>
        </View>
    );
});
