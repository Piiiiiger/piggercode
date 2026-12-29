import { describe, expect, it } from 'vitest';

import { commandRegistry } from './commandRegistry';
import { listRootHelpCommands } from './commandSurfaceManifest';

describe('CLI command-surface manifest', () => {
  it('exposes the current root help command list from one manifest', () => {
    const entries = listRootHelpCommands();
    expect(entries.map((entry) => entry.command)).toEqual([
      null,
      'setup',
      'auth',
      'mcp',
      'codex',
      'connect',
      'notify',
      'install',
      'status',
      'statusline',
      'service',
      'daemon',
      'relay',
      'doctor',
      'self',
      'herdr',
      'attach',
      'session',
      'resume',
    ]);

    for (const { command, rootHelpLabel } of entries) {
      expect(rootHelpLabel).toMatch(new RegExp(`^piggercode ${command ?? ''}`, 'u'));
      if (command) expect(commandRegistry).toHaveProperty(command);
    }
  });
});
