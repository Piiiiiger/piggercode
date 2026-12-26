import type { ThemeSkinDotFont } from './themeSkin';

export const PIXEL_FONT_FAMILY = 'FusionPixel';

/** Fusion Pixel, 12 dots high, with all of its signs: browsers read it packed. */
export const PIXEL_FONT: ThemeSkinDotFont = {
    family: PIXEL_FONT_FAMILY,
    file: require('@/assets/fonts/fusion-pixel/FusionPixel-12px-zh_hans.woff2'),
    dots: 12,
};
