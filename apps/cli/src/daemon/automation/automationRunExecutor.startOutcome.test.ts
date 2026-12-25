import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionNonceResolution } from '@piggercode/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SpawnSessionOptions, SpawnSessionResult } from '@/rpc/handlers/registerSessionHandlers';

import { executeClaimedRun, type ClaimableRunPayload } from './automationRunExecutor';

function claimedRun(targetType: 'new_session' | 'existing_session', payload: Record<string, unknown> = {}): ClaimableRunPayload {
  const existing = targetType === 'existing_session' ? { existingSessionId: 'sess-parent' } : {};
  return {
    run: {
      id: 'run-1', automationId: 'automation-1', state: 'queued', scheduledAt: 0, dueAt: 0, claimedAt: null, startedAt: null,
      finishedAt: null, claimedByMachineId: null, leaseExpiresAt: null, attempt: 1, summaryCiphertext: null, errorCode: null,
      errorMessage: null, producedSessionId: null, createdAt: 0, updatedAt: 0,
    },
    automation: {
      id: 'automation-1', name: 'Nightly', enabled: true, targetType,
      templateCiphertext: JSON.stringify({
        kind: 'happier_automation_template_plain_v1',
        ...existing,
        payload: { directory: '/tmp/project', ...existing, ...payload },
      }),
    },
  };
}

function runWith(params: {
  claimed: ClaimableRunPayload;
  accepted: SpawnSessionResult;
  resolve?: (spawnNonce: string) => SpawnSessionNonceResolution;
}) {
  const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => params.accepted);
  const resolveSpawnSessionByNonce = vi.fn(async (nonce: string) => params.resolve?.(nonce) ?? { status: 'pending' as const });
  const claimClient = {
    startRun: vi.fn(async () => {}),
    heartbeatRun: vi.fn(async () => {}),
    succeedRun: vi.fn(async () => {}),
    failRun: vi.fn(async () => {}),
  };
  const done = executeClaimedRun({
    machineId: 'machine-1', claimClient, spawnSession, resolveSpawnSessionByNonce,
    heartbeatMs: 60_000, leaseDurationMs: 120_000, claimed: params.claimed,
  });
  return { done, spawnSession, resolveSpawnSessionByNonce, claimClient };
}

