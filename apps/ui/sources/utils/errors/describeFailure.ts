import { readFailureReason, type FailureReason, type FailureReasonCode } from '@piggercode/protocol';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@piggercode/protocol/rpc';
import { createSocketIoAckTimeoutError, readRpcErrorCode } from '@piggercode/protocol/rpcErrors';
import {
    SERVER_ROUTED_TRANSFER_DISABLED_ERROR,
    SERVER_TRANSFER_POLICY_UNAVAILABLE_ERROR,
    SESSION_ROUTED_FILE_TRANSFER_TOO_LARGE_ERROR,
} from '@piggercode/transfers';

import { isMachineRpcTimeoutError } from '@/sync/runtime/orchestration/serverScopedRpc/machineRpcTimeoutError';
import {
    INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR,
    SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR,
    SESSION_READ_FILE_TOO_LARGE_ERROR,
    SESSION_WRITE_FILE_TOO_LARGE_ERROR,
    SOCKET_NOT_CONNECTED_ERROR,
    UNSUPPORTED_MACHINE_RPC_RESPONSE_ERROR,
    UNSUPPORTED_RPC_RESPONSE_ERROR,
    UNSUPPORTED_SESSION_RPC_RESPONSE_ERROR,
    isMachineUnreachableErrorCode,
} from '@/sync/runtime/sessionMachineRpcErrorCodes';
import { t, type TranslationKeyNoParams } from '@/text';

const ACK_TIMEOUT_ERROR = createSocketIoAckTimeoutError().message;

/** `failureReasons` holds a text under the name of every code; one without a text does not compile. */
function translateReason(reason: FailureReason): string {
    const say: (key: `failureReasons.${FailureReasonCode}`, names?: FailureReason['params']) => string = t;
    return say(`failureReasons.${reason.code}`, reason.params);
}

/** The call was thrown back: no computer took it, or none answered it. */
function unansweredReason(cause: unknown): string | null {
    const code = readRpcErrorCode(cause);
    if (isMachineUnreachableErrorCode(code)) return t('errors.daemonUnavailableBody');
    if (code === RPC_ERROR_CODES.METHOD_NOT_FOUND) return t('errors.machineOutdated');
    return isMachineRpcTimeoutError(cause) ? t('errors.machineTimedOut') : null;
}

/**
 * The app's own sentences, which it answers with in place of a computer. They stay in English, since code compares
 * them and most of the way only the words are left of an error.
 */
function sayOwnSentence(words: string): string | null {
    // With the name of the call behind it.
    if (words.startsWith(UNSUPPORTED_MACHINE_RPC_RESPONSE_ERROR)) return t('errors.machineOutdated');
    switch (words) {
        case RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE:
        case SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR:
        case INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR:
            return t('errors.daemonUnavailableBody');
        case RPC_ERROR_MESSAGES.METHOD_NOT_FOUND:
        case UNSUPPORTED_RPC_RESPONSE_ERROR:
        case UNSUPPORTED_SESSION_RPC_RESPONSE_ERROR:
        case 'Unsupported fork response from daemon':
        case 'Unsupported rollback response from session RPC':
        case 'Unsupported session handoff response from daemon':
            return t('errors.machineOutdated');
        case ACK_TIMEOUT_ERROR:
            return t('errors.machineTimedOut');
        case SOCKET_NOT_CONNECTED_ERROR:
            return t('errors.serverUnreachable');
        case SESSION_READ_FILE_TOO_LARGE_ERROR:
        case SESSION_WRITE_FILE_TOO_LARGE_ERROR:
        case SESSION_ROUTED_FILE_TRANSFER_TOO_LARGE_ERROR:
            return t('failureReasons.file_too_large');
        case SERVER_ROUTED_TRANSFER_DISABLED_ERROR:
        case SERVER_TRANSFER_POLICY_UNAVAILABLE_ERROR:
            return t('files.transferErrors.relayOff');
        case 'Not authenticated':
        case 'Not signed in':
        case 'No authentication credentials':
        case 'Invalid auth token':
            return t('errors.signInRequired');
        case 'Unknown error':
        case 'unknown_error':
        case 'Machine RPC failed':
        case 'Session spawning failed - no session ID returned.':
            return '';
        default:
            return null;
    }
}

