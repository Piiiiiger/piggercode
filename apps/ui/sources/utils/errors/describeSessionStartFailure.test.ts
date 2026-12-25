import { SPAWN_SESSION_ERROR_CODES, SPAWN_SESSION_ERROR_DETAIL_KINDS } from '@piggercode/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { setPreferredLanguageFromSettings, t } from '@/text';

import { describeSessionStartFailure } from './describeSessionStartFailure';

afterEach(() => setPreferredLanguageFromSettings(null));

describe('describeSessionStartFailure', () => {
    it('says the reason the computer gives in the language of the app, below what failed', () => {
        setPreferredLanguageFromSettings('zh-Hans');
        const errorDetail = (failureReason: { code: string }) => ({ kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.FAILURE_REASON, failureReason });

        expect(describeSessionStartFailure({
            errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
            errorMessage: 'Account pools are paused',
            errorDetail: errorDetail({ code: 'subscription_pools_paused' }),
        })).toBe(`${t('newSession.startFailed')}\n\n${t('failureReasons.subscription_pools_paused')}`);
        expect(describeSessionStartFailure({
            errorCode: SPAWN_SESSION_ERROR_CODES.DIRECTORY_CREATE_FAILED,
            errorMessage: 'Unable to create directory',
            errorDetail: errorDetail({ code: 'disk_full' }),
        })).toBe(`${t('newSession.launchErrors.folderFailed')}\n\n${t('failureReasons.disk_full')}`);
    });

    it('says what a code means without the English sentence that only repeats it', () => {
        for (const [errorCode, errorMessage, key] of [
            [SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK, 'Child process exited before session startup was finalized (pid=7)', 'agentExited'],
            [SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT, 'Session webhook timeout', 'agentTimedOut'],
            [SPAWN_SESSION_ERROR_CODES.RESUME_NOT_SUPPORTED, "Resume is not supported for agent 'x'.", 'resumeUnsupported'],
            [SPAWN_SESSION_ERROR_CODES.RESUME_MISSING_ENCRYPTION_KEY, 'Failed to open session encryption key for resume.', 'encryptionKeyMissing'],
            [SPAWN_SESSION_ERROR_CODES.DAEMON_UPGRADE_REQUIRED, 'Upgrade', 'updateCli'],
            [SPAWN_SESSION_ERROR_CODES.AGENTS_NOT_HOSTED, 'This computer does not run agents', 'agentsNotHosted'],
            [SPAWN_SESSION_ERROR_CODES.SESSION_ALREADY_RUNNING, 'This session already runs in its terminal, so its first message could not be handed over.', 'alreadyRunning'],
        ] as const) {
            expect(describeSessionStartFailure({ errorCode, errorMessage }), errorCode).toBe(t(`newSession.launchErrors.${key}`));
        }
    });

    it('keeps words that say more than the code', () => {
        expect(describeSessionStartFailure({
            errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK,
            errorMessage: 'codex: config.toml is not valid',
        })).toBe(`${t('newSession.launchErrors.agentExited')}\n\ncodex: config.toml is not valid`);
        expect(describeSessionStartFailure({
            errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            errorMessage: 'The project is locked.',
        })).toBe(`${t('newSession.startFailed')}\n\nThe project is locked.`);
        for (const errorMessage of ['', 'Failed to spawn session', t('newSession.failedToStart')]) {
            expect(describeSessionStartFailure({ errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage }))
                .toBe(t('newSession.failedToStart'));
        }
    });

    it('leaves what the app itself knows of a launch under way as it is', () => {
        expect(describeSessionStartFailure({
            errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
            errorMessage: t('newSession.launchErrors.pendingUnreachable'),
            spawnAttemptCustody: { status: 'unresolved' },
        })).toBe(t('newSession.launchErrors.pendingUnreachable'));
    });
});
