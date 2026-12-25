import { randomUUID } from 'crypto';
import { rm, stat } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, join } from 'path';

import { configuration } from '@/configuration';
import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { authorizeFilesystemPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
import { refusedFileOperation, type FileOperationFailure } from '@/rpc/handlers/fileSystem/fileOperationFailure';

import type { DownloadTransferSource } from './downloadTransferSource';
import { buildZipArchive } from '../download/buildZipArchive';
import {
    isServerRoutedTransferOverSizeLimit,
    SESSION_RPC_FILE_TRANSFER_SIZE_LIMIT_ERROR,
} from '../policy/sessionRpcTransferPolicy';

export type WorkspaceFileDownloadSource = DownloadTransferSource;

type WorkspaceFileDownloadSourceResult =
    | Readonly<{ success: true; source: WorkspaceFileDownloadSource }>
    | FileOperationFailure;

function createTempDownloadZipPath(): string {
    return join(tmpdir(), 'piggercode', 'file-zips', `${randomUUID()}.zip`);
}

export async function resolveWorkspaceFileDownloadSource(input: Readonly<{
    workingDirectory: string;
    accessPolicy?: FilesystemAccessPolicy;
    path: unknown;
    asZip: unknown;
    additionalAllowedReadDirs?: readonly string[];
    sessionRpcTransferMaxBytes?: number | null;
}>): Promise<WorkspaceFileDownloadSourceResult> {
    const path = typeof input.path === 'string' ? input.path : '';
    const asZip = Boolean(input.asZip);
    if (!path) {
        return refusedFileOperation('Missing path');
    }

    const validation = await authorizeFilesystemPath({
        targetPath: path,
        defaultDirectory: input.workingDirectory,
        accessPolicy: input.accessPolicy ?? { kind: 'osUser' },
        additionalAllowedDirs: input.additionalAllowedReadDirs,
    });
    if (!validation.valid) {
        return refusedFileOperation(validation.error, validation.failureReason);
    }

    if (!asZip) {
        const sourceStats = await stat(validation.resolvedPath);
        if (!sourceStats.isFile()) {
            return refusedFileOperation('Download is only supported for files');
        }
        if (isServerRoutedTransferOverSizeLimit(sourceStats.size, input.sessionRpcTransferMaxBytes ?? null)) {
            return refusedFileOperation(SESSION_RPC_FILE_TRANSFER_SIZE_LIMIT_ERROR, { code: 'file_too_large' });
        }
        if (sourceStats.size > configuration.filesDownloadMaxFileBytes) {
            return refusedFileOperation('File exceeds download size limit', { code: 'file_too_large' });
        }

        return {
            success: true,
            source: {
                filePath: validation.resolvedPath,
                deleteFileOnClose: false,
                sizeBytes: sourceStats.size,
                name: basename(validation.resolvedPath),
            },
        };
    }

    const zipPath = createTempDownloadZipPath();
    try {
        await buildZipArchive({
            sourcePath: validation.resolvedPath,
            zipPath,
            excludedTopLevelDirs: configuration.filesZipExcludedTopLevelDirs,
            maxEntryCount: configuration.filesZipMaxEntryCount,
            maxTotalBytes: configuration.filesZipMaxTotalBytes,
            maxOutputBytes: configuration.filesDownloadMaxFileBytes,
        });

        const zipStats = await stat(zipPath);
        if (isServerRoutedTransferOverSizeLimit(zipStats.size, input.sessionRpcTransferMaxBytes ?? null)) {
            await rm(zipPath, { force: true });
            return refusedFileOperation(SESSION_RPC_FILE_TRANSFER_SIZE_LIMIT_ERROR, { code: 'archive_too_large' });
        }
        if (zipStats.size > configuration.filesDownloadMaxFileBytes) {
            await rm(zipPath, { force: true });
            return refusedFileOperation('Zip exceeds download size limit', { code: 'archive_too_large' });
        }

        return {
            success: true,
            source: {
                filePath: zipPath,
                deleteFileOnClose: true,
                sizeBytes: zipStats.size,
                name: `${basename(validation.resolvedPath)}.zip`,
            },
        };
    } catch (error) {
        await rm(zipPath, { force: true }).catch(() => undefined);
        throw error;
    }
}
