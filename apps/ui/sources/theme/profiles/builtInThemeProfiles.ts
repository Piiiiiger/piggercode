import {
    BOLD_THEME_PROFILES,
    FLOATING_THEME_PROFILES,
    PIXEL_THEME_PROFILES,
    PRINT_THEME_PROFILES,
    TERMINAL_THEME_PROFILES,
} from './skinThemeProfiles';
import type { BuiltInThemeProfileDefinition, BuiltInThemeProfilePresetId } from './themeProfileTypes';

/** The themes the app brings. Each changes the whole look, not only the colors: it names its skin (`theme/skins`). */
export const BUILT_IN_THEME_PROFILES: readonly BuiltInThemeProfileDefinition[] = [
    ...TERMINAL_THEME_PROFILES,
    ...FLOATING_THEME_PROFILES,
    ...PRINT_THEME_PROFILES,
    ...PIXEL_THEME_PROFILES,
    ...BOLD_THEME_PROFILES,
];

export const getBuiltInThemeProfileDefinition = (presetId: BuiltInThemeProfilePresetId): BuiltInThemeProfileDefinition | undefined => (
    BUILT_IN_THEME_PROFILES.find((definition) => definition.presetId === presetId)
);

export const isBuiltInThemeProfilePresetId = (value: string | null | undefined): value is BuiltInThemeProfilePresetId => (
    typeof value === 'string' && BUILT_IN_THEME_PROFILES.some((definition) => definition.presetId === value)
);
