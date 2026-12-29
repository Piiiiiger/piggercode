import type { TrackedSession } from '../types';

export type TrackedSessionActiveTurn = Readonly<{
  sessionId: string;
  turnId: string;
  markerPid: number;
}>;

/**
 * Whether a session marker still speaks of this process, so that the turn it records is the process's own. Two
 * different fingerprints prove that the pid went to another process; one alone proves nothing (older markers
 * carry none), then pid and session decide.
 */
export function isMarkerOfSessionProcess(
  marker: Readonly<{ happySessionId: string; processInstanceFingerprint?: string }>,
  process: Readonly<{ happySessionId: string; processInstanceFingerprint?: string }>,
): boolean {
  if (marker.happySessionId !== process.happySessionId) return false;
  return !marker.processInstanceFingerprint
    || !process.processInstanceFingerprint
    || marker.processInstanceFingerprint === process.processInstanceFingerprint;
}

/**
 * P1-owned exact active-turn Interface. Consumers must treat `null` as no
 * settlement input and must never infer a turn from transcript or server state.
 */
export function resolveTrackedSessionActiveTurn(
  tracked: Pick<TrackedSession, 'pid' | 'sessionRunnerPid' | 'happySessionId' | 'activeTurnId'>,
): TrackedSessionActiveTurn | null {
  const sessionId = tracked.happySessionId?.trim() ?? '';
  const turnId = tracked.activeTurnId?.trim() ?? '';
  if (!sessionId || !turnId) return null;
  return {
    sessionId,
    turnId,
    markerPid: tracked.sessionRunnerPid ?? tracked.pid,
  };
}
