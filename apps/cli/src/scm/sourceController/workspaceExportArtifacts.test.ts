import { rm } from 'node:fs/promises';

import { afterEach, describe, expect, it } from 'vitest';

import {
    createScmSourceControllerWorkspaceExportArtifacts,
} from './workspaceExportArtifacts';

const tempRoots: string[] = [];

describe('sourceController workspace export artifacts', () => {
    afterEach(async () => {
        await Promise.all(tempRoots.splice(0, tempRoots.length).map((dir) => rm(dir, { recursive: true, force: true })));
    });

    it('clones the manifest and omits null source-controller metadata for manifest-only inputs', () => {
        const originalManifest = {
            entries: [{
                relativePath: 'README.md',
                kind: 'file' as const,
                digest: 'sha256:test',
                sizeBytes: 6,
                executable: false,
            }],
            fingerprint: 'sha256:test',
        };

        const artifacts = createScmSourceControllerWorkspaceExportArtifacts({
            manifest: originalManifest,
            sourceControllerMetadata: null,
        });

        originalManifest.entries[0] = {
            relativePath: 'CHANGED.md',
            kind: 'file',
            digest: 'sha256:changed',
            sizeBytes: 7,
            executable: true,
        };

        expect(artifacts.manifest).toEqual({
            entries: [{
                relativePath: 'README.md',
                kind: 'file',
                digest: 'sha256:test',
                sizeBytes: 6,
                executable: false,
            }],
            fingerprint: 'sha256:test',
        });
        expect(Object.keys(artifacts).sort()).toEqual(['manifest']);
        expect(artifacts).not.toHaveProperty('sourceControllerMetadata');
    });
});
