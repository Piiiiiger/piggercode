import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';

const environment = vi.hoisted(() => ({ deviceType: 'phone' as 'phone' | 'tablet', desktopApp: true, updates: false }));

vi.mock('@/utils/platform/responsive', () => ({ useDeviceType: () => environment.deviceType }));
vi.mock('@/utils/platform/tauri', () => ({ isTauriDesktop: () => environment.desktopApp }));
vi.mock('@/updates/useUpdatesSummary', () => ({ useSharedUpdatesSummary: () => ({ visible: environment.updates }) }));

import { useNarrowWindowControlsInsetPx } from './useNarrowWindowControlsInsetPx';

async function inset() {
    return (await renderHook(() => useNarrowWindowControlsInsetPx())).getCurrent();
}

describe('useNarrowWindowControlsInsetPx', () => {
    beforeEach(() => {
        environment.deviceType = 'phone';
        environment.desktopApp = true;
        environment.updates = false;
    });

    it('leaves room for the window\'s own buttons, and more while an update waits beside them', async () => {
        const buttons = await inset();
        expect(buttons).toBeGreaterThan(70);
        environment.updates = true;
        expect(await inset()).toBeGreaterThan(buttons + 28);
    });

    it('is nothing in a wide window, whose sidebar holds the buttons, and in a browser', async () => {
        environment.deviceType = 'tablet';
        expect(await inset()).toBe(0);
        environment.deviceType = 'phone';
        environment.desktopApp = false;
        expect(await inset()).toBe(0);
    });
});
