import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { evaluateScmOperationPreflight } from '@/scm/core/operationPolicy';

export function canRevertFromSnapshot(snapshot: ScmWorkingSnapshot | null | undefined): boolean {
    if (!snapshot) return false;
    return evaluateScmOperationPreflight({
        intent: 'revert',
        scmWriteEnabled: true,
        sessionPath: snapshot.repo.rootPath ?? '.',
        snapshot,
    }).allowed;
}
