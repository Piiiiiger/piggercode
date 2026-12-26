import type { Theme } from '@/theme';

import { createBoldSkin } from './boldSkin';
import { createFloatingSkin } from './floatingSkin';
import { createPixelSkin } from './pixelSkin';
import { createPrintSkin } from './printSkin';
import { createTerminalSkin } from './terminalSkin';
import { STANDARD_THEME_SKIN, type ThemeSkin } from './themeSkin';
import type { ThemeSkinId } from './themeSkinId';

const CREATE_SKIN: Readonly<Record<Exclude<ThemeSkinId, 'standard'>, (theme: Theme) => ThemeSkin>> = {
    terminal: createTerminalSkin,
    floating: createFloatingSkin,
    print: createPrintSkin,
    pixel: createPixelSkin,
    bold: createBoldSkin,
};

/** By the colours: the theme hook wraps the theme itself anew on every render. */
const skins = new WeakMap<Theme['colors'], ThemeSkin>();

/** The parts of a theme's skin, in that theme's colours: the same object for as long as the theme is the same one. */
export function resolveThemeSkin(theme: Theme): ThemeSkin {
    if (theme.skin === 'standard') return STANDARD_THEME_SKIN;
    const known = skins.get(theme.colors);
    if (known) return known;
    const skin = CREATE_SKIN[theme.skin](theme);
    skins.set(theme.colors, skin);
    return skin;
}
