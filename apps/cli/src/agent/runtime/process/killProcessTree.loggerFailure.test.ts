import { spawn } from 'node:child_process';

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('ps-list', () => ({
  default: vi.fn().mockRejectedValue(new Error('process listing unavailable')),
}));
// A configuration without `logsDir`, as a test's partial mock of it has: the logger then fails while it is imported.
vi.mock('@/configuration', () => ({ configuration: {} }));

import { killProcessTree } from './killProcessTree';

describe('killProcessTree when its diagnostic cannot be logged', () => {
  const spawnedPids = new Set<number>();

  afterEach(() => {
    for (const pid of spawnedPids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
    spawnedPids.clear();
  });

  it('still rejects with the unverified cleanup, not with the logger failure', async () => {
    if (process.platform === 'win32') return; // The listing failure path is exercised through POSIX signals.
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    spawnedPids.add(child.pid!);

    await expect(killProcessTree(child, { graceMs: 250 })).rejects.toMatchObject({
      code: 'process_tree_termination_incomplete',
      discoveryFailed: true,
    });
  });
});
