import { lstatSync, rmdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { FailureReason } from '@piggercode/protocol';

import { isWithin } from './sharedFolderMounts';

/** Why a place cannot take a mount, in English for the server's log and, when the app has words for it, as a code. */
export type ServerPlaceProblem = Readonly<{ problem: string; failureReason?: FailureReason }>;

/**
 * Whether a place in this server's home (`serverLocation.ts`) can take a mount as it is on disk: every
 * part of it that exists is a real folder, never a symbolic link, which would lead the mount, or the
 * folders made for it, somewhere else. Null when it can; otherwise why not. Checked when the server
 * agrees to the place and again right before mounting there.
 */
export function serverPlaceProblem(homeDir: string, at: string): ServerPlaceProblem | null {
  let path = homeDir;
  let shown = '~';
  for (const segment of at.split('/')) {
    path = join(path, segment);
    shown = `${shown}/${segment}`;
    let stats: ReturnType<typeof lstatSync>;
    try {
      stats = lstatSync(path);
    } catch (error) {
      // What does not exist yet is made as a plain folder; nothing below it exists either.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      return { problem: `${shown} cannot be read: ${error instanceof Error ? error.message : String(error)}` };
    }
    const failureReason = { code: 'share_place_not_folder', params: { place: shown } } as const;
    if (stats.isSymbolicLink()) return { problem: `${shown} is a symbolic link`, failureReason };
    if (!stats.isDirectory()) return { problem: `${shown} is not a folder`, failureReason };
  }
  return null;
}

/** `path` and the folders above it up to `top`, each once empty (a folder still mounted or not empty stays). */
export function removeEmptyFolders(path: string, top: string): void {
  let current = path;
  while (isWithin(current, top)) {
    try {
      rmdirSync(current);
    } catch {
      return;
    }
    if (current === top) return;
    current = dirname(current);
  }
}
