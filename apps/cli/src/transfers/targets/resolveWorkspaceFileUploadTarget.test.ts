import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { SESSION_RPC_FILE_TRANSFER_SIZE_LIMIT_ERROR } from '../policy/sessionRpcTransferPolicy';
import { resolveWorkspaceFileUploadTarget } from './resolveWorkspaceFileUploadTarget';

const createdPaths = new Set<string>();

function createWorkspace(): string {
    const workspace = mkdtempSync(join(tmpdir(), 'happier-transfer-upload-target-'));
    createdPaths.add(workspace);
    return workspace;
}

afterEach(() => {
    for (const path of createdPaths) {
        rmSync(path, { recursive: true, force: true });
    }
    createdPaths.clear();
});

describe('resolveWorkspaceFileUploadTarget', () => {
    it('refuses an upload where a computer shares a folder here while that computer is not connected', async () => {
        // A real home whose authorized_keys lets the computer "laptop" mount a folder at ~/code; nothing is mounted there.
        const home = createWorkspace();
        mkdirSync(join(home, '.ssh'));
        writeFileSync(join(home, '.ssh', 'authorized_keys'), `restrict,command="'/opt/piggercode' 'machine' 'shared-folders' 'serve' '--label' 'laptop' '--place' 'code'" `
            + 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAJVPx8qobM6cn2cdoT1VJ30fi/QBW/E9V0nQAWskEj9 piggercode-shared-folders:machine-1\n');
        const previousHome = process.env.HOME;
        process.env.HOME = home;
        try {
            const result = await resolveWorkspaceFileUploadTarget({
                workingDirectory: home,
                path: join(home, 'code', 'photo.png'),
                sizeBytes: 5,
                overwrite: false,
            });
            expect(result).toMatchObject({ success: false });
            expect(String((result as { error?: string }).error)).toContain('laptop');
        } finally {
            process.env.HOME = previousHome;
        }
    });

    it('allows absolute upload destinations outside the default directory by default', async () => {
        const workspace = createWorkspace();
        const outside = createWorkspace();

        expect(
            await resolveWorkspaceFileUploadTarget({
                workingDirectory: workspace,
                path: join(outside, 'file.txt'),
                sizeBytes: 5,
                overwrite: false,
            }),
        ).toMatchObject({
            success: true,
            target: {
                destPath: join(outside, 'file.txt'),
            },
        });
    });

    it('returns the resolved workspace destination with validated size and overwrite state', async () => {
        const workspace = createWorkspace();

        expect(
            await resolveWorkspaceFileUploadTarget({
                workingDirectory: workspace,
                path: 'nested/file.txt',
                sizeBytes: 5,
                overwrite: true,
            }),
        ).toMatchObject({
            success: true,
            target: {
                destDisplayPath: 'nested/file.txt',
                expectedSizeBytes: 5,
                overwrite: true,
            },
        });
        const result = await resolveWorkspaceFileUploadTarget({
            workingDirectory: workspace,
            path: 'nested/file.txt',
            sizeBytes: 5,
            overwrite: true,
        });
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.target.destPath.endsWith('/nested/file.txt')).toBe(true);
            expect(result.target.destPath).toContain('happier-transfer-upload-target-');
        }
    });

    it('allows configured extra write directories outside the workspace root', async () => {
        const workspace = createWorkspace();
        const extraRoot = createWorkspace();
        const allowedDir = join(extraRoot, 'attachments');
        mkdirSync(allowedDir, { recursive: true });

        expect(
            await resolveWorkspaceFileUploadTarget({
                workingDirectory: workspace,
                path: join(allowedDir, 'message.txt'),
                sizeBytes: 5,
                overwrite: false,
                accessPolicy: { kind: 'restrictedRoots', roots: [workspace] },
                additionalAllowedWriteDirs: [allowedDir],
            }),
        ).toMatchObject({
            success: true,
            target: {
                destPath: join(allowedDir, 'message.txt'),
                destDisplayPath: join(allowedDir, 'message.txt'),
                expectedSizeBytes: 5,
                overwrite: false,
            },
        });
    });

    it('rejects absolute upload destinations outside configured restricted roots', async () => {
        const workspace = createWorkspace();
        const outside = createWorkspace();

        const result = await resolveWorkspaceFileUploadTarget({
            workingDirectory: workspace,
            path: join(outside, 'file.txt'),
            sizeBytes: 5,
            overwrite: false,
            accessPolicy: { kind: 'restrictedRoots', roots: [workspace] },
        });

        expect(result).toMatchObject({ success: false });
        expect(String((result as { error?: string }).error ?? '')).toContain('outside the allowed directories');
    });

    it('returns a finalizer that materializes the staged upload into the resolved destination', async () => {
        const workspace = createWorkspace();
        const stagedPath = join(workspace, '.staged-upload');
        writeFileSync(stagedPath, 'hello\n', 'utf8');

        const result = await resolveWorkspaceFileUploadTarget({
            workingDirectory: workspace,
            path: 'nested/file.txt',
            sizeBytes: 6,
            overwrite: false,
        });

        expect(result.success).toBe(true);
        if (!result.success) {
            return;
        }

        const finalizeUpload = (
            result.target as {
                finalizeUpload?: (input: Readonly<{ tempPath: string; sizeBytes: number; sha256: string }>) => Promise<{
                    path: string;
                    sizeBytes: number;
                }>;
            }
        ).finalizeUpload;

        expect(typeof finalizeUpload).toBe('function');

        const finalized = await finalizeUpload?.({
            tempPath: stagedPath,
            sizeBytes: 6,
            sha256: 'hash-1',
        });

        expect(finalized).toEqual({
            success: true,
            path: 'nested/file.txt',
            sizeBytes: 6,
        });
        expect(readFileSync(join(workspace, 'nested', 'file.txt'), 'utf8')).toBe('hello\n');
    });

    it('fails closed when the selected session-routed size limit is exceeded', async () => {
        const workspace = createWorkspace();

        expect(
            await resolveWorkspaceFileUploadTarget({
                workingDirectory: workspace,
                path: 'large.bin',
                sizeBytes: 5,
                overwrite: false,
                sessionRpcTransferMaxBytes: 4,
            }),
        ).toEqual({
            success: false,
            error: SESSION_RPC_FILE_TRANSFER_SIZE_LIMIT_ERROR,
            failureReason: { code: 'file_too_large' },
        });
    });

    it('rejects invalid size values before path validation', async () => {
        const workspace = createWorkspace();

        expect(
            await resolveWorkspaceFileUploadTarget({
                workingDirectory: workspace,
                path: 'file.txt',
                sizeBytes: -1,
                overwrite: false,
            }),
        ).toEqual({
            success: false,
            error: 'Invalid sizeBytes',
        });
    });
});
