import type { FailureReason } from '@piggercode/protocol';

/**
 * An error whose message, in English for logs and the command line, also has a reason the app says in its
 * own language. `readFailureReason(error)` reads it back where the error becomes an answer.
 */
export class FailureReasonError extends Error {
  override readonly name = 'FailureReasonError';

  constructor(message: string, readonly failureReason: FailureReason) {
    super(message);
  }
}
