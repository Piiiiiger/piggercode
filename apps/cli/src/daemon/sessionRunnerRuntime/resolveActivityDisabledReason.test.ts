import { describe, expect, it } from 'vitest';

import type { TrackedSession } from '@/daemon/types';

import { resolveSessionRunnerActivityDisabledReason } from './resolveActivityDisabledReason';

function tracked(fields: Partial<TrackedSession>): TrackedSession {
  return { startedBy: 'daemon', pid: 4242, happySessionId: 'sess-1', ...fields };
}

describe('resolveSessionRunnerActivityDisabledReason', () => {
  it('refuses while this daemon knows of a running turn', () => {
    expect(resolveSessionRunnerActivityDisabledReason('sess-1', {
      isTurnInFlight: (sessionId) => sessionId === 'sess-1',
      trackedSessions: () => [tracked({})],
    })).toBe('turn_in_progress');
  });

  it('refuses while the process it took over from an earlier daemon is still in a turn', () => {
    expect(resolveSessionRunnerActivityDisabledReason('sess-1', {
      isTurnInFlight: () => false,
      trackedSessions: () => [tracked({ activeTurnId: 'turn-7' })],
    })).toBe('turn_in_progress');
  });

  it('allows an idle session, also beside another that works', () => {
    expect(resolveSessionRunnerActivityDisabledReason('sess-1', {
      isTurnInFlight: (sessionId) => sessionId === 'sess-2',
      trackedSessions: () => [tracked({}), tracked({ pid: 4343, happySessionId: 'sess-2', activeTurnId: 'turn-9' })],
    })).toBeNull();
  });
});
