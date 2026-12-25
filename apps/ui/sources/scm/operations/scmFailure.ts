import type { FailureReasonWire, ScmOperationErrorCode } from '@piggercode/protocol';

/** A refusing source control answer, or what is left of one. */
export type ScmFailure = Readonly<{
    errorCode?: ScmOperationErrorCode;
    error?: string;
    failureReason?: FailureReasonWire;
}>;

type ScmFailureError = Error & { scmErrorCode?: ScmOperationErrorCode; failureReason?: FailureReasonWire };

/** A refusing answer to throw: an error with its words (`fallback` when it has none), its code and its reason. */
export function toScmFailureError(answer: ScmFailure, fallback: string): ScmFailureError {
    return Object.assign(new Error(answer.error || fallback), {
        ...(answer.errorCode ? { scmErrorCode: answer.errorCode } : {}),
        ...(answer.failureReason ? { failureReason: answer.failureReason } : {}),
    });
}

/** The answer a caught error was thrown for; for any other error its words. */
export function readScmFailure(error: unknown): ScmFailure {
    const { scmErrorCode, failureReason } = (error && typeof error === 'object' ? error : {}) as Partial<ScmFailureError>;
    return {
        error: error instanceof Error ? error.message : String(error ?? ''),
        errorCode: typeof scmErrorCode === 'string' ? scmErrorCode : undefined,
        failureReason,
    };
}
