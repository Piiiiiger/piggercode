import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { STANDARD_THEME_SKIN, type ThemeSkin } from '@/theme/skins/themeSkin';
import { ThemeSkinContext } from '@/theme/skins/ThemeSkinContext';

const platform = vi.hoisted(() => ({ OS: 'web' as string }));
const textSize = vi.hoisted(() => ({ scale: 1 }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            get OS() {
                return platform.OS;
            },
            select: (options: Record<string, unknown>) => options[platform.OS] ?? options.default,
        },
        Text: (props: Record<string, unknown>) => React.createElement('RNText', props, props.children as React.ReactNode),
        TextInput: (props: Record<string, unknown>) => React.createElement('RNTextInput', props),
    });
});

vi.mock('@/sync/store/hooks', () => ({ useLocalSetting: () => textSize.scale }));

const SKIN: ThemeSkin = {
    ...STANDARD_THEME_SKIN,
    fonts: {
        regular: { fontFamily: 'Skin', fontWeight: '400', fontStyle: 'normal' },
        semiBold: { fontFamily: 'Skin', fontWeight: '700', fontStyle: 'normal' },
        italic: { fontFamily: 'Skin', fontWeight: '400', fontStyle: 'italic' },
    },
};

function face(style: unknown): Record<string, unknown> {
    const flat: Record<string, unknown> = Object.assign({}, ...[style].flat(Infinity).filter(Boolean) as object[]);
    return { fontFamily: flat.fontFamily, fontWeight: flat.fontWeight, fontStyle: flat.fontStyle };
}

async function styles(skin: ThemeSkin, node: React.ReactElement): Promise<unknown[]> {
    const screen = await renderScreen(<ThemeSkinContext.Provider value={skin}>{node}</ThemeSkinContext.Provider>);
    return screen.root.findAll((element) => (element.type as unknown) === 'RNText' || (element.type as unknown) === 'RNTextInput')
        .map((element) => element.props.style);
}

const faces = async (skin: ThemeSkin, node: React.ReactElement) => (await styles(skin, node)).map(face);

afterEach(() => {
    platform.OS = 'web';
    textSize.scale = 1;
});

describe('text in a skin with its own fonts', () => {
    it('sets the default faces in the fonts of the skin, and leaves code in its own', async () => {
        const { Text, TextInput } = await import('./Text');
        const { Typography } = await import('@/constants/Typography');

        expect(await faces(SKIN, (
            <>
                <Text>a</Text>
                <Text style={[{ fontSize: 13, ...Typography.default('semiBold') }, null]}>b</Text>
                <Text style={Typography.default('italic')}>c</Text>
                <Text style={Typography.mono('semiBold')}>d</Text>
                <TextInput style={Typography.default()} />
            </>
        ))).toEqual([
            SKIN.fonts!.regular,
            SKIN.fonts!.semiBold,
            SKIN.fonts!.italic,
            { fontFamily: 'IBMPlexMono-SemiBold', fontWeight: undefined, fontStyle: undefined },
            SKIN.fonts!.regular,
        ]);
    });

    it('changes nothing in a skin without fonts', async () => {
        const { Text } = await import('./Text');
        const { Typography } = await import('@/constants/Typography');

        expect(await faces(STANDARD_THEME_SKIN, <Text style={Typography.default('semiBold')}>a</Text>)).toEqual([
            { fontFamily: 'Inter-SemiBold', fontWeight: undefined, fontStyle: undefined },
        ]);
    });

    // Its letters are drawn on a grid: at any other size their dots end between two dots of the screen.
    it('sets a font made of dots only in the sizes and at the places where its dots are whole ones of the screen', async () => {
        const { Text } = await import('./Text');
        const { Typography } = await import('@/constants/Typography');
        const sizes = async (fontSizeStep: number | null) => (await styles({ ...SKIN, fontSizeStep }, (
            <>
                <Text style={{ fontSize: 13, letterSpacing: -0.2 }}>row</Text>
                <Text style={[{ fontSize: 11 }, { fontSize: 23 }]}>title</Text>
                <Text style={{ fontSize: 8.5 }}>badge</Text>
                <Text>no size of its own</Text>
                <Text style={{ fontSize: 13, ...Typography.mono() }}>code</Text>
            </>
        ))).map((style) => {
            const { fontSize, letterSpacing } = Object.assign({}, ...[style].flat(Infinity).filter(Boolean) as object[]) as Record<string, unknown>;
            return { fontSize, letterSpacing };
        });

        expect(await sizes(6)).toEqual([
            { fontSize: 12, letterSpacing: 0 },
            { fontSize: 24, letterSpacing: 0 },
            { fontSize: 12, letterSpacing: 0 },
            { fontSize: undefined, letterSpacing: 0 },
            { fontSize: 13, letterSpacing: undefined },
        ]);
        expect((await sizes(null))[0]).toEqual({ fontSize: 13, letterSpacing: -0.2 });

        // What the page makes of it at a larger text size, which it multiplies the size with.
        textSize.scale = 1.2;
        const [row, title] = (await sizes(6)).map((style) => Number(style.fontSize) * 1.2);
        expect(row).toBeCloseTo(18);
        expect(title).toBeCloseTo(30);
    });

    // There each face is a file of its own. For a weight or slant beside it Android looks for one more file, and without one it
    // draws the text in the system's font.
    it.each(['terminalDark', 'boldDark', 'pixelDark'] as const)('asks Android for the faces of %s as they are, whatever weight a text names', async (presetId) => {
        platform.OS = 'android';
        const { builtInThemeSkin } = await import('@/dev/testkit/fixtures/themeSkinFixtures');
        const { Text } = await import('./Text');
        const { Typography } = await import('@/constants/Typography');
        const skin = builtInThemeSkin(presetId);

        const drawn = await faces(skin, (
            <>
                <Text>plain</Text>
                <Text style={Typography.default('semiBold')}>title</Text>
                <Text style={{ ...Typography.default(), fontWeight: '700' }}>number</Text>
                <Text style={{ ...Typography.default('italic'), fontStyle: 'italic' }}>note</Text>
            </>
        ));

        const { regular, semiBold, italic } = skin.fonts!;
        expect(drawn.map(({ fontFamily }) => fontFamily)).toEqual([regular, semiBold, semiBold, italic].map(({ fontFamily }) => fontFamily));
        expect(drawn.filter(({ fontWeight, fontStyle }) => Number(fontWeight ?? 400) >= 700 || (fontStyle ?? 'normal') !== 'normal')).toEqual([]);
    });

    // iOS writes no family for the system font, and text without one inherits: inside code that is the code's font.
    it('leaves a piece of code its font on iOS, where only the text around it names one', async () => {
        platform.OS = 'ios';
        const { Text } = await import('./Text');
        const { Typography } = await import('@/constants/Typography');

        const [plain, line, piece, untyped] = await faces(SKIN, (
            <>
                <Text>plain</Text>
                <Text style={Typography.mono()}>
                    <Text style={{ fontWeight: '600' }}>const</Text>
                </Text>
                <Text useDefaultTypography={false} style={{ fontWeight: '600' }}>untyped</Text>
            </>
        ));

        expect(plain).toEqual(SKIN.fonts!.regular);
        expect(line!.fontFamily).toBe('IBMPlexMono-Regular');
        expect(piece).toEqual({ fontFamily: undefined, fontWeight: '600', fontStyle: undefined });
        expect(untyped).toEqual({ fontFamily: undefined, fontWeight: '600', fontStyle: undefined });
    });
});
