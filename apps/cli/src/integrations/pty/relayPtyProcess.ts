import { Buffer } from 'node:buffer';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

import type { Disposable, PtyExitEvent, PtyProcess } from './ptyProvider';

const relayRequestPrefix = '\u001ePIGGERCODE_PTY_';
const relayKillFallbackMs = 2_000;

/**
 * A terminal owned by a helper process: its output is the helper's output, and each write, resize or redraw goes to the
 * helper's input as one line. Both helpers read the same lines.
 */
export function createRelayPtyProcess(
  child: ChildProcessWithoutNullStreams,
  options: Readonly<{ redraws: boolean }>,
): PtyProcess {
  const exitListeners = new Set<(event: PtyExitEvent) => void>();
  let completedExit: PtyExitEvent | null = null;
  let relayInputClosed = false;
  let killFallbackTimer: ReturnType<typeof setTimeout> | null = null;

  const emitExit = (event: PtyExitEvent) => {
    if (completedExit) return;
    completedExit = event;
    if (killFallbackTimer) {
      clearTimeout(killFallbackTimer);
      killFallbackTimer = null;
    }
    for (const listener of exitListeners) {
      listener(event);
    }
  };

  const killRelayProcess = (signal?: string) => {
    if (typeof signal === 'string' && signal.length > 0) {
      child.kill(signal as NodeJS.Signals);
      return;
    }
    child.kill();
  };

  const requestRelayTermination = (signal?: string) => {
    relayInputClosed = true;
    if (child.stdin.destroyed === true || child.stdin.writableEnded === true) {
      killRelayProcess(signal);
      return;
    }
    try {
      child.stdin.end();
    } catch {
      killRelayProcess(signal);
      return;
    }
    if (!killFallbackTimer) {
      killFallbackTimer = setTimeout(() => {
        if (!completedExit) {
          child.kill('SIGKILL');
        }
      }, relayKillFallbackMs);
      killFallbackTimer.unref?.();
    }
  };

  const send = (request: string) => {
    if (relayInputClosed || child.stdin.destroyed === true || child.stdin.writableEnded === true) {
      throw new Error('terminal_pty_input_closed');
    }
    child.stdin.write(`${relayRequestPrefix}${request}\n`);
  };

  child.once('error', () => {
    emitExit({ exitCode: -1 });
  });
  child.stdin.on('error', () => {
    relayInputClosed = true;
  });
  child.once('exit', () => {
    relayInputClosed = true;
  });
  child.once('close', (exitCode: number | null, signal: NodeJS.Signals | null) => {
    const numericSignal = typeof signal === 'string' ? null : signal;
    emitExit({
      exitCode: typeof exitCode === 'number' ? exitCode : -1,
      ...(typeof numericSignal === 'number' ? { signal: numericSignal } : {}),
    } satisfies PtyExitEvent);
  });

  return {
    write: (data) => send(`WRITE ${Buffer.from(data, 'utf8').toString('base64')}`),
    resize: (cols, rows) => send(`RESIZE ${cols} ${rows}`),
    ...(options.redraws ? { redraw: () => send('REDRAW') } : {}),
    kill: requestRelayTermination,
    onData: (listener) => {
      const stdoutDecoder = new StringDecoder('utf8');
      const stderrDecoder = new StringDecoder('utf8');
      const onStdout = (chunk: string | Buffer) => {
        const decoded = typeof chunk === 'string' ? chunk : stdoutDecoder.write(chunk);
        if (decoded) listener(decoded);
      };
      const onStderr = (chunk: string | Buffer) => {
        const decoded = typeof chunk === 'string' ? chunk : stderrDecoder.write(chunk);
        if (decoded) listener(decoded);
      };
      const onStdoutEnd = () => {
        const decoded = stdoutDecoder.end();
        if (decoded) listener(decoded);
      };
      const onStderrEnd = () => {
        const decoded = stderrDecoder.end();
        if (decoded) listener(decoded);
      };
      child.stdout.on('data', onStdout);
      child.stderr.on('data', onStderr);
      child.stdout.on('end', onStdoutEnd);
      child.stderr.on('end', onStderrEnd);
      return {
        dispose: () => {
          child.stdout.off('data', onStdout);
          child.stderr.off('data', onStderr);
          child.stdout.off('end', onStdoutEnd);
          child.stderr.off('end', onStderrEnd);
        },
      } satisfies Disposable;
    },
    onExit: (listener) => {
      if (completedExit) {
        listener(completedExit);
        return { dispose: () => {} } satisfies Disposable;
      }
      exitListeners.add(listener);
      return {
        dispose: () => {
          exitListeners.delete(listener);
        },
      } satisfies Disposable;
    },
  };
}
