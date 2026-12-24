import { describe, expect, it } from 'vitest';

import { formatRunningClock } from './runningTurnClock';

describe('formatRunningClock', () => {
    it('counts up like a clock, with hours only once there are some', () => {
        expect(formatRunningClock(0)).toBe('0:00');
        expect(formatRunningClock(42_900)).toBe('0:42');
        expect(formatRunningClock(12 * 60_000 + 51_000)).toBe('12:51');
        expect(formatRunningClock(62 * 60_000 + 5_000)).toBe('1:02:05');
        expect(formatRunningClock(27 * 3_600_000)).toBe('27:00:00');
        // A clock a little behind the server's never shows a negative time.
        expect(formatRunningClock(-3_000)).toBe('0:00');
    });
});
