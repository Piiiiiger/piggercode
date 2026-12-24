import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { GLASS_PANEL_RIM_WIDTH, GlassPanel } from '@/components/ui/glass/GlassPanel';
import { layout } from '@/components/ui/layout/layout';
import { resolveFloatingTabBarBottomPadding } from './floatingTabBarBottomInset';

/**
 * Floating, rounded iOS-26-style chrome shell for the bottom tab bars.
 *
 * Centers a capsule that floats above the safe-area inset and fills it with the
 * shared `GlassPanel` (tiered Liquid Glass / blur / solid material + glass rim +
 * inner shadow + cast shadow). This component owns only the floating *position*:
 * the side gutters, top/bottom gaps, and content max-width. Bars pass their tab
 * row as `children` plus the bottom safe-area inset.
 */
// Tuned to match the iOS 26 Liquid Glass tab bar: a capsule that *sizes to its
// content* and floats centered (deliberate negative space on the sides) rather
// than spanning the full width. `FLOATING_SIDE_GUTTER` is the minimum breathing
// room so a wide bar never touches the screen edges; the bar shrink-wraps its
// tabs and only compresses if it would exceed that bound.
// Large radius → clamps to a full capsule at any bar height (matches the iOS 26 /
// Instagram fully-rounded floating bar).
const TAB_BAR_RADIUS = 999;
const FLOATING_SIDE_GUTTER = 16;
const FLOATING_TOP_GAP = 4;
// Capsule inner padding. Combined with the active-highlight inset (CockpitTabBar/
// TabBar `activePill`: left/right 4, top/bottom 3) this sets the gap from the
// capsule rim to a selected tab at the edge: H = 2 + 4 = 6, V = 0 + 3 = 3.
const PILL_PADDING_VERTICAL = 0;
const PILL_PADDING_HORIZONTAL = 2;
// Breathing room between the bar and a sibling capsule. iOS 26 sets its search
// button off the tab bar by roughly this much, and it matches the widest tab gap
// so the two capsules read as one system rather than one control cut in half.
const ACCESSORY_GAP = 8;
// Extra breathing room between the accessory and the screen's edge, on top of `FLOATING_SIDE_GUTTER`.
const ACCESSORY_EDGE_INSET = 8;

const styles = StyleSheet.create({
    positioner: {
        alignItems: 'center',
        paddingHorizontal: FLOATING_SIDE_GUTTER,
        paddingTop: FLOATING_TOP_GAP,
        backgroundColor: 'transparent',
    },
    pill: {
        paddingHorizontal: PILL_PADDING_HORIZONTAL,
        paddingVertical: PILL_PADDING_VERTICAL,
    },
    accessoryRow: {
        flexDirection: 'row',
        alignSelf: 'stretch',
    },
    // Two equal sides keep the bar centred on the SCREEN rather than in the space the accessory
    // leaves over. The accessory's side also has a least width (its own, given where it renders):
    // where a phone is too narrow for both, the opposite side gives way first and the bar moves
    // over instead of running under the accessory.
    oppositeSide: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
    },
    accessorySide: {
        flexGrow: 1,
        flexShrink: 0,
        flexBasis: 0,
    },
    // Out of the row's flow, so the bar alone sets the row's height. That is load-bearing: the
    // chrome host publishes the measured height into `SessionCockpitChromeRegistry`, and the
    // session list padding, settings footer, composer reservation and selection action bar all
    // pad by it.
    accessory: {
        position: 'absolute',
        top: 0,
        bottom: 0,
        right: ACCESSORY_EDGE_INSET,
        justifyContent: 'center',
    },
    accessoryRowBar: {
        flexShrink: 1,
        alignItems: 'center',
        justifyContent: 'center',
        marginHorizontal: ACCESSORY_GAP,
    },
});

export type FloatingTabBarSurfaceProps = Readonly<{
    children: React.ReactNode;
    bottomInset: number;
    /**
     * The bar sits on an opaque reserved band (in-flow cockpit chrome). The band
     * itself is painted by the chrome host so it can fade independently; this flag
     * only softens the cast shadow, which reads too strong over the opaque band.
     */
    opaqueBand?: boolean;
    /**
     * Optional sibling capsule rendered to the right of the bar — the iOS 26 shape,
     * where the search button is its own capsule next to the tab bar rather than a
     * tab inside it. Omitted by default: every other bottom bar renders the bar
     * alone, and the tree stays flat for them. `size` is the side of what its glass
     * holds; the row keeps that much room clear of the bar.
     */
    trailingAccessory?: Readonly<{ element: React.ReactNode; size: number }>;
    testID?: string;
}>;

export const FloatingTabBarSurface = React.memo(function FloatingTabBarSurface(props: FloatingTabBarSurfaceProps) {
    const bottomPadding = resolveFloatingTabBarBottomPadding(props.bottomInset, Platform.OS === 'ios');

    const bar = (
        <GlassPanel
            testID={props.testID}
            radius={TAB_BAR_RADIUS}
            maxWidth={layout.maxWidth}
            softShadow={props.opaqueBand === true}
            style={styles.pill}
        >
            {props.children}
        </GlassPanel>
    );

    return (
        <View
            pointerEvents="box-none"
            style={[styles.positioner, { paddingBottom: bottomPadding }]}
        >
            {props.trailingAccessory === undefined ? bar : (
                <View pointerEvents="box-none" style={styles.accessoryRow}>
                    <View pointerEvents="none" style={styles.oppositeSide} />
                    <View style={styles.accessoryRowBar}>
                        {bar}
                    </View>
                    <View
                        pointerEvents="box-none"
                        style={[
                            styles.accessorySide,
                            { minWidth: props.trailingAccessory.size + 2 * GLASS_PANEL_RIM_WIDTH + ACCESSORY_EDGE_INSET },
                        ]}
                    >
                        <View pointerEvents="box-none" style={styles.accessory}>
                            {props.trailingAccessory.element}
                        </View>
                    </View>
                </View>
            )}
        </View>
    );
});
