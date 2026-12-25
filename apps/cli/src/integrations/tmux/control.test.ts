import { describe, expect, it } from 'vitest';

import type { TmuxCommandResult } from './types';
import { createTmuxTerminalControlPort, type TmuxControlCommandExecutor } from './control';

const TARGET = 'happy:claude.1';

function ok(stdout = ''): TmuxCommandResult {
  return { returncode: 0, stdout, stderr: '', command: [] };
}

function recordingExecutor(result: TmuxCommandResult | null = ok()): {
  executor: TmuxControlCommandExecutor;
  calls: string[][];
} {
  const calls: string[][] = [];
  const executor: TmuxControlCommandExecutor = async (args) => {
    calls.push([...args]);
    return result;
  };
  return { executor, calls };
}

describe('createTmuxTerminalControlPort', () => {
  it('presses Escape as the named key', async () => {
    const { executor, calls } = recordingExecutor();
    const port = createTmuxTerminalControlPort({ executor, target: TARGET, nowMs: () => 7 });

    await expect(port.sendEscape()).resolves.toEqual({ status: 'sent', at: 7 });

    expect(calls).toEqual([['send-keys', '-t', TARGET, 'Escape']]);
  });

  it('captures the FULL pane (multi-line) and strips ANSI via the shared normalizer', async () => {
    const esc = String.fromCharCode(0x1b);
    const calls: string[][] = [];
    const executor: TmuxControlCommandExecutor = async (args) => {
      calls.push([...args]);
      if (args[0] === 'capture-pane') return ok(`${esc}[32mline1${esc}[0m\nline2\nline3   \n`);
      if (args[0] === 'display-message') return ok('2\t2\n');
      return ok();
    };
    const port = createTmuxTerminalControlPort({ executor, target: TARGET, nowMs: () => 4242 });

    const result = await port.captureScreen();

    expect(calls).toEqual([
      ['capture-pane', '-p', '-e', '-t', TARGET],
      ['display-message', '-p', '-t', TARGET, '#{cursor_x}\t#{cursor_y}'],
    ]);
    expect(result).toEqual({
      status: 'captured',
      capture: {
        text: 'line1\nline2\nline3',
        styledText: `${esc}[32mline1${esc}[0m\nline2\nline3   \n`,
        cursor: { x: 2, y: 2 },
        capturedAtMs: 4242,
        hostKind: 'tmux',
      },
    });
  });

  it('maps a missing tmux target to a typed non-recoverable host_dead result', async () => {
    const dead: TmuxCommandResult = { returncode: 1, stdout: '', stderr: "can't find pane: %3", command: [] };
    const { executor } = recordingExecutor(dead);
    const port = createTmuxTerminalControlPort({ executor, target: TARGET });

    await expect(port.sendEscape()).resolves.toEqual({ status: 'host_dead', recoverable: false });
    await expect(port.captureScreen()).resolves.toEqual({ status: 'host_dead', recoverable: false });
  });

  it('maps an unreachable host (null result) and a timeout to typed failures', async () => {
    const nullExec = recordingExecutor(null);
    const nullPort = createTmuxTerminalControlPort({ executor: nullExec.executor, target: TARGET });
    await expect(nullPort.sendEscape()).resolves.toEqual({
      status: 'failed',
      reason: 'host_unreachable',
    });

    const timedOut: TmuxCommandResult = { returncode: 1, stdout: '', stderr: '', command: [], timedOut: true };
    const timeoutExec = recordingExecutor(timedOut);
    const timeoutPort = createTmuxTerminalControlPort({ executor: timeoutExec.executor, target: TARGET });
    await expect(timeoutPort.captureScreen()).resolves.toEqual({
      status: 'failed',
      reason: 'timeout',
    });
  });

  it('skips the second display-message cursor query when includeCursor is false', async () => {
    const calls: string[][] = [];
    const executor: TmuxControlCommandExecutor = async (args) => {
      calls.push([...args]);
      return ok('prompt line\n');
    };
    const port = createTmuxTerminalControlPort({ executor, target: TARGET, nowMs: () => 99 });

    const result = await port.captureScreen({ includeCursor: false });

    expect(calls).toEqual([['capture-pane', '-p', '-e', '-t', TARGET]]);
    expect(result).toEqual({
      status: 'captured',
      capture: {
        text: 'prompt line',
        capturedAtMs: 99,
        hostKind: 'tmux',
      },
    });
  });
});
