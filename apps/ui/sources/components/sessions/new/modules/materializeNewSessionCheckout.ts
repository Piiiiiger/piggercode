import type { ScmFailure } from '@/scm/operations/scmFailure';
import { repoScmWorktreeService } from '@/scm/repository/repoScmWorktreeService';
import { resolveSessionPathWithinWorktree } from '@/scm/repository/resolveSessionPathWithinWorktree';
import type { NewSessionCheckoutCreationDraft } from '@/sync/domains/state/newSessionCheckoutDraft';

export interface MaterializeNewSessionCheckoutParams {
    machineId: string;
    selectedPath: string;
    checkoutCreationDraft?: NewSessionCheckoutCreationDraft | null;
}

export type MaterializeNewSessionCheckoutResult =
    | {
        success: true;
        path: string;
        sessionPath: string;
        repositoryRootPath: string;
      }
    | ScmFailure & { success: false };

export async function materializeNewSessionCheckout(
    params: Readonly<MaterializeNewSessionCheckoutParams>,
): Promise<MaterializeNewSessionCheckoutResult> {
    if (params.checkoutCreationDraft?.kind !== 'git_worktree') {
        return {
            success: true,
            path: params.selectedPath,
            sessionPath: params.selectedPath,
            repositoryRootPath: params.selectedPath,
        };
    }

    const worktreeResult = await repoScmWorktreeService.createWorktreeForMachinePath({
        machineId: params.machineId,
        path: params.selectedPath,
        displayName: params.checkoutCreationDraft?.displayName ?? null,
        baseRef: params.checkoutCreationDraft?.baseRef ?? null,
        branchMode: params.checkoutCreationDraft?.branchMode ?? 'new',
    });
    if (!worktreeResult.success) return { ...worktreeResult, success: false };

    return {
        success: true,
        path: worktreeResult.worktreePath,
        sessionPath: resolveSessionPathWithinWorktree({
            selectedPath: params.selectedPath,
            worktreePath: worktreeResult.worktreePath,
            sourceRootPath: worktreeResult.sourceRootPath || params.selectedPath,
        }),
        repositoryRootPath: worktreeResult.repositoryRootPath || params.selectedPath,
    };
}
