import { useLocalSettingMutable, useSetting } from '@/sync/domains/state/storage';
import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { MainView } from './MainView';
import { StyleSheet } from 'react-native-unistyles';
import { PopoverScope } from '@/components/ui/popover';
import { config } from '@/config';
import { isStackContext } from '@/sync/domains/server/serverContext';
import { isUsingCustomServer } from '@/sync/domains/server/serverConfig';
import { resolveVisibleAppEnvironmentBadge } from '@/sync/runtime/appVariant';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { DesktopSidebarChrome } from './desktopChrome/DesktopSidebarChrome';
import { useResolvedDesktopWindowControls } from './desktopChrome/useResolvedDesktopWindowControls';
import { useDesktopSidebarHistoryNavigationAvailability } from './desktopChrome/useDesktopSidebarHistoryNavigationAvailability';
import { SidebarFoot } from './SidebarFoot';
import { SidebarNewSessionRow } from './SidebarNewSessionRow';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import type { InboxSummary } from '@/hooks/inbox/useInboxSummary';

export type SidebarViewProps = Readonly<{
    desktopWindowControls?: React.ReactNode;
    inboxSummary?: InboxSummary | null;
    inboxEnabled?: boolean;
}>;

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
        // The page beside it draws the one line between them.
        backgroundColor: theme.colors.background.canvas,
        overflow: 'visible',
    },
}));

export const SidebarView = React.memo((props: SidebarViewProps) => {
    const styles = stylesheet;
    const safeArea = useChromeSafeAreaInsets();
    const router = useRouter();
    const popoverBoundaryRef = React.useRef<any>(null);
    const showEnvironmentBadge = useSetting('showEnvironmentBadge');
    const [, setSidebarCollapsed] = useLocalSettingMutable('sidebarCollapsed');
    const navigationAvailability = useDesktopSidebarHistoryNavigationAvailability();
    const resolvedDesktopWindowControls = useResolvedDesktopWindowControls({
        variant: 'expanded',
        desktopWindowControls: props.desktopWindowControls,
        hasDesktopWindowControlsOverride: Object.prototype.hasOwnProperty.call(props, 'desktopWindowControls'),
    });
    const environmentBadge = resolveVisibleAppEnvironmentBadge({
        showEnvironmentBadge,
        appVariant: config.variant,
        envAppEnv: process.env.APP_ENV,
        envExpoPublicAppEnv: process.env.EXPO_PUBLIC_APP_ENV,
        isStackContext: isStackContext(),
        isUsingCustomServer: isUsingCustomServer(),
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
                <SidebarNewSessionRow />
                <MainView variant="sidebar" />
                <SidebarFoot environmentBadge={environmentBadge} />
            </PopoverScope>
        </View>
    );
});
