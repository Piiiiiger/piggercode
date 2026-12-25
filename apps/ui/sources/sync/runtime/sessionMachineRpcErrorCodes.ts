import { RPC_ERROR_CODES } from '@piggercode/protocol/rpc';

export const SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR_CODE = 'SESSION_MACHINE_TARGET_UNAVAILABLE';
export const SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR = 'Machine target not available for session';
export const INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR = 'Session RPC unavailable for inactive session';
/** An answer in a form this app cannot read, which an outdated CLI gives. */
export const UNSUPPORTED_RPC_RESPONSE_ERROR = 'RPC call returned an unsupported response';
export const UNSUPPORTED_SESSION_RPC_RESPONSE_ERROR = 'Unsupported response from session RPC';
export const UNSUPPORTED_MACHINE_RPC_RESPONSE_ERROR = 'Unsupported response from machine RPC';
export const SOCKET_NOT_CONNECTED_ERROR = 'Socket not connected';
export const SESSION_READ_FILE_TOO_LARGE_ERROR = 'File exceeds the inline file read size limit';
export const SESSION_WRITE_FILE_TOO_LARGE_ERROR = 'File exceeds the inline file write size limit';

/** The machine did not take the call at all: offline, still starting, or not connected to the relay. */
export function isMachineUnreachableErrorCode(code: unknown): boolean {
    return code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE || code === SESSION_MACHINE_TARGET_UNAVAILABLE_ERROR_CODE;
}
