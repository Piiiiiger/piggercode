import type { ProjectMapGenerationErrorCode } from '@piggercode/protocol';

/** Ends the making or the updating of a map with a reason the app can explain. Its code is all that leaves this machine. */
export class ProjectMapGenerationError extends Error {
  constructor(readonly code: ProjectMapGenerationErrorCode, options?: ErrorOptions) {
    super(code, options);
    this.name = 'ProjectMapGenerationError';
  }
}

/** What the log says of an error: never its words, which can hold what an AI said or where an account's files are. */
export function whereItCameFrom(error: unknown): Readonly<{ error?: string; errorCode?: unknown; at?: string }> {
  const first = error instanceof ProjectMapGenerationError ? error.cause ?? error : error;
  if (!(first instanceof Error)) return {};
  return {
    error: first.name,
    errorCode: (first as NodeJS.ErrnoException).code,
    at: first.stack?.split('\n').find((line) => /^\s+at /.test(line))?.trim(),
  };
}

/** Waits for `work`, or ends at once when `signal` stops it: what becomes of `work` then is nobody's concern. */
export async function untilStopped<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  let onAbort = (): void => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([stopped, work]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
