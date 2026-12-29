import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';

import { resolveHomeDirFromEnvironment } from '@piggercode/cli-common/providers';

/**
 * Whether the user has told agy that they trust this folder. agy goes by where a folder really is and asks about each
 * one: a yes does not cover the folders in it, nor the other worktrees of the repository. Whichever login a session
 * runs on, agy keeps the answers in the user's home.
 */
export async function isFolderTrustedInAgy(directory: string): Promise<boolean> {
  try {
    const settingsPath = join(resolveHomeDirFromEnvironment(process.env), '.gemini', 'antigravity-cli', 'settings.json');
    const [folder, settings] = await Promise.all([realpath(directory), readFile(settingsPath, 'utf8')]);
    const trusted: unknown = JSON.parse(settings)?.trustedWorkspaces;
    return Array.isArray(trusted) && trusted.includes(folder);
  } catch {
    // No answer that can be read, or no such folder: not trusted.
    return false;
  }
}
