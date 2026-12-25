import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { scmUiBackendRegistry } from '@/scm/registry/scmUiBackendRegistry';
import type { ScmCommitStrategy } from '@/scm/settings/commitStrategy';
import { isAtomicCommitStrategy } from '@/scm/settings/commitStrategy';
import {
    evaluateScmRemoteMutationPolicy,
    scmPathMatchesScopePath,
    type ScmRemoteMutationReason,
} from '@piggercode/protocol';
import { mapUiSnapshotToRemotePolicySnapshot } from '@/scm/core/snapshotMappers';
import { t } from '@/text';

export type ScmOperationIntent =
    | 'fetch'
    | 'pull'
    | 'push'
    | 'branch_merge'
    | 'branch_rebase'
    | 'branch_operation_continue'
    | 'branch_operation_abort'
    | 'commit'
    | 'revert'
    | 'discard'
    | 'stage'
    | 'unstage'
    | 'line_selection';

export type ScmOperationBlockReason =
    | 'write_disabled'
    | 'missing_session_path'
    | 'not_repository'
    | 'feature_unsupported'
    | 'conflicts_present'
    | 'included_changes_required'
    | 'clean_worktree_required'
    | 'upstream_required'
    | 'detached_head'
    | 'branch_behind_remote'
    | 'source_ref_required'
    | 'same_branch'
    | 'operation_in_progress'
    | 'operation_not_in_progress';

export type ScmOperationPreflightResult =
    | { allowed: true }
    | { allowed: false; reason: ScmOperationBlockReason; message: string };

export function evaluateScmOperationPreflight(input: {
    intent: ScmOperationIntent;
    scmWriteEnabled: boolean;
    sessionPath: string | null;
    snapshot: ScmWorkingSnapshot | null | undefined;
    commitStrategy?: ScmCommitStrategy;
    commitSelectionPaths?: string[] | null;
    sourceRef?: string | null;
    operation?: 'merge' | 'rebase' | null;
}): ScmOperationPreflightResult {
    const {
        intent,
        scmWriteEnabled,
        sessionPath,
        snapshot,
        commitStrategy = 'git_staging',
        commitSelectionPaths,
        sourceRef,
        operation,
    } = input;

    if (!sessionPath) {
        return blocked('missing_session_path', t('sourceControl.blocked.pathUnavailable'));
    }

    if (!scmWriteEnabled) {
        return blocked('write_disabled', t('sourceControl.blocked.writeDisabled'));
    }

    if (!snapshot?.repo.isRepo) {
        return blocked('not_repository', t('sourceControl.errors.notRepository'));
    }

    const policy = scmUiBackendRegistry.getPluginForSnapshot(snapshot).mapCapabilitiesToUiPolicy(snapshot);
    if (!supportsOperation(snapshot, intent)) {
        return blocked('feature_unsupported', t('sourceControl.errors.unsupported'));
    }

    if (isAtomicCommitStrategy(commitStrategy) && (intent === 'stage' || intent === 'unstage')) {
        return blocked('feature_unsupported', t('sourceControl.blocked.stagingOff'));
    }
    if (
        isAtomicCommitStrategy(commitStrategy)
        && intent === 'line_selection'
        && snapshot.capabilities?.writeCommitLineSelection !== true
    ) {
        return blocked('feature_unsupported', t('sourceControl.blocked.lineSelection'));
    }

    if (requiresConflictFree(intent) && snapshot.hasConflicts) {
        return blocked('conflicts_present', t('sourceControl.blocked.conflicts'));
    }

    if (intent === 'commit') {
        if (isAtomicCommitStrategy(commitStrategy)) {
            const hasSelection = hasSelectedPendingChanges(snapshot, commitSelectionPaths);
            if (hasSelection === false) {
                return blocked('included_changes_required', t('sourceControl.blocked.nothingSelected'));
            }
            if (hasSelection === null && !hasAnyPendingChanges(snapshot)) {
                return blocked('included_changes_required', t('sourceControl.blocked.nothingPending'));
            }
        } else if (policy.changeSetModel === 'index') {
            if (snapshot.totals.includedFiles === 0) {
                return blocked('included_changes_required', t('sourceControl.blocked.nothingIncluded'));
            }
        } else if (!hasAnyPendingChanges(snapshot)) {
            return blocked('included_changes_required', t('sourceControl.blocked.nothingPending'));
        }
    }

    if (intent === 'revert') {
        if (!isCleanWorktree(snapshot)) {
            return blocked('clean_worktree_required', t('sourceControl.blocked.cleanTree'));
        }
    }

    if (intent === 'branch_merge' || intent === 'branch_rebase') {
        if (snapshot.operationState) {
            return blocked('operation_in_progress', t('sourceControl.blocked.operationInProgress'));
        }
        if (snapshot.branch.detached || !snapshot.branch.head) {
            return blocked('detached_head', t('sourceControl.errors.detachedHead'));
        }
        if (!isCleanWorktree(snapshot)) {
            return blocked('clean_worktree_required', t('sourceControl.blocked.cleanTree'));
        }
        const normalizedSourceRef = sourceRef?.trim() ?? '';
        if (!normalizedSourceRef) {
            return blocked('source_ref_required', t('sourceControl.blocked.sourceBranch'));
        }
        if (normalizedSourceRef === snapshot.branch.head) {
            return blocked('same_branch', t('sourceControl.blocked.sameBranch'));
        }
    }

    if (intent === 'branch_operation_continue' || intent === 'branch_operation_abort') {
        if (!snapshot.operationState) {
            return blocked('operation_not_in_progress', t('sourceControl.blocked.noOperation'));
        }
        if (operation && snapshot.operationState.kind !== operation) {
            return blocked('operation_not_in_progress', t('sourceControl.blocked.otherOperation'));
        }
        if (intent === 'branch_operation_continue' && snapshot.operationState.canContinue !== true) {
            return blocked('operation_not_in_progress', t('sourceControl.blocked.cannotContinue'));
        }
        if (intent === 'branch_operation_abort' && snapshot.operationState.canAbort !== true) {
            return blocked('operation_not_in_progress', t('sourceControl.blocked.cannotAbort'));
        }
    }

    if (intent === 'push' || intent === 'pull') {
        const inferredTarget = scmUiBackendRegistry.getPluginForSnapshot(snapshot).inferRemoteTarget(snapshot);
        const hasInferredTarget = policy.changeSetModel === 'working-copy' && Boolean(inferredTarget.branch);
        const remotePolicyResult = evaluateScmRemoteMutationPolicy({
            kind: intent,
            snapshot: mapUiSnapshotToRemotePolicySnapshot(snapshot),
            hasExplicitTarget: hasInferredTarget,
            policy: {
                requireUpstreamWhenNoExplicitTarget: true,
                requireActiveHead: policy.changeSetModel === 'working-copy',
                blockPushOnConflicts: true,
                blockPushWhenBehind: policy.changeSetModel === 'index',
                requireCleanPull: true,
            },
        });
        if (!remotePolicyResult.ok) {
            return blockFromRemotePolicyReason(remotePolicyResult.reason);
        }
    }

    if ((intent === 'revert') && snapshot.branch.detached) {
        return blocked('detached_head', t('sourceControl.errors.detachedHead'));
    }

    return { allowed: true };
}

