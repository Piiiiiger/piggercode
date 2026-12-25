import type { ScmOperationErrorCode } from '@piggercode/protocol';

import { getScmUserFacingError } from './userFacingErrors';
import { t } from '@/text';

export function buildScmCommitFailureMessage(input: {
    errorCode?: ScmOperationErrorCode;
    error?: string;
    commitSha?: string;
}): string {
    const fallback = input.error || t('sourceControl.commit.failed');
    const baseMessage = getScmUserFacingError({
        errorCode: input.errorCode,
        error: input.error,
        fallback,
    });

    if (!input.commitSha) {
        return baseMessage;
    }

    const shortSha = input.commitSha.slice(0, 12);
    return t('sourceControl.commit.createdRefreshFailed', { sha: shortSha, message: baseMessage });
}
