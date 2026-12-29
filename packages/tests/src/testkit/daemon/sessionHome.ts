import { spawnSync } from 'node:child_process';
import { cp, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';

import { createTempDir, removeTempDir } from '../fs/tempDir';
import { stopDaemonFromHomeDir } from './daemon';

export type SessionHome = Readonly<{
  dir: string;
  /** Stops the daemon and its sessions, keeps their logs beside the test's own and deletes the folder. */
  remove: () => Promise<void>;
}>;

async function stopSessions(dir: string): Promise<void> {
  await stopDaemonFromHomeDir(dir);
  // It ends with its last session, unless a test failed before that.
  spawnSync('tmux', ['kill-server'], { env: { ...process.env, TMUX: '', TMUX_TMPDIR: join(dir, 'tmux') }, stdio: 'ignore' });
}

/**
 * A home for a daemon that starts sessions. It lies directly in the temp folder, not in the log folder of the test:
 * the tmux server of the sessions has its socket below it, and the path of a socket has room for about 100 characters.
 */
export async function createSessionHome(testDir: string): Promise<SessionHome> {
  const dir = await createTempDir({ prefix: 'pc-' });
  return {
    dir,
    remove: async () => {
      await stopSessions(dir);
      await cp(join(dir, 'logs'), join(testDir, 'home-logs'), { recursive: true }).catch(() => {});
      await removeTempDir(dir);
    },
  };
}

/**
 * The same for a home in the log folder of the test, where the command line has signed in already: it moves, and a link
 * stays where it was.
 */
export async function moveToSessionHome(homeDir: string, testDir: string): Promise<SessionHome> {
  const home = await createSessionHome(testDir);
  await cp(homeDir, home.dir, { recursive: true });
  await rm(homeDir, { recursive: true });
  await symlink(home.dir, homeDir, 'dir');
  return {
    dir: home.dir,
    remove: async () => {
      await home.remove();
      await rm(homeDir, { force: true });
    },
  };
}
