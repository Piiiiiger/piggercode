/**
 * Resolves bottom tab-bar sizing from the user's `tabBarSize` + `tabBarShowLabels`
 * settings. Shared by every bottom bar (main app + cockpit) so size and the
 * Instagram-style icon-only mode stay consistent.
 *
 * Icon-only mode (no labels) gets slightly more vertical padding so the bar keeps
 * a comfortable, balanced height.
 *
 * `activePillRadius` is the rounding of the selected-tab highlight. It scales with
 * size and gets extra rounding when labels are shown (taller tab) so the pill stays
 * visually concentric with the fully-rounded outer capsule.
 */
export type TabBarSize = 'compact' | 'regular' | 'large';

export type TabBarMetrics = Readonly<{
    iconSize: number;
    tabMinWidth: number;
    tabPaddingVertical: number;
    tabPaddingHorizontal: number;
    rowGap: number;
    showLabels: boolean;
    activePillRadius: number;
    /**
     * Side of a round button beside the bar (the "+" on the sessions list): a tab without its label, so in the
     * same glass it is never higher than the bar.
     */
    accessorySize: number;
}>;

const SIZE_PRESETS: Record<TabBarSize, Readonly<{
    iconSize: number;
    minWidth: number;
    padV: number;
    pillRadius: number;
}>> = {
    compact: { iconSize: 20, minWidth: 44, padV: 3, pillRadius: 13 },
    regular: { iconSize: 24, minWidth: 50, padV: 5, pillRadius: 16 },
    large: { iconSize: 28, minWidth: 54, padV: 7, pillRadius: 20 },
};

const LABELED_PILL_RADIUS_BOOST = 6;
/** What a tab without its label gets above and below its icon on top of the preset. */
const ICON_ONLY_EXTRA_PADDING = 4;

export function resolveTabBarMetrics(
    size: TabBarSize,
    showLabels: boolean,
    platformOS: typeof Platform.OS = Platform.OS,
): TabBarMetrics {
    const preset = SIZE_PRESETS[size] ?? SIZE_PRESETS.regular;
    const iconOnlyPaddingVertical = preset.padV + ICON_ONLY_EXTRA_PADDING;
    return {
        iconSize: preset.iconSize,
        tabMinWidth: platformOS === 'android' ? Math.max(48, preset.minWidth) : preset.minWidth,
        tabPaddingVertical: showLabels ? preset.padV : iconOnlyPaddingVertical,
        // Horizontal padding is aligned to the vertical (base) padding so each tab's
        // padding is symmetric — H = V = padV per size.
        tabPaddingHorizontal: preset.padV,
        rowGap: 0,
        showLabels,
        activePillRadius: showLabels ? preset.pillRadius + LABELED_PILL_RADIUS_BOOST : preset.pillRadius,
        accessorySize: preset.iconSize + 2 * iconOnlyPaddingVertical,
    };
}
import { Platform } from 'react-native';
