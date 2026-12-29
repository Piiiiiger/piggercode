import type { ScmFileStatus, ScmStatusFiles } from '@/scm/scmStatusFiles';

export function buildAllRepositoryChangedFiles(
    scmStatusFiles: Pick<ScmStatusFiles, 'pendingFiles' | 'includedFiles'> | null
): ScmFileStatus[] {
    if (!scmStatusFiles) return [];
    const mergedByPath = new Map<string, ScmFileStatus>();
    for (const file of [...scmStatusFiles.pendingFiles, ...scmStatusFiles.includedFiles]) {
        if (!mergedByPath.has(file.fullPath)) {
            mergedByPath.set(file.fullPath, file);
        }
    }
    return Array.from(mergedByPath.values()).sort((a, b) => a.fullPath.localeCompare(b.fullPath));
}
