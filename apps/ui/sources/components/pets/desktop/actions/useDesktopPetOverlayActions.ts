import * as React from 'react';

import type { PetCompanionTrayItem } from '@/components/pets/activity';
import {
    showMainWindowFromDesktopPetOverlay,
} from '@/components/pets/desktop/bridge/desktopPetOverlayBridge';
import { useApplyLocalSettings } from '@/sync/store/settingsWriters';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { tuckDesktopPetOverlay } from './desktopPetOverlayActions';

export function useDesktopPetOverlayActions(): Readonly<{
    openTrayItem: (item: PetCompanionTrayItem) => void;
    tuck: () => void;
}> {
    const applyLocalSettings = useApplyLocalSettings();

    // This window holds only the pet: the main window shows the session.
    const openTrayItem = React.useCallback((item: PetCompanionTrayItem) => {
        fireAndForget(showMainWindowFromDesktopPetOverlay({
            reason: 'tray-action',
            targetSessionId: item.sessionId,
        }), { tag: 'DesktopPetOverlay.openTrayItem' });
    }, []);

    const tuck = React.useCallback(() => {
        tuckDesktopPetOverlay({ applyLocalSettings });
    }, [applyLocalSettings]);

    return { openTrayItem, tuck };
}
