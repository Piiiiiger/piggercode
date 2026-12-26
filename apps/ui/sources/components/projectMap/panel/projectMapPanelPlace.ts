import type { ProjectMapSide } from '@/sync/domains/projectMap/projectMapEdits';

import type { ProjectMapBox, ProjectMapSize } from '../map/projectMapViewport';

export const PROJECT_MAP_PANEL_WIDTH = 320;
/** Room between the panel and what is around it: the edges of the map, and the chosen card. */
export const PROJECT_MAP_PANEL_GAP = 12;
/** Up to this width of the page the panel goes above or below what is chosen, not beside it. */
export const PROJECT_MAP_PANEL_BELOW_UP_TO = 760;
const HIGHEST_ABOVE_OR_BELOW = 0.46;
/** Lower than this, hardly more than its head and its buttons would be left. */
export const PROJECT_MAP_PANEL_LOW = 200;

/** What is looked at on the map: the chosen card where it is on the page, and its side of the project. */
export type ProjectMapInView = Readonly<{ room: ProjectMapSize; card: ProjectMapBox | null; side: ProjectMapSide | null }>;

export type ProjectMapPanelPlace = Readonly<{ side: 'left' | 'right' | 'top' | 'bottom'; maxHeight: number }>;

function heightsOfPanel(room: ProjectMapSize) {
    const high = room.height - 2 * PROJECT_MAP_PANEL_GAP;
    const lowest = Math.min(PROJECT_MAP_PANEL_LOW, high);
    return { high, low: Math.max(lowest, room.height * HIGHEST_ABOVE_OR_BELOW), lowest };
}

/** How far the panel reaches over the map from that side: the map can be moved that far out from under it. */
export function projectMapPanelReach(room: ProjectMapSize, side: ProjectMapPanelPlace['side']): Readonly<{ x: number; y: number }> {
    return side === 'left' || side === 'right'
        ? { x: PROJECT_MAP_PANEL_WIDTH + 2 * PROJECT_MAP_PANEL_GAP, y: 0 }
        : { x: 0, y: heightsOfPanel(room).low + 2 * PROJECT_MAP_PANEL_GAP };
}

/**
 * Where the panel lies over the map: opposite to the chosen item, so that the item and what is inside it stay in
 * sight. It covers the chosen card only when there is no room for it anywhere else, and only moves when it has to.
 * While the map is moved by hand it stays: it would otherwise jump over what is just coming into sight.
 */
export function placeProjectMapPanel({ room, card, side }: ProjectMapInView, { side: current }: ProjectMapPanelPlace): ProjectMapPanelPlace {
    const isNarrow = room.width <= PROJECT_MAP_PANEL_BELOW_UP_TO;
    const { high, low, lowest } = heightsOfPanel(room);
    if (!card) return isNarrow ? { side: 'bottom', maxHeight: low } : { side: 'right', maxHeight: high };

    const free = {
        left: card.left - 2 * PROJECT_MAP_PANEL_GAP,
        right: room.width - card.right - 2 * PROJECT_MAP_PANEL_GAP,
        top: card.top - 2 * PROJECT_MAP_PANEL_GAP,
        bottom: room.height - card.bottom - 2 * PROJECT_MAP_PANEL_GAP,
    };
    if (!isNarrow) {
        const first = side === 'left' ? 'right' : side === 'right' || current === 'left' ? 'left' : 'right';
        const beside = [first, first === 'left' ? 'right' : 'left'] as const;
        const fitting = beside.find((at) => free[at] >= PROJECT_MAP_PANEL_WIDTH);
        if (fitting) return { side: fitting, maxHeight: high };
    }
    const stays = (current === 'top' || current === 'bottom') && free[current] >= low;
    const at = stays ? current : free.bottom >= free.top ? 'bottom' : 'top';
    return { side: at, maxHeight: Math.max(lowest, Math.min(low, free[at])) };
}
