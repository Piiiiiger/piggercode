import { configuration } from '@/configuration';
import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { authorizeFilesystemPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
import { refusedFileOperation, type FileOperationFailure } from '@/rpc/handlers/fileSystem/fileOperationFailure';

import {
    isServerRoutedTransferOverSizeLimit,
    SESSION_RPC_FILE_TRANSFER_SIZE_LIMIT_ERROR,
} from '../policy/sessionRpcTransferPolicy';
import { finalizeWorkspaceFileUpload } from './finalizeWorkspaceFileUpload';
import type { UploadTransferTarget } from './uploadTransferTarget';

export type WorkspaceFileUploadTarget = UploadTransferTarget & Readonly<{
    destPath: string;
}>;

type WorkspaceFileUploadTargetResult =
    | Readonly<{ success: true; target: WorkspaceFileUploadTarget }>
    | FileOperationFailure;

function normalizeSizeBytes(value: unknown): number | null {
    const raw = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(raw)) return null;
    const sizeBytes = Math.floor(raw);
    if (sizeBytes < 0) return null;
    return sizeBytes;
}

export async function resolveWorkspaceFileUploadTarget(input: Readonly<{
    workingDirectory: string;
    accessPolicy?: FilesystemAccessPolicy;
    path: unknown;
    sizeBytes: unknown;
    overwrite: unknown;
    /** Keep an existing file and store the upload as `name (2).ext`, `name (3).ext`, ... instead. */
    renameIfExists?: boolean;
    additionalAllowedWriteDirs?: readonly string[];
    sessionRpcTransferMaxBytes?: number | null;
}>): Promise<WorkspaceFileUploadTargetResult> {
    const path = typeof input.path === 'string' ? input.path : '';
    const sizeBytes = normalizeSizeBytes(input.sizeBytes);
    const overwrite = Boolean(input.overwrite);

    if (!path) {
        return refusedFileOperation('Missing path');
    }
    if (sizeBytes === null) {
        return refusedFileOperation('Invalid sizeBytes');
    }
    if (isServerRoutedTransferOverSizeLimit(sizeBytes, input.sessionRpcTransferMaxBytes ?? null)) {
        return refusedFileOperation(SESSION_RPC_FILE_TRANSFER_SIZE_LIMIT_ERROR, { code: 'file_too_large' });
    }
    if (sizeBytes > configuration.filesUploadMaxFileBytes) {
        return refusedFileOperation('File exceeds upload size limit', { code: 'file_too_large' });
    }

    const validation = await authorizeFilesystemPath({
        targetPath: path,
        defaultDirectory: input.workingDirectory,
        accessPolicy: input.accessPolicy ?? { kind: 'osUser' },
        additionalAllowedDirs: input.additionalAllowedWriteDirs,
    });
    if (!validation.valid) {
        return refusedFileOperation(validation.error, validation.failureReason);
    }
    const destPath = validation.resolvedPath;

    return {
        success: true,
        target: {
            destPath,
            destDisplayPath: path,
            expectedSizeBytes: sizeBytes,
            overwrite,
            finalizeUpload: async ({ tempPath, sizeBytes: finalizedSizeBytes }) =>
                await finalizeWorkspaceFileUpload({
                    tempPath,
                    destPath,
                    destDisplayPath: path,
                    overwrite,
                    renameIfExists: input.renameIfExists === true,
                    sizeBytes: finalizedSizeBytes,
                }),
        },
    };
}
