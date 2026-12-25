import { FAILURE_REASON_PARAMS, type FailureReasonCode } from '@piggercode/protocol';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@piggercode/protocol/rpc';
import { RpcError, createSocketIoAckTimeoutError } from '@piggercode/protocol/rpcErrors';
import { SERVER_ROUTED_TRANSFER_DISABLED_ERROR } from '@piggercode/transfers';
import { afterEach, describe, expect, it } from 'vitest';

import {
    INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR,
    SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR,
    SESSION_READ_FILE_TOO_LARGE_ERROR,
    SESSION_WRITE_FILE_TOO_LARGE_ERROR,
    SOCKET_NOT_CONNECTED_ERROR,
    UNSUPPORTED_MACHINE_RPC_RESPONSE_ERROR,
    UNSUPPORTED_RPC_RESPONSE_ERROR,
} from '@/sync/runtime/sessionMachineRpcErrorCodes';
import { setPreferredLanguageFromSettings, t } from '@/text';

import { describeFailure, failureReasonText } from './describeFailure';

const CODES = Object.keys(FAILURE_REASON_PARAMS) as FailureReasonCode[];

function answerWith(code: FailureReasonCode) {
    return {
        success: false,
        error: 'the English sentence',
        failureReason: { code, params: Object.fromEntries(FAILURE_REASON_PARAMS[code].map((name) => [name, `<${name}>`])) },
    };
}

afterEach(() => setPreferredLanguageFromSettings(null));

