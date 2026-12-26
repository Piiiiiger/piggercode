import type { ThemeSkinDotFont } from './themeSkin';

export const PIXEL_FONT_FAMILY = 'FusionPixel';

/** Fusion Pixel, 12 dots high, for phones: the signs of GB 2312 and of JIS level 1 with all that is not CJK. */
export const PIXEL_FONT: ThemeSkinDotFont = {
    family: PIXEL_FONT_FAMILY,
    file: require('@/assets/fonts/fusion-pixel/FusionPixel-12px-zh_hans-subset.otf'),
    dots: 12,
};
