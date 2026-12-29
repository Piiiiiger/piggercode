import { describe, expect, it } from 'vitest';

import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { canRevertFromSnapshot } from './safety';

function makeSnapshot(input: Partial<ScmWorkingSnapshot['totals']> & { hasConflicts?: boolean } = {}): ScmWorkingSnapshot {
    return {
        projectKey: 'project',
        fetchedAt: Date.now(),
        repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git' },
        capabilities: {
            readStatus: true,
            readDiffFile: true,
            readDiffCommit: true,
            readLog: true,
            writeInclude: true,
            writeExclude: true,
            writeCommit: true,
            writeCommitPathSelection: true,
            writeCommitLineSelection: true,
            writeBackout: true,
            writeRemoteFetch: true,
            writeRemotePull: true,
            writeRemotePush: true,
            worktreeCreate: true,
            operationLabels: { commit: 'Commit staged' },
        },
        branch: { head: 'main', upstream: 'origin/main', ahead: 0, behind: 0, detached: false },
        stashCount: 0,
        hasConflicts: input.hasConflicts ?? false,
        entries: [],
        totals: {
            includedFiles: input.includedFiles ?? 0,
            pendingFiles: input.pendingFiles ?? 0,
            untrackedFiles: input.untrackedFiles ?? 0,
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded: 0,
            pendingRemoved: 0,
        },
    };
}

describe('canRevertFromSnapshot', () => {
    it('allows revert only when working tree and index are clean and conflict-free', () => {
        expect(canRevertFromSnapshot(makeSnapshot())).toBe(true);
    });

    it('blocks revert when snapshot shows conflicts or local changes', () => {
        expect(canRevertFromSnapshot(makeSnapshot({ hasConflicts: true }))).toBe(false);
        expect(canRevertFromSnapshot(makeSnapshot({ includedFiles: 1 }))).toBe(false);
        expect(canRevertFromSnapshot(makeSnapshot({ pendingFiles: 1 }))).toBe(false);
        expect(canRevertFromSnapshot(makeSnapshot({ untrackedFiles: 1 }))).toBe(false);
    });

    it('blocks revert when snapshot is unavailable', () => {
        expect(canRevertFromSnapshot(null)).toBe(false);
        expect(canRevertFromSnapshot(undefined)).toBe(false);
    });
});
