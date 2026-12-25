import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RPC_METHODS } from '@piggercode/protocol/rpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';

// The operating system is the boundary here: a mount table that names ~/code as a folder the computer
// "laptop" shares, and file system calls that wait for ever on anything in it, as they do on a mount whose
// computer is asleep. Every other call is the real one.
const share = vi.hoisted(() => ({ path: '', touched: [] as string[], tableReads: 0, written: [] as { destroyed: boolean }[] }));

function waitsInTheShare<T extends Record<string, unknown>>(actual: T): T {
  const wrapped: Record<string, unknown> = { ...actual };
  const isIn = (path: string) => path === share.path || path.startsWith(`${share.path}/`);
  // A call that follows a link ends up where the link leads.
  const inShare = (name: string, path: unknown) => {
    if (share.path === '' || typeof path !== 'string' || !path.startsWith('/')) return false;
    if (isIn(path) || /^(lstat|readlink)/.test(name)) return isIn(path);
    try {
      return isIn(process.getBuiltinModule('node:fs').realpathSync(path));
    } catch {
      return false;
    }
  };
  for (const [name, original] of Object.entries(actual)) {
    if (typeof original !== 'function' || !/^[a-z]/.test(name)) continue;
    const call = original as (...args: unknown[]) => unknown;
    wrapped[name] = Object.assign((...args: unknown[]) => {
      if (name === 'readFileSync' && args[0] === '/proc/self/mountinfo') {
        share.tableReads += 1;
        return share.path ? `91 30 0:52 / ${share.path} rw - fuse.sshfs piggercode:laptop:code rw\n` : '';
      }
      const inIt = args.find((arg) => inShare(name, arg));
      if (inIt === undefined) {
        const result = call(...args);
        if (name === 'createWriteStream') share.written.push(result as { destroyed: boolean });
        return result;
      }
      share.touched.push(`${name} ${String(inIt)}`);
      if (name.endsWith('Sync')) throw new Error(`${name} would hold the whole process`);
      return new Promise(() => {});
    }, original);
  }
  return { ...wrapped, default: wrapped } as unknown as T;
}

vi.mock('node:fs', async (importOriginal) => waitsInTheShare(await importOriginal<typeof import('node:fs')>()));
vi.mock('fs', async (importOriginal) => waitsInTheShare(await importOriginal<typeof import('fs')>()));
vi.mock('node:fs/promises', async (importOriginal) => waitsInTheShare(await importOriginal<typeof import('node:fs/promises')>()));
vi.mock('fs/promises', async (importOriginal) => waitsInTheShare(await importOriginal<typeof import('fs/promises')>()));

import { registerDifftasticHandler } from './difftastic';
import { registerFileSystemHandlers } from './fileSystem';
import type { FilesystemAccessPolicy } from './fileSystem/accessPolicy/filesystemAccessPolicy';
import { registerMachineFileBrowserHandlers } from './machineFileBrowser/registerMachineFileBrowserHandlers';
import { registerRipgrepHandler } from './ripgrep';
import { registerWorkspaceAnchorHandlers } from './workspaceAnchors/registerWorkspaceAnchorHandlers';
import { registerWorkspaceFaviconHandlers } from './workspaceFavicon/registerWorkspaceFaviconHandlers';
import { registerMachineMcpServersRpcHandlers } from '@/api/machine/rpcHandlers.mcpServers';
import { registerMachinePromptAssetsRpcHandlers } from '@/api/machine/rpcHandlers.promptAssets';
import { createPromptAssetAdapterRegistry } from '@/promptAssets/createPromptAssetAdapterRegistry';
import { resolvePromptAssetDownloadSource } from '@/transfers/targets/resolvePromptAssetDownloadSource';
import { resolveWorkspaceFileDownloadSource } from '@/transfers/targets/resolveWorkspaceFileDownloadSource';

type Handler = (data: unknown) => Promise<unknown>;

const AWAY = /a folder the computer laptop shares here, and that computer is not answering now/;
const AWAY_REASON = { code: 'shared_folder_unavailable', params: { path: '~/code', computer: 'laptop' } };

