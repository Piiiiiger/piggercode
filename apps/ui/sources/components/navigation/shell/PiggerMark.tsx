import * as React from 'react';
import { Circle, Path, Rect, Svg } from 'react-native-svg';

import { PIG_COLORS, PIG_FACE } from '@/components/ui/pixelArt/pigPictures';
import { PixelArt } from '@/components/ui/pixelArt/PixelArt';
import { useThemeSkin } from '@/theme/skins/ThemeSkinContext';

/** A mark of 20 px has dots of 2: smaller ones do not show a face. */
const PIXEL_FACE_DOT = 1 / 10;

/** PiggerCode's pig, drawn small. It keeps its own colours in every theme. */
export const PiggerMark = React.memo(function PiggerMark(props: Readonly<{ size: number }>) {
    if (useThemeSkin().pixelArt) {
        return <PixelArt picture={PIG_FACE} colors={PIG_COLORS} dot={props.size * PIXEL_FACE_DOT} />;
    }
    return (
        <Svg width={props.size} height={props.size} viewBox="0 0 24 24">
            <Path
                fill="#ff9caa"
                d="M4.3 3.8c2-.6 4.1.2 5.2 1.6a9.6 9.6 0 0 1 5 0c1.1-1.4 3.2-2.2 5.2-1.6.4 2.1-.2 4-1.4 5.3a7.7 7.7 0 0 1 1.4 4.4c0 4.3-3.5 7.2-7.7 7.2s-7.7-2.9-7.7-7.2c0-1.6.5-3.1 1.4-4.4C4.5 7.8 3.9 5.9 4.3 3.8Z"
            />
            <Rect x={7.9} y={12} width={8.2} height={5.8} rx={2.9} fill="#d9566b" />
            <Circle cx={10.6} cy={14.9} r={1} fill="#ffd3d9" />
            <Circle cx={13.4} cy={14.9} r={1} fill="#ffd3d9" />
            <Circle cx={8.3} cy={10} r={0.95} fill="#4a1620" />
            <Circle cx={15.7} cy={10} r={0.95} fill="#4a1620" />
        </Svg>
    );
});
