import type {
  SpawnSessionOptions,
  SpawnSessionResult,
} from '@/rpc/handlers/registerSessionHandlers';

import { buildSessionReopenOptions } from '@/daemon/sessions/runtimeSnapshot/sessionReopenOptions';

import type { TemporaryThrottleResumeSource } from './resolveInactiveTemporaryThrottleResumeSource';

export type TemporaryThrottleSessionResumeResult =
  | Readonly<{ status: 'resumed'; sessionId: string; spawnResult: SpawnSessionResult }>
  | Readonly<{
      status: 'unavailable';
      reason: 'session_id_missing' | 'spawn_options_missing';
    }>
  | Readonly<{
      status: 'failed';
      reason: 'spawn_failed';
      errorCode: string | null;
      spawnResult: SpawnSessionResult;
    }>;

function normalizeString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function readSpawnErrorCode(result: SpawnSessionResult): string | null {
  return result.type === 'error' ? result.errorCode : null;
}

export async function resumeTrackedTemporaryThrottleSession(input: Readonly<{
  tracked: TemporaryThrottleResumeSource;
  sessionId?: string | null;
  spawnSession: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>;
}>): Promise<TemporaryThrottleSessionResumeResult> {
  const sessionId = normalizeString(input.sessionId) || normalizeString(input.tracked.happySessionId);
  if (!sessionId) {
    return { status: 'unavailable', reason: 'session_id_missing' };
  }

  const spawnOptions = input.tracked.spawnOptions;
  if (!spawnOptions || !normalizeString(spawnOptions.directory)) {
    return { status: 'unavailable', reason: 'spawn_options_missing' };
  }

  const spawnResult = await input.spawnSession(buildSessionReopenOptions({
    spawnOptions,
    sessionId,
    vendorResumeId: input.tracked.vendorResumeId,
  }));
  if (spawnResult.type === 'success') {
    return {
      status: 'resumed',
      sessionId: spawnResult.sessionId ?? sessionId,
      spawnResult,
    };
  }
  return {
    status: 'failed',
    reason: 'spawn_failed',
    errorCode: readSpawnErrorCode(spawnResult),
    spawnResult,
  };
}
