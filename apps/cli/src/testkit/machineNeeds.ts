import { spawnSync } from 'node:child_process';

/** Whether a command is on the PATH of this machine. */
export function hasCommand(command: string): boolean {
  return process.platform !== 'win32' && spawnSync('sh', ['-c', `command -v ${command}`]).status === 0;
}

/** Whether a program may get its own mount namespace here, as each Antigravity login does. */
export function hasUserNamespaces(): boolean {
  return process.platform === 'linux'
    && spawnSync('unshare', ['--user', '--map-current-user', '--keep-caps', '--mount', 'true'], { stdio: 'ignore' }).status === 0;
}

/**
 * For `skipIf` of tests that need something of the machine they run on. Where it is missing they are skipped, except in
 * CI: there the run fails and names it, so that a tool nobody installed cannot leave the tests out unnoticed.
 * What a platform cannot have at all is not a need: check `process.platform` first.
 */
export function skipWithout(needs: Readonly<Record<string, boolean>>): boolean {
  const missing = Object.keys(needs).filter((need) => !needs[need]);
  if (missing.length > 0 && process.env.CI) {
    throw new Error(`These tests need what this CI machine does not have: ${missing.join(', ')}.`);
  }
  return missing.length > 0;
}
