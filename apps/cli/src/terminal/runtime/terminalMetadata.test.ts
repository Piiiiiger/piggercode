import { describe, expect, it } from 'vitest';

import { buildTerminalMetadataFromRuntimeFlags } from './terminalMetadata';

describe('buildTerminalMetadataFromRuntimeFlags', () => {
  it('says in which tmux window, and on which tmux server, the session runs', () => {
    expect(buildTerminalMetadataFromRuntimeFlags({
      mode: 'tmux',
      requested: 'tmux',
      tmuxTarget: 'happy:window-1',
      tmuxTmpDir: '/tmp/happy-tmux',
    })).toEqual({
      mode: 'tmux',
      requested: 'tmux',
      tmux: { target: 'happy:window-1', tmpDir: '/tmp/happy-tmux' },
    });
    expect(buildTerminalMetadataFromRuntimeFlags({ mode: 'tmux', tmuxTarget: 'happy:window-1' }))
      .toEqual({ mode: 'tmux', tmux: { target: 'happy:window-1' } });
  });

  it('says nothing about a process that no window was opened for', () => {
    expect(buildTerminalMetadataFromRuntimeFlags(null)).toBeUndefined();
    expect(buildTerminalMetadataFromRuntimeFlags({ tmuxTarget: 'happy:window-1' })).toBeUndefined();
  });
});
