import { resolve } from 'node:path';
import { buildPosixShellCommand } from '@/utils/posixShellCommand';

export function readNonNegativeIntegerEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return parsed;
}

export function readPositiveIntegerEnv(name: string, fallback: number): number {
  const value = readNonNegativeIntegerEnv(name, fallback);
  return value <= 0 ? fallback : value;
}

export function resolveTmuxCommandTimeoutMs(): number {
  return readPositiveIntegerEnv('PIGGERCODE_CLI_TMUX_COMMAND_TIMEOUT_MS', 15_000);
}

export function resolveTmuxPromptSubmitDelayMs(): number {
  const explicit = process.env.PIGGERCODE_CLI_TMUX_PROMPT_SUBMIT_DELAY_MS;
  if (explicit !== undefined && explicit.length > 0) {
    return readNonNegativeIntegerEnv('PIGGERCODE_CLI_TMUX_PROMPT_SUBMIT_DELAY_MS', 50);
  }
  return readNonNegativeIntegerEnv('PIGGERCODE_CLI_TMUX_PASTE_SUBMIT_DELAY_MS', 50);
}

export function resolveTmuxSendKeysChunkSize(): number {
  return readPositiveIntegerEnv('PIGGERCODE_CLI_TMUX_SEND_KEYS_CHUNK_SIZE', 512);
}

export function isTmuxWindowIndexConflict(stderr: string | undefined): boolean {
  return /index\s+\d+\s+in\s+use/i.test(stderr ?? '');
}

/** tmux's client refuses an oversized command before sending it, so the server never saw it. */
export function isTmuxCommandTooLong(stderr: string | undefined): boolean {
  return /^command too long$/im.test(stderr ?? '');
}

export function normalizeExitCode(code: number | null): number {
  // Node passes `code === null` when the process was terminated by a signal.
  // Preserve failure semantics rather than treating it as success.
  return code ?? 1;
}

export { buildPosixShellCommand };

function resolveClientPathEnv(rawPath: string | undefined, getBaseCwd: () => string): string | undefined {
  if (typeof rawPath !== 'string' || rawPath.length === 0) return rawPath;
  const parts = rawPath.split(':');
  if (parts.every((part) => part.startsWith('/'))) return rawPath;
  const baseCwd = getBaseCwd();
  return parts.map((part) => (part.startsWith('/') ? part : resolve(baseCwd, part || '.'))).join(':');
}

/**
 * Every tmux client runs from `/` without `PWD`: tmux 3.x resolves `$PWD` (`realpath`) in the client
 * and synchronously checks the client cwd (`access`) in the single-threaded server, so inheriting a
 * directory on a stalled network/FUSE mount blocks the client or freezes the entire server.
 */
export function prepareTmuxClientProcess(
  env: NodeJS.ProcessEnv,
  options?: Readonly<{ getBaseCwd?: () => string }>,
): Readonly<{ cwd: '/'; env: NodeJS.ProcessEnv }> {
  const { PWD: _ignoredPwd, ...rest } = env;
  const resolvedPath = resolveClientPathEnv(rest.PATH, options?.getBaseCwd ?? (() => process.cwd()));
  if (resolvedPath !== rest.PATH) {
    rest.PATH = resolvedPath;
  }
  return { cwd: '/', env: rest };
}
