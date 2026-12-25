import { describe, expect, it } from 'vitest';
import { SCM_OPERATION_ERROR_CODES } from '@piggercode/protocol';

import { t } from '@/text';

import { buildScmCommitFailureMessage } from './commitFailureMessage';

describe('buildScmCommitFailureMessage', () => {
    it('returns normalized SCM error when commit sha is absent', () => {
        const message = buildScmCommitFailureMessage({
            errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_UPSTREAM_REQUIRED,
            error: 'missing upstream',
        });

        expect(message).toBe('Set a tracking target before pull or push.');
    });

    it('returns partial-success recovery guidance when commit sha exists', () => {
        const message = buildScmCommitFailureMessage({
            errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
            error: 'fatal: unable to update index',
            commitSha: '1234567890abcdef',
        });

        expect(message).toContain('Commit 1234567890ab was created');
        expect(message).toContain('Your selection is kept');
        expect(message).toContain('Source control command failed');
    });

    it('says the reason the computer names', () => {
        expect(buildScmCommitFailureMessage({
            errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
            error: 'Read only here.',
            failureReason: { code: 'scm_shared_read_only' },
        })).toBe(t('failureReasons.scm_shared_read_only'));
    });
});
