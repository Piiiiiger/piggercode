import type { TerminalControlCaptureResult, TerminalControlSendResult } from '@piggercode/agents';

import { buildTerminalControlCapture } from '../terminalHost/controlCapture';
import type { TmuxCommandResult } from './types';
import { parseTmuxCursorPosition } from './cursorPosition';

export type TmuxControlCommandExecutor = (
  args: readonly string[],
  options?: Readonly<{ timeoutMs?: number }>,
) => Promise<TmuxCommandResult | null>;

type TmuxExecOutcome =
  | Readonly<{ kind: 'ok'; result: TmuxCommandResult }>
  | Readonly<{ kind: 'failed'; reason: 'host_unreachable' | 'timeout'; detail?: string }>
  | Readonly<{ kind: 'host_dead' }>;

function isTmuxMissingTargetStderr(stderr: string): boolean {
  return /can't find (?:pane|window|session)|no server running|no current (?:session|client)|(?:session|window|pane) not found/i.test(stderr);
}

function sanitizeStderr(stderr: string): string {
  return stderr.replace(/\s+/g, ' ').trim().slice(0, 240);
}

/** Reads one tmux pane and presses keys in it. */
export type TmuxTerminalControlPort = Readonly<{
  sendEscape(): Promise<TerminalControlSendResult>;
  /** Captures the FULL pane (multi-line), normalized by the shared capture owner. */
  captureScreen(options?: Readonly<{ includeCursor?: boolean }>): Promise<TerminalControlCaptureResult>;
}>;

export function createTmuxTerminalControlPort(params: Readonly<{
  executor: TmuxControlCommandExecutor;
  target: string;
  timeoutMs?: number;
  nowMs?: () => number;
}>): TmuxTerminalControlPort {
  const { executor, target } = params;
  const nowMs = params.nowMs ?? Date.now;

  async function exec(args: readonly string[]): Promise<TmuxExecOutcome> {
    const result = await executor(args, params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : undefined);
    if (result === null) return { kind: 'failed', reason: 'host_unreachable' };
    if (result.timedOut) return { kind: 'failed', reason: 'timeout' };
    if (result.returncode !== 0) {
      if (isTmuxMissingTargetStderr(result.stderr)) return { kind: 'host_dead' };
      const detail = sanitizeStderr(result.stderr);
      return detail.length > 0
        ? { kind: 'failed', reason: 'host_unreachable', detail }
        : { kind: 'failed', reason: 'host_unreachable' };
    }
    return { kind: 'ok', result };
  }

  return {
    async sendEscape() {
      const outcome = await exec(['send-keys', '-t', target, 'Escape']);
      if (outcome.kind === 'ok') return { status: 'sent', at: nowMs() };
      if (outcome.kind === 'host_dead') return { status: 'host_dead', recoverable: false };
      return outcome.detail !== undefined
        ? { status: 'failed', reason: outcome.reason, detail: outcome.detail }
        : { status: 'failed', reason: outcome.reason };
    },
    async captureScreen(options?: Readonly<{ includeCursor?: boolean }>): Promise<TerminalControlCaptureResult> {
      const outcome = await exec(['capture-pane', '-p', '-e', '-t', target]);
      if (outcome.kind === 'host_dead') return { status: 'host_dead', recoverable: false };
      if (outcome.kind === 'failed') {
        return outcome.detail !== undefined
          ? { status: 'failed', reason: outcome.reason, detail: outcome.detail }
          : { status: 'failed', reason: outcome.reason };
      }
      let cursor = null;
      if (options?.includeCursor !== false) {
        const cursorOutcome = await exec(['display-message', '-p', '-t', target, '#{cursor_x}\t#{cursor_y}']);
        cursor = cursorOutcome.kind === 'ok' ? parseTmuxCursorPosition(cursorOutcome.result.stdout) : null;
      }
      return {
        status: 'captured',
        capture: buildTerminalControlCapture({
          rawText: outcome.result.stdout,
          hostKind: 'tmux',
          ...(cursor !== null ? { cursor } : {}),
          capturedAtMs: nowMs(),
        }),
      };
    },
  };
}
