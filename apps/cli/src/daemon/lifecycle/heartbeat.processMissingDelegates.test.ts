import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type SessionMarkerReadResult = Awaited<ReturnType<typeof import('../sessionRegistry').readSessionMarkerForPid>>;
const readSessionMarkerForPid = vi.hoisted(() => vi.fn<
  (_pid: number) => Promise<SessionMarkerReadResult>
>(async () => null));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    readFileSync: vi.fn(() => JSON.stringify({ version: '1.0.0' }) as any),
  };
});

vi.mock('@/persistence', () => ({
  readDaemonState: vi.fn(),
  writeDaemonStateIfLockOwned: vi.fn(),
}));

vi.mock('../sessionRegistry', () => ({
  readSessionMarkerForPid,
  removeSessionMarker: vi.fn(async () => {}),
  updateSessionMarkerActiveTurn: vi.fn(async () => {}),
}));

import { readDaemonState } from '@/persistence';
import { spawnUncollectedProgram } from '@/testkit/process/spawn';
import { removeSessionMarker } from '../sessionRegistry';

type HeartbeatParams = Parameters<typeof import('./heartbeat').startDaemonHeartbeatLoop>[0];

/** Starts the loop with these tracked sessions, lets it look once and returns what it reported as ended. */
async function lookOnce(
  pidToTrackedSession: Map<number, any>,
  overrides: Partial<HeartbeatParams> = {},
): Promise<ReadonlyArray<readonly [pid: number, exit: unknown]>> {
  vi.mocked(readDaemonState).mockResolvedValue({
    pid: process.pid,
    httpPort: 4001,
    startedAt: Date.now(),
    startedWithCliVersion: '1.0.0',
    lastHeartbeatAt: Date.now(),
  });
  let look: (() => Promise<void>) | undefined;
  vi.spyOn(global, 'setInterval').mockImplementation(((handler: () => Promise<void>) => {
    look = handler;
    return 1 as any;
  }) as any);
  const ended: Array<readonly [number, unknown]> = [];

  const { startDaemonHeartbeatLoop } = await import('./heartbeat');
  startDaemonHeartbeatLoop({
    pidToTrackedSession,
    spawnResourceCleanupByPid: new Map(),
    sessionAttachCleanupByPid: new Map(),
    getApiMachineForSessions: () => null,
    onChildExited: (pid, exit) => {
      ended.push([pid, exit]);
      pidToTrackedSession.delete(pid);
    },
    controlPort: 8765,
    fileState: {
      pid: process.pid,
      httpPort: 8765,
      startedAt: Date.now(),
      startedWithCliVersion: '1.0.0',
      daemonLogPath: '/tmp/daemon.log',
    },
    currentCliVersion: '1.0.0',
    requestShutdown: vi.fn(),
    ...overrides,
  });
  expect(look).toBeTypeOf('function');
  await look!();
  return ended;
}

/** Answers the look for this pid; every other pid goes to the system. */
function answerSignalProbe(pid: number, answer: 'ESRCH' | 'EPERM' | 'there'): void {
  const originalKill = process.kill.bind(process);
  vi.spyOn(process, 'kill').mockImplementation(((targetPid: number, signal?: any) => {
    if (targetPid !== pid || signal !== 0) return originalKill(targetPid, signal as any);
    if (answer === 'there') return true;
    throw Object.assign(new Error(answer), { code: answer });
  }) as any);
}

