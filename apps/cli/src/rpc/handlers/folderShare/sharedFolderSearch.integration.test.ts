import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { SharedFolderSearch } from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import type { ComputerShares } from '@/integrations/folderShare/computerShares';
import { updateSettings } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';

import { registerFolderShareHandlers } from './registerFolderShareHandlers';

const packaged = vi.hoisted(() => ({ missing: false }));
vi.mock('@/runtime/assets/resolveCliRuntimeAssetPath', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/runtime/assets/resolveCliRuntimeAssetPath')>();
  return {
    ...original,
    resolveCliRuntimeAssetPath: (...segments: string[]) =>
      packaged.missing ? '/not/here/rg' : original.resolveCliRuntimeAssetPath(...segments),
  };
});

const homeScope = createEnvKeyScope(['HOME', 'USERPROFILE']);
const homes: string[] = [];

afterEach(() => {
  packaged.missing = false;
  homeScope.restore();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

type Ask = (request: unknown, signal?: AbortSignal) => Promise<unknown>;

/** The daemon's answer to `sharedFolder.search`. */
function searchHandler(): Ask {
  const rpcHandlerManager = new RpcHandlerManager({
    scopePrefix: 'mac-1',
    encryptionKey: new Uint8Array(32),
    encryptionVariant: 'legacy',
  });
  const shares: ComputerShares = {
    start: async () => {},
    list: async () => ({ shares: [] }),
    add: async () => ({ ok: true, shares: [] }),
    remove: async () => ({ ok: true, shares: [] }),
    stop: () => {},
  };
  registerFolderShareHandlers({ rpcHandlerManager, machineId: 'mac-1', machineName: 'mac', credentials: null, shares });
  return async (request, signal) =>
    await rpcHandlerManager.invokeLocal(RPC_METHODS.SHARED_FOLDER_SEARCH, request, signal ? { signal } : undefined);
}

/** The computer: a home that shares its folder `code`, with the project `code/app` in it. */
async function onComputer(
  files: Readonly<Record<string, string>>,
  run: (computer: Readonly<{
    home: string;
    ask: Ask;
    search: (search: Partial<SharedFolderSearch> & Readonly<{ kind?: 'text' | 'files' }>, signal?: AbortSignal) => Promise<unknown>;
  }>) => Promise<void>,
  options: Readonly<{ remoteCommandsEnabled?: boolean }> = {},
): Promise<void> {
  await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-search-' }, async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'piggercode-shared-search-home-')));
    homes.push(home);
    homeScope.patch({ HOME: home, USERPROFILE: home });
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(home, name)), { recursive: true });
      writeFileSync(join(home, name), text);
    }
    await updateSettings((current) => ({
      ...current,
      remoteCommandsEnabled: options.remoteCommandsEnabled ?? true,
      sharedFolders: [{ folder: 'code', serverMachineId: 'vm-1' }],
    }));
    const ask = searchHandler();
    await run({
      home,
      ask,
      search: (search, signal) => ask({
        folder: 'code',
        path: 'app',
        search: { kind: 'text', pattern: 'needle', in: '.', globs: [], leaveOut: [], ...search },
      }, signal),
    });
  });
}

