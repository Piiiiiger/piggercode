import type { WorkspaceManifest } from '@piggercode/protocol/workspaces';

export type WorkspaceReplicationManifestDigestIndexEntry = Readonly<{
    relativePath: string;
    sizeBytes: number;
}>;

export function buildWorkspaceReplicationManifestDigestIndex(
    manifest: WorkspaceManifest,
): Map<string, WorkspaceReplicationManifestDigestIndexEntry> {
    const index = new Map<string, WorkspaceReplicationManifestDigestIndexEntry>();
    for (const entry of manifest.entries) {
        if (entry.kind !== 'file') continue;
        if (index.has(entry.digest)) continue;
        index.set(entry.digest, {
            relativePath: entry.relativePath,
            sizeBytes: entry.sizeBytes,
        });
    }
    return index;
}
