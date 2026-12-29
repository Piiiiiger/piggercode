import type { LocalSettings } from '@/sync/domains/settings/localSettings';

export function tuckDesktopPetOverlay(params: Readonly<{
    applyLocalSettings: (delta: Partial<LocalSettings>) => void;
}>): void {
    params.applyLocalSettings({
        desktopPetOverlayEnabledOverride: 'disabled',
    });
}

export function closeAppShellPetCompanion(params: Readonly<{
    applyLocalSettings: (delta: Partial<LocalSettings>) => void;
}>): void {
    params.applyLocalSettings({
        petsEnabledOverride: 'disabled',
    });
}
