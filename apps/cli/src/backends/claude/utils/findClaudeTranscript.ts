import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { getProjectPath } from './path';

export type ClaudeTranscriptLookup =
  | Readonly<{ kind: 'found'; path: string }>
  /** Claude keeps no such conversation (it writes one with its first message). */
  | Readonly<{ kind: 'none' }>
  /** The config folder has no project folders to look into. */
  | Readonly<{ kind: 'unreadable' }>;

/** A conversation's id as it stands in its file name; null for what is none, such as a path. */
export function readClaudeSessionId(value: unknown): string | null {
  const id = typeof value === 'string' ? value.trim() : '';
  return id && !id.includes('/') && !id.includes('\\') ? id : null;
}

/** When a transcript was last written; null for what is not a file that can be read. */
async function transcriptWrittenAt(path: string): Promise<number | null> {
  try {
    const file = await stat(path);
    return file.isFile() ? file.mtimeMs : null;
  } catch {
    return null;
  }
}

/**
 * Where a config folder keeps a conversation: with the folder Claude runs in, else with any other, the one written last
 * first. `claude --resume <id>` looks there too (Claude Code 2.1.358): a conversation that went to work in a worktree,
 * or that was opened from another folder, is kept with that folder.
 */
export async function findClaudeTranscript(params: Readonly<{
  claudeConfigDir: string;
  claudeSessionId: string;
  /** The folder Claude runs in, when known. */
  workingDirectory?: string;
}>): Promise<ClaudeTranscriptLookup> {
  const claudeSessionId = readClaudeSessionId(params.claudeSessionId);
  if (!claudeSessionId) return { kind: 'none' };
  const fileName = `${claudeSessionId}.jsonl`;
  if (params.workingDirectory) {
    const own = join(getProjectPath(params.workingDirectory, params.claudeConfigDir), fileName);
    if (await transcriptWrittenAt(own) !== null) return { kind: 'found', path: own };
  }

  const projectsDir = join(params.claudeConfigDir, 'projects');
  let projects: string[];
  try {
    projects = await readdir(projectsDir);
  } catch {
    return { kind: 'unreadable' };
  }
  let newest: Readonly<{ path: string; writtenAt: number }> | null = null;
  for (const project of projects) {
    const path = join(projectsDir, project, fileName);
    const writtenAt = await transcriptWrittenAt(path);
    if (writtenAt !== null && (!newest || writtenAt > newest.writtenAt)) newest = { path, writtenAt };
  }
  return newest ? { kind: 'found', path: newest.path } : { kind: 'none' };
}
