import type { SessionRunnerRestartDisabledReason } from '@piggercode/protocol';

import { resolveTrackedSessionActiveTurn } from '@/daemon/sessions/trackedSessionActiveTurn';
import type { TrackedSession } from '@/daemon/types';

/**
 * Whether this daemon knows the session to be working. A session's process reports its turns only to the daemon
 * that runs at that moment; a turn an earlier daemon was told of is kept with the process (`activeTurnId`).
 */
export function resolveSessionRunnerActivityDisabledReason(
  sessionId: string,
  readers: Readonly<{
    isTurnInFlight: (sessionId: string) => boolean;
    trackedSessions: () => Iterable<TrackedSession>;
  }>,
): SessionRunnerRestartDisabledReason | null {
  if (readers.isTurnInFlight(sessionId)) return 'turn_in_progress';
  for (const tracked of readers.trackedSessions()) {
    if (resolveTrackedSessionActiveTurn(tracked)?.sessionId === sessionId) return 'turn_in_progress';
  }
  return null;
}
