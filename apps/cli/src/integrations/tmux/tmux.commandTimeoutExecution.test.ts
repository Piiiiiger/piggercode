import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import type { SpawnOptions } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));

vi.mock('child_process', () => ({ spawn: spawnMock }));

function createStuckChild() {
  const child = new EventEmitter() as EventEmitter & {
    pid: number;
    stdout: EventEmitter;
    stderr: EventEmitter;
    stdin: { end: () => void };
    kill: () => boolean;
  };
  child.pid = 520392;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = { end: () => undefined };
  child.kill = vi.fn(() => true);
  return child;
}

describe('TmuxUtilities command execution timeout', () => {
  it('settles when killing a stuck child does not emit close, logs real operation to warnFile only, and never writes to console', async () => {
    const originalLevel = process.env.PIGGERCODE_LOG_LEVEL;
    process.env.PIGGERCODE_LOG_LEVEL = 'warn';
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.resetModules();
    const { logger } = await import('@/ui/logger');
    const { TmuxUtilities } = await import('./TmuxUtilities');
    vi.useFakeTimers();
    const child1 = createStuckChild();
    const child2 = createStuckChild();
    spawnMock
      .mockReset()
      .mockImplementationOnce((_c: string, _a: readonly string[], _o: SpawnOptions) => child1)
      .mockImplementationOnce((_c: string, _a: readonly string[], _o: SpawnOptions) => child2);

    try {
      const p1 = new TmuxUtilities().executeTmuxCommand(
        ['list-clients', '-F', '#{pane_id}'],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { timeoutMs: 10 },
      );
      await vi.advanceTimersByTimeAsync(10);
      await expect(p1).resolves.toMatchObject({ returncode: 1, timedOut: true });
      expect(child1.kill).toHaveBeenCalledTimes(1);

      const p2 = new TmuxUtilities().executeTmuxCommand(
        ['capture-pane', '-p'],
        undefined,
        undefined,
        undefined,
        '/tmp/isolated.sock',
        undefined,
        { timeoutMs: 10 },
      );
      await vi.advanceTimersByTimeAsync(10);
      await expect(p2).resolves.toMatchObject({ returncode: 1, timedOut: true });

      expect(logSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();

      logger.flushSync();
      const logContent = readFileSync(logger.getLogPath(), 'utf8');
      expect(logContent).toContain('[WARN] [TMUX] Command timed out');
      expect(logContent).toContain('"operation":"list-clients"');
      expect(logContent).toContain('"operation":"capture-pane"');
      expect(logContent).not.toContain('"operation":"-u"');
    } finally {
      vi.useRealTimers();
      logSpy.mockRestore();
      errorSpy.mockRestore();
      if (originalLevel === undefined) delete process.env.PIGGERCODE_LOG_LEVEL;
      else process.env.PIGGERCODE_LOG_LEVEL = originalLevel;
    }
  });
});
