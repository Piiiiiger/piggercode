import { describe, expect, it } from 'vitest';

import { buildCommitSelectionPathHints } from './commitSelectionHints';

describe('commitSelectionHints', () => {
    it('dedupes and normalizes paths from selections and patches', () => {
        const hints = buildCommitSelectionPathHints({
            commitSelectionPaths: [' a.txt', 'a.txt', '', '  '],
            commitSelectionPatches: [
                { path: 'b.txt', patch: '...' },
                { path: ' b.txt ', patch: '...' },
                { path: '', patch: '...' },
            ],
        });

        expect(hints).toEqual(['a.txt', 'b.txt']);
    });

});
