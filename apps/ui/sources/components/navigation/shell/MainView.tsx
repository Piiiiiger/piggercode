import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { ActivitySpinner, HERO_SPINNER_SIZE } from '@/components/ui/feedback/ActivitySpinner';
import {
    useVisibleSessionListPaneState,
} from '@/hooks/session/useVisibleSessionListViewData';
import { useIsTablet } from '@/utils/platform/responsive';
import { usePathname } from 'expo-router';
import { SessionGettingStartedGuidance } from '@/components/sessions/guidance/SessionGettingStartedGuidance';
import { HiddenInactiveSessionsEmptyState } from '@/components/sessions/guidance/HiddenInactiveSessionsEmptyState';
import { SessionsListContent } from '@/components/sessions/shell/SessionsList';
import { readSessionIdFromPathname } from '@/components/sessions/shell/readSessionIdFromPathname';
import { SessionsListStorageChrome } from '@/components/sessions/shell/SessionsListStorageChrome';
import type { SessionListStorageFilter } from '@/sync/domains/session/sessionStorageKind';
import {
    resolveSessionListSurfaceOwnership,
    resolveSidebarSessionListSurfaceInteractive,
    SESSION_LIST_SURFACE_OWNER_SIDEBAR,
} from '@/components/sessions/shell/surface/sessionListSurfaceOwnership';
import { InboxView } from '@/components/navigation/shell/InboxView';
import { FriendsView } from '@/components/navigation/shell/FriendsView';
import { SessionsListWrapper } from '@/components/sessions/shell/SessionsListWrapper';
import { PhoneMainBar, type PhoneMainTab } from './PhoneMainBar';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useThemeSkin } from '@/theme/skins/ThemeSkinContext';
import { useFriendsEnabled } from '@/hooks/server/useFriendsEnabled';
import { useInboxAvailable } from '@/hooks/inbox/useInboxAvailable';
import { useTabState } from '@/hooks/ui/useTabState';
import { Text } from '@/components/ui/text/Text';
import { getFeatureBuildPolicyDecision } from '@/sync/domains/features/featureBuildPolicy';
import type { FeatureId } from '@piggercode/protocol';

interface MainViewProps {
    variant: 'phone' | 'sidebar';
}

type MainViewLoadedProps = MainViewProps & Readonly<{
    isTablet: boolean;
    pathname: string;
}>;

const styles = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
    },
    sidebarContainer: {
        flex: 1,
        flexBasis: 0,
        flexGrow: 1,
    },
    // The one fill behind a phone's lists, as the window's is behind the sidebar.
    phoneContainer: {
        flex: 1,
        backgroundColor: theme.colors.background.canvas,
    },
    sidebarContentContainer: {
        flex: 1,
        flexBasis: 0,
        flexGrow: 1,
    },
    loadingContainerWrapper: {
        flex: 1,
        flexBasis: 0,
        flexGrow: 1,
    },
    loadingContainer: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingBottom: 32,
    },
    tabletLoadingContainer: {
        flex: 1,
        flexBasis: 0,
        flexGrow: 1,
        justifyContent: 'center',
        alignItems: 'center',
    },
    emptyStateContainer: {
        flex: 1,
        flexBasis: 0,
        flexGrow: 1,
        flexDirection: 'column',
    },
    emptyStateContentContainer: {
        flex: 1,
        flexBasis: 0,
        flexGrow: 1,
    },
    sidebarEmptyHintContainer: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'flex-start',
        paddingHorizontal: 16,
        paddingTop: 24,
        gap: 8,
    },
    sidebarEmptyHintTitle: {
        fontSize: 15,
        color: theme.colors.text.primary,
        ...Typography.default('semiBold'),
    },
    sidebarEmptyHintSubtitle: {
        fontSize: 13,
        color: theme.colors.text.secondary,
        textAlign: 'center',
        ...Typography.default(),
    },
    primaryPaneFallback: {
        flex: 1,
        flexBasis: 0,
        flexGrow: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 20,
        backgroundColor: theme.colors.background.canvas,
    },
    primaryPaneFallbackText: {
        textAlign: 'center',
        maxWidth: 520,
        color: theme.colors.text.secondary,
        fontSize: 15,
        ...Typography.default(),
    },
}));

const SESSION_GETTING_STARTED_GUIDANCE_FEATURE_ID = 'app.ui.sessionGettingStartedGuidance' as const satisfies FeatureId;