describe('failureReasonText', () => {
    it.each(['en', 'zh-Hans'])('says every reason a computer gives in the language of the app, with its names (%s)', (language) => {
        setPreferredLanguageFromSettings(language);
        const said = CODES.map((code) => {
            const text = failureReasonText(answerWith(code));
            expect(text, code).not.toContain('the English sentence');
            expect(text, code).not.toContain('failureReasons.');
            for (const name of FAILURE_REASON_PARAMS[code]) expect(text, code).toContain(`<${name}>`);
            return text;
        });
        expect(new Set(said).size).toBe(CODES.length);
    });

    it('keeps the words that came with a reason only a newer computer knows', () => {
        expect(failureReasonText({ success: false, error: 'Too many files are open.', failureReason: { code: 'too_many_files' } }))
            .toBe('Too many files are open.');
        expect(failureReasonText({ errorMessage: 'The disk is gone.' })).toBe('The disk is gone.');
        expect(failureReasonText(new Error('boom'))).toBe('boom');
        expect(failureReasonText(' nope ')).toBe('nope');
    });

    it('says that the computer was not reached, is too old or did not answer in time', () => {
        expect(failureReasonText(new RpcError('RPC method not available', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE)))
            .toBe(t('errors.daemonUnavailableBody'));
        expect(failureReasonText(new RpcError('nobody there', RPC_ERROR_CODES.METHOD_NOT_FOUND))).toBe(t('errors.machineOutdated'));
        expect(failureReasonText(createSocketIoAckTimeoutError())).toBe(t('errors.machineTimedOut'));
    });

    it('says what the app itself answers in place of a computer in its own language, also when only the words are left', () => {
        for (const [words, key] of [
            [RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE, 'errors.daemonUnavailableBody'],
            [SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR, 'errors.daemonUnavailableBody'],
            [INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR, 'errors.daemonUnavailableBody'],
            [RPC_ERROR_MESSAGES.METHOD_NOT_FOUND, 'errors.machineOutdated'],
            [UNSUPPORTED_RPC_RESPONSE_ERROR, 'errors.machineOutdated'],
            [`${UNSUPPORTED_MACHINE_RPC_RESPONSE_ERROR} (daemon.filesystem.listRoots)`, 'errors.machineOutdated'],
            [createSocketIoAckTimeoutError().message, 'errors.machineTimedOut'],
            [SOCKET_NOT_CONNECTED_ERROR, 'errors.serverUnreachable'],
            [SERVER_ROUTED_TRANSFER_DISABLED_ERROR, 'files.transferErrors.relayOff'],
            [SESSION_READ_FILE_TOO_LARGE_ERROR, 'failureReasons.file_too_large'],
            [SESSION_WRITE_FILE_TOO_LARGE_ERROR, 'failureReasons.file_too_large'],
            ['Not authenticated', 'errors.signInRequired'],
            ['Not signed in', 'errors.signInRequired'],
            ['Invalid auth token', 'errors.signInRequired'],
            ['Unsupported session handoff response from daemon', 'errors.machineOutdated'],
        ] as const) {
            expect(failureReasonText({ success: false, error: words, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE }), words).toBe(t(key));
        }
        for (const words of ['Unknown error', 'unknown_error', 'Machine RPC failed']) expect(failureReasonText({ success: false, error: words })).toBe('');
    });

    it('believes a computer’s own words over a code that only says the call failed', () => {
        expect(failureReasonText({ success: false, error: 'The project is locked.', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE }))
            .toBe('The project is locked.');
    });

    it('says what the relay answers with, also when only the text of its answer is left', () => {
        for (const [words, key] of [
            ['session-not-found', 'errors.sessionNotFound'],
            ['Session not found', 'errors.sessionNotFound'],
            ['{"error":"Session not found"}', 'errors.sessionNotFound'],
            ['Forbidden', 'errors.permissionDenied'],
            ['Unauthorized', 'errors.signInRequired'],
            ['internal', 'errors.serverError'],
            ['username-taken', 'friends.username.taken'],
            ['friends-disabled', 'friends.disabled'],
        ] as const) {
            expect(failureReasonText({ success: false, message: words }), words).toBe(t(key));
        }
        expect(failureReasonText({ success: false, message: '{"error":"The archive is full."}' })).toBe('The archive is full.');
        expect(failureReasonText({ success: false, message: '{"unexpected":1}' })).toBe('{"unexpected":1}');
        for (const words of ['Failed to set username: 503', 'Failed to fetch sessions (503)']) {
            expect(failureReasonText(new Error(words)), words).toBe(t('errors.relayStatus', { status: '503' }));
        }
        expect(failureReasonText(new Error('Failed to fetch settings (401)'))).toBe(t('errors.signInRequired'));
        expect(failureReasonText(new Error('Failed to fetch settings: 403'))).toBe(t('errors.permissionDenied'));
    });

    it('says that there is no network, whichever browser or library reports it', () => {
        for (const words of ['Failed to fetch', 'Load failed', 'Network request failed', 'NetworkError when attempting to fetch resource.']) {
            expect(failureReasonText(new TypeError(words)), words).toBe(t('errors.networkError'));
        }
        for (const words of ['xhr poll error', 'websocket error', 'Connection error']) {
            expect(failureReasonText(new Error(words)), words).toBe(t('errors.serverUnreachable'));
        }
    });

    it('drops words that only repeat that it failed', () => {
        for (const words of ['Failed to set username', 'Failed to parse set username response', 'Failed to spawn session']) {
            expect(failureReasonText(new Error(words)), words).toBe('');
        }
        for (const words of ['Failed to write /etc/hosts: EROFS', 'Failed to read config.toml', 'Failed to open port 443', 'Failed to connect because the other computer went to sleep']) {
            expect(failureReasonText(new Error(words)), words).toBe(words);
        }
    });

    it('names a code as one when it is all that came', () => {
        expect(failureReasonText({ ok: false, error: 'missing_credentials' })).toBe(t('errors.errorCode', { code: 'missing_credentials' }));
        expect(failureReasonText({ ok: false, error: 'version-mismatch' })).toBe(t('errors.errorCode', { code: 'version-mismatch' }));
        expect(failureReasonText({ ok: false, error: 'The file my_file is gone' })).toBe('The file my_file is gone');
    });

    it('is empty when nothing says why', () => {
        for (const cause of [null, undefined, '', new Error(''), {}, { ok: false }, 7]) expect(failureReasonText(cause)).toBe('');
    });
});

describe('describeFailure', () => {
    it('says what failed, then why', () => {
        setPreferredLanguageFromSettings('zh-Hans');
        const full = { success: false, error: 'ENOSPC: no space left on device', failureReason: { code: 'disk_full' } };
        expect(describeFailure(t('files.fileWriteFailed'), full)).toBe(`${t('files.fileWriteFailed')}\n\n${failureReasonText(full)}`);
        expect(describeFailure(t('files.fileWriteFailed'), new Error('EMFILE: too many open files')))
            .toBe(`${t('files.fileWriteFailed')}\n\nEMFILE: too many open files`);
    });

    it('says it once when the cause is the sentence itself, or gives no words', () => {
        expect(describeFailure('Could not save the file.', new Error('Could not save the file.'))).toBe('Could not save the file.');
        expect(describeFailure('Could not save the file', { success: false })).toBe('Could not save the file');
        const said = describeFailure('Could not save the file.', new Error('EMFILE: too many open files'));
        expect(describeFailure('Could not save the file.', new Error(said))).toBe(said);
    });
});
