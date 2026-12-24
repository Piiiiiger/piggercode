import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { GlassPanel } from '@/components/ui/glass/GlassPanel';
import { Icon } from '@/components/ui/icons/Icon';
import { PressableSurface } from '@/components/ui/interaction/PressableSurface';
import { resolveTabBarMetrics } from '@/components/ui/navigation/tabBarMetrics';
import { useSetting } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useOpenNewSession } from '@/components/sessions/new/navigation/useOpenNewSession';

/**
 * The "+" capsule that sits beside the floating tab bar on the sessions list — a
 * second, thumb-reachable way into the new-session flow while the header "+" stays
 * where it is.
 *
 * It is a SIBLING of the bar, never a fifth tab: creating a session is not a
 * navigation destination, it must never take the active-tab highlight, and iOS 26
 * places its own search button the same way. `FloatingTabBarSurface` places it; this
 * component is a circle of the size the bar's own metrics give it, and lets `GlassPanel`
 * paint the same material, rim and cast shadow as the bar.
 */

/** Matches the bar's capsule; both clamp to a full pill at any height. */
const CAPSULE_RADIUS = 999;

const styles = StyleSheet.create({
    press: {
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: CAPSULE_RADIUS,
    },
});

export const TabBarNewSessionButton = React.memo(function TabBarNewSessionButton() {
    const openNewSession = useOpenNewSession();
    const { theme } = useUnistyles();
    const metrics = resolveTabBarMetrics(useSetting('tabBarSize'), useSetting('tabBarShowLabels'));

    return (
        <GlassPanel radius={CAPSULE_RADIUS}>
            <PressableSurface
                testID="tabbar-start-new-session"
                accessibilityRole="button"
                accessibilityLabel={t('newSession.title')}
                onPress={openNewSession}
                // Keep this capsule's hit area out of the neighbouring tab's expanded press area.
                focusRingRadius={CAPSULE_RADIUS}
                style={[styles.press, { width: metrics.accessorySize, height: metrics.accessorySize }]}
            >
                <Icon name="plus" size={metrics.iconSize} color={theme.colors.text.primary} />
            </PressableSurface>
        </GlassPanel>
    );
});
