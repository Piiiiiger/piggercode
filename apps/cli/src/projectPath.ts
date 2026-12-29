import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

import { pathBeforeNearestFolder } from '@/utils/path/pathBeforeNearestFolder';

export function projectPathFromModuleUrl(moduleUrl: string): string {
    const modulePath = fileURLToPath(moduleUrl);
    return pathBeforeNearestFolder(modulePath, ['src', 'dist', 'package-dist'])
        ?? resolve(dirname(modulePath), '..');
}

export function projectPath() {
    return projectPathFromModuleUrl(import.meta.url);
}
