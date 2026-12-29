import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChildProcess } from 'node:child_process';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { query } from './query';
import { isPidAlive } from '@/testkit/process/spawn';
import { killProcessTree } from '@/agent/runtime/process/killProcessTree';

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timeoutId: NodeJS.Timeout | null = null;
  const timeoutPromise = new Promise<T>((_resolve, reject) => {
    timeoutId = setTimeout(() => reject(new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`)), timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timeoutId) clearTimeout(timeoutId);
  });
}

function createTempJsScript(contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'happier-claude-sdk-query-'));
  const file = join(dir, 'fake-claude.js');
  writeFileSync(file, contents, 'utf8');
  return file;
}

describe('claude sdk query exit handling', () => {
  let tmpRoot = '';

  afterEach(() => {
    vi.doUnmock('ps-list');
    vi.resetModules();

    if (tmpRoot) {
      rmSync(tmpRoot, { recursive: true, force: true });
      tmpRoot = '';
    }
  });

  it.each(['a stream failure', 'an abort'] as const)('ends the process before it returns after %s', async (reason) => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'happier-claude-query-owned-exit-'));
    const script = join(tmpRoot, 'provider.cjs');
    const pidPath = join(tmpRoot, 'pid');
    writeFileSync(script, `require('node:fs').writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
      console.log(${reason === 'a stream failure' ? "'invalid stream-json'" : "JSON.stringify({ type: 'system', subtype: 'init' })"});
      setInterval(() => {}, 1000);`);
    const abort = new AbortController();
    const response = query({
      prompt: 'hi',
      options: { cwd: tmpRoot, executable: process.execPath, pathToClaudeCodeExecutable: script, abort: abort.signal },
    });
    try {
      const first = response.next();
      if (reason === 'a stream failure') await expect(first).rejects.toThrow('non-JSON output');
      else await first;
      const pid = Number(readFileSync(pidPath, 'utf8'));
      expect(isPidAlive(pid)).toBe(true);
      if (reason === 'an abort') abort.abort();
      await response.return();
      expect(isPidAlive(pid)).toBe(false);
    } finally {
      await response.return();
    }
  });

  it('surfaces owned termination failure without claiming that the provider exited', async () => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'happier-claude-query-termination-denied-'));
    const script = join(tmpRoot, 'provider.cjs');
    writeFileSync(script, "console.log(JSON.stringify({ type: 'system', subtype: 'init', pid: process.pid })); setInterval(() => {}, 1000);");
    const response = query({
      prompt: 'hi', options: { cwd: tmpRoot, executable: process.execPath, pathToClaudeCodeExecutable: script },
    });
    const { value: started } = await response.next();
    const providerPid = started && 'pid' in started && typeof started.pid === 'number' ? started.pid : undefined;
    if (providerPid === undefined) throw new Error('Expected the real owned provider PID');
    const signal = process.kill.bind(process);
    const childKill = ChildProcess.prototype.kill;
    // Genuine OS signal/probe denials, restricted to this fixture's owned root.
    const deniedSignal = vi.spyOn(process, 'kill').mockImplementation((pid, requestedSignal) => {
      if (Math.abs(pid) === providerPid) throw Object.assign(new Error('Fixture signal denied'), { code: 'EPERM' });
      return signal(pid, requestedSignal);
    });
    const deniedChildKill = vi.spyOn(ChildProcess.prototype, 'kill').mockImplementation(function (this: ChildProcess, requestedSignal) {
      if (this.pid === providerPid) throw Object.assign(new Error('Fixture signal denied'), { code: 'EPERM' });
      return childKill.call(this, requestedSignal);
    });
    const returning = response.return();
    void returning.catch(() => undefined);
    try {
      await expect(withTimeout(returning, 5000, 'owned query termination failure')).rejects.toMatchObject({
        code: 'process_tree_termination_incomplete',
      });
      deniedSignal.mockRestore();
      deniedChildKill.mockRestore();
      expect(isPidAlive(providerPid)).toBe(true);
    } finally {
      deniedSignal.mockRestore();
      deniedChildKill.mockRestore();
      await killProcessTree({ pid: providerPid });
      await returning.catch(() => undefined);
    }
  });

  it('rejects the consumer when the subprocess exits non-zero (no hang)', async () => {
    const originalDebug = process.env.DEBUG;
    delete process.env.DEBUG;
    const script = createTempJsScript(`
      setTimeout(() => process.exit(7), 25);
    `);

    try {
      const q = query({
        prompt: 'hi',
        options: {
          cwd: tmpdir(),
          executable: process.execPath,
          pathToClaudeCodeExecutable: script,
        },
      });

      const iter = q[Symbol.asyncIterator]();
      await expect(iter.next()).rejects.toThrow('Claude Code process exited with code 7');
    } finally {
      if (originalDebug === undefined) delete process.env.DEBUG;
      else process.env.DEBUG = originalDebug;
    }
  });

  it('says what Claude itself gave as the reason when it refuses to start', async () => {
    const script = createTempJsScript(`
      process.stderr.write('A warning before it\\n'.repeat(500));
      process.stderr.write("\\u001b[31merror: unknown option '--managed-settings'\\u001b[39m\\n(Did you mean --settings?)\\n");
      process.exitCode = 1;
    `);

    const answer = query({
      prompt: 'hi',
      options: { cwd: tmpdir(), executable: process.execPath, pathToClaudeCodeExecutable: script },
    });

    await expect(answer.next()).rejects.toThrow(
      "Claude Code process exited with code 1: A warning before it | error: unknown option '--managed-settings' | (Did you mean --settings?)",
    );
  });

  it('completes the consumer when the subprocess exits 0', async () => {
    const originalDebug = process.env.DEBUG;
    delete process.env.DEBUG;
    const script = createTempJsScript(`
      setTimeout(() => process.exit(0), 25);
    `);

    try {
      const q = query({
        prompt: 'hi',
        options: {
          cwd: tmpdir(),
          executable: process.execPath,
          pathToClaudeCodeExecutable: script,
        },
      });

      const iter = q[Symbol.asyncIterator]();
      const result = await iter.next();
      expect(result.done).toBe(true);
    } finally {
      if (originalDebug === undefined) delete process.env.DEBUG;
      else process.env.DEBUG = originalDebug;
    }
  });

  it('rejects the consumer when the subprocess emits non-JSON output in stream-json mode (auth failure)', async () => {
    const originalDebug = process.env.DEBUG;
    delete process.env.DEBUG;
    const script = createTempJsScript(`
      console.log('Not logged in · Please run /login');
      setTimeout(() => process.exit(0), 25);
    `);

    try {
      const q = query({
        prompt: 'hi',
        options: {
          cwd: tmpdir(),
          executable: process.execPath,
          pathToClaudeCodeExecutable: script,
        },
      });

      const iter = q[Symbol.asyncIterator]();
      await expect(iter.next()).rejects.toThrow(/not logged in/i);
    } finally {
      if (originalDebug === undefined) delete process.env.DEBUG;
      else process.env.DEBUG = originalDebug;
    }
  });

  it('terminates descendants synchronously when the parent receives exit', { timeout: 20_000 }, async () => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'happier-claude-query-exit-'));
    const sleeper = join(tmpRoot, `sleep-${Date.now()}.js`);
    const markerPath = join(tmpRoot, 'marker.json');
    writeFileSync(
      sleeper,
      `
        const { spawn } = require('node:child_process');
        const { writeFileSync } = require('node:fs');
        const markerPath = ${JSON.stringify(markerPath)};
        const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
          stdio: 'ignore',
        });
        writeFileSync(markerPath, JSON.stringify({ childPid: child.pid }), 'utf8');

        // Stay alive until the parent terminates us.
        setInterval(() => {}, 1000);
      `,
      'utf8',
    );

    vi.doMock('ps-list', async () => ({
      default: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        return [];
      },
    }));

    const originalProcessOn = process.on.bind(process);
    let exitHandler: (() => void) | undefined;
    const processOnSpy = vi.spyOn(process, 'on').mockImplementation(((...args: Parameters<typeof process.on>) => {
      const [event, listener] = args;
      if (event === 'exit') {
        const exitListener = listener as NodeJS.ExitListener;
        exitHandler = () => exitListener(0);
      }
      return originalProcessOn(...args);
    }) as typeof process.on);

    try {
      const { query: reloadedQuery } = await import('./query');

      const q = reloadedQuery({
        prompt: 'hi',
        options: {
          cwd: tmpRoot,
          executable: process.execPath,
          pathToClaudeCodeExecutable: sleeper,
        },
      });

      const marker = await new Promise<{ childPid: number }>((resolve, reject) => {
        const startedAt = Date.now();
        const poll = () => {
          try {
            resolve(JSON.parse(readFileSync(markerPath, 'utf8')) as { childPid: number });
          } catch (error) {
            if (Date.now() - startedAt > 5_000) {
              reject(error);
              return;
            }
            setTimeout(poll, 25);
          }
        };
        poll();
      });

      const iter = q[Symbol.asyncIterator]();
      const nextPromise = withTimeout(iter.next(), 5_000, 'query to terminate after exit');
      void nextPromise.catch(() => undefined);

      expect(exitHandler).toBeTypeOf('function');
      if (!exitHandler) {
        throw new Error('Expected process exit handler to be registered');
      }
      exitHandler();

      await withTimeout(
        new Promise<void>((resolve, reject) => {
          const startedAt = Date.now();
          const check = () => {
            try {
              process.kill(marker.childPid, 0);
              if (Date.now() - startedAt > 250) {
                reject(new Error(`Timed out waiting for descendant ${marker.childPid} to exit after process exit`));
                return;
              }
              setTimeout(check, 25);
            } catch {
              resolve();
            }
          };
          check();
        }),
        500,
        'descendant cleanup after exit',
      );

      await expect(nextPromise).rejects.toThrow(/Claude Code process/i);
    } finally {
      processOnSpy.mockRestore();
    }
  });
});
