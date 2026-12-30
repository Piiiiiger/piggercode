import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { searchProject } from '@/integrations/folderShare/serveSharedFolderSearch';

import { leaveOutOfSearch, type ForbiddenPath } from './forbiddenPaths';

/**
 * Which of `files`, made in the project `~/code/proj` of an empty home, a search there does not show while what
 * `forbiddenIn` names may not be read: all of them when nothing may be read.
 */
export async function filesLeftOutOfSearch(
  files: readonly string[],
  forbiddenIn: (place: Readonly<{ home: string; project: string }>) => readonly ForbiddenPath[],
): Promise<string[]> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'piggercode-searched-files-')));
  const project = join(home, 'code', 'proj');
  try {
    for (const file of files) {
      mkdirSync(dirname(join(project, file)), { recursive: true });
      writeFileSync(join(project, file), '');
    }
    const leaveOut = leaveOutOfSearch(forbiddenIn({ home, project }), project);
    if (leaveOut === null) return [...files];
    const answer = await searchProject(project, { kind: 'files', in: '.', globs: [], leaveOut });
    if (!answer.success) throw new Error(answer.error);
    const shown = new Set(answer.text.split('\n'));
    return files.filter((file) => !shown.has(file));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
