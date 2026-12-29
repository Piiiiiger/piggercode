import { describe, expect, it } from 'vitest';

import type { ScmFileStatus } from '@/scm/scmStatusFiles';
import { buildAllRepositoryChangedFiles } from './filesUtils';

function makeFile(path: string, input?: Partial<ScmFileStatus>): ScmFileStatus {
    return {
        fileName: path.split('/').at(-1) ?? path,
        filePath: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '',
        fullPath: path,
        status: 'modified',
        isIncluded: false,
        linesAdded: 0,
        linesRemoved: 0,
        ...input,
    };
}

describe('buildAllRepositoryChangedFiles', () => {
    it('merges staged and unstaged lists, deduplicates by path, and sorts', () => {
        const unstaged = [makeFile('b.ts'), makeFile('a.ts')];
        const staged = [makeFile('a.ts', { isIncluded: true }), makeFile('c.ts', { isIncluded: true })];

        const result = buildAllRepositoryChangedFiles({ includedFiles: staged, pendingFiles: unstaged });
        expect(result.map((file) => file.fullPath)).toEqual(['a.ts', 'b.ts', 'c.ts']);
    });
});
