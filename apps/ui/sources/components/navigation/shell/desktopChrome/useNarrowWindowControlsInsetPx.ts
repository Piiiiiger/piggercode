import { ICON_ACTION_BOX_PX } from '@/components/ui/buttons/IconAction';
import { useSharedUpdatesSummary } from '@/updates/useUpdatesSummary';
import { useDeviceType } from '@/utils/platform/responsive';
import { isTauriDesktop } from '@/utils/platform/tauri';

import { DESKTOP_WINDOW_CONTROLS_INSET_PX, DESKTOP_WINDOW_CONTROLS_SLOT_MIN_WIDTH_PX } from './desktopChromeMetrics';

const GAP_PX = 8;

/**
 * A desktop window too narrow for the sidebar shows its own buttons, and the updates mark when there is
 * one, over the top left of the page. This is the room a bar there leaves for them; 0 everywhere else.
 */
export function useNarrowWindowControlsInsetPx(): number {
    const deviceType = useDeviceType();
    const updates = useSharedUpdatesSummary();
    if (deviceType !== 'phone' || !isTauriDesktop()) return 0;
    return DESKTOP_WINDOW_CONTROLS_INSET_PX + DESKTOP_WINDOW_CONTROLS_SLOT_MIN_WIDTH_PX + GAP_PX
        + (updates.visible ? ICON_ACTION_BOX_PX.sm + GAP_PX : 0);
}