describe('executeClaimedRun: how a run ends', () => {
  beforeEach(() => { vi.useFakeTimers({ now: 0 }); });
  afterEach(() => { vi.useRealTimers(); });

  it('reopens an existing session with the prompt as its first message, under the run\'s own identity', async () => {
    const { done, spawnSession, claimClient } = runWith({
      claimed: claimedRun('existing_session', { prompt: 'Run the nightly report.' }),
      accepted: { type: 'success', sessionId: 'sess-parent', spawnNonce: 'automation:run-1' },
      resolve: () => ({ status: 'success', sessionId: 'sess-parent' }),
    });
    await done;

    expect(spawnSession).toHaveBeenCalledTimes(1);
    expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
      directory: '/tmp/project',
      existingSessionId: 'sess-parent',
      spawnNonce: 'automation:run-1',
      pendingFirstInput: { text: 'Run the nightly report.', localId: expect.stringMatching(/^spawn-first:/) },
    }));
    expect(claimClient.succeedRun).toHaveBeenCalledWith(expect.objectContaining({ producedSessionId: 'sess-parent' }));
    expect(claimClient.failRun).not.toHaveBeenCalled();
  });

  // The daemon allows a start five minutes by default; a run must not give up before the daemon does.
  it('waits as long as the daemon does: a start that needs 91 seconds is a successful run', async () => {
    const { done, claimClient } = runWith({
      claimed: claimedRun('new_session', { prompt: 'Hello.' }),
      accepted: { type: 'success', sessionIdStatus: 'pending', spawnNonce: 'automation:run-1' },
      resolve: () => (Date.now() < 91_000 ? { status: 'pending' } : { status: 'success', sessionId: 'sess-new' }),
    });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(claimClient.succeedRun).not.toHaveBeenCalled();
    expect(claimClient.failRun).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    await done;
    expect(claimClient.succeedRun).toHaveBeenCalledWith(expect.objectContaining({ producedSessionId: 'sess-new' }));
  });

  it.each([
    ['existing_session', SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK, 'existing_session_unavailable_on_machine'],
    ['existing_session', SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, 'existing_session_unavailable_on_machine'],
    ['new_session', SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT, SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT],
  ] as const)('fails a %s run whose accepted start ends in %s', async (targetType, errorCode, reported) => {
    const { done, claimClient } = runWith({
      claimed: claimedRun(targetType, { prompt: 'Hello.' }),
      accepted: { type: 'success', sessionId: 'sess-parent', spawnNonce: 'automation:run-1' },
      resolve: () => (Date.now() < 3_000
        ? { status: 'pending' }
        : { status: 'error', errorCode, errorMessage: 'the terminal did not start' }),
    });
    await vi.advanceTimersByTimeAsync(4_000);
    await done;
    expect(claimClient.failRun).toHaveBeenCalledWith(expect.objectContaining({
      errorCode: reported, errorMessage: expect.stringContaining('the terminal did not start'),
    }));
    expect(claimClient.succeedRun).not.toHaveBeenCalled();
  });

  // A run without a prompt may share somebody else's start: it ends the way that start ends.
  it('waits for the start named in the answer, not for the one it asked for', async () => {
    const { done, spawnSession, resolveSpawnSessionByNonce, claimClient } = runWith({
      claimed: claimedRun('existing_session'),
      accepted: { type: 'success', sessionId: 'sess-parent', spawnNonce: 'start-of-the-app', runnerAcceptance: 'preexisting_or_adopted' },
      resolve: (nonce) => (nonce === 'start-of-the-app' ? { status: 'success', sessionId: 'sess-parent' } : { status: 'not_found' }),
    });
    await done;
    expect(spawnSession.mock.calls[0]?.[0]).not.toHaveProperty('pendingFirstInput');
    expect(resolveSpawnSessionByNonce).toHaveBeenCalledWith('start-of-the-app', undefined);
    expect(claimClient.succeedRun).toHaveBeenCalledTimes(1);
  });

  it('is done at once when the session was already running', async () => {
    const { done, resolveSpawnSessionByNonce, claimClient } = runWith({
      claimed: claimedRun('existing_session'),
      accepted: { type: 'success', sessionId: 'sess-parent', runnerAcceptance: 'preexisting_or_adopted' },
    });
    await done;
    expect(resolveSpawnSessionByNonce).not.toHaveBeenCalled();
    expect(claimClient.succeedRun).toHaveBeenCalledWith(expect.objectContaining({ producedSessionId: 'sess-parent' }));
  });

  it('fails at once, and only once, when the daemon no longer knows the start', async () => {
    const { done, resolveSpawnSessionByNonce, claimClient } = runWith({
      claimed: claimedRun('new_session'),
      accepted: { type: 'success', sessionIdStatus: 'pending', spawnNonce: 'automation:run-1' },
      resolve: () => ({ status: 'not_found' }),
    });
    await done;
    expect(resolveSpawnSessionByNonce).toHaveBeenCalledTimes(1);
    expect(claimClient.failRun).toHaveBeenCalledWith(expect.objectContaining({ errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED }));
  });

  // Its terminal belongs to whoever is using it: the prompt is not typed into it, and the run says so.
  it('fails with its own code when the session is already running and there is a prompt to deliver', async () => {
    const { done, claimClient } = runWith({
      claimed: claimedRun('existing_session', { prompt: 'Hello.' }),
      accepted: {
        type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_ALREADY_RUNNING, errorMessage: 'The session is already running.',
      },
    });
    await done;
    expect(claimClient.failRun).toHaveBeenCalledWith(expect.objectContaining({
      errorCode: 'SESSION_ALREADY_RUNNING', errorMessage: 'The session is already running.',
    }));
  });
});
