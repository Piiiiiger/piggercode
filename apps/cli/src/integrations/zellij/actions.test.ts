import { EventEmitter } from 'node:events';
import type { SpawnOptions } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');

vi.mock('child_process', () => ({
  spawn: spawnMock,
}));

function mockChild(exitCode = 0, stdout = '', stderr = '') {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  queueMicrotask(() => {
    if (stdout) child.stdout.emit('data', Buffer.from(stdout));
    if (stderr) child.stderr.emit('data', Buffer.from(stderr));
    child.emit('close', exitCode);
  });
  return child;
}

function mockHangingChild() {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    pid: number;
    kill: ReturnType<typeof vi.fn>;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.pid = 12345;
  child.kill = vi.fn();
  return child;
}

async function expectTimedOutAndKilled(
  result: Promise<unknown>,
  child: ReturnType<typeof mockHangingChild>,
  advanceMs: number,
  expectedError: new (...args: never[]) => Error,
) {
  let rejection: unknown;
  const killProcessGroup = vi.spyOn(process, 'kill').mockImplementation(() => true);
  const handled = result.catch((error: unknown) => {
    rejection = error;
  });
  try {
    await vi.advanceTimersByTimeAsync(advanceMs);
    await Promise.resolve();
    expect(rejection).toBeUndefined();
    expect(killProcessGroup).toHaveBeenCalledWith(-child.pid, 'SIGTERM');
    expect(child.kill).toHaveBeenCalledTimes(1);
    child.emit('close', 0);
    await handled;
    expect(rejection).toBeInstanceOf(expectedError);
  } finally {
    await result.catch(() => undefined);
    killProcessGroup.mockRestore();
  }
}

