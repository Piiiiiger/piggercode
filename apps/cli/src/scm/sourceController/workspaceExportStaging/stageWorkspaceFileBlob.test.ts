import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createWorkspaceStagingRoot } from './createWorkspaceStagingRoot';

const tempRoots: string[] = [];
const blobDigest = 'sha256:1111111111111111111111111111111111111111111111111111111111111111';

async function makeTempDir(prefix: string): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), prefix));
    tempRoots.push(directory);
    return directory;
}

describe('stageWorkspaceFileBlob', () => {
    afterEach(async () => {
        await Promise.all(tempRoots.splice(0, tempRoots.length).map(async (directory) => await rm(directory, { recursive: true, force: true })));
    });

    it('stages blob bytes from a source file without requiring in-memory blob contents', async () => {
        const stagingRoot = await createWorkspaceStagingRoot({
            parentDirectory: await makeTempDir('workspace-staging-blob-file-'),
            stagingId: 'stage_blob_file',
        });
        const sourceDirectory = await makeTempDir('workspace-staging-blob-source-');
        const sourceFilePath = join(sourceDirectory, 'blob.txt');
        const content = Buffer.from('file-backed blob payload\n', 'utf8');
        await writeFile(sourceFilePath, content);

        const stageWorkspaceFileBlobModule = await import('./stageWorkspaceFileBlob') as Readonly<{
            stageWorkspaceFileBlobFromFile?: (params: Readonly<{
                stagingRoot: typeof stagingRoot;
                digest: string;
                sourceFilePath: string;
            }>) => Promise<Readonly<{ digest: string; filePath: string }>>;
        }>;

        expect(stageWorkspaceFileBlobModule.stageWorkspaceFileBlobFromFile).toBeTypeOf('function');
        const stagedBlob = await stageWorkspaceFileBlobModule.stageWorkspaceFileBlobFromFile!({
            stagingRoot,
            digest: blobDigest,
            sourceFilePath,
        });

        expect(stagedBlob.digest).toBe(blobDigest);
        await expect(readFile(stagedBlob.filePath)).resolves.toEqual(content);
    });
});
