import { homedir } from 'node:os';
import { mkdir, rename, rm, stat } from 'fs/promises';
import { dirname, join, relative } from 'path';

import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import {
  isWithin,
  listSharedFolderMounts,
  readMountinfoIfAny,
  realHomeOf,
  type SharedFolderMount,
} from '@/integrations/folderShare/sharedFolderMounts';
import { readSharedFolders } from '@/integrations/folderShare/sharedFolderHealth';
import { logger } from '@/ui/logger';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

import type { FilesystemAccessPolicy } from './accessPolicy/filesystemAccessPolicy';
import { resolveFilesystemPolicyProtectedRoots } from './accessPolicy/filesystemAccessPolicy';
import {
  authorizeFilesystemPath,
  resolveRealPathForAuthorization,
  type FilesystemPathAuthorizationResult,
} from './accessPolicy/filesystemPathAuthorization';
import { failedFileOperation, refusedFileOperation, type FileOperationFailure } from './fileOperationFailure';

type StatFileRequest = Readonly<{ path: string }>;
type StatFileResponse =
  | Readonly<{
      success: true;
      exists: boolean;
      kind?: 'file' | 'directory' | 'other';
      sizeBytes?: number;
      modifiedMs?: number;
    }>
  | FileOperationFailure;

type RenamePathRequest = Readonly<{ from: string; to: string; overwrite?: boolean }>;
type RenamePathResponse = Readonly<{ success: true }> | FileOperationFailure;

type DeletePathRequest = Readonly<{ path: string; recursive?: boolean }>;
type DeletePathResponse = Readonly<{ success: true }> | FileOperationFailure;

type RefusedPath = Extract<FilesystemPathAuthorizationResult, { valid: false }>;

/**
 * Why deleting, renaming or replacing `path` would act on another computer's files: it is a folder that
 * computer shares here (`listSharedFolderMounts`), or it holds one, and the change would reach through
 * the mount. Null when neither.
 */
function sharedFolderRefusal(path: string, mounts: readonly SharedFolderMount[]): RefusedPath | null {
  const shared = mounts.find((mount) => isWithin(mount.path, path));
  if (!shared) return null;
  const computer = shared.label;
  return shared.path === path
    ? {
        valid: false,
        error: `${path} is a folder the computer ${computer} shares here; stop sharing it from that computer first`,
        failureReason: { code: 'path_is_shared', params: { path, computer } },
      }
    : {
        valid: false,
        error: `${path} holds ${shared.path}, a folder the computer ${computer} shares here; stop sharing it from that computer first`,
        failureReason: { code: 'path_holds_shared', params: { path, shared: shared.path, computer } },
      };
}

async function isRootPath(resolvedPath: string, protectedRoots: readonly string[]): Promise<boolean> {
  const sharedFolders = readSharedFolders();
  const [target, ...roots] = await Promise.all(
    [resolvedPath, ...protectedRoots].map((path) => resolveRealPathForAuthorization(path, process.platform, sharedFolders)),
  );
  return roots.some((root) => target === root);
}

