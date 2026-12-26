import type * as React from 'react';
import type { View } from 'react-native';

import type { ProjectMapPanelPlace } from '../panel/projectMapPanelPlace';
import type { ProjectMapBox, ProjectMapSize } from './projectMapViewport';

/** The part of the page the map is drawn on. With a mouse the map can be made smaller there, and is, to be seen whole. */
export type ProjectMapStageHandle = Readonly<{
    /** Scrolls as little as needed to have the whole card in view. Returns where on the stage it is then, unless that is only known later. */
    reveal: (card: View) => ProjectMapBox | null;
    /** Puts the card in the middle, without moving there. */
    centre: (card: View) => void;
    /** The size of the stage, where something may lie over it. */
    room: () => ProjectMapSize | null;
    /** One step larger or smaller, around this card or else the middle. */
    zoom: (larger: boolean, around: View | null) => void;
    /** All of the map in view, and kept there. */
    fit: () => void;
}>;

export type ProjectMapStageProps = Readonly<{
    /** Cards below one another: the map scrolls only down. */
    stacked: boolean;
    /** The map stays as large as it is shown, also when it grows: for as long as something on it is typed. */
    held: boolean;
    /** From where the panel lies over the map: the map can be moved out from under it, also when all of it is in view. */
    covered: ProjectMapPanelPlace['side'] | null;
    /** The map was drawn: the least width of the page it can be read in, and whether all of it can be read at once. */
    onDrawn: (needsWidth: number, fits: boolean) => void;
    onScale: (scale: number) => void;
    /** The page or the map has another size, and the map was fitted to it. */
    onFitted: () => void;
    onPressEmpty: () => void;
    children: React.ReactNode;
}>;
