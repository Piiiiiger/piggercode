import { describe, expect, it, vi } from 'vitest';

import type { StopSessionResult } from '@piggercode/protocol';
import type { TrackedSession } from '@/daemon/types';

import { settleConnectedServiceCredentialDeletion } from './settleConnectedServiceCredentialDeletion';

const binding = { serviceId: 'claude-subscription', profileId: 'work' } as const;
const target = { pid: 1, agentId: 'claude' } as const;

function deletion(releaseSession: (sessions: Map<number, TrackedSession>) => StopSessionResult) {
  const tracked: TrackedSession = { pid: 1, startedBy: 'daemon', happySessionId: 's1' };
  const sessions = new Map([[1, tracked]]);
  const release = vi.fn(async (_tracked: TrackedSession) => releaseSession(sessions));
  return {
    tracked,
    release,
    settled: settleConnectedServiceCredentialDeletion({
      binding, affectedTargets: [target], pidToTrackedSession: sessions, releaseSession: release,
    }),
  };
}

describe('settleConnectedServiceCredentialDeletion', () => {
  it('lets go of every session that runs on the deleted login', async () => {
    const { tracked, release, settled } = deletion(() => ({ status: 'stopped' }));

    await expect(settled).resolves.toBeUndefined();
    expect(release).toHaveBeenCalledWith(tracked);
  });

  it.each([
    { status: 'incomplete', reason: 'runner_exit_timeout' },
    { status: 'requested' },
    { status: 'not_found' },
  ] satisfies StopSessionResult[])('does not count the deletion as done while a session still runs ($status)', async (stopResult) => {
    await expect(deletion(() => stopResult).settled).rejects.toMatchObject({
      name: 'ConnectedServiceCredentialDeletionNotSettledError',
      unsettled: [{ target, reason: stopResult }],
    });
  });

  it('accepts a session that ended by itself in the meantime', async () => {
    const { settled } = deletion((sessions) => {
      sessions.delete(1);
      return { status: 'not_found' };
    });

    await expect(settled).resolves.toBeUndefined();
  });

  it('lets go of the sessions after one that could not be stopped', async () => {
    const sessions = new Map([1, 2, 3].map((pid): [number, TrackedSession] => [pid, { pid, startedBy: 'daemon', happySessionId: `s${pid}` }]));
    const stillRunning: StopSessionResult = { status: 'incomplete', reason: 'runner_exit_timeout' };
    const release = vi.fn(async ({ pid }: TrackedSession): Promise<StopSessionResult> => {
      if (pid === 2) throw new Error('unreadable');
      return pid === 1 ? stillRunning : { status: 'stopped' };
    });

    await expect(settleConnectedServiceCredentialDeletion({
      binding,
      affectedTargets: [1, 2, 3].map((pid) => ({ pid, agentId: 'claude' as const })),
      pidToTrackedSession: sessions,
      releaseSession: release,
    })).rejects.toMatchObject({
      name: 'ConnectedServiceCredentialDeletionNotSettledError',
      unsettled: [{ target: { pid: 1 }, reason: stillRunning }, { target: { pid: 2 }, reason: { message: 'unreadable' } }],
    });
    expect(release.mock.calls.map(([tracked]) => tracked.pid)).toEqual([1, 2, 3]);
  });

  it('does not count the deletion as done for a session the daemon no longer follows', async () => {
    await expect(settleConnectedServiceCredentialDeletion({
      binding, affectedTargets: [target], pidToTrackedSession: new Map(), releaseSession: async () => ({ status: 'stopped' }),
    })).rejects.toMatchObject({ name: 'ConnectedServiceCredentialDeletionNotSettledError', unsettled: [{ target }] });
  });
});
