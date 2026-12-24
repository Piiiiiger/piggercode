import { describe, expect, it } from 'vitest';

import { nearestCard, type CardBox } from './nearestCard';

const box = (left: number, top: number, width = 100, height = 20): CardBox => ({ left, top, right: left + width, bottom: top + height });

describe('nearestCard', () => {
    // The project in the middle, two branches on each side; the first on the right has two items of its own.
    const cards = new Map<string, CardBox>([
        ['project', box(300, 90, 120, 40)],
        ['right 1', box(470, 40)],
        ['right 1a', box(620, 25)],
        ['right 1b', box(620, 55, 60)],
        ['right 2', box(470, 160)],
        ['left 1', box(150, 60)],
        ['left 2', box(150, 140, 100)],
    ]);
    const go = (id: string, direction: Parameters<typeof nearestCard>[2]) => (
        nearestCard(cards.get(id)!, [...cards].filter(([other]) => other !== id), direction)
    );

    it('goes to the card beside, above or below as the map is drawn', () => {
        expect(go('project', 'right')).toBe('right 1');
        expect(go('project', 'left')).toBe('left 1');
        expect(go('right 1', 'right')).toBe('right 1a');
        expect(go('right 1a', 'down')).toBe('right 1b');
        expect(go('right 1b', 'left')).toBe('right 1');
        expect(go('right 1', 'down')).toBe('right 2');
        expect(go('left 2', 'up')).toBe('left 1');
        expect(go('left 1', 'right')).toBe('project');
    });

    it('stays where it is at the edge of the map', () => {
        expect(go('right 1a', 'right')).toBeNull();
        expect(go('right 1a', 'up')).toBeNull();
        expect(go('left 1', 'left')).toBeNull();
    });
});
