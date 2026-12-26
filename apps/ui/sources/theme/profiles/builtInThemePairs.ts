import type { TranslationKeyNoParams } from '@/text';

import type { BuiltInThemeProfilePresetId, ThemeProfileMode } from './themeProfileTypes';

export type BuiltInThemePair = Readonly<{
    id: string;
    translationKey: TranslationKeyNoParams;
    profileIds: Readonly<Record<ThemeProfileMode, BuiltInThemeProfilePresetId>>;
}>;

/** The built-in themes, each with a light and a dark look, in the order the theme store shows them. */
export const BUILT_IN_THEME_PAIRS: readonly BuiltInThemePair[] = [
    { id: 'terminal', translationKey: 'settingsAppearance.themeProfiles.pairs.terminal', profileIds: { light: 'terminalLight', dark: 'terminalDark' } },
    { id: 'floating', translationKey: 'settingsAppearance.themeProfiles.pairs.floating', profileIds: { light: 'floatingLight', dark: 'floatingDark' } },
    { id: 'print', translationKey: 'settingsAppearance.themeProfiles.pairs.print', profileIds: { light: 'printLight', dark: 'printDark' } },
    { id: 'pixel', translationKey: 'settingsAppearance.themeProfiles.pairs.pixel', profileIds: { light: 'pixelLight', dark: 'pixelDark' } },
    { id: 'bold', translationKey: 'settingsAppearance.themeProfiles.pairs.bold', profileIds: { light: 'boldLight', dark: 'boldDark' } },
];
