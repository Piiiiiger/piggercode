import { execFile } from 'node:child_process';
import { readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';

import { toReadOnlyGitCommand } from './readOnlyGitCommand';

const run = promisify(execFile);
const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]) => run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, env });
const shell = (cwd: string, command: string) => run('sh', ['-c', command], { cwd, env }).then(
  (result) => ({ failed: false, stdout: result.stdout }),
  (error: { stdout: string }) => ({ failed: true, stdout: error.stdout }),
);

/** Every file below a folder with its size, its time and its content, `.git` included. */
async function snapshot(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
  return Promise.all(files.map(async (path) => {
    const [{ size, mtimeMs }, content] = await Promise.all([stat(path), readFile(path, 'base64')]);
    return `${path} ${size} ${mtimeMs} ${content}`;
  }));
}

/** Two commits and an edit; git's index is out of date, and a text converter keeps its results in the repository. */
async function createRepository(folder: string): Promise<string> {
  const repository = join(folder, 'repository');
  await git(folder, 'init', '-q', repository);
  await writeFile(join(repository, 'a.txt'), 'one\n');
  await writeFile(join(repository, 'b.bin'), 'x\0y\n');
  await writeFile(join(repository, '.gitattributes'), '*.bin diff=hex\n');
  await git(repository, 'add', '-A');
  await git(repository, 'commit', '-qm', 'one');
  await writeFile(join(repository, 'b.bin'), 'x\0z\n');
  await git(repository, 'commit', '-qam', 'two');
  await writeFile(join(repository, 'a.txt'), 'two\n');
  await git(repository, 'config', 'diff.hex.textconv', 'od -c');
  await git(repository, 'config', 'diff.hex.cachetextconv', 'true');
  const later = new Date(Date.now() + 5_000);
  await Promise.all(['.gitattributes', 'b.bin'].map((name) => utimes(join(repository, name), later, later)));
  return repository;
}

describe('toReadOnlyGitCommand', () => {
  it.each([
    'git status',
    'git diff',
    'git diff --stat HEAD~1 -- a.txt',
    'git log -p -2',
    'git show HEAD',
    'git show HEAD:a.txt',
    'git blame -L 1,1 a.txt',
    'git blame b.bin',
    'git merge-base HEAD HEAD~1',
    'git branch --show-current',
    'git rev-parse --show-toplevel',
  ])('answers "%s" and leaves the repository as it is', async (command) => {
    await withTempDir('pc-readonly-git-', async (folder) => {
      const repository = await createRepository(folder);
      const before = await snapshot(repository);

      const answer = await shell(repository, toReadOnlyGitCommand(command)!);

      expect(answer.failed).toBe(false);
      expect(answer.stdout).not.toBe('');
      expect(await snapshot(repository)).toEqual(before);
    });
  });

  it('shows what the plain command shows, which would have written', async () => {
    await withTempDir('pc-readonly-git-', async (folder) => {
      const repository = await createRepository(folder);
      const before = await snapshot(repository);
      const answer = await shell(repository, toReadOnlyGitCommand('git diff HEAD')!);

      const plain = await shell(repository, 'git diff HEAD');

      expect(answer).toEqual(plain);
      expect(await snapshot(repository)).not.toEqual(before);
    });
  });

  it('does not fetch what a partial clone has left out', async () => {
    await withTempDir('pc-readonly-git-', async (folder) => {
      const source = await createRepository(folder);
      await git(source, 'config', 'uploadpack.allowFilter', 'true');
      await git(source, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
      await git(folder, 'clone', '-q', '--filter=blob:none', `file://${source}`, 'clone');
      const clone = join(folder, 'clone');
      // The user's settings may allow the way the clone was made; the run must not use it all the same.
      await git(clone, 'config', 'protocol.file.allow', 'always');
      const before = await snapshot(clone);

      const answer = await shell(clone, toReadOnlyGitCommand('git log -p')!);

      expect(answer.failed).toBe(true);
      expect(await snapshot(clone)).toEqual(before);
      expect((await shell(clone, 'git log -p')).failed).toBe(false);
      expect(await snapshot(clone)).not.toEqual(before);
    });
  });

  it.each([
    'git status --porcelain',
    'git status -sb',
    'git diff --cached --name-only',
    'git diff main...HEAD -- src/a.ts docs/说明.md',
    'git log --oneline -20',
    'git log --max-count=5 --stat',
    'git show -s HEAD~2',
    'git diff -U10 HEAD^',
  ])('knows "%s"', (command) => {
    expect(toReadOnlyGitCommand(command)).toMatch(/^GIT_ALLOW_PROTOCOL= git --no-optional-locks /);
  });

  it('hands every word on as it was written', () => {
    expect(toReadOnlyGitCommand('git diff ^main HEAD~1')).toMatch(/ '\^main' 'HEAD~1'$/);
  });

  it.each([
    'git',
    'git stash',
    'git commit -m x',
    'git branch new',
    'git branch -D old',
    'git rev-parse --git-path x',
    'git log --output=a.txt',
    'git diff --ext-diff',
    'git show --textconv',
    'git diff -O order.txt',
    'git diff --no-index a b',
    'git -c alias.x=y status',
    'git -C .. status',
    'git --git-dir=x status',
    'PATH=/tmp/evil git status',
    'git status && id',
    'git status; id',
    'git status\nid',
    'git status\rid',
    'git log | head',
    'git log > a.txt',
    'git log $(id)',
    'git log `id`',
    'git log $HOME',
    'git log "a b"',
    "git log 'a'",
    'git log \\',
    'git diff *.txt',
    'git diff {--output=a.txt,HEAD}',
    'git status &',
    'git status #x',
    'ls',
    '',
  ])('refuses "%s"', (command) => {
    expect(toReadOnlyGitCommand(command)).toBeNull();
  });
});
