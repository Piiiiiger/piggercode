import { Platform, type ViewStyle } from 'react-native';

import type { ThemeSkinFonts } from './themeSkin';

/**
 * The faces of a font with a file for each, as Android draws them. They name the plain weight and slant whatever a text
 * asks for: for any other Android looks for one more file, and without it draws the text in the system's font.
 */
export function facesFromFiles(files: Readonly<Record<keyof ThemeSkinFonts, string>>): ThemeSkinFonts {
    const face = (fontFamily: string) => ({ fontFamily, fontWeight: '400', fontStyle: 'normal' } as const);
    return { regular: face(files.regular), semiBold: face(files.semiBold), italic: face(files.italic) };
}

/** One line around a view. Edge by edge, so that it also goes over a style with a line on a single edge. */
export function lineAround(width: number, color: string): ViewStyle {
    return {
        borderTopWidth: width,
        borderRightWidth: width,
        borderBottomWidth: width,
        borderLeftWidth: width,
        borderTopColor: color,
        borderRightColor: color,
        borderBottomColor: color,
        borderLeftColor: color,
    };
}

/** A line around a view, outside of it, that leaves the corners open. */
export function openFrame(color: string, width: number): string {
    return `0 -${width}px 0 ${color}, 0 ${width}px 0 ${color}, -${width}px 0 0 ${color}, ${width}px 0 0 ${color}`;
}

type WebPaint = ViewStyle & Readonly<{ animationDuration?: string; backgroundImage?: string; backgroundSize?: string; maskImage?: string }>;

/** What a view is painted with over its `backgroundColor`: CSS gradients. Phones read them under a name of their own. */
export function painted(image: string): ViewStyle {
    if (Platform.OS !== 'web') return { experimental_backgroundImage: image };
    const paint: WebPaint = { backgroundImage: image };
    return paint;
}

/** One small picture, repeated all over a view. Only on the web: phones cannot repeat one. */
export function tiled(image: string, size: number): ViewStyle | null {
    if (Platform.OS !== 'web') return null;
    const paint: WebPaint = { backgroundImage: image, backgroundSize: `${size}px ${size}px` };
    return paint;
}

/** Makes the classic ring spinner a thin line that fades along its turn. Only on the web: phones draw their own ring. */
export function fadingRing(rgb: string, width: number): ViewStyle | null {
    if (Platform.OS !== 'web') return null;
    const paint: WebPaint = {
        borderWidth: 0,
        backgroundImage: `conic-gradient(rgba(${rgb},0) 12%, rgb(${rgb}))`,
        maskImage: `radial-gradient(farthest-side, transparent calc(100% - ${width}px), #000 calc(100% - ${width - 0.5}px))`,
        animationDuration: '1400ms',
    };
    return paint;
}
