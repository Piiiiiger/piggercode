/** The existing quota-fetch backoff (D8): a failed read of a login waits 30 s, doubling up to 10 min. */
const READ_BACKOFF_BASE_MS = 30_000;
const READ_BACKOFF_MAX_MS = 10 * 60_000;

/** How long to leave a login alone after agy did not answer on it; one per kind of read. */
export function createAgyReadBackoff(now: () => number): Readonly<{
  isResting: (key: string) => boolean;
  failed: (key: string) => void;
  worked: (key: string) => void;
}> {
  const rests = new Map<string, Readonly<{ failures: number; untilMs: number }>>();
  return {
    isResting: (key) => now() < (rests.get(key)?.untilMs ?? 0),
    failed: (key) => {
      const failures = (rests.get(key)?.failures ?? 0) + 1;
      rests.set(key, { failures, untilMs: now() + Math.min(READ_BACKOFF_BASE_MS * 2 ** (failures - 1), READ_BACKOFF_MAX_MS) });
    },
    worked: (key) => {
      rests.delete(key);
    },
  };
}
