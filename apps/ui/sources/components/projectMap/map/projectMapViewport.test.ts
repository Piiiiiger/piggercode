import { describe, expect, it } from 'vitest';

import { distanceIntoView, pinchedScale, READABLE_SCALE, readableScale, spreadScale, steppedScale, wholeScale } from './projectMapViewport';

const room = { width: 900, height: 740 };

describe('how large a map is drawn', () => {
    it('shows all of it, as large as that allows and never larger than it is', () => {
        expect(readableScale({ width: 1000, height: 800 }, room)).toBe(0.9);
        expect(readableScale({ width: 700, height: 800 }, room)).toBe(0.925);
        expect(readableScale({ width: 300, height: 200 }, room)).toBe(1);
    });

    it('fills the width of the page instead when the whole map would be too small to read', () => {
        const tall = { width: 1000, height: 2000 };
        expect(readableScale(tall, room)).toBe(0.9);
        expect(readableScale({ width: 600, height: 2000 }, room)).toBe(1);
        expect(readableScale({ width: 4000, height: 2000 }, room)).toBe(READABLE_SCALE);
        // Asked for by hand, all of it is shown however small that is.
        expect(wholeScale(tall, room)).toBe(0.37);
        expect(wholeScale({ width: 1000, height: 14800 }, room)).toBe(0.05);
    });

    it('goes to the next round step, and stops at both ends', () => {
        expect([steppedScale(0.87, true), steppedScale(0.87, false)]).toEqual([0.9, 0.8]);
        expect([steppedScale(0.9, true), steppedScale(0.9, false)]).toEqual([1, 0.8]);
        let scale = 1;
        for (let step = 0; step < 50; step += 1) scale = steppedScale(scale, true);
        const largest = scale;
        expect(steppedScale(largest, true)).toBe(largest);
        for (let step = 0; step < 50; step += 1) scale = steppedScale(scale, false);
        expect(steppedScale(scale, false)).toBe(scale);
        expect(scale).toBeGreaterThan(0);
        expect(largest).toBeGreaterThan(1);
        // A very large map seen whole is smaller than that already: smaller still does not make it larger.
        expect([steppedScale(0.05, false), pinchedScale(0.05, 50), spreadScale(0.05, 0.5)]).toEqual([0.05, 0.05, 0.05]);
        expect([steppedScale(0.05, true), pinchedScale(0.05, -50) > 0.05]).toEqual([0.1, true]);
    });

    it('follows two fingers closely, and a mouse wheel in steps that can be stopped', () => {
        expect(pinchedScale(1, -2)).toBeCloseTo(1.02, 2);
        expect(pinchedScale(1, 2)).toBeCloseTo(0.98, 2);
        const notch = pinchedScale(1, -120);
        expect(notch).toBeGreaterThan(1.1);
        expect(notch).toBeLessThan(1.3);
    });
});

describe('scrolling to a card', () => {
    it('goes no further than needed, with some room around it', () => {
        expect(distanceIntoView(300, 30, 700)).toBe(0);
        expect(distanceIntoView(-50, 30, 700)).toBe(-78);
        expect(distanceIntoView(690, 30, 700)).toBe(48);
    });

    it('starts at the beginning of one that is larger than the page', () => {
        expect(distanceIntoView(100, 900, 700)).toBe(72);
    });
});
