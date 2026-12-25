import { SCM_COMMIT_MESSAGE_MAX_LENGTH } from '@piggercode/protocol';
import { t } from '@/text';

export type CommitMessageValidationResult =
    | { ok: true; message: string }
    | { ok: false; message: string };

export function validateCommitMessage(rawMessage: string): CommitMessageValidationResult {
    const message = rawMessage.trim();
    if (message.length === 0) {
        return {
            ok: false,
            message: t('sourceControl.commit.messageEmpty'),
        };
    }

    if (message.length > SCM_COMMIT_MESSAGE_MAX_LENGTH) {
        return {
            ok: false,
            message: t('sourceControl.commit.messageTooLong', { max: SCM_COMMIT_MESSAGE_MAX_LENGTH }),
        };
    }

    return {
        ok: true,
        message,
    };
}
