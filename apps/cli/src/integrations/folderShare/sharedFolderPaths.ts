import { join, relative, sep } from 'node:path';

/**
 * A place in a shared folder as requests about it carry it (`scm.sharedFolder.read`, `sharedFolder.search`): relative
 * to the folder, `/`-separated, `.` for the folder itself. Each side names the folder by its own path (`folderRoot`)
 * and turns these into its own paths.
 */
export function toSharedFolderPath(folderRoot: string, path: string): string {
    return relative(folderRoot, path).split(sep).join('/') || '.';
}

/** The path under `folderRoot` that `folderPath` names; null for one that does not plainly stay inside the folder. */
export function fromSharedFolderPath(folderRoot: string, folderPath: string): string | null {
    if (folderPath === '.') return folderRoot;
    const segments = folderPath.split('/');
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..' || segment.includes('\0'))) {
        return null;
    }
    return join(folderRoot, ...segments);
}
