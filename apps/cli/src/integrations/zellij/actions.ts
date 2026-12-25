import { spawn } from 'child_process';

import { isAllowedExactEnvKey } from '@/utils/env/isAllowedExactEnvKey';
import {
  createTerminalHostDeadline,
  remainingTerminalHostDeadlineMs,
} from '../terminalHost/deadline';
import { acquireZellijActionSlot } from './actionLimiter';

export type ZellijCommandResult = Readonly<{ exitCode: number; stdout: string; stderr: string }>;

export class ZellijActionTimeoutError extends Error {
  readonly action: string;

  constructor(action: string) {
    super(`zellij ${action} timed out`);
    this.name = 'ZellijActionTimeoutError';
    this.action = action;
  }
}

export type ZellijPane = Readonly<{
  id?: number | string;
  pane_id?: number | string;
  is_plugin?: boolean;
  is_focused?: boolean;
  is_suppressed?: boolean;
  is_held?: boolean;
  terminal_command?: string | null;
  exited?: boolean;
  exit_status?: number | null;
}>;

export type ZellijActionParams = Readonly<{
  zellijBinary: string;
  env: Readonly<Record<string, string>>;
}>;

export type ZellijPaneActionParams = ZellijActionParams & Readonly<{ paneId: string }>;
export type ZellijTimeoutParams = Readonly<{ timeoutMs?: number }>;
export type ZellijActions = Readonly<{
  closePane(params: ZellijPaneActionParams & ZellijTimeoutParams): Promise<void>;
  listPanes(params: ZellijActionParams & ZellijTimeoutParams): Promise<ZellijPane[]>;
  killSession(params: ZellijActionParams & Readonly<{ sessionName: string }> & ZellijTimeoutParams): Promise<ZellijCommandResult>;
  deleteSession(params: ZellijActionParams & Readonly<{ sessionName: string }> & ZellijTimeoutParams): Promise<ZellijCommandResult>;
}>;

export type ZellijAttachActions = Readonly<{
  attachForeground(params: ZellijActionParams & Readonly<{ sessionName: string }>): Promise<ZellijCommandResult>;
  focusPane(params: ZellijPaneActionParams & ZellijTimeoutParams): Promise<void>;
}>;

const ZELLIJ_HOST_ENV_KEYS = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TMP',
  'TEMP',
  'SystemRoot',
  'WINDIR',
  'PATHEXT',
  'ComSpec',
]);
const ZELLIJ_TIMEOUT_KILL_GRACE_MS = 250;
const DEFAULT_ZELLIJ_ACTION_MAX_CONCURRENCY = 4;

function buildZellijProcessEnv(env: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string' && isAllowedExactEnvKey(key, ZELLIJ_HOST_ENV_KEYS)) {
      base[key] = value;
    }
  }
  return { ...base, ...env };
}

function readZellijActionMaxConcurrency(): number {
  const parsed = Number.parseInt(process.env.PIGGERCODE_ZELLIJ_ACTION_MAX_CONCURRENCY ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_ZELLIJ_ACTION_MAX_CONCURRENCY;
}

async function runZellij(
  params: ZellijActionParams,
  args: readonly string[],
  options?: Readonly<{ timeoutMs?: number; action?: string }>,
): Promise<ZellijCommandResult> {
  const action = options?.action ?? args[0] ?? 'command';
  const timeoutError = () => new ZellijActionTimeoutError(action);
  if (options?.timeoutMs === 0) throw timeoutError();
  // End-to-end semantic: admission and process execution consume one caller deadline.
  const deadline = createTerminalHostDeadline(options?.timeoutMs);
  const releaseSlot = await acquireZellijActionSlot({
    socketDir: params.env.ZELLIJ_SOCKET_DIR,
    maxConcurrency: readZellijActionMaxConcurrency(),
    deadlineMs: deadline,
    timeoutError,
  });
  try {
    const remainingTimeoutMs = remainingTerminalHostDeadlineMs(deadline);
    if (remainingTimeoutMs === 0) throw timeoutError();
    return await runZellijUnbounded(
      params,
      args,
      remainingTimeoutMs === undefined
        ? options
        : { ...options, timeoutMs: remainingTimeoutMs },
    );
  } finally {
    await releaseSlot();
  }
}

function runZellijUnbounded(
  params: ZellijActionParams,
  args: readonly string[],
  options?: Readonly<{ timeoutMs?: number; action?: string }>,
): Promise<ZellijCommandResult> {
  return new Promise((resolve, reject) => {
    const detached = process.platform !== 'win32';
    const child = spawn(params.zellijBinary, [...args], {
      env: buildZellijProcessEnv(params.env),
      detached,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let timeoutKillGrace: ReturnType<typeof setTimeout> | undefined;
    const timeoutError = () => new ZellijActionTimeoutError(options?.action ?? args[0] ?? 'command');
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      if (timeout !== undefined) clearTimeout(timeout);
      if (timeoutKillGrace !== undefined) clearTimeout(timeoutKillGrace);
      callback();
    };
    timeout = options?.timeoutMs !== undefined && options.timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          terminateZellijChild(child);
          timeoutKillGrace = setTimeout(() => {
            finish(() => reject(timeoutError()));
          }, ZELLIJ_TIMEOUT_KILL_GRACE_MS);
          timeoutKillGrace.unref?.();
        }, options.timeoutMs)
      : undefined;
    timeout?.unref?.();
    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => finish(() => reject(timedOut ? timeoutError() : error)));
    child.on('close', (code) => {
      finish(() => {
        if (timedOut) {
          reject(timeoutError());
          return;
        }
        resolve({ exitCode: code ?? 1, stdout, stderr });
      });
    });
  });
}

