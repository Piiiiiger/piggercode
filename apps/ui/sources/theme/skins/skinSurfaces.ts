import { buildFramedShadowLevels, buildOutlinedShadowLevels, type ShadowLevels } from '@/shadowElevation';
import type { Theme } from '@/theme';

import { openFrame } from './skinStyles';
import type { ThemeSkinId } from './themeSkinId';

/** The shadow of what has no colour of its own in 「粗线」: the colour of the lines, and in dark one that stands out. */
export function boldCastColor({ dark, colors }: Pick<Theme, 'dark' | 'colors'>): string {
    return dark ? '#FF5A36' : colors.border.surface;
}

const SKIN_SHADOWS: Readonly<Partial<Record<ThemeSkinId, (theme: Theme) => ShadowLevels>>> = {
    // The surfaces draw a hairline themselves: with it the line is as wide as in the list.
    bold: (theme) => buildOutlinedShadowLevels({ line: theme.colors.border.surface, lineWidth: 1.5, cast: boldCastColor(theme) }),
    pixel: ({ colors }) => buildFramedShadowLevels(openFrame(colors.border.surface, 1), colors.border.surface),
};

/** They draw flat: what floats over a page in them has the ground and the line of a menu. */
const SKINS_WITHOUT_GLASS: readonly ThemeSkinId[] = ['terminal', 'print', 'pixel', 'bold'];

/** The theme with the surfaces of its skin: the shadows of cards, menus and dialogs, and what floating bars are made of. */
export function withSkinSurfaces(theme: Theme): Theme {
    const { colors, skin } = theme;
    const shadowLevels = SKIN_SHADOWS[skin]?.(theme);
    const flat = SKINS_WITHOUT_GLASS.includes(skin);
    if (!shadowLevels && !flat) return theme;
    return {
        ...theme,
        colors: {
            ...colors,
            ...(shadowLevels ? { shadowLevels } : null),
            glass: {
                ...colors.glass,
                ...(shadowLevels ? { castShadow: shadowLevels[4].boxShadow } : null),
                ...(flat ? { webBlurTint: colors.surface.elevated, border: colors.border.modal } : null),
            },
        },
    };
}