describe('requests about a folder another computer shares here, while that computer does not answer', () => {
  let home: string;

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'piggercode-share-away-')));
    mkdirSync(join(home, 'code', 'app'), { recursive: true });
    mkdirSync(join(home, 'plain'));
    writeFileSync(join(home, 'plain', 'a.txt'), 'a');
    // What `stat` says of a mount whose connection is gone (the folder itself is asked through a separate `stat`).
    mkdirSync(join(home, 'bin'));
    writeFileSync(join(home, 'bin', 'stat'), '#!/bin/sh\necho "stat: cannot statx \'$2\': Transport endpoint is not connected" >&2\nexit 1\n');
    chmodSync(join(home, 'bin', 'stat'), 0o755);
    vi.stubEnv('HOME', home);
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, '.claude'));
    vi.stubEnv('PATH', `${join(home, 'bin')}:${process.env.PATH ?? ''}`);
    share.path = join(home, 'code');
    share.touched = [];
    share.written = [];
  });

  afterEach(() => {
    share.path = '';
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  /** The daemon's handlers for files and folders, as `ApiMachineClient` registers them. */
  function handlersFor(defaultDirectory: string, accessPolicy: FilesystemAccessPolicy = { kind: 'osUser' }) {
    const handlers = new Map<string, Handler>();
    const manager = { registerHandler: (method: string, handler: Handler) => { handlers.set(method, handler); } } as unknown as RpcHandlerManager;
    registerFileSystemHandlers(manager, defaultDirectory, { accessPolicy });
    registerRipgrepHandler(manager, defaultDirectory, { accessPolicy });
    registerDifftasticHandler(manager, defaultDirectory, { accessPolicy });
    registerWorkspaceFaviconHandlers(manager, { defaultDirectory, accessPolicy });
    registerWorkspaceAnchorHandlers(manager, { defaultDirectory, accessPolicy });
    registerMachineFileBrowserHandlers({ rpcHandlerManager: manager, accessPolicy });
    registerMachinePromptAssetsRpcHandlers({ rpcHandlerManager: manager });
    registerMachineMcpServersRpcHandlers({ rpcHandlerManager: manager });
    return async (method: string, request: unknown) => await handlers.get(method)!(request);
  }

  it.each([
    [RPC_METHODS.READ_FILE, () => ({ path: 'code/app/notes.md' })],
    [RPC_METHODS.STAT_FILE, () => ({ path: 'code/app/notes.md' })],
    [RPC_METHODS.WRITE_FILE, () => ({ path: 'code/app/notes.md', content: '' })],
    [RPC_METHODS.LIST_DIRECTORY, () => ({ path: 'code/app' })],
    [RPC_METHODS.GET_DIRECTORY_TREE, () => ({ path: 'code/app', maxDepth: 1 })],
    [RPC_METHODS.CREATE_DIRECTORY, () => ({ path: 'code/app/new' })],
    [RPC_METHODS.DELETE_PATH, () => ({ path: 'code/app/notes.md' })],
    [RPC_METHODS.RENAME_PATH, () => ({ from: 'code/app/notes.md', to: 'plain/notes.md' })],
    [RPC_METHODS.RENAME_PATH, () => ({ from: 'plain/a.txt', to: 'code/app/a.txt' })],
    [RPC_METHODS.RIPGREP, () => ({ args: ['--files'], cwd: 'code/app' })],
    [RPC_METHODS.DIFFTASTIC, () => ({ args: ['--version'], cwd: 'code/app' })],
    [RPC_METHODS.WORKSPACE_FAVICON_RESOLVE, () => ({ workspacePath: join(home, 'code', 'app') })],
    [RPC_METHODS.WORKSPACE_ANCHORS_RESOLVE, () => ({ workspacePath: join(home, 'code', 'app'), comments: [] })],
    [RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY, () => ({ path: join(home, 'code', 'app') })],
  ])('%s answers which computer is away, touching nothing in its folder', async (method, request) => {
    const result = await handlersFor(home)(method, request());

    expect(result).toMatchObject({ error: expect.stringMatching(AWAY) });
    expect(share.touched).toEqual([]);
  });

  it.each([RPC_METHODS.RIPGREP, RPC_METHODS.DIFFTASTIC])('%s starts nothing in it when it is the default directory', async (method) => {
    const result = await handlersFor(join(home, 'code', 'app'))(method, { args: ['--version'] });

    expect(result).toMatchObject({ success: false, error: expect.stringMatching(AWAY) });
  });

  it.each([
    [RPC_METHODS.READ_FILE, () => ({ path: 'code/app/notes.md' })],
    [RPC_METHODS.STAT_FILE, () => ({ path: 'code/app/notes.md' })],
    [RPC_METHODS.WRITE_FILE, () => ({ path: 'code/app/notes.md', content: '' })],
    [RPC_METHODS.LIST_DIRECTORY, () => ({ path: 'code/app' })],
    [RPC_METHODS.GET_DIRECTORY_TREE, () => ({ path: 'code/app', maxDepth: 1 })],
    [RPC_METHODS.CREATE_DIRECTORY, () => ({ path: 'code/app/new' })],
    [RPC_METHODS.DELETE_PATH, () => ({ path: 'code/app/notes.md' })],
    [RPC_METHODS.RENAME_PATH, () => ({ from: 'code/app/notes.md', to: 'plain/notes.md' })],
    [RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY, () => ({ path: join(home, 'code', 'app') })],
  ])('%s gives the app the reason to say in its own language', async (method, request) => {
    expect(await handlersFor(home)(method, request())).toMatchObject({ failureReason: AWAY_REASON });
  });

  it('lists the folder that holds it, the shared folder by its name only', async () => {
    const call = handlersFor(home);
    execFileSync('ln', ['-s', share.path, join(home, 'link')]);

    const listed = await call(RPC_METHODS.LIST_DIRECTORY, { path: home }) as { entries: unknown[] };
    expect(listed.entries).toContainEqual({ name: 'code', type: 'directory', size: undefined, modified: undefined });
    expect(listed.entries).toContainEqual({ name: 'plain', type: 'directory', size: expect.any(Number), modified: expect.any(Number) });
    expect(listed.entries).toContainEqual(expect.objectContaining({ name: 'link', type: 'other' }));
    const browsed = await call(RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY, { path: home });
    expect(browsed).toMatchObject({ ok: true, entries: expect.arrayContaining([expect.objectContaining({ name: 'code', type: 'directory' })]) });
    const { tree } = await call(RPC_METHODS.GET_DIRECTORY_TREE, { path: home, maxDepth: 3 }) as { tree: { children: unknown[] } };
    expect(tree.children).toContainEqual({ name: 'code', path: join(home, 'code'), type: 'directory' });
    expect(share.touched).toEqual([]);
  });

  it('downloads nothing from it, and no archive of a folder that holds it', async () => {
    const source = { workingDirectory: home, asZip: false };

    expect(await resolveWorkspaceFileDownloadSource({ ...source, path: 'code/app/notes.md' }))
      .toMatchObject({ success: false, error: expect.stringMatching(AWAY), failureReason: AWAY_REASON });
    await expect(resolveWorkspaceFileDownloadSource({ ...source, path: home, asZip: true }))
      .rejects.toMatchObject({ message: expect.stringMatching(AWAY), failureReason: AWAY_REASON });
    expect(share.written).toEqual([expect.objectContaining({ destroyed: true })]);
    expect(share.touched).toEqual([]);
  });

  it('reads no project prompts or skills in it', async () => {
    const project = { assetTypeId: 'agents.skill', scope: 'project', directory: join(home, 'code', 'app') } as const;
    const call = handlersFor(home);

    expect(await call(RPC_METHODS.DAEMON_PROMPT_ASSETS_DISCOVER, project)).toMatchObject({ ok: false, error: expect.stringMatching(AWAY) });
    expect(await call(RPC_METHODS.DAEMON_PROMPT_ASSETS_DELETE, { ...project, externalRef: { name: 'reviewer' } })).toMatchObject({ ok: false, errorCode: 'access_denied', error: expect.stringMatching(AWAY) });
    expect(await resolvePromptAssetDownloadSource({
      adapterRegistry: createPromptAssetAdapterRegistry({ homedir: () => home }),
      request: { ...project, externalRef: { name: 'reviewer' } },
    })).toMatchObject({ success: false, error: expect.stringMatching(AWAY) });
    expect(share.touched).toEqual([]);
  });

  it('lists the MCP servers of this user, and says why those of a project in it are missing', async () => {
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ mcpServers: { mine: { command: 'mine' } } }));
    const directory = join(home, 'code', 'app');

    const result = await handlersFor(home)(RPC_METHODS.DAEMON_MCP_SERVERS_DETECT, { machineId: 'm', directory, providers: ['claude'] });

    expect(result).toEqual({
      ok: true,
      servers: [expect.objectContaining({ name: 'mine' })],
      warnings: [{ provider: 'claude', code: 'read_failed', path: directory, detail: expect.stringMatching(AWAY), failureReason: AWAY_REASON }],
    });
    expect(share.touched).toEqual([]);
  });

  it('says that the folder itself is another computer\'s when it is to be deleted', async () => {
    const result = await handlersFor(home)(RPC_METHODS.DELETE_PATH, { path: 'code', recursive: true });

    expect(result).toMatchObject({ success: false, error: expect.stringContaining('stop sharing it from that computer first') });
  });

  describe('with access limited to some folders, one of them in it', () => {
    const restricted = () => handlersFor(home, { kind: 'restrictedRoots', roots: [join(home, 'plain'), join(home, 'code', 'app')] });

    it('serves the folders of this machine', async () => {
      const call = restricted();

      expect(await call(RPC_METHODS.READ_FILE, { path: join(home, 'plain', 'a.txt') })).toMatchObject({ success: true });
      expect(await call(RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY, { path: join(home, 'plain') })).toMatchObject({ ok: true });
      expect(await call(RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS, {})).toMatchObject({ ok: true, roots: [{ path: join(home, 'plain') }, { path: join(home, 'code', 'app') }] });
      expect(await call(RPC_METHODS.WORKSPACE_FAVICON_RESOLVE, { workspacePath: join(home, 'plain') })).toMatchObject({ success: true });
      expect(await call(RPC_METHODS.DELETE_PATH, { path: join(home, 'plain', 'a.txt') })).toEqual({ success: true });
      expect(share.touched).toEqual([]);
    });

    it('reads what is shared here no more often for many allowed folders than for one', async () => {
      const reads = async (folders: number, method: string, request: unknown) => {
        const roots = Array.from({ length: folders }, (_, index) => join(home, `folder-${index}`));
        const call = handlersFor(home, { kind: 'restrictedRoots', roots: [join(home, 'plain'), ...roots] });
        share.tableReads = 0;
        await call(method, request);
        return share.tableReads;
      };

      for (const [method, request] of [
        [RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS, {}],
        [RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY, { path: join(home, 'plain') }],
        [RPC_METHODS.WORKSPACE_FAVICON_RESOLVE, { workspacePath: join(home, 'plain') }],
        [RPC_METHODS.DELETE_PATH, { path: join(home, 'plain', 'missing.txt') }],
      ] as const) {
        expect(await reads(20, method, request)).toBe(await reads(1, method, request));
      }
    });

    it('names the computer only for a path the limits allow', async () => {
      const call = restricted();

      expect(await call(RPC_METHODS.READ_FILE, { path: join(home, 'code', 'app', 'notes.md') })).toMatchObject({ error: expect.stringMatching(AWAY) });
      for (const method of [RPC_METHODS.READ_FILE, RPC_METHODS.WRITE_FILE, RPC_METHODS.CREATE_DIRECTORY, RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY]) {
        const refused = await call(method, { path: join(home, 'code', 'other'), content: '' }) as { error: string };
        expect(refused.error).toMatch(/outside the allowed/);
        expect(refused).toMatchObject({ failureReason: { code: 'path_outside_allowed' } });
        expect(JSON.stringify(refused)).not.toContain('laptop');
      }
      expect(share.touched).toEqual([]);
    });
  });
});
