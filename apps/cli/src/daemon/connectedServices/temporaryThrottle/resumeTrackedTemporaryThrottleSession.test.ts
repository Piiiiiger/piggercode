import { describe, expect, it, vi } from 'vitest';

import type { SpawnSessionOptions, SpawnSessionResult } from '@/rpc/handlers/registerSessionHandlers';
import type { TrackedSession } from '@/daemon/types';

import { resumeTrackedTemporaryThrottleSession } from './resumeTrackedTemporaryThrottleSession';

function createTracked(overrides: Partial<TrackedSession> = {}): TrackedSession {
  return {
    startedBy: 'daemon',
    happySessionId: 'sess-1',
    pid: 123,
    vendorResumeId: 'vendor-old',
    spawnOptions: {
      directory: '/tmp/project',
      machineId: 'machine-1',
      sessionId: 'new-session-id-should-not-survive',
      pendingFirstInput: { text: 'do not send this again', localId: 'spawn-first:nonce' },
      resume: 'vendor-from-options',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    },
    ...overrides,
  };
}

describe('resumeTrackedTemporaryThrottleSession', () => {
  it('opens the session again as the daemon does after a crash, without its first message', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions): Promise<SpawnSessionResult> => ({
      type: 'success',
      sessionId: 'sess-1',
    }));

    await expect(resumeTrackedTemporaryThrottleSession({ tracked: createTracked(), spawnSession })).resolves.toMatchObject({
      status: 'resumed',
      sessionId: 'sess-1',
    });

    expect(spawnSession).toHaveBeenCalledWith({
      directory: '/tmp/project',
      machineId: 'machine-1',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      existingSessionId: 'sess-1',
      sessionId: undefined,
      approvedNewDirectoryCreation: true,
      rememberedResume: 'vendor-old',
    });
  });

  it('reports unavailable recovery when tracked spawn options are missing', async () => {
    const spawnSession = vi.fn();

    await expect(resumeTrackedTemporaryThrottleSession({
      tracked: createTracked({ spawnOptions: undefined }),
      spawnSession,
    })).resolves.toEqual({
      status: 'unavailable',
      reason: 'spawn_options_missing',
    });

    expect(spawnSession).not.toHaveBeenCalled();
  });

  it('reports failed recovery when the respawn request is rejected', async () => {
    const spawnSession = vi.fn(async (): Promise<SpawnSessionResult> => ({
      type: 'error',
      errorCode: 'SPAWN_FAILED',
      errorMessage: 'provider refused to start',
    }));

    await expect(resumeTrackedTemporaryThrottleSession({
      tracked: createTracked(),
      spawnSession,
    })).resolves.toMatchObject({
      status: 'failed',
      reason: 'spawn_failed',
      errorCode: 'SPAWN_FAILED',
    });
  });
});
