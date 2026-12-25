import type { ScmFailure } from './scmFailure';
import { getScmUserFacingError } from './userFacingErrors';
import { t } from '@/text';

export function buildScmCommitFailureMessage(input: ScmFailure & Readonly<{ commitSha?: string }>): string {
    const baseMessage = getScmUserFacingError(input, t('sourceControl.commit.failed'));

    if (!input.commitSha) {
        return baseMessage;
    }

    const shortSha = input.commitSha.slice(0, 12);
    return t('sourceControl.commit.createdRefreshFailed', { sha: shortSha, message: baseMessage });
}