function terminateZellijChild(child: ReturnType<typeof spawn>): void {
  if (process.platform !== 'win32' && child.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // Fall through to direct child signaling. The process may already have exited or may not
      // have a process group on older/embedded runtimes.
    }
  }
  child.kill();
}

function runZellijForeground(
  params: ZellijActionParams,
  args: readonly string[],
): Promise<ZellijCommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(params.zellijBinary, [...args], {
      env: buildZellijProcessEnv(params.env),
      shell: false,
      stdio: 'inherit',
      windowsHide: false,
    });
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      callback();
    };
    child.on('error', (error) => finish(() => reject(error)));
    child.on('close', (code) => {
      finish(() => resolve({ exitCode: code ?? 1, stdout: '', stderr: '' }));
    });
  });
}

async function requireSuccess(result: ZellijCommandResult, action: string): Promise<void> {
  if (result.exitCode !== 0) {
    throw new Error(`zellij ${action} failed: ${result.stderr || result.stdout}`);
  }
}

export async function attachForeground(
  params: ZellijActionParams & Readonly<{ sessionName: string }>,
): Promise<ZellijCommandResult> {
  return runZellijForeground(params, ['attach', params.sessionName]);
}

export async function focusPane(params: ZellijPaneActionParams & ZellijTimeoutParams): Promise<void> {
  await requireSuccess(
    await runZellij(
      params,
      ['action', 'focus-pane-id', params.paneId],
      params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs, action: 'focus-pane-id' } : { action: 'focus-pane-id' },
    ),
    'focus-pane-id',
  );
}

export async function closePane(params: ZellijPaneActionParams & ZellijTimeoutParams): Promise<void> {
  await requireSuccess(
    await runZellij(
      params,
      ['action', 'close-pane', '--pane-id', params.paneId],
      params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs, action: 'close-pane' } : { action: 'close-pane' },
    ),
    'close-pane',
  );
}

export async function listPanes(params: ZellijActionParams & ZellijTimeoutParams): Promise<ZellijPane[]> {
  const result = await runZellij(
    params,
    ['action', 'list-panes', '--json'],
    params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs, action: 'list-panes' } : { action: 'list-panes' },
  );
  await requireSuccess(result, 'list-panes');
  const parsed: unknown = JSON.parse(result.stdout || '[]');
  return Array.isArray(parsed) ? parsed.filter((pane): pane is ZellijPane => typeof pane === 'object' && pane !== null) : [];
}

export async function killSession(
  params: ZellijActionParams & Readonly<{ sessionName: string }> & ZellijTimeoutParams,
): Promise<ZellijCommandResult> {
  return runZellij(
    params,
    ['kill-session', params.sessionName],
    params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs, action: 'kill-session' } : { action: 'kill-session' },
  );
}

export async function deleteSession(
  params: ZellijActionParams & Readonly<{ sessionName: string }> & ZellijTimeoutParams,
): Promise<ZellijCommandResult> {
  return runZellij(
    params,
    ['delete-session', params.sessionName],
    params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs, action: 'delete-session' } : { action: 'delete-session' },
  );
}

export const defaultZellijActions: ZellijActions = {
  closePane,
  listPanes,
  killSession,
  deleteSession,
};

export const defaultZellijAttachActions: ZellijAttachActions = {
  attachForeground,
  focusPane,
};