describe('startDaemonHeartbeatLoop process-missing delegation', () => {
  beforeEach(() => {
    process.env.PIGGERCODE_DAEMON_HEARTBEAT_INTERVAL = '1';
    vi.useFakeTimers();
    vi.resetModules();
    readSessionMarkerForPid.mockReset();
    readSessionMarkerForPid.mockResolvedValue(null);
  });

  afterEach(() => {
    delete process.env.PIGGERCODE_DAEMON_HEARTBEAT_INTERVAL;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('delegates missing pids to onChildExited when provided', async () => {
    const pid = 111111;
    answerSignalProbe(pid, 'ESRCH');
    const pidToTrackedSession = new Map<number, any>([[pid, { pid, happySessionId: 'sess-1' }]]);

    const ended = await lookOnce(pidToTrackedSession);

    expect(ended).toEqual([[pid, expect.objectContaining({ reason: 'process-missing' })]]);
    expect(pidToTrackedSession.has(pid)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('takes a program that has ended for missing, although its parent has not collected it', async () => {
    vi.useRealTimers();
    const { parent, pid } = await spawnUncollectedProgram();
    try {
      const ended = await lookOnce(new Map<number, any>([[pid, { pid, happySessionId: 'sess-5' }]]));

      expect(ended).toEqual([[pid, expect.objectContaining({ reason: 'process-missing' })]]);
    } finally {
      parent.kill('SIGKILL');
    }
  });

  it('does not treat legacy command drift as proof that a live pid was reused', async () => {
    const pid = 555555;
    answerSignalProbe(pid, 'there');
    const pidToTrackedSession = new Map<number, any>([[
      pid,
      { pid, happySessionId: 'sess-4', processCommandHash: 'a'.repeat(64) },
    ]]);

    const ended = await lookOnce(pidToTrackedSession, {
      readSessionRunnerProcessIdentity: async () => ({ kind: 'not_happy' }),
    });

    expect(ended).toEqual([]);
    expect(pidToTrackedSession.has(pid)).toBe(true);
  });

  it('prunes a live pid when the process-instance fingerprint proves reuse', async () => {
    const pid = 555557;
    answerSignalProbe(pid, 'there');

    const ended = await lookOnce(new Map<number, any>([[
      pid,
      { pid, happySessionId: 'sess-6', processCommandHash: 'a'.repeat(64), processInstanceFingerprint: 'linux-proc:old' },
    ]]), {
      readSessionRunnerProcessIdentity: async () => ({
        kind: 'happy',
        processCommandHash: 'b'.repeat(64),
        processInstanceFingerprint: 'linux-proc:new',
      }),
    });

    expect(ended).toEqual([[pid, expect.objectContaining({ reason: 'process-reused' })]]);
  });

  it('releases stale session runner markers through the canonical no-exact-turn observation', async () => {
    const pid = 222222;
    const runnerPid = 333333;
    answerSignalProbe(pid, 'ESRCH');
    const pidToTrackedSession = new Map<number, any>([
      [pid, { pid, sessionRunnerPid: runnerPid, happySessionId: 'sess-2' }],
    ]);
    vi.mocked(removeSessionMarker).mockClear();

    await lookOnce(pidToTrackedSession, { onChildExited: undefined });

    expect(removeSessionMarker).toHaveBeenCalledWith(pid);
    expect(removeSessionMarker).toHaveBeenCalledWith(runnerPid);
    expect(pidToTrackedSession.has(pid)).toBe(false);
  });

  it('does not prune sessions when kill(0) fails with EPERM (process exists but permission denied)', async () => {
    const pid = 444444;
    answerSignalProbe(pid, 'EPERM');
    const pidToTrackedSession = new Map<number, any>([[pid, { pid, happySessionId: 'sess-3' }]]);

    const ended = await lookOnce(pidToTrackedSession);

    expect(ended).toEqual([]);
    expect(pidToTrackedSession.has(pid)).toBe(true);
  });

  it('clears tracked host-dead status after the runner marker reports a recovered host', async () => {
    readSessionMarkerForPid.mockResolvedValue({
      pid: process.pid,
      happySessionId: 'sess-recovered',
      startedBy: 'daemon',
      cwd: '/workspace',
      happyHomeDir: '/tmp/happier',
      createdAt: 1,
      updatedAt: 2,
    });
    const tracked = {
      pid: process.pid,
      happySessionId: 'sess-recovered',
      terminalHostHealth: {
        status: 'host_dead',
        sessionId: 'sess-recovered',
        runnerPid: process.pid,
        hostKind: 'zellij',
        observedAt: 1,
        reason: 'pane_dead',
      },
    };

    await lookOnce(new Map<number, any>([[process.pid, tracked]]));

    expect(tracked.terminalHostHealth).toBeUndefined();
  });
});
