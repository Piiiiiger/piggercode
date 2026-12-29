import { describe, expect, it } from 'vitest';

import type { ScmFileStatus } from '@/scm/scmStatusFiles';

import type { ChangedFilesReviewRow } from './buildChangedFilesReviewRows';
import { resolveReviewPrefetchWindow } from './resolveReviewPrefetchWindow';

function file(path: string): ScmFileStatus {
    return {
        fullPath: path,
        relativePath: path,
        name: path.split('/').pop() ?? path,
        status: 'modified',
        isIncluded: false,
        kind: 'file',
        isDeleted: false,
        linesAdded: 1,
        linesRemoved: 1,
    } as any;
}

describe('resolveReviewPrefetchWindow', () => {
    it('computes ahead/behind window in terms of fileIndex (ignoring section rows)', () => {
        const rows: ChangedFilesReviewRow[] = [
            { kind: 'section', key: 's1', title: 'S1' },
            { kind: 'file', key: 's1:a.ts', sectionKey: 's1', indexInSection: 0, fileIndex: 0, file: file('a.ts') },
            { kind: 'file', key: 's1:b.ts', sectionKey: 's1', indexInSection: 1, fileIndex: 1, file: file('b.ts') },
            { kind: 'section', key: 's2', title: 'S2' },
            { kind: 'file', key: 's2:c.ts', sectionKey: 's2', indexInSection: 0, fileIndex: 2, file: file('c.ts') },
        ];
        const window = resolveReviewPrefetchWindow({
            rows,
            viewableRowIndices: [2, 3], // b + section header
            aheadCount: 1,
            behindCount: 1,
            maxFileIndex: 2,
        });

        // Prefetch should never include files *above* the first visible file index, because loading
        // those diffs can change heights above the viewport and cause scroll "snap back" on web.
        expect(window).toEqual({ startFileIndex: 1, endFileIndex: 2 });
    });
});
