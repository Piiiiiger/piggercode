import { describe, expect, it } from 'vitest';

import { resolveSelectionActionBarBottomInset } from './selectionActionBarBottomInset';

describe('resolveSelectionActionBarBottomInset', () => {
    it('ends above the whole measured tab bar, on every platform', () => {
        for (const height of [56, 64, 80]) {
            expect(resolveSelectionActionBarBottomInset({ bottomChromeHeight: height, safeAreaBottom: 34 })).toBe(height + 12);
        }
    });

    it('clears the safe area where no tab bar is', () => {
        expect(resolveSelectionActionBarBottomInset({ bottomChromeHeight: 0, safeAreaBottom: 34 })).toBe(46);
    });

    it('keeps only its gap where neither is under it, as above the foot of the sidebar', () => {
        expect(resolveSelectionActionBarBottomInset({ bottomChromeHeight: 0, safeAreaBottom: 0 })).toBe(12);
    });
});
