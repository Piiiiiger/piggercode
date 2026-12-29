import { describe, expect, it } from 'vitest';

import { buildReviewCommentsText } from './reviewCommentPrompt';
import type { ReviewCommentAnchor, ReviewCommentDraft } from './reviewCommentTypes';

const comment = (over: Partial<ReviewCommentDraft> & Pick<ReviewCommentDraft, 'filePath' | 'anchor' | 'body'>): ReviewCommentDraft => ({
    id: `${over.filePath}:${over.body}`,
    source: 'diff',
    snapshot: { selectedLines: [], beforeContext: [], afterContext: [] },
    createdAt: 1,
    ...over,
});
const line = (at: number): ReviewCommentAnchor => ({ kind: 'line', filePath: 'src/a.ts', line: at, side: 'after' });

describe('buildReviewCommentsText', () => {
    it('tells the agent file, place, the lines meant and the comment', () => {
        expect(buildReviewCommentsText([comment({
            filePath: 'src/a.ts',
            anchor: { ...line(42), lineHash: 'lh1:1234567890abcdef' } as ReviewCommentAnchor,
            snapshot: { beforeContext: ['function f() {'], selectedLines: ['+const x = 1;'], afterContext: ['}'] },
            body: 'Please rename x\nto count',
        })])).toBe([
            'Review comments:',
            '',
            '1) src/a.ts (after L42)',
            '   - snippet:',
            '     function f() {',
            '     +const x = 1;',
            '     }',
            '   - comment: Please rename x',
            '     to count',
        ].join('\n'));
    });

    it('puts the comments in the order of the files and their lines', () => {
        const text = buildReviewCommentsText([
            comment({ filePath: 'src/b.ts', anchor: { kind: 'fileLine', startLine: 1 }, body: 'fourth' }),
            comment({ filePath: 'src/a.ts', anchor: { kind: 'range', filePath: 'src/a.ts', startLine: 10, endLine: 12, side: 'before' }, body: 'second' }),
            comment({ filePath: 'src/a.ts', anchor: { kind: 'diffLine', side: 'after', oldLine: null, newLine: 11, startLine: 3 }, body: 'third' }),
            comment({ filePath: 'src/a.ts', anchor: line(9), body: 'first' }),
        ]);
        expect(text.match(/^\d\).*$/gm)).toEqual([
            '1) src/a.ts (after L9)', '2) src/a.ts (before L10-L12)', '3) src/a.ts (after L11)', '4) src/b.ts (L1)',
        ]);
        expect(text.match(/- comment: .*/g)).toEqual(['- comment: first', '- comment: second', '- comment: third', '- comment: fourth']);
    });
});
