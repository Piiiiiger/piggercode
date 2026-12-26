import * as React from 'react';
import { Platform, type ViewStyle } from 'react-native';
import { Path, Svg } from 'react-native-svg';

/** A small picture made of square dots, row by row: each letter is a dot in its colour, a point is none. */
export type PixelPicture = readonly string[];

/** Browsers draw what stands in an element with it without soft edges. */
export const CRISP_EDGES: ViewStyle | null = Platform.OS === 'web' ? { shapeRendering: 'crispEdges' } as ViewStyle : null;

/** All dots of one letter as one path. */
function pathOf(picture: PixelPicture, letter: string): string {
    let path = '';
    picture.forEach((row, y) => {
        for (let x = 0; x < row.length; x += 1) {
            if (row[x] !== letter) continue;
            const start = x;
            while (row[x + 1] === letter) x += 1;
            path += `M${start} ${y}h${x - start + 1}v1H${start}z`;
        }
    });
    return path;
}

export const PixelArt = React.memo(function PixelArt(props: Readonly<{
    picture: PixelPicture;
    /** The colour of each letter in the picture. */
    colors: Readonly<Record<string, string>>;
    /** The width of a dot. */
    dot: number;
    testID?: string;
}>) {
    const { colors, dot, picture } = props;
    const columns = Math.max(...picture.map((row) => row.length));
    return (
        <Svg testID={props.testID} width={columns * dot} height={picture.length * dot} viewBox={`0 0 ${columns} ${picture.length}`} style={CRISP_EDGES}>
            {Object.keys(colors).map((letter) => <Path key={letter} d={pathOf(picture, letter)} fill={colors[letter]} />)}
        </Svg>
    );
});