describe('zellij actions', () => {
  beforeEach(() => {
    spawnMock.mockReset();
    spawnMock.mockImplementation(() => mockChild());
    vi.useRealTimers();
  });

  it('lists panes from zellij json output', async () => {
    spawnMock.mockImplementationOnce(() => mockChild(0, '[{"id":1,"is_plugin":false,"is_focused":true}]\n'));
    const { listPanes } = await import('./actions');

    await expect(listPanes({ zellijBinary: '/tools/zellij', env: {} })).resolves.toEqual([
      { id: 1, is_plugin: false, is_focused: true },
    ]);
  });

  it('globally caps concurrent zellij action client invocations', async () => {
    process.env.PIGGERCODE_ZELLIJ_ACTION_MAX_CONCURRENCY = '1';
    const children: Array<EventEmitter & { stdout: EventEmitter; stderr: EventEmitter }> = [];
    spawnMock.mockImplementation(() => {
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      children.push(child);
      return child;
    });

    try {
      const { listPanes } = await import('./actions');
      const first = listPanes({ zellijBinary: '/tools/zellij', env: {} });
      const second = listPanes({ zellijBinary: '/tools/zellij', env: {} });

      await Promise.resolve();
      expect(spawnMock).toHaveBeenCalledTimes(1);

      children[0]!.stdout.emit('data', Buffer.from('[]'));
      children[0]!.emit('close', 0);
      await first;
      await Promise.resolve();

      expect(spawnMock).toHaveBeenCalledTimes(2);
      children[1]!.stdout.emit('data', Buffer.from('[]'));
      children[1]!.emit('close', 0);
      await second;
    } finally {
      delete process.env.PIGGERCODE_ZELLIJ_ACTION_MAX_CONCURRENCY;
    }
  });

  it('shares the zellij action cap across independent module instances and jitters contention retries', async () => {
    const socketDir = await mkdtemp(join(tmpdir(), 'happier-zellij-limit-'));
    process.env.PIGGERCODE_ZELLIJ_ACTION_MAX_CONCURRENCY = '1';
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const children: Array<EventEmitter & { stdout: EventEmitter; stderr: EventEmitter }> = [];
    spawnMock.mockImplementation(() => {
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      children.push(child);
      return child;
    });

    try {
      vi.resetModules();
      const firstActions = await import('./actions');
      const first = firstActions.listPanes({
        zellijBinary: '/tools/zellij',
        env: { ZELLIJ_SOCKET_DIR: socketDir },
      });
      await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(1));

      vi.resetModules();
      const secondActions = await import('./actions');
      const second = secondActions.listPanes({
        zellijBinary: '/tools/zellij',
        env: { ZELLIJ_SOCKET_DIR: socketDir },
      });

      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(spawnMock).toHaveBeenCalledTimes(1);
      expect(random).toHaveBeenCalled();

      children[0]!.stdout.emit('data', Buffer.from('[]'));
      children[0]!.emit('close', 0);
      await first;
      await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(2));
      children[1]!.stdout.emit('data', Buffer.from('[]'));
      children[1]!.emit('close', 0);
      await second;
    } finally {
      for (const child of children) child.emit('close', 0);
      delete process.env.PIGGERCODE_ZELLIJ_ACTION_MAX_CONCURRENCY;
      random.mockRestore();
      await rm(socketDir, { recursive: true, force: true });
      vi.resetModules();
    }
  });

  it('includes limiter queue wait in the zellij action timeout deadline', async () => {
    process.env.PIGGERCODE_ZELLIJ_ACTION_MAX_CONCURRENCY = '1';
    const firstChild = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };
    firstChild.stdout = new EventEmitter();
    firstChild.stderr = new EventEmitter();
    spawnMock
      .mockImplementationOnce(() => firstChild)
      .mockImplementation(() => mockChild(0, '[]'));

    try {
      vi.resetModules();
      const { listPanes, ZellijActionTimeoutError } = await import('./actions');
      const first = listPanes({ zellijBinary: '/tools/zellij', env: {} });
      await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(1));

      let queueError: unknown;
      const second = listPanes({ zellijBinary: '/tools/zellij', env: {}, timeoutMs: 25 }).catch((error: unknown) => {
        queueError = error;
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const errorBeforeRelease = queueError;

      firstChild.stdout.emit('data', Buffer.from('[]'));
      firstChild.emit('close', 0);
      await first;
      await second;

      expect(errorBeforeRelease).toBeInstanceOf(ZellijActionTimeoutError);
      expect(spawnMock).toHaveBeenCalledTimes(1);
    } finally {
      firstChild.emit('close', 0);
      delete process.env.PIGGERCODE_ZELLIJ_ACTION_MAX_CONCURRENCY;
      vi.resetModules();
    }
  });

  it('reclaims a shared zellij action slot whose owner process is gone', async () => {
    const socketDir = await mkdtemp(join(tmpdir(), 'happier-zellij-dead-owner-'));
    const slotDir = join(socketDir, '.piggercode-action-slots', 'slot-0');
    process.env.PIGGERCODE_ZELLIJ_ACTION_MAX_CONCURRENCY = '1';
    await mkdir(slotDir, { recursive: true });
    await writeFile(join(slotDir, 'owner.json'), JSON.stringify({
      pid: 99_999_999,
      nonce: 'dead-owner',
      acquiredAtMs: 1,
    }));

    try {
      vi.resetModules();
      const { listPanes } = await import('./actions');
      await expect(listPanes({
        zellijBinary: '/tools/zellij',
        env: { ZELLIJ_SOCKET_DIR: socketDir },
        timeoutMs: 250,
      })).resolves.toEqual([]);
      expect(spawnMock).toHaveBeenCalledTimes(1);
    } finally {
      delete process.env.PIGGERCODE_ZELLIJ_ACTION_MAX_CONCURRENCY;
      await rm(socketDir, { recursive: true, force: true });
      vi.resetModules();
    }
  });

  it('kills a hung list-panes action when its timeout elapses', async () => {
    vi.useFakeTimers();
    const child = mockHangingChild();
    spawnMock.mockImplementationOnce(() => child);
    const { listPanes, ZellijActionTimeoutError } = await import('./actions');

    const result = listPanes({ zellijBinary: '/tools/zellij', env: {}, timeoutMs: 25 });
    await expectTimedOutAndKilled(result, child, 25, ZellijActionTimeoutError);
  });

  it('signals the zellij action process group when a timeout elapses', async () => {
    vi.useFakeTimers();
    const child = mockHangingChild();
    const killProcessGroup = vi.spyOn(process, 'kill').mockImplementation(() => true);
    spawnMock.mockImplementationOnce(() => child);
    const { listPanes, ZellijActionTimeoutError } = await import('./actions');
    const result = listPanes({ zellijBinary: '/tools/zellij', env: {}, timeoutMs: 25 });

    try {
      await vi.advanceTimersByTimeAsync(25);
      await Promise.resolve();
      const options = spawnMock.mock.calls[0]?.[2] as SpawnOptions | undefined;
      expect(options).toEqual(expect.objectContaining({ detached: true, shell: false }));
      expect(killProcessGroup).toHaveBeenCalledWith(-child.pid, 'SIGTERM');
      child.emit('close', 0);
      await expect(result).rejects.toBeInstanceOf(ZellijActionTimeoutError);
    } finally {
      child.emit('close', 0);
      await result.catch(() => undefined);
      killProcessGroup.mockRestore();
    }
  });

  it('kills a hung kill-session action when its timeout elapses', async () => {
    vi.useFakeTimers();
    const child = mockHangingChild();
    spawnMock.mockImplementationOnce(() => child);
    const { killSession, ZellijActionTimeoutError } = await import('./actions');

    const result = killSession({
      zellijBinary: '/tools/zellij',
      env: {},
      sessionName: 'happy-claude',
      timeoutMs: 25,
    } as Parameters<typeof killSession>[0] & { timeoutMs: number });
    await expectTimedOutAndKilled(result, child, 25, ZellijActionTimeoutError);
  });

  it('rejects after a bounded kill grace when a timed-out action does not close', async () => {
    vi.useFakeTimers();
    const child = mockHangingChild();
    const killProcessGroup = vi.spyOn(process, 'kill').mockImplementation(() => true);
    spawnMock.mockImplementationOnce(() => child);
    const { listPanes, ZellijActionTimeoutError } = await import('./actions');

    let rejection: unknown;
    const result = listPanes({ zellijBinary: '/tools/zellij', env: {}, timeoutMs: 25 });
    result.catch((error: unknown) => {
      rejection = error;
    });

    try {
      await vi.advanceTimersByTimeAsync(25);
      await Promise.resolve();
      expect(killProcessGroup).toHaveBeenCalledWith(-child.pid, 'SIGTERM');
      expect(child.kill).toHaveBeenCalledTimes(1);
      expect(rejection).toBeUndefined();

      await vi.advanceTimersByTimeAsync(249);
      await Promise.resolve();
      expect(rejection).toBeUndefined();

      await vi.advanceTimersByTimeAsync(1);
      await Promise.resolve();
      expect(rejection).toBeInstanceOf(ZellijActionTimeoutError);
      await result.catch(() => undefined);
    } finally {
      killProcessGroup.mockRestore();
    }
  });

  it('foreground-attaches to an existing zellij session with inherited stdio', async () => {
    const actions = await import('./actions') as typeof import('./actions') & {
      attachForeground?: (params: {
        zellijBinary: string;
        env: Record<string, string>;
        sessionName: string;
      }) => Promise<unknown>;
    };
    expect(typeof actions.attachForeground).toBe('function');

    await actions.attachForeground?.({
      zellijBinary: '/tools/zellij',
      env: { ZELLIJ_SOCKET_DIR: '/tmp/zellij-sock' },
      sessionName: 'happy-claude',
    });

    expect(spawnMock).toHaveBeenCalledWith(
      '/tools/zellij',
      ['attach', 'happy-claude'],
      expect.objectContaining({
        shell: false,
        stdio: 'inherit',
      }),
    );
  });

  it('focuses a zellij pane by id before foreground attach', async () => {
    const actions = await import('./actions') as typeof import('./actions') & {
      focusPane?: (params: {
        zellijBinary: string;
        env: Record<string, string>;
        paneId: string;
      }) => Promise<unknown>;
    };
    expect(typeof actions.focusPane).toBe('function');

    await actions.focusPane?.({
      zellijBinary: '/tools/zellij',
      env: { ZELLIJ_SESSION_NAME: 'happy-claude' },
      paneId: 'terminal_7',
    });

    expect(spawnMock).toHaveBeenCalledWith(
      '/tools/zellij',
      ['action', 'focus-pane-id', 'terminal_7'],
      expect.objectContaining({ shell: false }),
    );
  });

  it('kills a hung focus-pane action when its timeout elapses', async () => {
    vi.useFakeTimers();
    const child = mockHangingChild();
    spawnMock.mockImplementationOnce(() => child);
    const { focusPane, ZellijActionTimeoutError } = await import('./actions');

    const result = focusPane({
      zellijBinary: '/tools/zellij',
      env: { ZELLIJ_SESSION_NAME: 'happy-claude' },
      paneId: 'terminal_7',
      timeoutMs: 25,
    });
    await expectTimedOutAndKilled(result, child, 25, ZellijActionTimeoutError);

  });

  it('closes a specific zellij pane by id without shell interpolation', async () => {
    const actions = await import('./actions') as typeof import('./actions') & {
      closePane?: (params: {
        zellijBinary: string;
        env: Record<string, string>;
        paneId: string;
      }) => Promise<unknown>;
    };
    expect(typeof actions.closePane).toBe('function');

    await actions.closePane?.({
      zellijBinary: '/tools/zellij',
      env: { ZELLIJ_SESSION_NAME: 'happy-claude' },
      paneId: 'terminal_1',
    });

    expect(spawnMock).toHaveBeenCalledWith(
      '/tools/zellij',
      ['action', 'close-pane', '--pane-id', 'terminal_1'],
      expect.objectContaining({ shell: false }),
    );
  });

  it('kills a hung close-pane action when its timeout elapses', async () => {
    vi.useFakeTimers();
    const child = mockHangingChild();
    spawnMock.mockImplementationOnce(() => child);
    const { closePane, ZellijActionTimeoutError } = await import('./actions');

    const result = closePane({
      zellijBinary: '/tools/zellij',
      env: { ZELLIJ_SESSION_NAME: 'happy-claude' },
      paneId: 'terminal_1',
      timeoutMs: 25,
    });
    await expectTimedOutAndKilled(result, child, 25, ZellijActionTimeoutError);

  });

  it('preserves Windows Path casing for zellij host actions', async () => {
    const previousPath = process.env.PATH;
    const previousWindowsPath = process.env.Path;
    if (!originalPlatformDescriptor) {
      throw new Error('process.platform descriptor unavailable');
    }
    const socketDir = await mkdtemp(join(tmpdir(), 'piggercode-zellij-windows-'));
    Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'win32' });
    delete process.env.PATH;
    process.env.Path = 'C:\\Windows\\System32;C:\\Tools';
    try {
      const { closePane } = await import('./actions');
      await closePane({
        zellijBinary: 'C:\\Tools\\zellij.exe',
        env: { ZELLIJ_SOCKET_DIR: socketDir },
        paneId: 'terminal_1',
      });
    } finally {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor);
      await rm(socketDir, { recursive: true, force: true });
      if (previousPath === undefined) {
        delete process.env.PATH;
      } else {
        process.env.PATH = previousPath;
      }
      if (previousWindowsPath === undefined) {
        delete process.env.Path;
      } else {
        process.env.Path = previousWindowsPath;
      }
    }

    const options = spawnMock.mock.calls[0]?.[2] as SpawnOptions | undefined;
    expect(options?.env?.Path).toBe('C:\\Windows\\System32;C:\\Tools');
    expect(options?.env?.PATH).toBeUndefined();
  });
});