/** Nothing was reached, in the words of the browsers, the phones and the socket library. */
function sayUnreached(words: string): string | null {
    switch (words) {
        case 'Failed to fetch':
        case 'Load failed':
        case 'Network request failed':
        case 'NetworkError when attempting to fetch resource.':
            return t('errors.networkError');
        case 'xhr poll error':
        case 'websocket error':
        case 'Connection error':
            return t('errors.serverUnreachable');
        default:
            return null;
    }
}

/** What the relay answers with most. */
const RELAY_ANSWERS: Readonly<Record<string, TranslationKeyNoParams | undefined>> = {
    'session-not-found': 'errors.sessionNotFound',
    'Session not found': 'errors.sessionNotFound',
    forbidden: 'errors.permissionDenied',
    Forbidden: 'errors.permissionDenied',
    Unauthorized: 'errors.signInRequired',
    'invalid-token': 'errors.signInRequired',
    'Invalid token': 'errors.signInRequired',
    internal: 'errors.serverError',
    'Internal error': 'errors.serverError',
    'Internal Server Error': 'errors.serverError',
    'username-taken': 'friends.username.taken',
    'invalid-username': 'friends.username.invalid',
    'username-required': 'friends.username.invalid',
    'username-disabled': 'friends.username.disabled',
    'friends-disabled': 'friends.disabled',
};

/** A request the relay refused, as the app reports it: "Failed to set username: 503". */
const RELAY_STATUS = /^Failed to [^:()]+(?:: |\()([45]\d\d)\)?$/;

/** Says that it failed, which the sentence above it does, and nothing else: no name, no reason. */
const ONLY_FAILED = /^Failed to(?: [A-Za-z'-]+){1,6}\.?$/;

function sayRelayAnswer(words: string): string | null {
    const key = RELAY_ANSWERS[words];
    if (key) return t(key);
    const status = RELAY_STATUS.exec(words)?.[1];
    if (status === '401') return t('errors.signInRequired');
    if (status === '403') return t('errors.permissionDenied');
    if (status) return t('errors.relayStatus', { status });
    return ONLY_FAILED.test(words) ? '' : null;
}

/** Some answers repeat their code in place of a sentence. */
const BARE_CODE = /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)+$/;

/** The relay's answer reaches some callers as the text of its body. */
function wordsOfBody(words: string): string {
    if (!words.startsWith('{')) return words;
    try {
        const { error } = JSON.parse(words) as { error?: unknown };
        return typeof error === 'string' && error.trim() ? error.trim() : words;
    } catch {
        return words;
    }
}

/** The words a failure came with: an error's message, an answer's sentence, or the text itself. */
function originalWords(cause: unknown): string {
    if (typeof cause === 'string') return wordsOfBody(cause.trim());
    if (!cause || typeof cause !== 'object') return '';
    const { message, errorMessage, error } = cause as Record<string, unknown>;
    const words = [message, errorMessage, error].find((value) => typeof value === 'string' && value.trim());
    return typeof words === 'string' ? wordsOfBody(words.trim()) : '';
}

/** Why, in the app's language: from the cause's code or a sentence of the app's own; null when neither is known. */
export function knownFailureReasonText(cause: unknown): string | null {
    const reason = readFailureReason(cause);
    if (reason) return translateReason(reason);
    const words = originalWords(cause);
    return unansweredReason(cause) ?? sayOwnSentence(words) ?? sayUnreached(words) ?? sayRelayAnswer(words);
}

/**
 * Why something failed, in the app's language where that is known, else in the cause's own words. Empty when it
 * gives none. `cause` is what failed as it came: an error, or a computer's whole answer (not its `error` text
 * alone, which has lost the code).
 */
export function failureReasonText(cause: unknown): string {
    const known = knownFailureReasonText(cause);
    if (known !== null) return known;
    const words = originalWords(cause);
    return BARE_CODE.test(words) ? t('errors.errorCode', { code: words }) : words;
}

/** What failed, as `sentence` says it, and below it why. A cause that already says both keeps its words. */
export function describeFailure(sentence: string, cause: unknown): string {
    const reason = failureReasonText(cause);
    if (!reason || reason === sentence) return sentence;
    return reason.startsWith(`${sentence}\n\n`) ? reason : `${sentence}\n\n${reason}`;
}
