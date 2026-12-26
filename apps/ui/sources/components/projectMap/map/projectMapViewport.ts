/** How a drawn map and the part of the page it is looked at in go together: how large it is shown, and what of it. */

export type ProjectMapSize = Readonly<{ width: number; height: number }>;
export type ProjectMapBox = Readonly<{ left: number; right: number; top: number; bottom: number }>;

/** Names drawn smaller than this are hard to read: letters of 13 px come out below 10. */
export const READABLE_SCALE = 0.75;
/** How far it goes by hand. */
const SMALLEST_SCALE = 0.1;
const LARGEST_SCALE = 2;

/** A very large map seen whole may be smaller than one can make it by hand: from there it does not go back either. */
const byHand = (to: number, from: number) => Math.min(LARGEST_SCALE, Math.max(Math.min(SMALLEST_SCALE, from), to));

/** All of the map in view, however small that is. Never larger than it is drawn. */
export function wholeScale(map: ProjectMapSize, room: ProjectMapSize): number {
    return Math.min(1, room.width / map.width, room.height / map.height);
}

/** All of the map in view when it can be read that way; otherwise as wide as the page, to be scrolled down. */
export function readableScale(map: ProjectMapSize, room: ProjectMapSize): number {
    const whole = wholeScale(map, room);
    return whole >= READABLE_SCALE ? whole : Math.min(1, Math.max(READABLE_SCALE, room.width / map.width));
}

/** The next round step: 87 % goes to 90 or to 80. */
export function steppedScale(scale: number, larger: boolean): number {
    const tenths = scale * 10;
    return byHand((larger ? Math.floor(tenths + 1.01) : Math.ceil(tenths - 1.01)) / 10, scale);
}

/** Two fingers send many small distances, a mouse wheel few large ones: one of those is a step, not a leap. */
export function pinchedScale(scale: number, distance: number): number {
    return byHand(scale * Math.min(1.2, Math.max(1 / 1.2, Math.exp(-distance / 100))), scale);
}

/** The scale two fingers ask for, as a multiple of the one they began at. */
export const spreadScale = (begunAt: number, spread: number): number => byHand(begunAt * spread, begunAt);

/** Room kept around a card that is scrolled to. */
const MARGIN = 28;

/** How far to scroll for a card from `at` to `at + size` to be inside a page from 0 to `room`. */
export function distanceIntoView(at: number, size: number, room: number): number {
    if (at < MARGIN || size > room) return at - MARGIN;
    return Math.max(0, at + size + MARGIN - room);
}
