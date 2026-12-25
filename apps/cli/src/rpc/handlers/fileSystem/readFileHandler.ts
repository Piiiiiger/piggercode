import { readFile, stat } from 'fs/promises';

import { configuration } from '@/configuration';
import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { logger } from '@/ui/logger';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

import type { FilesystemAccessPolicy } from './accessPolicy/filesystemAccessPolicy';
import { authorizeFilesystemPath } from './accessPolicy/filesystemPathAuthorization';
import { failedFileOperation, refusedFileOperation, type FileOperationFailure } from './fileOperationFailure';

type ReadFileRequest = Readonly<{ path: string }>;

type ReadFileResponse =
  | Readonly<{ success: true; content: string }>
  | FileOperationFailure;

export function registerReadFileHandler(
  rpcHandlerManager: RpcHandlerRegistrar,
  deps: Readonly<{
    defaultDirectory: string;
    accessPolicy: FilesystemAccessPolicy;
    getAdditionalAllowedReadDirs: () => ReadonlyArray<string>;
  }>,
): void {
  rpcHandlerManager.registerHandler<ReadFileRequest, ReadFileResponse>(RPC_METHODS.READ_FILE, async (data) => {
    const path = typeof data?.path === 'string' ? data.path : '';
    logger.debug('Read file request:', path);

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
      if (stats.isDirectory()) {
        return refusedFileOperation('Path is a directory', { code: 'path_is_folder' });
      }
      if (stats.size > configuration.filesReadMaxBytes) {
        return refusedFileOperation('File is too large to read', { code: 'file_too_large' });
      }

      const buffer = await readFile(validation.resolvedPath);
      return { success: true, content: buffer.toString('base64') };
    } catch (error) {
      logger.debug('Failed to read file:', error);
      return failedFileOperation(error, 'Failed to read file');
    }
  });
}
