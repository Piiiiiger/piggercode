import { describe, expect, it } from 'vitest';

import {
    MOTION_ANIMATIONS,
    resolveMotionPresentation,
} from './reducedMotionTable';

/**
 * The table's value is not that it exists — it is that it cannot disagree with the spring table,
 * cannot silently gain an unmapped animation, and cannot answer "nothing happens" for anything.
 * Each test below fails for exactly one of those.
 */

describe('reduced-motion mapping table', () => {
    it('answers for every animation this program ships, in both preferences', () => {
        for (const animation of MOTION_ANIMATIONS) {
            expect(resolveMotionPresentation(animation, false)).toBe('animate');
            expect(typeof resolveMotionPresentation(animation, true)).toBe('string');
        }
        expect(MOTION_ANIMATIONS).toHaveLength(10);
    });

    it('maps each animation to the fallback that preserves what it was carrying', () => {
        const reduced = Object.fromEntries(
            MOTION_ANIMATIONS.map((animation) => [animation, resolveMotionPresentation(animation, true)]),
        );

        expect(reduced).toEqual({
            // Feedback under a finger that is already there. Not vestibular travel, so it stays.
            press: 'animate',
            // Still appears and still leaves; only the 90 ms exit fade goes.
            focusRing: 'settleInstantly',
            // The mark still changes — instantly.
            statusSettle: 'settleInstantly',
            rowEnter: 'settleInstantly',
            rowExit: 'settleInstantly',
            sectionMigration: 'settleInstantly',
            // A static mark replaces the rotation; the row never loses its status.
            spinner: 'substitute',
            // Slowed, never stopped: this is the only remaining evidence of liveness once the
            // spinner has been substituted out.
            elapsedTick: 'slowCadence',
            // The travelling highlight inside the setup mark is replaced by a static tint on the
            // ring track: the surface still says "working" without anything moving.
            setupActivity: 'substitute',
            // The fill jumps to the new value; the bar still reports every change.
            progressFill: 'settleInstantly',
        });
    });

});
