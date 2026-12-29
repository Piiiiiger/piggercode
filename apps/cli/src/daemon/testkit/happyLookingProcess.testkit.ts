import { spawnTestProcess } from '@/testkit/process/spawn';

/** A process whose command line is that of a session the daemon started. */
export function spawnHappyLookingProcess(): { pid: number; kill: () => void } {
  const child = spawnTestProcess(
    process.execPath,
    ['-e', '/* bin/piggercode.mjs --started-by daemon */ setInterval(() => {}, 1_000_000)'],
  );
  return { pid: child.pid!, kill: () => void child.kill('SIGTERM') };
}
