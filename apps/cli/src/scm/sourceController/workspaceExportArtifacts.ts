import type { WorkspaceManifest } from '@piggercode/protocol';

import type { ScmSourceControllerWorkspaceTransferMetadata } from './workspaceTransfer';
import type { WorkspaceExportTransferEntry } from './workspaceExportPackaging/workspaceExportTransferEntry';

export type ScmSourceControllerWorkspaceExportArtifacts = Readonly<{
    manifest: WorkspaceManifest;
    sourceControllerMetadata?: ScmSourceControllerWorkspaceTransferMetadata;
}>;

export type ScmSourceControllerWorkspaceExportTransferEntry = WorkspaceExportTransferEntry;

export function cloneScmSourceControllerWorkspaceExportManifest(
    manifest: ScmSourceControllerWorkspaceExportArtifacts['manifest'],
): ScmSourceControllerWorkspaceExportArtifacts['manifest'] {
    return {
        entries: manifest.entries.map((entry) => ({ ...entry })),
        fingerprint: manifest.fingerprint,
    };
}

export function createScmSourceControllerWorkspaceExportArtifacts(input: Readonly<{
    manifest: ScmSourceControllerWorkspaceExportArtifacts['manifest'];
    sourceControllerMetadata?: ScmSourceControllerWorkspaceTransferMetadata | null;
}>): ScmSourceControllerWorkspaceExportArtifacts {
    return {
        manifest: cloneScmSourceControllerWorkspaceExportManifest(input.manifest),
        ...(input.sourceControllerMetadata ? { sourceControllerMetadata: input.sourceControllerMetadata } : {}),
    };
}
