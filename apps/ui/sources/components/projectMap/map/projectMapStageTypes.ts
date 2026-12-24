import type * as React from 'react';
import type { View } from 'react-native';

/** The part of the page the map is drawn on, which scrolls both ways. */
export type ProjectMapStageHandle = Readonly<{
    /** Scrolls as little as needed to have the whole card in view. */
    reveal: (card: View) => void;
    /** Puts the card in the middle, without moving there. */
    centre: (card: View) => void;
}>;

export type ProjectMapStageProps = Readonly<{
    /** Cards below one another: the map scrolls only down. */
    stacked: boolean;
    /** The map was drawn for the first time; says whether all of it is in view. */
    onDrawn: (fits: boolean) => void;
    onPressEmpty: () => void;
    children: React.ReactNode;
}>;
