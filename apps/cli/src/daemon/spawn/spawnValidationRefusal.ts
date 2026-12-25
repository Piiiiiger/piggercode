import {
  SPAWN_SESSION_ERROR_CODES,
  SPAWN_SESSION_ERROR_DETAIL_KINDS,
  type FailureReason,
  type SpawnSessionErrorDetail,
  type SpawnSessionResult,
} from '@piggercode/protocol';

/** Why a session did not start, as the reason the app says in its own language. */
export function failureReasonDetail(failureReason: FailureReason): SpawnSessionErrorDetail {
  return { kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.FAILURE_REASON, failureReason };
}

/** A session start this machine refuses: why, in English, and as the reason the app says in its own language. */
export function spawnValidationRefusal(
  errorMessage: string,
  failureReason: FailureReason,
): Extract<SpawnSessionResult, { type: 'error' }> {
  return {
    type: 'error',
    errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
    errorMessage,
    errorDetail: failureReasonDetail(failureReason),
  };
}
