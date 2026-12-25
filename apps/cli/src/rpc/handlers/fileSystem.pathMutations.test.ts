import { describe, expect, it } from 'vitest';
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { statSync } from 'node:fs';

import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { registerFileSystemHandlers } from './fileSystem';

type Handler = (data: any) => Promise<any>;

function createRpcHandlerManager(): { handlers: Map<string, Handler>; registerHandler: (method: string, handler: Handler) => void } {
  const handlers = new Map<string, Handler>();
  return {
    handlers,
    registerHandler(method, handler) {
      handlers.set(method, handler);
    },
  };
}

describe('filesystem path mutations', () => {
  it('statFile returns exists=false for missing paths', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-stat-'));
    try {
      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);

      const statFile = mgr.handlers.get(RPC_METHODS.STAT_FILE);
      if (!statFile) throw new Error('expected statFile handler');

      const result = await statFile({ path: 'missing.txt' });
      expect(result).toMatchObject({ success: true, exists: false });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('statFile returns file metadata for existing files', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-stat-'));
    try {
      writeFileSync(join(workspace, 'file.txt'), 'hello\n', 'utf8');

      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);

      const statFile = mgr.handlers.get(RPC_METHODS.STAT_FILE);
      if (!statFile) throw new Error('expected statFile handler');

      const result = await statFile({ path: 'file.txt' });
      expect(result).toMatchObject({ success: true, exists: true, kind: 'file' });
      expect(typeof result.sizeBytes).toBe('number');
      expect(typeof result.modifiedMs).toBe('number');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('renamePath creates parent dirs and supports overwriting', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-rename-'));
    try {
      writeFileSync(join(workspace, 'from.txt'), 'hello\n', 'utf8');
      writeFileSync(join(workspace, 'from2.txt'), 'hello2\n', 'utf8');
      writeFileSync(join(workspace, 'to.txt'), 'old\n', 'utf8');

      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);

      const renamePath = mgr.handlers.get(RPC_METHODS.RENAME_PATH);
      if (!renamePath) throw new Error('expected renamePath handler');

      const noOverwrite = await renamePath({ from: 'from.txt', to: 'to.txt', overwrite: false });
      expect(noOverwrite).toMatchObject({ success: false, failureReason: { code: 'path_exists' } });

      const missing = await renamePath({ from: 'missing.txt', to: 'elsewhere.txt', overwrite: false });
      expect(missing).toMatchObject({ success: false, failureReason: { code: 'path_missing' } });

      const overwrite = await renamePath({ from: 'from.txt', to: 'to.txt', overwrite: true });
      expect(overwrite).toMatchObject({ success: true });

      const nestedRename = await renamePath({ from: 'from2.txt', to: 'nested/to.txt', overwrite: false });
      expect(nestedRename).toMatchObject({ success: true });
      expect(statSync(join(workspace, 'nested', 'to.txt')).isFile()).toBe(true);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('deletePath refuses to delete directories without recursive=true', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-delete-'));
    try {
      mkdirSync(join(workspace, 'dir'), { recursive: true });
      writeFileSync(join(workspace, 'dir', 'file.txt'), 'hello\n', { encoding: 'utf8', flag: 'w' });

      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);

      const deletePath = mgr.handlers.get(RPC_METHODS.DELETE_PATH);
      if (!deletePath) throw new Error('expected deletePath handler');

      const refused = await deletePath({ path: 'dir', recursive: false });
      expect(refused).toMatchObject({ success: false });

      const removed = await deletePath({ path: 'dir', recursive: true });
      expect(removed).toMatchObject({ success: true });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('leaves a folder another computer shares here alone, and every folder that holds one', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-shared-'));
    try {
      mkdirSync(join(workspace, 'projects', 'app'), { recursive: true });
      mkdirSync(join(workspace, 'other'), { recursive: true });
      // The mount table as Linux gives it, with that computer's mount at projects/app.
      const mountinfo = `91 30 0:52 / ${join(workspace, 'projects', 'app')} rw,nosuid,nodev,relatime shared:2 - fuse.sshfs piggercode:laptop:app rw,user_id=1000,group_id=1000\n`;
      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace, {
        sharedFolders: { homeDir: workspace, readMountinfo: () => mountinfo },
      });
      const deletePath = mgr.handlers.get(RPC_METHODS.DELETE_PATH)!;
      const renamePath = mgr.handlers.get(RPC_METHODS.RENAME_PATH)!;

      const shared = join(workspace, 'projects', 'app');
      for (const [path, failureReason] of [
        ['projects/app', { code: 'path_is_shared', params: { path: shared, computer: 'laptop' } }],
        ['projects', { code: 'path_holds_shared', params: { path: join(workspace, 'projects'), shared, computer: 'laptop' } }],
      ] as const) {
        expect(await deletePath({ path, recursive: true })).toMatchObject({ success: false, failureReason });
        expect(await renamePath({ from: path, to: 'moved' })).toMatchObject({ success: false, failureReason });
      }
      expect(await renamePath({ from: 'other', to: 'projects', overwrite: true })).toMatchObject({ success: false });
      expect(statSync(join(workspace, 'projects', 'app')).isDirectory()).toBe(true);

      // Anything else changes as before.
      expect(await renamePath({ from: 'other', to: 'renamed' })).toMatchObject({ success: true });
      expect(await deletePath({ path: 'renamed', recursive: true })).toMatchObject({ success: true });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('knows them under a home reached through a symbolic link, by the path as given or as it resolves', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-shared-link-'));
    try {
      mkdirSync(join(workspace, 'real', 'projects', 'app'), { recursive: true });
      const real = realpathSync(join(workspace, 'real'));
      const home = join(workspace, 'home');
      symlinkSync(real, home);
      // The mount table names the real path.
      const mountinfo = `91 30 0:52 / ${join(real, 'projects', 'app')} rw,relatime - fuse.sshfs piggercode:laptop:app rw\n`;
      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, home, {
        sharedFolders: { homeDir: home, readMountinfo: () => mountinfo },
      });
      const deletePath = mgr.handlers.get(RPC_METHODS.DELETE_PATH)!;

      for (const path of [join(home, 'projects'), join(real, 'projects'), join(real, 'projects', 'app')]) {
        expect(await deletePath({ path, recursive: true })).toMatchObject({ success: false });
      }
      expect(statSync(join(real, 'projects', 'app')).isDirectory()).toBe(true);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('deletePath refuses to delete the workspace root', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-files-delete-root-'));
    try {
      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, workspace);

      const deletePath = mgr.handlers.get(RPC_METHODS.DELETE_PATH);
      if (!deletePath) throw new Error('expected deletePath handler');

      const result = await deletePath({ path: '.', recursive: true });
      expect(result).toMatchObject({ success: false });
      expect(String(result.error ?? '')).toContain('working directory root');
      expect(result.failureReason).toEqual({ code: 'path_is_working_folder' });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('protects every restricted root even when the default directory differs', async () => {
    const suiteDir = mkdtempSync(join(tmpdir(), 'happier-files-restricted-roots-'));
    const defaultDirectory = join(suiteDir, 'default');
    const allowedA = join(suiteDir, 'allowed-a');
    const allowedB = join(suiteDir, 'allowed-b');
    try {
      mkdirSync(defaultDirectory, { recursive: true });
      mkdirSync(allowedA, { recursive: true });
      mkdirSync(allowedB, { recursive: true });

      const mgr = createRpcHandlerManager();
      registerFileSystemHandlers(mgr as unknown as RpcHandlerManager, defaultDirectory, {
        accessPolicy: {
          kind: 'restrictedRoots',
          roots: [allowedA, allowedB],
        },
      });

      const deletePath = mgr.handlers.get(RPC_METHODS.DELETE_PATH);
      const renamePath = mgr.handlers.get(RPC_METHODS.RENAME_PATH);
      if (!deletePath || !renamePath) throw new Error('expected deletePath and renamePath handlers');

      const deleteResult = await deletePath({ path: allowedA, recursive: true });
      expect(deleteResult).toMatchObject({ success: false });
      expect(String(deleteResult.error ?? '')).toContain('working directory root');

      const renameResult = await renamePath({
        from: allowedB,
        to: join(allowedA, 'moved-root'),
        overwrite: false,
      });
      expect(renameResult).toMatchObject({ success: false });
      expect(String(renameResult.error ?? '')).toContain('working directory root');
      expect(renameResult.failureReason).toEqual({ code: 'path_is_working_folder' });
    } finally {
      rmSync(suiteDir, { recursive: true, force: true });
    }
  });
});
