import { t } from '@/text';
import { BUILT_IN_THEME_PAIRS } from '@/theme/profiles/builtInThemePairs';
import { BUILT_IN_THEME_PROFILES, getBuiltInThemeProfileDefinition } from '@/theme/profiles/builtInThemeProfiles';
import { resolveThemeProfileAssetAppearance } from '@/theme/profiles/themeProfileAssetAppearance';
import { findActiveThemeProfileForMode, setActiveThemeProfileForMode } from '@/theme/profiles/themeProfilePersistence';
import type { ThemeSelection } from '@/theme/profiles/themeProfileRuntime';
import type { ThemeProfileMode, ThemeProfileV1 } from '@/theme/profiles/themeProfileTypes';

const MODES: readonly ThemeProfileMode[] = ['light', 'dark'];

export type ThemeStoreLook = Readonly<{
    mode: ThemeProfileMode;
    /** `null` is the base theme of the mode. */
    profile: ThemeProfileV1 | null;
}>;

/** One theme as the store shows it: with a light look, a dark look, or both. */
export type ThemeStoreEntry = Readonly<{
    id: string;
    name: string;
    looks: readonly ThemeStoreLook[];
}>;

/** On screen now, or chosen for the mode that is not on screen. */
export type ThemeStoreEntryUse = 'now' | ThemeProfileMode;

export const buildBuiltInThemeStoreEntries = (): readonly ThemeStoreEntry[] => {
    const pairedIds = new Set<string | null>(BUILT_IN_THEME_PAIRS.flatMap((pair) => Object.values(pair.profileIds)));
    return [
        ...BUILT_IN_THEME_PAIRS.map((pair): ThemeStoreEntry => ({
            id: pair.id,
            name: t(pair.translationKey),
            looks: MODES.map((mode) => {
                const presetId = pair.profileIds[mode];
                return { mode, profile: presetId ? getBuiltInThemeProfileDefinition(presetId)?.profile ?? null : null };
            }),
        })),
        ...BUILT_IN_THEME_PROFILES
            .filter((definition) => !pairedIds.has(definition.presetId))
            .map((definition): ThemeStoreEntry => ({
                id: definition.profile.id,
                name: t(definition.translationKey),
                looks: [{ mode: definition.preferredMode, profile: definition.profile }],
            })),
    ];
};

export const buildCustomThemeStoreEntries = (profiles: readonly ThemeProfileV1[]): readonly ThemeStoreEntry[] => (
    profiles.map((profile) => ({
        id: profile.id,
        name: profile.name,
        looks: [{ mode: resolveThemeProfileAssetAppearance(profile), profile }],
    }))
);

const isChosenForMode = (entry: ThemeStoreEntry, { themeProfiles }: ThemeSelection, mode: ThemeProfileMode): boolean => {
    const chosenId = findActiveThemeProfileForMode(themeProfiles, mode)?.id ?? null;
    return entry.looks.some((look) => (look.profile?.id ?? null) === chosenId);
};

export const resolveThemeStoreEntryUse = (
    entry: ThemeStoreEntry,
    selection: ThemeSelection,
    modeOnScreen: ThemeProfileMode,
): ThemeStoreEntryUse | null => {
    if (isChosenForMode(entry, selection, modeOnScreen)) return 'now';
    const otherMode = modeOnScreen === 'light' ? 'dark' : 'light';
    return isChosenForMode(entry, selection, otherMode) ? otherMode : null;
};

/** The theme in use; when the app follows the system, the light one and the dark one. */
export const listThemeStoreEntriesInUse = (selection: ThemeSelection): readonly ThemeStoreEntry[] => {
    const entries = [...buildBuiltInThemeStoreEntries(), ...buildCustomThemeStoreEntries(selection.themeProfiles.profiles)];
    const modes = selection.themePreference === 'adaptive' ? MODES : [selection.themePreference];
    return entries.filter((entry) => modes.some((mode) => isChosenForMode(entry, selection, mode)));
};

const setLook = (themeProfiles: ThemeSelection['themeProfiles'], look: ThemeStoreLook): ThemeSelection['themeProfiles'] => (
    setActiveThemeProfileForMode(themeProfiles, look.mode, look.profile?.id ?? null)
);

/**
 * Uses one look, for its mode; the other mode keeps its theme. It also switches the app to that mode, unless the app
 * follows the system: otherwise a tap on it would change nothing that can be seen.
 */
export const selectThemeStoreLook = (current: ThemeSelection, look: ThemeStoreLook): ThemeSelection => ({
    themePreference: current.themePreference === 'adaptive' ? 'adaptive' : look.mode,
    themeProfiles: setLook(current.themeProfiles, look),
});

/** Uses every look the theme has: of a theme with two, the app shows the one for the mode it is in. */
export const selectThemeStoreEntry = (current: ThemeSelection, entry: ThemeStoreEntry): ThemeSelection => (
    entry.looks.length === 1
        ? selectThemeStoreLook(current, entry.looks[0])
        : { ...current, themeProfiles: entry.looks.reduce(setLook, current.themeProfiles) }
);
