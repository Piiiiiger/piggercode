import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isConnectedServiceAccountHome } from './isConnectedServiceAccountHome';

describe('isConnectedServiceAccountHome', () => {
  let root: string;
  let activeServerDir: string;
  let accountHome: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'account-home-')));
    activeServerDir = join(root, 'server');
    accountHome = join(activeServerDir, 'daemon', 'connected-services', 'homes', 'openai', 'work', 'codex', 'codex-home');
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const isAccountHome = async (path: string, serverDir = activeServerDir) => (
    await isConnectedServiceAccountHome({ activeServerDir: serverDir, path })
  );

  it('knows an account\'s folder by its path, before it exists', async () => {
    expect(await isAccountHome(accountHome)).toBe(true);
  });

  it('knows it through a link, and when the server folder itself is reached through one', async () => {
    await mkdir(accountHome, { recursive: true });
    await symlink(accountHome, join(root, 'linked-home'), 'dir');
    await symlink(activeServerDir, join(root, 'linked-server'), 'dir');

    expect(await isAccountHome(join(root, 'linked-home'))).toBe(true);
    expect(await isAccountHome(accountHome, join(root, 'linked-server'))).toBe(true);
  });

  it('takes no folder of the user for one', async () => {
    await mkdir(accountHome, { recursive: true });
    await mkdir(join(root, '.codex'));

    expect(await isAccountHome(join(root, '.codex'))).toBe(false);
    expect(await isAccountHome(join(root, 'missing'))).toBe(false);
    expect(await isAccountHome(join(activeServerDir, 'daemon', 'connected-services', 'homes-of-mine'))).toBe(false);
  });
});
