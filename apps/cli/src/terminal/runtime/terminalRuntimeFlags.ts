/** The tmux window that the daemon opened for this process, as it says on the command line. */
export type TerminalRuntimeFlags = {
  mode?: 'tmux';
  requested?: 'tmux';
  tmuxTarget?: string;
  tmuxTmpDir?: string;
};

function consumeFlagValue(argv: string[], index: number): { value: string | undefined; nextIndex: number } {
  const next = argv[index + 1];
  if (typeof next === 'string' && !next.startsWith('-')) {
    return { value: next, nextIndex: index + 1 };
  }
  return { value: undefined, nextIndex: index };
}

export function parseAndStripTerminalRuntimeFlags(argv: string[]): {
  terminal: TerminalRuntimeFlags | null;
  argv: string[];
} {
  const terminal: TerminalRuntimeFlags = {};
  const remaining: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (
      arg !== '--happy-terminal-mode'
      && arg !== '--happy-terminal-requested'
      && arg !== '--happy-tmux-target'
      && arg !== '--happy-tmux-tmpdir'
    ) {
      remaining.push(arg);
      continue;
    }

    const { value, nextIndex } = consumeFlagValue(argv, i);
    i = nextIndex;
    if (arg === '--happy-terminal-mode' && value === 'tmux') terminal.mode = value;
    if (arg === '--happy-terminal-requested' && value === 'tmux') terminal.requested = value;
    if (arg === '--happy-tmux-target' && value?.trim()) terminal.tmuxTarget = value;
    if (arg === '--happy-tmux-tmpdir' && value?.trim()) terminal.tmuxTmpDir = value;
  }

  return { terminal: Object.keys(terminal).length > 0 ? terminal : null, argv: remaining };
}
