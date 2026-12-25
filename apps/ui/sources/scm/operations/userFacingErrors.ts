import type { ScmOperationErrorCode } from '@piggercode/protocol';
import { classifyScmOperationErrorCode, SCM_OPERATION_ERROR_CODES } from '@piggercode/protocol';
import { t } from '@/text';

export function getScmUserFacingError(input: {
    errorCode?: ScmOperationErrorCode;
    error?: string;
    fallback: string;
}): string {
    const rawError = input.error?.toLowerCase() ?? '';
    const rawFallback = input.fallback.toLowerCase();
    switch (input.errorCode) {
        case SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY:
            return t('sourceControl.errors.notRepository');
        case SCM_OPERATION_ERROR_CODES.INVALID_PATH:
            return t('sourceControl.errors.invalidPath');
        case SCM_OPERATION_ERROR_CODES.INVALID_REQUEST:
            if (rawError.includes('merge commits') || rawError.includes('merge commit')) {
                return t('sourceControl.errors.revertMerge');
            }
            if (rawError.includes('head is detached') || rawError.includes('detached')) {
                return t('sourceControl.errors.detachedHead');
            }
            if (rawError.includes('commit message exceeds maximum length') || rawError.includes('message is too long')) {
                return t('sourceControl.errors.messageTooLong');
            }
            return t('sourceControl.errors.invalidRequest');
        case SCM_OPERATION_ERROR_CODES.CHANGE_APPLY_FAILED:
            if (looksLikeLockContention(rawError, rawFallback)) {
                return t('sourceControl.errors.busy');
            }
            return t('sourceControl.errors.diffChanged');
        case SCM_OPERATION_ERROR_CODES.COMMIT_REQUIRED:
            return t('sourceControl.errors.commitRequired');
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
        case SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED:
            return t('sourceControl.errors.unsupported');
        case SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE:
            return t('sourceControl.errors.toolUnavailable');
        case SCM_OPERATION_ERROR_CODES.COMMAND_FAILED:
            if (looksLikeLockContention(rawError, rawFallback)) {
                return t('sourceControl.errors.busy');
            }
            if (rawError.includes('would be overwritten by merge')) {
                return t('sourceControl.errors.wouldOverwrite');
            }
            return sanitizeCommandFailureFallback(input.error, input.fallback);
        default:
            if (classifyScmOperationErrorCode(input.errorCode) === 'remote') {
                return t('sourceControl.errors.remoteFailed');
            }
            return sanitizeCommandFailureFallback(input.error, input.fallback);
    }
}

function sanitizeCommandFailureFallback(error: string | undefined, fallback: string): string {
    if (looksLikeRawScmOutput(error) || looksLikeRawScmOutput(fallback)) {
        return t('sourceControl.errors.commandFailed');
    }
    return fallback;
}

function looksLikeRawScmOutput(value: string | undefined): boolean {
    if (!value) return false;
    const trimmed = value.trim();
    if (!trimmed) return false;
    if (trimmed.includes('\n')) return true;

    return /(^|\s)(fatal:|error:|remote:|hint:|usage:|pathspec|did not match any files|cannot lock ref)/i.test(trimmed);
}

function looksLikeLockContention(error: string, fallback: string): boolean {
    const combined = `${error}\n${fallback}`;
    return (
        combined.includes('index.lock') ||
        combined.includes('another git process seems to be running') ||
        (combined.includes('unable to create') && combined.includes('file exists'))
    );
}
