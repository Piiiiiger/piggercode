/**
 * What a theme changes besides its colors: fonts, frames, corners and spacing. `standard` is the app's own look, and
 * what a theme has that names none. The styles of each skin are in this folder; `resolveThemeSkin` puts them together.
 */
export const THEME_SKIN_IDS = ['standard', 'terminal', 'floating', 'print', 'pixel', 'bold'] as const;

export type ThemeSkinId = (typeof THEME_SKIN_IDS)[number];

const THEME_SKIN_ID_SET: ReadonlySet<unknown> = new Set(THEME_SKIN_IDS);

/** A skin this version does not know (a theme file from a later one, or garbage) reads as `standard`. */
export function normalizeThemeSkinId(value: unknown): ThemeSkinId {
    return THEME_SKIN_ID_SET.has(value) ? (value as ThemeSkinId) : 'standard';
}

/** The skin as a theme profile stores it: `standard` is not written, so a theme without a skin stays as it was. */
export function themeSkinField(value: unknown): Readonly<{ skin?: ThemeSkinId }> {
    const skin = normalizeThemeSkinId(value);
    return skin === 'standard' ? {} : { skin };
}
