import { ICON_SIZE } from '@/components/ui/icons/Icon';

/**
 * The one bar at the top of the window, over the sidebar and over the page beside it. A Mac draws its
 * own window buttons on it: `trafficLightPosition` in src-tauri/tauri*.conf.json puts them on its middle
 * line, from 10 to 64 px.
 */
export const WINDOW_BAR_HEIGHT_PX = 44;
export const DESKTOP_MAIN_CONTENT_DRAG_HEIGHT_PX = WINDOW_BAR_HEIGHT_PX;
export const DESKTOP_WINDOW_CONTROLS_INSET_PX = 8;
export const DESKTOP_WINDOW_CONTROLS_SLOT_MIN_WIDTH_PX = 70;
export const DESKTOP_WINDOW_CONTROLS_SLOT_MIN_HEIGHT_PX = 28;
export const DESKTOP_WINDOW_CONTROLS_BUTTON_SIZE_PX = 22;
/** Glyphs in the sidebar's bar and foot, and in the collapsed rail. */
export const DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX = ICON_SIZE.sm;
export const DESKTOP_SIDEBAR_CHROME_COLLAPSED_HORIZONTAL_PADDING_PX = 8;
export const DESKTOP_SIDEBAR_CHROME_COLLAPSED_VERTICAL_GAP_PX = 8;
