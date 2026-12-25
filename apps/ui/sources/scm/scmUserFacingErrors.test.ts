import { afterEach, describe, expect, it } from 'vitest';

import { SCM_OPERATION_ERROR_CODES } from '@piggercode/protocol';
import { RPC_ERROR_MESSAGES } from '@piggercode/protocol/rpc';

import { setPreferredLanguageFromSettings, t } from '@/text';

import { describeScmFailure, getScmUserFacingError } from './scmUserFacingErrors';

describe('getScmUserFacingError', () => {
    it('maps known scm error codes to stable user-facing messages', () => {
        expect(
            getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_UPSTREAM_REQUIRED }, 'Failed operation')
        ).toContain('tracking');

        expect(
            getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.CONFLICTING_WORKTREE }, 'Failed operation')
        ).toContain('conflicts');

        expect(
            getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.CHANGE_APPLY_FAILED }, 'Failed operation')
        ).toContain('Diff changed');

        expect(
            getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_NON_FAST_FORWARD }, 'Failed operation')
        ).toMatch(/fetch/i);

        expect(
            getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_FF_ONLY_REQUIRED }, 'Failed operation')
        ).toContain('fast-forward');

        expect(
            getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_REJECTED }, 'Failed operation')
        ).toContain('rejected');

        expect(
            getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_NOT_FOUND }, 'Failed operation')
        ).toContain('remote');
    });

    it('says what failed and below it the original words for unknown or missing codes', () => {
        expect(getScmUserFacingError({ error: 'some low-level error' }, 'Failed to push')).toBe('Failed to push\n\nsome low-level error');
        expect(getScmUserFacingError({}, 'Failed to push')).toBe('Failed to push');
    });

    it('says the reason the computer names, whatever the error code', () => {
        expect(getScmUserFacingError({
            errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
            error: 'Read only here.',
            failureReason: { code: 'scm_shared_read_only' },
        }, 'Failed to push')).toBe(t('failureReasons.scm_shared_read_only'));
    });

    it('says the computer is away rather than that the tool is missing when nothing took the call', () => {
        expect(getScmUserFacingError({
            errorCode: SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE,
            error: RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE,
        }, 'Failed to push')).toBe(t('errors.daemonUnavailableBody'));
    });

    it('does not surface raw scm stderr when command failures bubble low-level output', () => {
        const message = getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, error: 'fatal: pathspec \'tmp file\' did not match any files' }, 'Failed operation');

        expect(message).toBe('Source control command failed. Refresh repository status and try again.');
    });

    it('surfaces a specific hint when working-copy lock contention is detected', () => {
        const message = getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, error: "fatal: Unable to create '/repo/.git/index.lock': File exists." }, 'Failed operation');

        expect(message).toContain('Another source control operation is in progress');
    });

    it('surfaces lock contention when patch apply fails because index.lock exists', () => {
        const message = getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.CHANGE_APPLY_FAILED, error: "fatal: Unable to create '/repo/.git/index.lock': File exists." }, 'Diff changed, refresh and reselect your lines.');

        expect(message).toContain('Another source control operation is in progress');
    });

    it('surfaces a specific hint when pull/merge would overwrite local changes', () => {
        const message = getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, error: 'error: Your local changes to the following files would be overwritten by merge:\n\tapp.ts\nPlease commit your changes or stash them before you merge.' }, 'Failed operation');

        expect(message).toContain('would overwrite local changes');
    });

    it('surfaces a specific hint for repository rules rejections', () => {
        expect(
            getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_REJECTED, error: 'remote: error: GH013: Repository rule violations found' }, 'Failed operation')
        ).toContain('repository rules');
    });

    it('surfaces a specific hint for unsupported merge-commit revert requests', () => {
        expect(
            getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, error: 'Reverting merge commits is not supported yet.' }, 'Failed operation')
        ).toContain('merge commits');
    });

    it('surfaces a specific hint for detached-head remote operation requests', () => {
        expect(
            getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, error: 'Push is unavailable while HEAD is detached' }, 'Failed operation')
        ).toContain('detached');
    });

    it('surfaces a specific hint for overlong commit message requests', () => {
        expect(
            getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, error: 'Commit message exceeds maximum length of 4096 characters' }, 'Failed operation')
        ).toContain('too long');
    });

    it('maps backend unavailable errors to deterministic copy', () => {
        expect(
            getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE, error: 'Sapling binary missing' }, 'Failed operation')
        ).toContain('unavailable');
    });

    it('maps unsupported feature errors to deterministic copy', () => {
        expect(
            getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED, error: 'Unsupported operation' }, 'Failed operation')
        ).toContain('not supported');
    });
});

describe('describeScmFailure', () => {
    it('says what failed and below it the meaning of the error code', () => {
        expect(describeScmFailure('Could not publish the branch.', {
            errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED,
            error: "fatal: could not read Username for 'https://example.com'",
        })).toBe(`Could not publish the branch.\n\n${t('sourceControl.errors.remoteAuthRequired')}`);
    });

    it('keeps what a command printed, which names the cause', () => {
        expect(describeScmFailure('Could not switch the branch.', {
            errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
            error: "fatal: invalid reference: a",
        })).toBe('Could not switch the branch.\n\nfatal: invalid reference: a');
    });

    it('keeps the words of a request the computer refuses, which name what is wrong with it', () => {
        expect(describeScmFailure('Could not create the branch.', {
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
            error: 'Branch name cannot start with "-"',
        })).toBe('Could not create the branch.\n\nBranch name cannot start with "-"');
    });

    it('says what a person can act on in the language of the app', () => {
        for (const [failure, key] of [
            [{ errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, error: "fatal: a branch named 'a' already exists" }, 'sourceControl.errors.branchExists'],
            [{ errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_ALREADY_EXISTS, error: 'Remote "origin" already exists' }, 'sourceControl.errors.remoteExists'],
            [{ errorCode: SCM_OPERATION_ERROR_CODES.BRANCH_OPERATION_IN_PROGRESS, error: 'A branch operation is already in progress' }, 'sourceControl.blocked.operationInProgress'],
            [{ errorCode: SCM_OPERATION_ERROR_CODES.BRANCH_OPERATION_NOT_IN_PROGRESS, error: 'No merge operation is in progress' }, 'sourceControl.blocked.noOperation'],
            [{ errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, error: 'Branch integration requires an active branch' }, 'sourceControl.errors.detachedHead'],
            [{ errorCode: SCM_OPERATION_ERROR_CODES.COMMIT_REQUIRED, error: 'No included changes to commit' }, 'sourceControl.blocked.nothingPending'],
            [{ errorCode: SCM_OPERATION_ERROR_CODES.COMMIT_REQUIRED, error: 'Create an initial commit before publishing this repository.' }, 'sourceControl.errors.commitRequired'],
        ] as const) {
            expect(describeScmFailure('Failed.', failure), failure.error).toBe(`Failed.\n\n${t(key)}`);
        }
    });
});

describe('getScmUserFacingError in the language of the app', () => {
    afterEach(() => setPreferredLanguageFromSettings(null));

    it('says every known error in Chinese', () => {
        setPreferredLanguageFromSettings('zh-Hans');
        const left = Object.values(SCM_OPERATION_ERROR_CODES)
            .map((errorCode) => getScmUserFacingError({ errorCode }, '操作失败'))
            .filter((message) => /[A-Za-z]+ [a-z]+ [a-z]+/.test(message));
        expect(left).toEqual([]);
    });
});
