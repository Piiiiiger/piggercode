import { getBuiltInThemeProfileDefinition } from '@/theme/profiles/builtInThemeProfiles';
import { resolveThemeProfile } from '@/theme/profiles/resolveThemeProfile';
import type { BuiltInThemeProfilePresetId } from '@/theme/profiles/themeProfileTypes';
import { resolveThemeSkin } from '@/theme/skins/resolveThemeSkin';
import type { ThemeSkin } from '@/theme/skins/themeSkin';

/** The skin of one of the app's own themes, as the running app makes it. */
export function builtInThemeSkin(presetId: BuiltInThemeProfilePresetId): ThemeSkin {
    const { preferredMode, profile } = getBuiltInThemeProfileDefinition(presetId)!;
    return resolveThemeSkin(resolveThemeProfile({ mode: preferredMode, profile }));
}
