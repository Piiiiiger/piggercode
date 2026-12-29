import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  readConnectedServiceStateSharingManifest,
  writeConnectedServiceStateSharingManifest,
} from '@/daemon/connectedServices/stateSharing/connectedServiceStateSharingManifest';

import { isFolderTrustedInCodex, watchCodexFolderTrust } from './codexFolderTrust';

let root: string;
/** The user's own Codex home, and the account's, whose config.toml PiggerCode makes from the user's. */
let userHome: string;
let accountHome: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'codex-folder-trust-')));
  userHome = join(root, 'user');
  accountHome = join(root, 'account');
  await Promise.all([mkdir(userHome), mkdir(accountHome)]);
  await writeConnectedServiceStateSharingManifest(accountHome, {
    ...await readConnectedServiceStateSharingManifest(accountHome),
    configEntries: ['config.toml'],
    configSourceHome: userHome,
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

const trust = (folder: string, level = 'trusted') => `[projects.${JSON.stringify(folder)}]\ntrust_level = "${level}"\n`;
const userConfig = () => readFile(join(userHome, 'config.toml'), 'utf8');
const git = (cwd: string, ...args: string[]) => execFileSync('git', [
  '-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args,
], { stdio: 'pipe' });

async function folder(name: string): Promise<string> {
  const path = join(root, 'work', name);
  await mkdir(path, { recursive: true });
  return path;
}

/** Codex in the account's home asks about `asked` and is answered; the answer goes into the account's config.toml. */
async function answer(params: Readonly<{ directory: string; asked: string; before?: string; level?: string }>): Promise<void> {
  const before = params.before ?? '';
  await writeFile(join(accountHome, 'config.toml'), before);
  const remember = await watchCodexFolderTrust({ accountCodexHome: accountHome, directory: params.directory });
  await writeFile(join(accountHome, 'config.toml'), `${before}${trust(params.asked, params.level)}`);
  await remember();
}

describe('watchCodexFolderTrust', () => {
  it('keeps the answer in the user\'s own config, as Codex wrote it, without touching anything else there', async () => {
    const repo = await folder('repo');
    const own = '# my settings\nmodel = "gpt-6.1-sol" # the good one\n';
    await writeFile(join(userHome, 'config.toml'), own);
    await answer({ directory: repo, asked: repo, level: 'untrusted' });
    expect(await userConfig()).toBe(`${own}\n${trust(repo, 'untrusted')}`);
  });

  it('makes the user\'s config when there is none, readable by the user only', async () => {
    const repo = await folder('repo');
    await answer({ directory: repo, asked: repo });
    expect(await userConfig()).toBe(trust(repo));
    expect((await stat(join(userHome, 'config.toml'))).mode & 0o777).toBe(0o600);
  });

  it('keeps a config that is a link a link', async () => {
    const repo = await folder('repo');
    await writeFile(join(root, 'dotfiles.toml'), 'model = "gpt-6.1-sol"\n');
    await symlink(join(root, 'dotfiles.toml'), join(userHome, 'config.toml'));
    await answer({ directory: repo, asked: repo });
    expect((await lstat(join(userHome, 'config.toml'))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(root, 'dotfiles.toml'), 'utf8')).toContain(trust(repo));
  });

  it('does not bring back a trust the user took away after the account\'s home was made', async () => {
    const repo = await folder('repo');
    await writeFile(join(userHome, 'config.toml'), 'model = "gpt-6.1-sol"\n');
    await writeFile(join(accountHome, 'config.toml'), trust(repo));
    await (await watchCodexFolderTrust({ accountCodexHome: accountHome, directory: repo }))();
    expect(await userConfig()).toBe('model = "gpt-6.1-sol"\n');
  });

  it('leaves the answer of another session of the account to that session', async () => {
    const [repo, other] = [await folder('repo'), await folder('other')];
    await answer({ directory: repo, asked: other });
    await expect(userConfig()).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('knows the repository Codex asks about for a subfolder and for a linked worktree', async () => {
    const repo = await folder('repo');
    git(repo, 'init', '-q');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'x');
    await mkdir(join(repo, 'packages'));
    git(repo, 'worktree', 'add', '-q', '--detach', join(root, 'work', 'linked'));
    await answer({ directory: join(repo, 'packages'), asked: repo });
    expect(await userConfig()).toBe(trust(repo));

    await rm(join(userHome, 'config.toml'));
    await answer({ directory: join(root, 'work', 'linked'), asked: repo });
    expect(await userConfig()).toBe(trust(repo));
  });

  it('does not take the folder a bare repository is in for the repository of its worktrees', async () => {
    const bare = await folder('bare.git');
    git(bare, 'init', '-q', '--bare');
    const seed = await folder('seed');
    git(seed, 'init', '-q');
    git(seed, 'commit', '-q', '--allow-empty', '-m', 'x');
    git(seed, 'push', '-q', bare, 'HEAD:refs/heads/main');
    git(bare, 'worktree', 'add', '-q', join(root, 'work', 'checkout'), 'main');
    await answer({ directory: join(root, 'work', 'checkout'), asked: join(root, 'work') });
    await expect(userConfig()).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('writes nothing when the account\'s config was not made from the user\'s', async () => {
    const repo = await folder('repo');
    const { configSourceHome: _from, ...own } = await readConnectedServiceStateSharingManifest(accountHome);
    await writeConnectedServiceStateSharingManifest(accountHome, own);
    await answer({ directory: repo, asked: repo });
    await expect(userConfig()).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('leaves a config it cannot add the answer to as it is', async () => {
    const repo = await folder('repo');
    for (const own of ['projects = { "/elsewhere" = { trust_level = "trusted" } }\n', 'model = \n']) {
      await writeFile(join(userHome, 'config.toml'), own);
      await answer({ directory: repo, asked: repo });
      expect(await userConfig()).toBe(own);
    }
  });
});

// Which folders an answer covers: `isFolderTrusted.test.ts`.
describe('isFolderTrustedInCodex', () => {
  it('lets a no for the folder itself stand against a yes for its repository', async () => {
    vi.stubEnv('CODEX_HOME', userHome);
    const repo = await folder('repo');
    git(repo, 'init', '-q');
    const [examples, downloads] = [await folder('repo/examples'), await folder('repo/downloads')];
    await writeFile(join(userHome, 'config.toml'), `${trust(repo)}\n${trust(downloads, 'untrusted')}`);
    await expect(isFolderTrustedInCodex(examples)).resolves.toBe(true);
    await expect(isFolderTrustedInCodex(downloads)).resolves.toBe(false);
  });
});
