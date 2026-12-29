import { execFile as execFileCallback } from 'node:child_process';
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { isFolderTrusted } from './isFolderTrusted';

const execFile = promisify(execFileCallback);

/** Where each agent writes down the folders the user has told it they trust, and what else an answer covers there. */
const agents = [
  {
    agent: 'Claude',
    file: '.claude.json',
    trusting: (folder: string) => JSON.stringify({ projects: { [folder]: { hasTrustDialogAccepted: true } } }),
    covers: { subfolder: true, checkoutSubfolder: true, worktree: true },
  },
  {
    agent: 'Codex',
    file: '.codex/config.toml',
    trusting: (folder: string) => `[projects.${JSON.stringify(folder)}]\ntrust_level = "trusted"\n`,
    covers: { subfolder: false, checkoutSubfolder: true, worktree: true },
  },
  {
    agent: 'agy',
    file: '.gemini/antigravity-cli/settings.json',
    trusting: (folder: string) => JSON.stringify({ trustedWorkspaces: [folder] }),
    covers: { subfolder: false, checkoutSubfolder: false, worktree: false },
  },
];

describe.each(agents)('isFolderTrusted when only $agent has been asked', ({ file, trusting, covers }) => {
  const env = createEnvKeyScope(['HOME', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'PIGGERCODE_CLAUDE_CONFIG_DIR']);
  let root = '';
  let project = '';
  let unknown = '';

  beforeEach(async () => {
    root = await realpath(await createTempDir('folder-trust-'));
    project = join(root, 'project');
    unknown = join(root, 'unknown');
    await Promise.all([join(root, 'home'), join(project, 'src'), join(unknown, 'src')].map((dir) => mkdir(dir, { recursive: true })));
    env.patch({
      HOME: join(root, 'home'),
      CODEX_HOME: undefined,
      CLAUDE_CONFIG_DIR: undefined,
      PIGGERCODE_CLAUDE_CONFIG_DIR: undefined,
    });
  });
  afterEach(async () => {
    env.restore();
    await removeTempDir(root);
  });

  async function record(content: string): Promise<void> {
    const path = join(root, 'home', file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }

  async function expectTrust(expected: Readonly<Record<string, boolean>>): Promise<void> {
    const actual = await Promise.all(Object.keys(expected).map(async (folder) => [folder, await isFolderTrusted(folder)]));
    expect(Object.fromEntries(actual)).toEqual(expected);
  }

  it('takes the answer for the folder and for what else it covers in that agent', async () => {
    await expectTrust({ [project]: false });

    await record(trusting(project));
    await symlink(project, join(root, 'link'));
    await expectTrust({
      [project]: true,
      [join(root, 'link')]: true,
      [join(project, 'src')]: covers.subfolder,
      [unknown]: false,
      [root]: false,
    });
  });

  it('goes by where a folder really is, not by the name it is reached under', async () => {
    await execFile('git', ['init', '-b', 'main'], { cwd: project });
    await symlink(unknown, join(project, 'link'));
    await record(trusting(project));
    await expectTrust({ [join(project, 'link')]: false, [join(project, 'link', 'src')]: false });

    await record(trusting(join(project, 'link')));
    await expectTrust({ [join(project, 'link')]: false });

    await record(trusting(join(root, 'gone')));
    await expectTrust({ [join(root, 'gone')]: false });
  });

  it('covers a repository\'s folders and linked worktrees as that agent does, and no folder that only claims to be one', async () => {
    const git = async (...args: string[]) => await execFile('git', args, { cwd: project });
    await git('init', '-b', 'main');
    await git('-c', 'user.email=test@example.com', '-c', 'user.name=PiggerCode Test', 'commit', '--allow-empty', '-m', 'initial');
    const worktree = join(root, 'worktree');
    await git('worktree', 'add', '-b', 'feature', worktree);
    await mkdir(join(worktree, 'src'));
    await writeFile(join(unknown, '.git'), `gitdir: ${join(project, '.git', 'worktrees', 'worktree')}\n`);

    await record(trusting(project));
    await expectTrust({
      [join(project, 'src')]: covers.checkoutSubfolder,
      [worktree]: covers.worktree,
      [join(worktree, 'src')]: covers.worktree,
      [unknown]: false,
    });
  });

  it('takes a record it cannot read for no answer', async () => {
    await record(`${trusting(project)}[`);
    await expectTrust({ [project]: false });
  });
});