const SidebarMainViewContent = React.memo(function SidebarMainViewContent({
    isTablet,
    pathname,
}: Readonly<{
    isTablet: boolean;
    pathname: string;
}>) {
    const { theme } = useUnistyles();
    // Happier and direct sessions share one list.
    const storageKind: SessionListStorageFilter = 'all';
    const activeSessionId = React.useMemo(() => readSessionIdFromPathname(pathname), [pathname]);
    const surfaceOwnership = React.useMemo(
        () => resolveSessionListSurfaceOwnership({
            ownerKey: SESSION_LIST_SURFACE_OWNER_SIDEBAR,
            interactiveOwnerKey: SESSION_LIST_SURFACE_OWNER_SIDEBAR,
            visible: true,
            interactive: resolveSidebarSessionListSurfaceInteractive(pathname),
        }),
        [pathname],
    );
    const {
        sessionListViewData,
        visibleSessionCount,
        hasHiddenInactiveSessions,
    } = useVisibleSessionListPaneState(storageKind, {
        activeSessionId,
        sessionListSurfaceDataActive: surfaceOwnership.dataActive,
    });

    const storageChrome = (
        <SessionsListStorageChrome data={sessionListViewData} listShown={visibleSessionCount > 0} />
    );

    let content: React.ReactNode;
    if (sessionListViewData === null) {
        content = (
            <View style={styles.sidebarContainer}>
                {storageChrome}
                <View style={styles.sidebarContentContainer}>
                    <View style={styles.tabletLoadingContainer}>
                        <ActivitySpinner size={HERO_SPINNER_SIZE} color={theme.colors.text.secondary} />
                    </View>
                </View>
            </View>
        );
    } else if (visibleSessionCount === 0) {
        const suppressSidebarGuidance = isTablet && pathname === '/';
        content = (
            <View style={styles.sidebarContainer}>
                {storageChrome}
                <View style={styles.sidebarContentContainer}>
                    <View style={styles.emptyStateContainer}>
                        {hasHiddenInactiveSessions ? (
                            <HiddenInactiveSessionsEmptyState />
                        ) : suppressSidebarGuidance ? (
                            <View style={styles.sidebarEmptyHintContainer}>
                                <Text style={styles.sidebarEmptyHintTitle}>{t('components.emptySessionsTablet.noActiveSessions')}</Text>
                                <Text style={styles.sidebarEmptyHintSubtitle}>{t('components.emptySessionsTablet.startNewSessionDescription')}</Text>
                            </View>
                        ) : (
                            <SessionGettingStartedGuidance variant="sidebar" />
                        )}
                    </View>
                </View>
            </View>
        );
    } else {
        content = (
            <View style={styles.sidebarContainer}>
                {storageChrome}
                <View style={styles.sidebarContentContainer}>
                    <SessionsListContent
                        storageKind={storageKind}
                        data={sessionListViewData}
                        pathname={pathname}
                        surfaceOwnership={surfaceOwnership}
                    />
                </View>
            </View>
        );
    }

    return content;
});

const PhoneMainViewContent = React.memo(function PhoneMainViewContent({
    isTablet,
    pathname,
}: Readonly<{
    isTablet: boolean;
    pathname: string;
}>) {
    return <PhoneTabbedMainViewContent isTablet={isTablet} pathname={pathname} />;
});

const PhoneTabbedMainViewContent = React.memo(function PhoneTabbedMainViewContent({
    isTablet,
    pathname,
}: Readonly<{
    isTablet: boolean;
    pathname: string;
}>) {
    const friendsEnabled = useFriendsEnabled();
    const inboxEnabled = useInboxAvailable();
    const { ground } = useThemeSkin();
    // Tab state management
    // NOTE: Zen tab removed - the feature never got to a useful state
    const { activeTab, setActiveTab } = useTabState();
    const routePinnedPhoneTab: PhoneMainTab | null = pathname === '/' ? 'sessions' : null;
    const effectiveActiveTab = routePinnedPhoneTab ?? activeTab;

    React.useEffect(() => {
        if (routePinnedPhoneTab !== null) return;
        if (!inboxEnabled && activeTab === 'inbox') {
            void setActiveTab('sessions');
            return;
        }

        if (friendsEnabled) return;
        if (activeTab !== 'friends') return;
        void setActiveTab('sessions');
    }, [activeTab, friendsEnabled, inboxEnabled, routePinnedPhoneTab, setActiveTab]);

    const headerTab: PhoneMainTab = React.useMemo(() => {
        const normalized = (effectiveActiveTab === 'inbox' || effectiveActiveTab === 'friends' || effectiveActiveTab === 'sessions' || effectiveActiveTab === 'settings')
            ? effectiveActiveTab
            : 'sessions';
        if (!inboxEnabled && normalized === 'inbox') return 'sessions';
        if (!friendsEnabled && normalized === 'friends') return 'sessions';
        return normalized;
    }, [effectiveActiveTab, friendsEnabled, inboxEnabled]);

    const renderTabContent = React.useCallback(() => {
        switch (effectiveActiveTab) {
            case 'inbox':
                return inboxEnabled ? <InboxView /> : <SessionsListWrapper />;
            case 'friends':
                return friendsEnabled ? <FriendsView /> : <SessionsListWrapper />;
            case 'sessions':
            default:
                return <SessionsListWrapper pathname="/" />;
        }
    }, [effectiveActiveTab, friendsEnabled, inboxEnabled]);

    if (isTablet) {
        const buildPolicyDecision = getFeatureBuildPolicyDecision(SESSION_GETTING_STARTED_GUIDANCE_FEATURE_ID);
        if (buildPolicyDecision !== 'deny') {
            return <SessionGettingStartedGuidance variant="primaryPane" />;
        }
        return (
            <View testID="mainview-tablet-primary-pane-fallback" style={styles.primaryPaneFallback}>
                <Text style={styles.primaryPaneFallbackText}>
                    {t('components.emptyMainScreen.readyToCode')}
                </Text>
            </View>
        );
    }

    return (
        <View style={[styles.phoneContainer, ground]}>
            <PhoneMainBar activeTab={headerTab} />
            {renderTabContent()}
        </View>
    );
});

const MainViewLoaded = React.memo(({ variant, isTablet, pathname }: MainViewLoadedProps) => {
    if (variant === 'sidebar') {
        return <SidebarMainViewContent isTablet={isTablet} pathname={pathname} />;
    }
    return <PhoneMainViewContent isTablet={isTablet} pathname={pathname} />;
});

export const MainView = React.memo((props: MainViewProps) => {
    const pathname = usePathname();
    const isTablet = useIsTablet();
    return <MainViewLoaded {...props} pathname={pathname} isTablet={isTablet} />;
});
