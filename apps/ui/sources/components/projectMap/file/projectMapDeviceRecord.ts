import { getPersistenceStorage } from '@/sync/domains/state/persistence';

import type { ProjectMapTarget, ProjectMapVersion } from './projectMapFileAccess';

/**
 * What this device keeps about a project's map, so a change made elsewhere can be shown, and an edit that could
 * not be saved is still there, after the page was closed. The map itself is always the file in the project.
 */
export type ProjectMapDeviceRecord = Readonly<{
    /** The file when this device last read or wrote it; also the only version `unsaved` may be written over unasked. */
    seen: ProjectMapVersion | null;
    /** The version before a change made elsewhere, until it is put away. */
    earlier: string | null;
    /** An edit that is not in the file yet. */
    unsaved: string | null;
}>;

const NOTHING: ProjectMapDeviceRecord = { seen: null, earlier: null, unsaved: null };

export function isSameProjectMapDeviceRecord(a: ProjectMapDeviceRecord, b: ProjectMapDeviceRecord): boolean {
    return a.seen?.hash === b.seen?.hash && a.earlier === b.earlier && a.unsaved === b.unsaved;
}

function storageKey(target: ProjectMapTarget): string {
    return `project-map-v1:${JSON.stringify([target.serverId, target.machineId, target.folder])}`;
}

const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

export function readProjectMapDeviceRecord(target: ProjectMapTarget): ProjectMapDeviceRecord {
    const raw = getPersistenceStorage().getString(storageKey(target));
    if (!raw) return NOTHING;
    try {
        const value = JSON.parse(raw) as { seen?: { text?: unknown; hash?: unknown } | null; earlier?: unknown; unsaved?: unknown } | null;
        const text = textOrNull(value?.seen?.text);
        const hash = textOrNull(value?.seen?.hash);
        return {
            seen: text === null || hash === null ? null : { text, hash },
            earlier: textOrNull(value?.earlier),
            unsaved: textOrNull(value?.unsaved),
        };
    } catch {
        return NOTHING;
    }
}

/** A device without room for it goes without: the file in the project is written all the same. */
export function writeProjectMapDeviceRecord(target: ProjectMapTarget, record: ProjectMapDeviceRecord): void {
    try {
        const storage = getPersistenceStorage();
        if (record.seen === null && record.earlier === null && record.unsaved === null) storage.delete(storageKey(target));
        else storage.set(storageKey(target), JSON.stringify(record));
    } catch (error) {
        console.error('This device could not keep a copy of the project map', error);
    }
}