function requiresConflictFree(intent: ScmOperationIntent): boolean {
    return (
        intent === 'commit'
        || intent === 'pull'
        || intent === 'push'
        || intent === 'revert'
        || intent === 'branch_merge'
        || intent === 'branch_rebase'
    );
}

function isCleanWorktree(snapshot: ScmWorkingSnapshot): boolean {
    return (
        snapshot.totals.includedFiles === 0 &&
        snapshot.totals.pendingFiles === 0 &&
        snapshot.totals.untrackedFiles === 0 &&
        !snapshot.hasConflicts
    );
}

function hasAnyPendingChanges(snapshot: ScmWorkingSnapshot): boolean {
    return (
        snapshot.totals.includedFiles > 0
        || snapshot.totals.pendingFiles > 0
        || snapshot.totals.untrackedFiles > 0
    );
}

function hasSelectedPendingChanges(
    snapshot: ScmWorkingSnapshot,
    selectedPaths: string[] | null | undefined
): boolean | null {
    if (!selectedPaths || selectedPaths.length === 0) {
        return null;
    }

    const selectedScopes = selectedPaths
        .map((value) => value.trim())
        .filter((value) => value.length > 0);
    if (selectedScopes.length === 0) {
        return null;
    }

    return snapshot.entries.some((entry) =>
        selectedScopes.some((scopePath) =>
            scmPathMatchesScopePath({ changedPath: entry.path, scopePath }),
        )
        && (entry.hasPendingDelta || entry.hasIncludedDelta),
    );
}

function supportsOperation(snapshot: ScmWorkingSnapshot, intent: ScmOperationIntent): boolean {
    const capabilities = snapshot.capabilities;
    if (!capabilities) {
        return false;
    }
    switch (intent) {
        case 'fetch':
            return capabilities.writeRemoteFetch;
        case 'pull':
            return capabilities.writeRemotePull;
        case 'push':
            return capabilities.writeRemotePush;
        case 'branch_merge':
            return capabilities.writeBranchMerge === true;
        case 'branch_rebase':
            return capabilities.writeBranchRebase === true;
        case 'branch_operation_continue':
        case 'branch_operation_abort':
            return capabilities.writeBranchOperationControl === true;
        case 'commit':
            return capabilities.writeCommit;
        case 'revert':
            return capabilities.writeBackout;
        case 'discard':
            return capabilities.writeDiscard === true;
        case 'stage':
            return capabilities.writeInclude;
        case 'unstage':
            return capabilities.writeExclude;
        case 'line_selection':
            return capabilities.writeCommitLineSelection || capabilities.writeInclude || capabilities.writeExclude;
        default:
            return true;
    }
}

function blocked(reason: ScmOperationBlockReason, message: string): ScmOperationPreflightResult {
    return { allowed: false, reason, message };
}

function blockFromRemotePolicyReason(reason: ScmRemoteMutationReason): ScmOperationPreflightResult {
    switch (reason) {
        case 'conflicts_present':
            return blocked('conflicts_present', t('sourceControl.blocked.conflicts'));
        case 'upstream_required':
            return blocked('upstream_required', t('sourceControl.errors.upstreamRequired'));
        case 'detached_head':
            return blocked('detached_head', t('sourceControl.errors.detachedHead'));
        case 'branch_behind_remote':
            return blocked('branch_behind_remote', t('sourceControl.blocked.behindRemote'));
        case 'clean_worktree_required':
            return blocked('clean_worktree_required', t('sourceControl.blocked.cleanTree'));
        default:
            return blocked('feature_unsupported', t('sourceControl.errors.unsupported'));
    }
}
