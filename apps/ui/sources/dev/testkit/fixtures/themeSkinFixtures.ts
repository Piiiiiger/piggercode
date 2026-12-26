import type { Theme } from '@/theme';
import { getBuiltInThemeProfileDefinition } from '@/theme/profiles/builtInThemeProfiles';
import { resolveThemeProfile } from '@/theme/profiles/resolveThemeProfile';
import type { BuiltInThemeProfilePresetId } from '@/theme/profiles/themeProfileTypes';
import { resolveThemeSkin } from '@/theme/skins/resolveThemeSkin';
import type { ThemeSkin } from '@/theme/skins/themeSkin';

/** One of the app's own themes, as the running app makes it. */
export function builtInTheme(presetId: BuiltInThemeProfilePresetId): Theme {
    const { preferredMode, profile } = getBuiltInThemeProfileDefinition(presetId)!;
    return resolveThemeProfile({ mode: preferredMode, profile });
}

export function builtInThemeSkin(presetId: BuiltInThemeProfilePresetId): ThemeSkin {
    return resolveThemeSkin(builtInTheme(presetId));
}
