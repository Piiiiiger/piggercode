import type { TextStyle } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Typography } from '@/constants/Typography';
import { STANDARD_THEME_SKIN, type ThemeSkinFonts } from '@/theme/skins/themeSkin';

import { buildEnrichedMarkdownStyle } from './useEnrichedMarkdownStyle';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const colors = {
    text: { primary: '#111111', secondary: '#666666', link: '#0066cc' },
    surface: { inset: '#eeeeee', elevated: '#ffffff', selected: '#dddddd' },
    border: { default: '#cccccc' },
} as const;

type WebUnistylesTextStyle = TextStyle & Record<`unistyles_${string}`, unknown>;

// Mirrors the transcript's real web textStyle: a Unistyles-registered style whose numeric
// metrics are non-enumerable, non-writable (but configurable) data properties.
function createWebUnistylesTextStyle(values: Readonly<Record<'fontSize' | 'lineHeight', number>>): WebUnistylesTextStyle {
    const style: WebUnistylesTextStyle = { unistyles_test: {} };
    Object.defineProperties(
        style,
        Object.fromEntries(Object.entries(values).map(([key, value]) => [key, {
            value,
            enumerable: false,
            configurable: true,
        }])),
    );
    return style;
}

describe('buildEnrichedMarkdownStyle uiFontScale', () => {
    it('scales the markdown metrics from a plain transcript textStyle', () => {
        const bundle = buildEnrichedMarkdownStyle({
            colors,
            profile: 'transcript',
            uiFontScale: 1.3,
            skin: STANDARD_THEME_SKIN,
            textStyle: { fontSize: 16, lineHeight: 24 },
        });

        expect(bundle.markdownStyle.paragraph?.fontSize).toBe(20.8);
        expect(bundle.markdownStyle.paragraph?.lineHeight).toBe(31.2);
        expect(bundle.markdownStyle.codeBlock?.fontSize).toBe(18.2);
    });

    it('scales the markdown metrics from a web Unistyles transcript textStyle', () => {
        const bundle = buildEnrichedMarkdownStyle({
            colors,
            profile: 'transcript',
            uiFontScale: 1.3,
            skin: STANDARD_THEME_SKIN,
            textStyle: createWebUnistylesTextStyle({ fontSize: 16, lineHeight: 24 }),
        });

        expect(bundle.markdownStyle.paragraph?.fontSize).toBe(20.8);
        expect(bundle.markdownStyle.paragraph?.lineHeight).toBe(31.2);
        expect(bundle.markdownStyle.list?.fontSize).toBe(20.8);
        expect(bundle.markdownStyle.h1?.fontSize).toBe(31.2);
    });

    it('keeps the unscaled metrics at scale 1', () => {
        const bundle = buildEnrichedMarkdownStyle({
            colors,
            profile: 'transcript',
            uiFontScale: 1,
            skin: STANDARD_THEME_SKIN,
            textStyle: createWebUnistylesTextStyle({ fontSize: 16, lineHeight: 24 }),
        });

        expect(bundle.markdownStyle.paragraph?.fontSize).toBe(16);
        expect(bundle.markdownStyle.paragraph?.lineHeight).toBe(24);
    });
});

describe('buildEnrichedMarkdownStyle container', () => {
    it('lets a word longer than its line, such as a path, go on in the next one', () => {
        const { containerStyle } = buildEnrichedMarkdownStyle({ colors, profile: 'transcript', uiFontScale: 1, skin: STANDARD_THEME_SKIN });

        expect(containerStyle).toMatchObject({ overflowWrap: 'break-word' });
    });
});

describe('buildEnrichedMarkdownStyle fonts', () => {
    const fonts: ThemeSkinFonts = {
        regular: { fontFamily: 'Skin', fontWeight: '400', fontStyle: 'normal' },
        semiBold: { fontFamily: 'Skin', fontWeight: '700', fontStyle: 'normal' },
        italic: { fontFamily: 'Skin', fontWeight: '400', fontStyle: 'italic' },
    };
    const build = (skin: Parameters<typeof buildEnrichedMarkdownStyle>[0]['skin']) => buildEnrichedMarkdownStyle({
        colors,
        profile: 'transcript',
        uiFontScale: 1,
        textStyle: { fontSize: 14, lineHeight: 21 },
        skin,
    }).markdownStyle;

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('sets words in the fonts of the skin and leaves code in its own', () => {
        const style = build({ fonts, fontSizeStep: null });

        for (const block of [style.paragraph, style.list, style.blockquote, style.table]) {
            expect(block).toMatchObject({ fontFamily: 'Skin', fontWeight: '400', fontSize: 14 });
        }
        expect(style.h2).toMatchObject({ fontFamily: 'Skin', fontWeight: '700', fontSize: 17.5 });
        expect(style.strong).toMatchObject({ fontFamily: 'Skin', fontWeight: 'bold' });
        expect(style.em).toMatchObject({ fontFamily: 'Skin', fontStyle: 'italic' });
        expect(style.link?.fontFamily).toBe('Skin');
        expect(style.code?.fontFamily).toBe(Typography.mono().fontFamily);
        expect(style.codeBlock?.fontFamily).toBe(Typography.mono().fontFamily);
    });

    it('sets a font drawn from dots only in the sizes it has', () => {
        const style = build({ fonts, fontSizeStep: 12 });

        expect([style.paragraph?.fontSize, style.h1?.fontSize, style.h6?.fontSize]).toEqual([12, 24, 12]);
        expect(style.code?.fontSize).toBe(12.32);
    });

    it('makes bold and italic where one name stands for every face, as on a Mac', () => {
        vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15' });
        const mac = build(STANDARD_THEME_SKIN);
        expect([mac.strong?.fontWeight, mac.em?.fontStyle]).toEqual(['bold', 'italic']);

        vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130' });
        const linux = build(STANDARD_THEME_SKIN);
        expect([linux.strong?.fontWeight, linux.em?.fontStyle]).toEqual(['normal', 'normal']);
    });
});
