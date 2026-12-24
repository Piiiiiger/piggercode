import { StyleSheet } from 'react-native-unistyles';
import {
    DESKTOP_WINDOW_CONTROLS_BUTTON_SIZE_PX,
    DESKTOP_WINDOW_CONTROLS_SLOT_MIN_HEIGHT_PX,
    DESKTOP_WINDOW_CONTROLS_SLOT_MIN_WIDTH_PX,
} from './desktopChromeMetrics';

/** The window's own buttons and what stands beside them, wherever the shell shows them. */
export const desktopSidebarChromeStyles = StyleSheet.create((theme) => ({
    windowControlsHost: {
        flexShrink: 0,
        minWidth: DESKTOP_WINDOW_CONTROLS_SLOT_MIN_WIDTH_PX,
        alignItems: 'flex-start',
        justifyContent: 'center',
        position: 'relative',
        zIndex: 1,
    },
    updateIndicatorHost: {
        flexShrink: 0,
        alignItems: 'center',
        justifyContent: 'center',
    },
    windowControlsSlot: {
        minWidth: DESKTOP_WINDOW_CONTROLS_SLOT_MIN_WIDTH_PX,
        minHeight: DESKTOP_WINDOW_CONTROLS_SLOT_MIN_HEIGHT_PX,
        position: 'relative',
        justifyContent: 'center',
    },
    windowControlsContent: {
        minHeight: DESKTOP_WINDOW_CONTROLS_SLOT_MIN_HEIGHT_PX,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    windowDragRegion: {
        ...StyleSheet.absoluteFillObject,
        borderRadius: DESKTOP_WINDOW_CONTROLS_SLOT_MIN_HEIGHT_PX / 2,
    },
    windowControlsButtons: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
    },
    windowControlsButtonsColumn: {
        flexDirection: 'column',
        alignItems: 'center',
        gap: 6,
    },
    windowControlsButton: {
        width: DESKTOP_WINDOW_CONTROLS_BUTTON_SIZE_PX,
        height: DESKTOP_WINDOW_CONTROLS_BUTTON_SIZE_PX,
        borderRadius: DESKTOP_WINDOW_CONTROLS_BUTTON_SIZE_PX / 2,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
    },
}));
