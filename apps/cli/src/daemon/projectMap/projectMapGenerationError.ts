import type { ProjectMapGenerationErrorCode } from '@piggercode/protocol';

/** Ends a generation with a reason the app can explain. Its code is all that leaves this machine. */
export class ProjectMapGenerationError extends Error {
  constructor(readonly code: ProjectMapGenerationErrorCode, options?: ErrorOptions) {
    super(code, options);
    this.name = 'ProjectMapGenerationError';
  }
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
