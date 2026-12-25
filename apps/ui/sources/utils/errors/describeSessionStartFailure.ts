import { SPAWN_SESSION_ERROR_CODES } from '@piggercode/protocol';

import { t, type TranslationKeyNoParams } from '@/text';

import { describeFailure, failureReasonText, knownFailureReasonText } from './describeFailure';

type SessionStartFailure = Readonly<{
    errorCode?: string;
    errorMessage?: string;
    errorDetail?: unknown;
    /** Set by the app itself, on a launch whose outcome it could not read or record. */
    spawnAttemptCustody?: Readonly<{ status: string }>;
}>;

/** These codes say why; the English sentence beside them repeats it. */
const REASON_BY_CODE: Readonly<Record<string, TranslationKeyNoParams | undefined>> = {
    [SPAWN_SESSION_ERROR_CODES.RESUME_NOT_SUPPORTED]: 'newSession.launchErrors.resumeUnsupported',
    [SPAWN_SESSION_ERROR_CODES.RESUME_MISSING_ENCRYPTION_KEY]: 'newSession.launchErrors.encryptionKeyMissing',
    [SPAWN_SESSION_ERROR_CODES.RESUME_UNSUPPORTED_ENCRYPTION_VARIANT]: 'newSession.launchErrors.encryptionUnsupported',
    [SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT]: 'newSession.launchErrors.agentTimedOut',
    [SPAWN_SESSION_ERROR_CODES.ACCOUNT_SCOPE_CHANGED]: 'newSession.launchErrors.accountChanged',
    [SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE]: 'newSession.daemonRpcUnavailableBody',
    [SPAWN_SESSION_ERROR_CODES.DAEMON_UPGRADE_REQUIRED]: 'newSession.launchErrors.updateCli',
    [SPAWN_SESSION_ERROR_CODES.AGENTS_NOT_HOSTED]: 'newSession.launchErrors.agentsNotHosted',
    [SPAWN_SESSION_ERROR_CODES.SESSION_ALREADY_RUNNING]: 'newSession.launchErrors.alreadyRunning',
};

/** These say what failed; what came with them says why. */
const FAILURE_BY_CODE: Readonly<Record<string, TranslationKeyNoParams | undefined>> = {
    [SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK]: 'newSession.launchErrors.agentExited',
    [SPAWN_SESSION_ERROR_CODES.DIRECTORY_CREATE_FAILED]: 'newSession.launchErrors.folderFailed',
    [SPAWN_SESSION_ERROR_CODES.INVALID_ENVIRONMENT_VARIABLES]: 'newSession.launchErrors.environmentInvalid',
    [SPAWN_SESSION_ERROR_CODES.AUTH_ENV_UNEXPANDED]: 'newSession.launchErrors.signInVariableMissing',
};

/** The daemon's words for an agent that ended at once, when it knows no more than that. */
const CHILD_EXITED_WORDS = /^Child process exited before session (?:startup|webhook)/;

/** Why a session did not start or open again, for the person who asked for it. */
export function describeSessionStartFailure(failure: SessionStartFailure): string {
    if (failure.spawnAttemptCustody && failure.errorMessage) return failure.errorMessage;
    const code = failure.errorCode ?? '';
    const reasonKey = REASON_BY_CODE[code];
    if (reasonKey) return knownFailureReasonText(failure) || t(reasonKey);
    if (CHILD_EXITED_WORDS.test(failure.errorMessage ?? '')) return t('newSession.launchErrors.agentExited');
    const failureKey = FAILURE_BY_CODE[code];
    if (failureKey) return describeFailure(t(failureKey), failure);
    const reason = failureReasonText(failure);
    const noReason = t('newSession.failedToStart');
    return !reason || reason === noReason ? noReason : `${t('newSession.startFailed')}\n\n${reason}`;
}
