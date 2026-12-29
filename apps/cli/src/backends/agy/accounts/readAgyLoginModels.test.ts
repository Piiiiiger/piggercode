import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { hasUserNamespaces, skipWithout } from '@/testkit/machineNeeds';

import { agyCredentialDir, agyTokenPath } from './agyAccountNamespace';
import { readAgyLoginModels } from './readAgyLoginModels';

const dirs: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agy-models-test-'));
  dirs.push(dir);
  return dir;
}

/** agy (the boundary): `agy models` lists one model named by the token and the settings it finds in its home. */
async function fakeAgy(body = `printf 'model-%s\\tModel (%s)\\n' "$(cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token")" "$(cat "$HOME/.gemini/antigravity-cli/settings.json")"`) {
  const command = join(await tempDir(), 'agy');
  await writeFile(command, `#!/bin/sh\n[ "$1" = models ] || exit 3\n${body}\n`);
  await chmod(command, 0o755);
  return { command, args: [] };
}

async function home(token: string, settings: string): Promise<string> {
  const dir = await tempDir();
  await mkdir(join(dir, '.gemini', 'antigravity-cli'), { recursive: true });
  await mkdir(agyCredentialDir(dir), { recursive: true });
  await writeFile(agyTokenPath(dir), token);
  await writeFile(join(dir, '.gemini', 'antigravity-cli', 'settings.json'), settings);
  return dir;
}

const cannotRunHere = process.platform !== 'linux' || skipWithout({ 'user namespaces': hasUserNamespaces() });

describe('readAgyLoginModels', () => {
  it('asks agy in its own home on the default login', async () => {
    const realHomeDir = await home('mine', 'shared');
    await expect(readAgyLoginModels({
      login: { accountId: 'default', homeDir: null, entry: null },
      realHomeDir,
      accountsDir: await tempDir(),
      timeoutMs: 5_000,
      agy: await fakeAgy(),
    })).resolves.toEqual([{ id: 'model-mine', name: 'Model (shared)' }]);
  });

  it.skipIf(cannotRunHere)('asks on another login as a session there does: that login\'s token, the settings of agy\'s own home', async () => {
    const realHomeDir = await home('mine', 'shared');
    const accountsDir = await tempDir();
    const homeDir = await home('b', 'unused');
    execFileSync('ln', ['-s', homeDir, join(accountsDir, 'b')]);
    const read = { login: { accountId: 'b', homeDir, entry: null }, realHomeDir, accountsDir, timeoutMs: 5_000, agy: await fakeAgy() };
    await expect(readAgyLoginModels(read)).resolves.toEqual([{ id: 'model-b', name: 'Model (shared)' }]);
    // The login was removed meanwhile: nothing is read under its name.
    await rm(join(accountsDir, 'b'));
    await expect(readAgyLoginModels(read)).resolves.toBeNull();
  });

  it('answers null when agy lists nothing, fails or takes too long, and leaves no folder behind', async () => {
    const temp = await tempDir();
    vi.stubEnv('TMPDIR', temp);
    const realHomeDir = await home('mine', 'shared');
    const read = async (body: string, timeoutMs = 5_000) => await readAgyLoginModels({
      login: { accountId: 'default', homeDir: null, entry: null },
      realHomeDir,
      accountsDir: temp,
      timeoutMs,
      agy: await fakeAgy(body),
    });
    await expect(read('true')).resolves.toBeNull();
    await expect(read('exit 1')).resolves.toBeNull();
    await expect(read('exec sleep 30', 300)).resolves.toBeNull();
    expect((await readdir(temp)).filter((name) => !name.startsWith('agy-models-test-'))).toEqual([]);
  });
});