export function registerPathMutationHandlers(
  rpcHandlerManager: RpcHandlerRegistrar,
  deps: Readonly<{
    defaultDirectory: string;
    accessPolicy: FilesystemAccessPolicy;
    getAdditionalAllowedReadDirs: () => ReadonlyArray<string>;
    getAdditionalAllowedWriteDirs: () => ReadonlyArray<string>;
    /** Where the folders other computers share here are read: this home and the OS's mount table by default. */
    sharedFolders?: Readonly<{ homeDir: string; readMountinfo: () => string }>;
  }>,
): void {
  const sharedFolders = deps.sharedFolders ?? { homeDir: homedir(), readMountinfo: readMountinfoIfAny };
  // Checked before anything resolves or stats the path, which through a dropped connection's mount
  // would wait until that connection ends: as given first, then as it resolves, against the mounts as
  // the mount table names them, and only while something is shared here.
  const sharedFolderRefusalAt = async (resolvedPath: string): Promise<RefusedPath | null> => {
    const mounts = listSharedFolderMounts(sharedFolders.homeDir, sharedFolders.readMountinfo());
    if (mounts.length === 0) return null;
    const realHome = realHomeOf(sharedFolders.homeDir);
    const asMounted = realHome === sharedFolders.homeDir
      ? mounts
      : mounts.map((mount) => ({ ...mount, path: join(realHome, relative(sharedFolders.homeDir, mount.path)) }));
    // As given, spelled through the home or as the mount table names it, before anything resolves it.
    const asGiven = sharedFolderRefusal(resolvedPath, mounts) ?? sharedFolderRefusal(resolvedPath, asMounted);
    // Inside a shared folder nothing here is at stake (shared folders never nest).
    if (asGiven || [...mounts, ...asMounted].some((mount) => isWithin(resolvedPath, mount.path))) return asGiven;
    return sharedFolderRefusal(await resolveRealPathForAuthorization(resolvedPath, process.platform), asMounted);
  };
  /**
   * The path a change may act on. A shared folder itself is refused for what it is, also while its computer is away:
   * coming back later would not help.
   */
  const authorizeChange = async (path: string): Promise<FilesystemPathAuthorizationResult> => {
    const authorized = await authorizeFilesystemPath({
      targetPath: path,
      defaultDirectory: deps.defaultDirectory,
      accessPolicy: deps.accessPolicy,
      additionalAllowedDirs: deps.getAdditionalAllowedWriteDirs(),
    });
    const target = authorized.valid ? authorized.resolvedPath : authorized.awayPath;
    return (target === undefined ? null : await sharedFolderRefusalAt(target)) ?? authorized;
  };
  const protectedRoots = resolveFilesystemPolicyProtectedRoots({
    defaultDirectory: deps.defaultDirectory,
    accessPolicy: deps.accessPolicy,
  });

  rpcHandlerManager.registerHandler<StatFileRequest, StatFileResponse>(RPC_METHODS.STAT_FILE, async (data) => {
    const path = typeof data?.path === 'string' ? data.path : '';
    logger.debug('Stat file request:', path);

    const validation = await authorizeFilesystemPath({
      targetPath: path,
      defaultDirectory: deps.defaultDirectory,
      accessPolicy: deps.accessPolicy,
      additionalAllowedDirs: deps.getAdditionalAllowedReadDirs(),
    });
    if (!validation.valid) {
      return refusedFileOperation(validation.error, validation.failureReason);
    }

    try {
      const stats = await stat(validation.resolvedPath);
      const kind = stats.isDirectory() ? 'directory' : stats.isFile() ? 'file' : 'other';
      return {
        success: true,
        exists: true,
        kind,
        sizeBytes: stats.size,
        modifiedMs: stats.mtime.getTime(),
      };
    } catch (error) {
      const nodeError = error as NodeJS.ErrnoException;
      if (nodeError.code === 'ENOENT') {
        return { success: true, exists: false };
      }
      return failedFileOperation(error, 'Failed to stat path');
    }
  });

  rpcHandlerManager.registerHandler<RenamePathRequest, RenamePathResponse>(RPC_METHODS.RENAME_PATH, async (data) => {
    const from = typeof data?.from === 'string' ? data.from : '';
    const to = typeof data?.to === 'string' ? data.to : '';
    const overwrite = Boolean(data?.overwrite);
    logger.debug('Rename path request:', from, '->', to);

    const fromValidation = await authorizeChange(from);
    const toValidation = await authorizeChange(to);
    if (!fromValidation.valid) {
      return refusedFileOperation(fromValidation.error, fromValidation.failureReason);
    }
    if (!toValidation.valid) {
      return refusedFileOperation(toValidation.error, toValidation.failureReason);
    }

    if (await isRootPath(fromValidation.resolvedPath, protectedRoots)) {
      return refusedFileOperation('Cannot rename the working directory root', { code: 'path_is_working_folder' });
    }
    if (await isRootPath(toValidation.resolvedPath, protectedRoots)) {
      return refusedFileOperation('Cannot rename into the working directory root', { code: 'path_is_working_folder' });
    }

    try {
      const destExists = await stat(toValidation.resolvedPath).then(() => true).catch((e: any) => e?.code !== 'ENOENT');
      if (destExists) {
        if (!overwrite) {
          return refusedFileOperation('Destination already exists', { code: 'path_exists' });
        }
        await rm(toValidation.resolvedPath, { recursive: true, force: true });
      }

      await mkdir(dirname(toValidation.resolvedPath), { recursive: true });
      await rename(fromValidation.resolvedPath, toValidation.resolvedPath);
      return { success: true };
    } catch (error) {
      return failedFileOperation(error, 'Failed to rename path');
    }
  });

  rpcHandlerManager.registerHandler<DeletePathRequest, DeletePathResponse>(RPC_METHODS.DELETE_PATH, async (data) => {
    const path = typeof data?.path === 'string' ? data.path : '';
    const recursive = Boolean(data?.recursive);
    logger.debug('Delete path request:', path, 'recursive:', recursive);

    const validation = await authorizeChange(path);
    if (!validation.valid) {
      return refusedFileOperation(validation.error, validation.failureReason);
    }

    if (await isRootPath(validation.resolvedPath, protectedRoots)) {
      return refusedFileOperation('Cannot delete the working directory root', { code: 'path_is_working_folder' });
    }

    try {
      const stats = await stat(validation.resolvedPath);
      if (stats.isDirectory() && !recursive) {
        return refusedFileOperation('Refusing to delete a directory without recursive=true', { code: 'path_is_folder' });
      }

      await rm(validation.resolvedPath, { recursive: true, force: true });
      return { success: true };
    } catch (error) {
      const nodeError = error as NodeJS.ErrnoException;
      if (nodeError.code === 'ENOENT') {
        return { success: true };
      }
      return failedFileOperation(error, 'Failed to delete path');
    }
  });
}