describe.skipIf(process.platform === 'win32')('a search the server asks for in a folder this computer shares', () => {
  it('finds text and files in the project, without its git data and what git ignores', async () => {
    await onComputer({
      'code/app/.git/config': 'needle in git\n',
      'code/app/.gitignore': 'built\n',
      'code/app/.github/ci.yml': 'one\nneedle in ci\n',
      'code/app/built/out.js': 'needle built\n',
      'code/app/src/a.ts': 'const x = 1;\n// needle\nconst y = 2;\n',
      'code/other/b.ts': 'needle elsewhere\n',
    }, async ({ search }) => {
      expect(await search({})).toEqual({ success: true, text: '.github/ci.yml\n2:needle in ci\n\nsrc/a.ts\n2:// needle\n' });
      expect(await search({ context: 1, in: 'src' })).toEqual({
        success: true, text: 'src/a.ts\n1-const x = 1;\n2:// needle\n3-const y = 2;\n',
      });
      expect(await search({ filesOnly: true, globs: ['.git/config', '*.ts'] })).toEqual({ success: true, text: 'src/a.ts\n' });
      expect(await search({ kind: 'files', globs: ['*.ts'] })).toEqual({ success: true, text: 'src/a.ts\n' });
      expect(await search({ pattern: 'NEEDLE', ignoreCase: true, in: 'src/a.ts' })).toEqual({ success: true, text: 'src/a.ts\n2:// needle\n' });
      expect(await search({ pattern: 'x = 1;$' })).toEqual({ success: true, text: 'src/a.ts\n1:const x = 1;\n' });
      expect(await search({ pattern: 'x = 1;$', literal: true })).toEqual({ success: true, text: 'Nothing found.' });
    });
  });

  it('shows nothing of what the agent may not read, whatever it asks for', async () => {
    await onComputer({
      'code/app/a.txt': 'needle\n',
      'code/app/secrets/deep/key.txt': 'needle\n',
      'code/app/lib/Secrets/key.txt': 'needle\n',
      'code/app/lib/[id].txt': 'needle\n',
      'code/app/lib/i.txt': 'needle\n',
    }, async ({ home, search }) => {
      symlinkSync(join(home, 'code/app/secrets'), join(home, 'code/app/shown'));
      const leaveOut = ['/**/secrets', '/lib/\\[id\\].txt'];

      expect(await search({ filesOnly: true, leaveOut })).toEqual({ success: true, text: 'a.txt\nlib/i.txt\n' });
      for (const asked of [
        { globs: ['secrets/**', '**/*.txt'], in: 'secrets' },
        { in: 'secrets/deep' },
        { in: 'secrets/deep/key.txt' },
        { in: 'shown' },
        { in: 'shown/deep/key.txt' },
        { in: 'lib/[id].txt' },
        { in: 'lib/Secrets' },
      ]) {
        expect(await search({ ...asked, leaveOut }), JSON.stringify(asked)).toEqual({ success: true, text: 'Nothing found.' });
        expect(await search({ kind: 'files', ...asked, leaveOut }), JSON.stringify(asked)).toEqual({ success: true, text: 'Nothing found.' });
      }
    });
  });

  it('looks into one file by its exact name, also one that git ignores', async () => {
    await onComputer({
      'code/app/.gitignore': '*.log\n',
      'code/app/x/a [1]{b}!#*?.log': 'needle\n',
      'code/app/x/a 1.log': 'needle\n',
    }, async ({ search }) => {
      expect(await search({ in: 'x/a [1]{b}!#*?.log' })).toEqual({ success: true, text: 'x/a [1]{b}!#*?.log\n1:needle\n' });
    });
  });

  it('is refused outside the project, and while remote commands are off or for a folder not shared', async () => {
    const files = { 'code/app/a.txt': 'needle\n', 'code/other/b.txt': 'needle\n', 'private/c.txt': 'needle\n' };
    await onComputer(files, async ({ home, ask, search }) => {
      symlinkSync(join(home, 'code/other'), join(home, 'code/app/sister'));
      const outside = { success: false, error: 'That path leads out of the project.' };

      expect(await search({ in: 'sister' })).toEqual(outside);
      expect(await search({ in: '../other' })).toEqual(outside);
      expect(await search({ in: '/etc' })).toEqual(outside);
      expect(await search({ in: 'gone' })).toEqual({ success: false, error: 'There is no such file or folder in the project.' });
      expect(await ask({
        folder: 'private', path: '.', search: { kind: 'files', in: '.', globs: [], leaveOut: [] },
      })).toMatchObject({ success: false, error: 'The computer does not share that folder with this server any more.' });
    });
    await onComputer(files, async ({ search }) => {
      expect(await search({})).toMatchObject({ success: false, error: expect.stringContaining('Remote commands are turned off') });
    }, { remoteCommandsEnabled: false });
  });

  it('says so when there is more than an answer holds, and ends it at a whole line', async () => {
    const line = `needle ${'x'.repeat(93)}`;
    await onComputer({ 'code/app/big.txt': `${line}\n`.repeat(2_000) }, async ({ search }) => {
      const { text } = await search({}) as { text: string };
      const [matches = '', note] = text.split('\n\n');

      expect(note).toMatch(/^\(More was found than fits here\./u);
      expect(matches.split('\n').length).toBeGreaterThan(300);
      expect(matches.split('\n').at(-1)).toMatch(new RegExp(`^\\d+:${line}$`, 'u'));
    });
  });

  it('says why a search was not carried out', async () => {
    await onComputer({ 'code/app/a.txt': 'needle\n' }, async ({ search }) => {
      expect(await search({ pattern: 'needle(' })).toMatchObject({ success: false, error: expect.stringContaining('unclosed group') });
      expect(await search({ leaveOut: ['/a{b'] })).toMatchObject({ success: false, error: expect.stringContaining('unclosed alternate group') });
      expect(await search({}, AbortSignal.abort())).toMatchObject({ success: false, error: expect.stringContaining('cancelled') });
      packaged.missing = true;
      expect(await search({})).toEqual({ success: false, error: expect.stringMatching(/^The search program did not start/u) });
    });
  });
});
