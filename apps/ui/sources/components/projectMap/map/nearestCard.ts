export type CardBox = Readonly<{ left: number; right: number; top: number; bottom: number }>;
export type CardDirection = 'left' | 'right' | 'up' | 'down';

const middle = (from: number, to: number) => (from + to) / 2;

/** The card an arrow key goes to: the closest one in that direction as the map is drawn, whatever its layout. */
export function nearestCard<Id>(from: CardBox, others: Iterable<readonly [Id, CardBox]>, direction: CardDirection): Id | null {
    const sideways = direction === 'left' || direction === 'right';
    let best: { id: Id; score: number } | null = null;
    for (const [id, box] of others) {
        const rise = middle(box.top, box.bottom) - middle(from.top, from.bottom);
        const along = { right: box.left - from.right, left: from.left - box.right, down: rise, up: -rise }[direction];
        // Cards of one level share an edge, so sideways a small overlap still counts as beside.
        if (sideways ? along < -4 : along < 4) continue;
        const score = sideways
            ? along * 2 + Math.abs(rise)
            : along + 3 * Math.min(Math.abs(box.left - from.left), Math.abs(box.right - from.right));
        if (!best || score < best.score) best = { id, score };
    }
    return best && best.id;
}
