import type { TranslationKeyNoParams } from '@/text';

import type { BuiltInThemeProfilePresetId, ThemeProfileMode } from './themeProfileTypes';

export type BuiltInThemePair = Readonly<{
    id: string;
    translationKey: TranslationKeyNoParams;
    /** The profile for each mode; `null` is the base theme of that mode. */
    profileIds: Readonly<Record<ThemeProfileMode, BuiltInThemeProfilePresetId | null>>;
}>;

/** Built-in themes with a light and a dark look, in the order the theme store shows them. */
export const BUILT_IN_THEME_PAIRS: readonly BuiltInThemePair[] = [
    { id: 'claudeCode', translationKey: 'settingsAppearance.themeProfiles.pairs.claudeCode', profileIds: { light: 'claudeCodeLight', dark: 'claudeCodeDark' } },
    { id: 'calm', translationKey: 'settingsAppearance.themeProfiles.pairs.calm', profileIds: { light: 'calmLight', dark: 'calmDark' } },
    { id: 'original', translationKey: 'settingsAppearance.themeProfiles.pairs.original', profileIds: { light: null, dark: null } },
    { id: 'crisp', translationKey: 'settingsAppearance.themeProfiles.pairs.crisp', profileIds: { light: 'premiumLight', dark: 'premiumDark' } },
    { id: 'github', translationKey: 'settingsAppearance.themeProfiles.pairs.github', profileIds: { light: 'githubLight', dark: 'githubDark' } },
    { id: 'catppuccin', translationKey: 'settingsAppearance.themeProfiles.pairs.catppuccin', profileIds: { light: 'catppuccinLatte', dark: 'catppuccinMocha' } },
];
