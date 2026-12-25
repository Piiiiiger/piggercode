import { classifyScmOperationErrorCode, SCM_OPERATION_ERROR_CODES } from '@piggercode/protocol';
import { t } from '@/text';
import { describeFailure, knownFailureReasonText } from '@/utils/errors/describeFailure';

import type { ScmFailure } from './scmFailure';

/**
 * What to tell a person about a source control operation that failed: why, or what failed (`sentence`) and the
 * words it came with, unless those are a command's raw output.
 */
export function getScmUserFacingError(failure: ScmFailure, sentence: string): string {
    return knownScmFailureReasonText(failure)
        ?? (looksLikeRawScmOutput(failure.error) ? t('sourceControl.errors.commandFailed') : describeFailure(sentence, failure));
}

/**
 * What failed, as `sentence` says it, and below it why. A command's raw output stays: for operations whose cause
 * only that names, such as a branch name already taken.
 */
export function describeScmFailure(sentence: string, failure: ScmFailure): string {
    const reason = knownScmFailureReasonText(failure);
    return reason ? `${sentence}\n\n${reason}` : describeFailure(sentence, failure);
}

/** Why, in the app's language: the reason the computer names, else what its error code means; null when neither says it. */
export function knownScmFailureReasonText(failure: ScmFailure): string | null {
    const named = knownFailureReasonText(failure);
    if (named) return named;
    const rawError = failure.error?.toLowerCase() ?? '';
    switch (failure.errorCode) {
        case SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY:
            return t('sourceControl.errors.notRepository');
        case SCM_OPERATION_ERROR_CODES.INVALID_PATH:
            return t('sourceControl.errors.invalidPath');
        case SCM_OPERATION_ERROR_CODES.INVALID_REQUEST:
            if (rawError.includes('merge commits') || rawError.includes('merge commit')) {
                return t('sourceControl.errors.revertMerge');
            }
            if (rawError.includes('detached') || rawError.includes('requires an active branch')) {
                return t('sourceControl.errors.detachedHead');
            }
            if (rawError.includes('commit message exceeds maximum length') || rawError.includes('message is too long')) {
                return t('sourceControl.errors.messageTooLong');
            }
            return null;
        case SCM_OPERATION_ERROR_CODES.CHANGE_APPLY_FAILED:
            if (looksLikeLockContention(rawError)) {
                return t('sourceControl.errors.busy');
            }
            return t('sourceControl.errors.diffChanged');
        case SCM_OPERATION_ERROR_CODES.COMMIT_REQUIRED:
            return t(rawError.includes('changes') ? 'sourceControl.blocked.nothingPending' : 'sourceControl.errors.commitRequired');
        case SCM_OPERATION_ERROR_CODES.CONFLICTING_WORKTREE:
            return t('sourceControl.errors.conflictingWorktree');
        case SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED:
            return t('sourceControl.errors.remoteAuthRequired');
        case SCM_OPERATION_ERROR_CODES.REMOTE_UPSTREAM_REQUIRED:
            return t('sourceControl.errors.upstreamRequired');
        case SCM_OPERATION_ERROR_CODES.REMOTE_NON_FAST_FORWARD:
            return t('sourceControl.errors.nonFastForward');
        case SCM_OPERATION_ERROR_CODES.REMOTE_FF_ONLY_REQUIRED:
            return t('sourceControl.errors.fastForwardRequired');
        case SCM_OPERATION_ERROR_CODES.REMOTE_REJECTED:
            if (rawError.includes('gh013') || rawError.includes('repository rule violations')) {
                return t('sourceControl.errors.repositoryRules');
            }
            if (rawError.includes('gh006') || rawError.includes('protected branch')) {
                return t('sourceControl.errors.protectedBranch');
            }
            if (rawError.includes('pre-receive hook declined')) {
                return t('sourceControl.errors.receiveHook');
            }
            return t('sourceControl.errors.remoteRejected');
        case SCM_OPERATION_ERROR_CODES.REMOTE_NOT_FOUND:
            return t('sourceControl.errors.remoteNotFound');
        case SCM_OPERATION_ERROR_CODES.REMOTE_ALREADY_EXISTS:
            return t('sourceControl.errors.remoteExists');
        case SCM_OPERATION_ERROR_CODES.BRANCH_OPERATION_IN_PROGRESS:
            return t('sourceControl.blocked.operationInProgress');
        case SCM_OPERATION_ERROR_CODES.BRANCH_OPERATION_NOT_IN_PROGRESS:
            return t('sourceControl.blocked.noOperation');
        case SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED:
            return t('sourceControl.errors.unsupported');
        case SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE:
            return t('sourceControl.errors.toolUnavailable');
        case SCM_OPERATION_ERROR_CODES.COMMAND_FAILED:
            if (looksLikeLockContention(rawError)) {
                return t('sourceControl.errors.busy');
            }
            if (rawError.includes('would be overwritten by merge')) {
                return t('sourceControl.errors.wouldOverwrite');
            }
            if (/branch named .* already exists/.test(rawError)) {
                return t('sourceControl.errors.branchExists');
            }
            return null;
        default:
            return classifyScmOperationErrorCode(failure.errorCode) === 'remote' ? t('sourceControl.errors.remoteFailed') : null;
    }
}

function looksLikeRawScmOutput(value: string | undefined): boolean {
    if (!value) return false;
    const trimmed = value.trim();
    if (!trimmed) return false;
    if (trimmed.includes('\n')) return true;

    return /(^|\s)(fatal:|error:|remote:|hint:|usage:|pathspec|did not match any files|cannot lock ref)/i.test(trimmed);
}

function looksLikeLockContention(error: string): boolean {
    return (
        error.includes('index.lock') ||
        error.includes('another git process seems to be running') ||
        (error.includes('unable to create') && error.includes('file exists'))
    );
}
