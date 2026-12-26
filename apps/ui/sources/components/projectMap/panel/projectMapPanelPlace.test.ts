import { describe, expect, it } from 'vitest';

import { PROJECT_MAP_PANEL_WIDTH, placeProjectMapPanel, projectMapPanelReach, type ProjectMapPanelPlace } from './projectMapPanelPlace';

type Box = Readonly<{ left: number; right: number; top: number; bottom: number }>;
const box = (left: number, top: number, width: number, height: number): Box => ({ left, right: left + width, top, bottom: top + height });

/** What the panel covers at most in that place, the way the page draws it: 12 px from the edges of the map. */
function covered({ side, maxHeight }: ProjectMapPanelPlace, room: Readonly<{ width: number; height: number }>): Box {
    if (side === 'left') return box(12, 12, PROJECT_MAP_PANEL_WIDTH, maxHeight);
    if (side === 'right') return box(room.width - 12 - PROJECT_MAP_PANEL_WIDTH, 12, PROJECT_MAP_PANEL_WIDTH, maxHeight);
    return box(12, side === 'top' ? 12 : room.height - 12 - maxHeight, room.width - 24, maxHeight);
}
const overlap = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

const START: ProjectMapPanelPlace = { side: 'right', maxHeight: 0 };

describe('where the panel lies over the map', () => {
    const page = { width: 900, height: 740 };

    it('is on the side the chosen item is not on, and stays there for the ones beside it', () => {
        const onTheRight = placeProjectMapPanel({ room: page, card: box(560, 300, 110, 22), side: 'right' }, START);
        expect(onTheRight.side).toBe('left');
        expect(placeProjectMapPanel({ room: page, card: box(700, 80, 90, 22), side: 'right' }, onTheRight).side).toBe('left');
        expect(placeProjectMapPanel({ room: page, card: box(120, 300, 110, 22), side: 'left' }, onTheRight).side).toBe('right');
        // The project in the middle belongs to neither: the panel does not move for it.
        const project = { room: page, card: box(385, 350, 130, 44), side: null };
        expect(placeProjectMapPanel(project, onTheRight).side).toBe('left');
        expect(placeProjectMapPanel(project, START).side).toBe('right');
    });

    it('takes the other side when it would cover the chosen card', () => {
        // The first branch of a map that is drawn on one side.
        expect(placeProjectMapPanel({ room: page, card: box(210, 300, 120, 30), side: 'right' }, START).side).toBe('right');
    });

    it('goes above or below on a narrow page, and stays as long as there is room', () => {
        const narrow = { width: 600, height: 740 };
        const below = placeProjectMapPanel({ room: narrow, card: box(60, 100, 120, 22), side: 'left' }, START);
        expect(below.side).toBe('bottom');
        expect(placeProjectMapPanel({ room: narrow, card: box(400, 340, 120, 22), side: 'right' }, below).side).toBe('bottom');
        expect(placeProjectMapPanel({ room: narrow, card: box(400, 600, 120, 22), side: 'right' }, below).side).toBe('top');
    });

    it('is beside or below the map when all of it is meant', () => {
        expect(placeProjectMapPanel({ room: page, card: null, side: null }, START).side).toBe('right');
        expect(placeProjectMapPanel({ room: { width: 600, height: 740 }, card: null, side: null }, START).side).toBe('bottom');
        expect(placeProjectMapPanel({ room: page, card: null, side: null }, { side: 'left', maxHeight: 0 }).maxHeight).toBe(716);
    });

    it('never lies over the chosen card while there is room for it anywhere else, and can be used where there is none', () => {
        const pages = [
            { width: 520, height: 300 }, { width: 520, height: 400 }, { width: 600, height: 740 }, { width: 760, height: 500 },
            { width: 780, height: 740 }, { width: 900, height: 740 }, { width: 1400, height: 700 },
        ];
        const USABLE = 200;
        // A line, a project with a long name, and one that was made larger by hand.
        const cards = [{ width: 110, height: 22 }, { width: 210, height: 100 }, { width: 420, height: 180 }];
        const places: ProjectMapPanelPlace['side'][] = ['left', 'right', 'top', 'bottom'];
        for (const room of pages) {
            for (const { width, height } of cards) {
                for (const x of [0, 0.25, 0.5, 0.75, 1]) {
                    for (const y of [0, 0.25, 0.5, 0.75, 1]) {
                        const card = box((room.width - width) * x, (room.height - height) * y, width, height);
                        const beside = Math.max(card.left, room.width - card.right) - 24;
                        const aboveOrBelow = Math.max(card.top, room.height - card.bottom) - 24;
                        const hasRoom = aboveOrBelow >= USABLE || (room.width > 760 && beside >= PROJECT_MAP_PANEL_WIDTH);
                        for (const side of ['left', 'right', null] as const) {
                            for (const current of places) {
                                const place = placeProjectMapPanel({ room, card, side }, { side: current, maxHeight: 0 });
                                const what = JSON.stringify({ room, card, side, current, place });
                                if (hasRoom) expect(overlap(covered(place, room), card), what).toBe(false);
                                expect(place.maxHeight, what).toBeGreaterThanOrEqual(USABLE);
                                expect(place.maxHeight, what).toBeLessThanOrEqual(room.height - 24);
                                // The map can be moved as far as the panel reaches over it, and only that way.
                                const over = covered(place, room);
                                const reach = projectMapPanelReach(room, place.side);
                                if (place.side === 'left' || place.side === 'right') {
                                    expect(reach, what).toEqual({ x: over.right - over.left + 24, y: 0 });
                                } else {
                                    expect(reach.x, what).toBe(0);
                                    expect(reach.y, what).toBeGreaterThanOrEqual(over.bottom - over.top + 24);
                                }
                            }
                        }
                    }
                }
            }
        }
    });
});
