import { getPersistenceStorage } from '@/sync/domains/state/persistence';

import type { ProjectMapTarget, ProjectMapVersion } from './projectMapFileAccess';

/**
 * What this device keeps about a project's map, so a change made elsewhere can be shown, and an edit that could
 * not be saved is still there, after the page was closed. The map itself is always the file in the project.
 */
export type ProjectMapDeviceRecord = Readonly<{
    /** The file when this device last read or wrote it; also the only version `unsaved` and `draft` may be written over unasked. */
    seen: ProjectMapVersion | null;
    /** Versions that are not in the file any more, newest first, until the user puts them away. */
    earlier: readonly ProjectMapEarlierVersion[];
    /** An edit that is not in the file yet. */
    unsaved: string | null;
    /** The map's text as the user was changing it, not applied yet. */
    draft: string | null;
}>;

export type ProjectMapEarlierVersion = Readonly<{
    text: string;
    /** With something the user wrote that never got into the file, or was given up for the version there. */
    isOwn: boolean;
}>;

const NOTHING: ProjectMapDeviceRecord = { seen: null, earlier: [], unsaved: null, draft: null };

export function isSameProjectMapDeviceRecord(a: ProjectMapDeviceRecord, b: ProjectMapDeviceRecord): boolean {
    return a.seen?.hash === b.seen?.hash && a.unsaved === b.unsaved && a.draft === b.draft && a.earlier.length === b.earlier.length
        && a.earlier.every(({ text, isOwn }, index) => text === b.earlier[index]?.text && isOwn === b.earlier[index]?.isOwn);
}

function storageKey(target: ProjectMapTarget): string {
    return `project-map-v1:${JSON.stringify([target.serverId, target.machineId, target.folder])}`;
}

const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function readEarlier(value: unknown): readonly ProjectMapEarlierVersion[] {
    if (typeof value === 'string') return [{ text: value, isOwn: false }]; // what app 0.3.93 kept
    if (!Array.isArray(value)) return [];
    return value.flatMap((one: Partial<Record<keyof ProjectMapEarlierVersion, unknown>> | null) => (
        typeof one?.text === 'string' ? [{ text: one.text, isOwn: one.isOwn === true }] : []
    ));
}

export function readProjectMapDeviceRecord(target: ProjectMapTarget): ProjectMapDeviceRecord {
    const raw = getPersistenceStorage().getString(storageKey(target));
    if (!raw) return NOTHING;
    try {
        const value = JSON.parse(raw) as Partial<Record<keyof ProjectMapDeviceRecord, unknown>> & { seen?: { text?: unknown; hash?: unknown } | null } | null;
        const text = textOrNull(value?.seen?.text);
        const hash = textOrNull(value?.seen?.hash);
        return {
            seen: text === null || hash === null ? null : { text, hash },
            earlier: readEarlier(value?.earlier),
            unsaved: textOrNull(value?.unsaved),
            draft: textOrNull(value?.draft),
        };
    } catch {
        return NOTHING;
    }
}

/** A device without room for it goes without: the file in the project is written all the same. */
export function writeProjectMapDeviceRecord(target: ProjectMapTarget, record: ProjectMapDeviceRecord): void {
    try {
        const storage = getPersistenceStorage();
        if (isSameProjectMapDeviceRecord(record, NOTHING)) storage.delete(storageKey(target));
        else storage.set(storageKey(target), JSON.stringify(record));
    } catch (error) {
        console.error('This device could not keep a copy of the project map', error);
    }
}
