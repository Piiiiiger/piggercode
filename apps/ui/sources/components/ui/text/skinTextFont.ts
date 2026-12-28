import { Platform, type TextStyle } from 'react-native';

import { readDefaultFontFace, Typography } from '@/constants/Typography';
import type { ThemeSkin, ThemeSkinFonts } from '@/theme/skins/themeSkin';

type FontKey = 'fontFamily' | 'fontWeight' | 'fontStyle' | 'fontSize';

/** The value a style array ends up with. By name: on the web Unistyles keeps its values out of enumeration. */
function readFinalValue(style: unknown, key: FontKey): unknown {
    if (Array.isArray(style)) {
        for (let index = style.length - 1; index >= 0; index -= 1) {
            const value = readFinalValue(style[index], key);
            if (value !== undefined) return value;
        }
        return undefined;
    }
    return typeof style === 'object' && style !== null ? (style as Record<string, unknown>)[key] : undefined;
}

/** Under this many px no letter can be read, whatever size a text asks for. */
const SMALLEST_READABLE_PX = 8;

/** A letter drawn from dots is sharp where each dot covers whole dots of the screen: at multiples of `step`, one next to the other. */
function fitToDots(style: unknown, step: number, pageScale: number): TextStyle {
    const size = readFinalValue(style, 'fontSize');
    if (typeof size !== 'number') return { letterSpacing: 0 };
    const steps = Math.max(Math.round(size * pageScale / step), Math.ceil(SMALLEST_READABLE_PX / step));
    return { letterSpacing: 0, fontSize: steps * step / pageScale };
}

/**
 * The skin's font for a text the app sets in one of its default faces, in a size that font can be set in; null for a
 * text in another font, and in a skin without fonts.
 *
 * A text without a family is in the default face only where the default faces are written that way (iOS), and only when
 * it does not `inherit`: there the text around it decides, which for a piece of code is the code's font.
 */
export function resolveSkinTextFont(
    style: unknown,
    { fonts, fontSizeStep }: Pick<ThemeSkin, 'fonts' | 'fontSizeStep'>,
    inherits: boolean,
    /** What the page multiplies the size with after this. */
    pageScale: number,
): ThemeSkinFonts[keyof ThemeSkinFonts] | null {
    if (!fonts) return null;
    const fontFamily = readFinalValue(style, 'fontFamily') as TextStyle['fontFamily'];
    if (fontFamily === undefined && inherits) return null;
    const face = readDefaultFontFace({
        fontFamily,
        fontWeight: readFinalValue(style, 'fontWeight') as TextStyle['fontWeight'],
        fontStyle: readFinalValue(style, 'fontStyle') as TextStyle['fontStyle'],
    });
    if (!face) return null;
    return fontSizeStep ? { ...fonts[face], ...fitToDots(style, fontSizeStep, pageScale) } : fonts[face];
}

/** A default face at its final size, as the skin sets it: for words that the app's `Text` does not draw. */
export function setDefaultFace(
    face: keyof ThemeSkinFonts,
    fontSize: number,
    skin: Pick<ThemeSkin, 'fonts' | 'fontSizeStep'>,
): Pick<TextStyle, 'fontFamily' | 'fontWeight' | 'fontStyle'> & Readonly<{ fontSize: number }> {
    const own = { ...Typography.default(face), fontSize };
    return { ...own, ...resolveSkinTextFont(own, skin, false, 1) };
}

/** Whether what is inside this text inherits a font of its own, on the one platform where the default font has no name. */
export function hasOwnFontToInherit(style: unknown): boolean {
    return Platform.OS === 'ios' && readFinalValue(style, 'fontFamily') !== undefined;
}
