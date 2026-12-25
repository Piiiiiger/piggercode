import { describe, expect, it } from 'vitest';

import type { SpawnSessionOptions } from '@/rpc/handlers/registerSessionHandlers';

import { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions } from './processSupervision/sessionRunnerRespawnDescriptor';
import { buildTrackedSpawnOptions } from './spawnHooks';

describe('buildTrackedSpawnOptions', () => {
  it('remembers the window the session really opened in, so that a reopened one goes back there', () => {
    const options: SpawnSessionOptions = {
      directory: process.cwd(), terminal: { mode: 'tmux', tmux: { sessionName: 'asked-for', isolated: true } },
    };
    const actualTerminal = {
      mode: 'tmux' as const, tmux: { sessionName: 'opened-in', isolated: true, tmpDir: '/tmp/accepted-tmux' },
    };

    const tracked = buildTrackedSpawnOptions({ options, actualTerminal });

    expect(tracked.terminal).toEqual(actualTerminal);
    expect(buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(tracked)?.terminal).toEqual(actualTerminal);
  });
});
