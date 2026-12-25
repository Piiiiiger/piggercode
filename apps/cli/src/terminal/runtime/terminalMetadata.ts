import type { Metadata } from '@/api/types';

import type { TerminalRuntimeFlags } from './terminalRuntimeFlags';

export function buildTerminalMetadataFromRuntimeFlags(
  flags: TerminalRuntimeFlags | null,
): Metadata['terminal'] | undefined {
  if (flags?.mode !== 'tmux') return undefined;
  return {
    mode: 'tmux',
    ...(flags.requested ? { requested: flags.requested } : {}),
    ...(flags.tmuxTarget
      ? { tmux: { target: flags.tmuxTarget, ...(flags.tmuxTmpDir ? { tmpDir: flags.tmuxTmpDir } : {}) } }
      : {}),
  };
}
