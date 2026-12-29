import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { findClaudeTranscript } from './findClaudeTranscript';
import { resolveClaudeProjectId } from './path';

const ID = '11111111-2222-4333-8444-555555555555';

let root = '';
let claudeConfigDir = '';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'claude-transcript-'));
  claudeConfigDir = join(root, 'config');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A transcript in a project folder, last written at `writtenAt` (seconds). */
async function writeTranscript(projectId: string, writtenAt: number, projectsDir = join(claudeConfigDir, 'projects')): Promise<string> {
  await mkdir(join(projectsDir, projectId), { recursive: true });
  const path = join(projectsDir, projectId, `${ID}.jsonl`);
  await writeFile(path, '{}\n');
  await utimes(path, writtenAt, writtenAt);
  return path;
}

describe('findClaudeTranscript', () => {
  it('takes the one of the folder Claude runs in, whatever lies in the others', async () => {
    const workingDirectory = join(root, 'repo');
    await mkdir(workingDirectory);
    const own = await writeTranscript(resolveClaudeProjectId(workingDirectory), 100);
    await writeTranscript('another-project', 200);

    await expect(findClaudeTranscript({ claudeConfigDir, claudeSessionId: ID, workingDirectory }))
      .resolves.toEqual({ kind: 'found', path: own });
  });

  it('finds one of another folder, as Claude does, and of several the one written last', async () => {
    await writeTranscript('older', 100);
    // Account homes link project folders of the computer's own Claude folder.
    await writeTranscript('worktree', 200, join(root, 'elsewhere'));
    await symlink(join(root, 'elsewhere', 'worktree'), join(claudeConfigDir, 'projects', 'worktree'), 'dir');

    await expect(findClaudeTranscript({ claudeConfigDir, claudeSessionId: ID, workingDirectory: join(root, 'repo') }))
      .resolves.toEqual({ kind: 'found', path: join(claudeConfigDir, 'projects', 'worktree', `${ID}.jsonl`) });
  });

  it('tells a conversation without a transcript from a config folder it cannot look into', async () => {
    await expect(findClaudeTranscript({ claudeConfigDir, claudeSessionId: ID })).resolves.toEqual({ kind: 'unreadable' });

    await mkdir(join(claudeConfigDir, 'projects', 'project', `${ID}.jsonl`), { recursive: true });
    await writeFile(join(claudeConfigDir, 'projects', 'a-file'), '');
    await expect(findClaudeTranscript({ claudeConfigDir, claudeSessionId: ID })).resolves.toEqual({ kind: 'none' });
  });

  it('looks for no id that would lead out of the project folders', async () => {
    await mkdir(join(claudeConfigDir, 'projects', 'project'), { recursive: true });
    await writeFile(join(claudeConfigDir, 'projects', 'outside.jsonl'), '{}\n');

    await expect(findClaudeTranscript({ claudeConfigDir, claudeSessionId: '../outside' })).resolves.toEqual({ kind: 'none' });
  });
});
