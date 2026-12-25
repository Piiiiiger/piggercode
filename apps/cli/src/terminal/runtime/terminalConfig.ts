import { posix as pathPosix } from 'node:path';

import { resolveMacOSTmuxSocketRoot, type TmuxSocketRuntime } from '@/integrations/tmux/socketRoot';

export type TerminalMode = 'plain' | 'tmux' | 'zellij' | 'herdr' | 'windows_terminal' | 'windows_console';

export type TerminalTmuxSpawnOptions = {
  /**
   * tmux session to create/select.
   *
   * Note: empty string is allowed for legacy behavior ("current/most recent session"),
   * but should only be used for terminal-initiated flows where "current" is well-defined.
   */
  sessionName?: string;
  /**
   * When true, prefer an isolated tmux server socket (via TMUX_TMPDIR) to avoid
   * interfering with the user's global tmux server.
   */
  isolated?: boolean;
  /**
   * Optional override for TMUX_TMPDIR. When null/undefined and isolated=true, we derive
   * a managed directory for this PiggerCode installation.
   */
  tmpDir?: string | null;
};

export type TerminalSpawnOptions = {
  mode?: TerminalMode;
  tmux?: TerminalTmuxSpawnOptions;
  herdr?: { sessionName?: string };
};

export type TmuxPlacement = Readonly<{
  sessionName: string;
  isolated: boolean;
  tmpDir: string | null;
}>;

function normalizeOptionalPath(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Where the window of a session opens. Every session lives in tmux: on PiggerCode's own tmux server, unless the start
 * names another tmux place. A request that names no tmux place (or one of the hosts older clients could ask for) gets
 * the default one.
 */
export function resolveTmuxPlacement(params: {
  happyHomeDir: string;
  terminal?: TerminalSpawnOptions;
  tmuxSocketRuntime?: TmuxSocketRuntime;
}): TmuxPlacement {
  const requested = params.terminal?.mode === 'tmux' ? params.terminal.tmux : undefined;
  const isolated = requested?.isolated ?? true;
  const tmpDir = normalizeOptionalPath(requested?.tmpDir);
  return {
    sessionName: requested?.sessionName ?? 'happy',
    isolated,
    tmpDir: tmpDir ?? (isolated
      ? resolveMacOSTmuxSocketRoot(params.happyHomeDir, params.tmuxSocketRuntime) ?? pathPosix.join(params.happyHomeDir, 'tmux')
      : null),
  };
}
