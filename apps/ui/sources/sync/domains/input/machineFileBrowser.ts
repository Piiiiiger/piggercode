import type { FailureReasonWire } from '@piggercode/protocol';

import {
    machineFilesystemListDirectory,
    machineFilesystemListRoots,
} from '@/sync/ops/machineFileBrowser';

import { sortDirectoryEntries } from './sortDirectoryEntries';
import { warmInFlight } from './warmInFlight';

export type MachineFileBrowserRoot = Readonly<{
    id: string;
    label: string;
    path: string;
    /** A folder one of the user's computers shares with this machine, mounted there now. */
    sharedFolder?: Readonly<{ folder: string; computerMachineId?: string; computerLabel?: string }>;
}>;

export type MachineFileBrowserEntry = Readonly<{
    name: string;
    path: string;
    type: 'file' | 'directory';
    sizeBytes?: number;
    modifiedMs?: number;
}>;

type ListingRefusal = Readonly<{ ok: false; error: string; failureReason?: FailureReasonWire }>;

type ListMachineFileBrowserRootsResult =
    | { ok: true; roots: MachineFileBrowserRoot[] }
    | ListingRefusal;

type ListMachineFileBrowserDirectoryEntriesResult =
    | { ok: true; entries: MachineFileBrowserEntry[]; truncated: boolean }
    | ListingRefusal;

type CachedDirectoryEntries = Readonly<{
    entries: MachineFileBrowserEntry[];
    truncated: boolean;
}>;

/** A directory as its readers see it: the last listing, whether a listing is running, and the last failure. */
export type MachineFileBrowserDirectoryState = Readonly<{
    entries: ReadonlyArray<MachineFileBrowserEntry> | null;
    truncated: boolean;
    loading: boolean;
    error: string | null;
}>;

const rootsCache = new Map<string, MachineFileBrowserRoot[]>();
const directoryEntriesCache = new Map<string, CachedDirectoryEntries>();
const rootsWarmInFlight = new Map<string, Promise<ListMachineFileBrowserRootsResult>>();
const directoryWarmInFlight = new Map<string, Promise<ListMachineFileBrowserDirectoryEntriesResult>>();
const directoryLoadingCounts = new Map<string, number>();
const directoryErrors = new Map<string, string>();
const directoryRevalidateInFlight = new Set<string>();
// A revalidation sent before a newer listing of its directory started, or before cached listings were cleared
// (a folder deleted or renamed), answers for an older state and is dropped.
const directoryListingStarts = new Map<string, number>();
let directoryClearEpoch = 0;
const directoryListeners = new Set<() => void>();
let directoriesVersion = 0;

function notifyDirectoryListeners(): void {
    directoriesVersion += 1;
    for (const listener of [...directoryListeners]) listener();
}

/** Changes whenever a subscriber of {@link subscribeMachineFileBrowserDirectories} would be called. */
export function getMachineFileBrowserDirectoriesVersion(): number {
    return directoriesVersion;
}

/** Called whenever a directory starts or finishes listing, fails, or leaves the cache, and when a machine's roots arrive. */
export function subscribeMachineFileBrowserDirectories(listener: () => void): () => void {
    directoryListeners.add(listener);
    return () => {
        directoryListeners.delete(listener);
    };
}

function getRootsCacheKey(machineId: string, serverId?: string | null): string {
    return `${serverId ?? ''}:${machineId}`;
}

function getDirectoryCacheKey(machineId: string, directoryPath: string, includeFiles: boolean, serverId?: string | null): string {
    return `${serverId ?? ''}:${machineId}:${includeFiles ? 'all' : 'dirs'}:${directoryPath}`;
}

function readMachineIdFromRootsCacheKey(key: string): string {
    return key.split(':', 2)[1] ?? '';
}

function readMachineIdFromDirectoryCacheKey(key: string): string {
    return key.split(':', 3)[1] ?? '';
}

export function getCachedMachineFileBrowserRoots(input: { machineId: string; serverId?: string | null }): MachineFileBrowserRoot[] | null {
    const cached = rootsCache.get(getRootsCacheKey(input.machineId, input.serverId));
    return cached ? cached.slice() : null;
}

export function clearCachedMachineFileBrowserRoots(input: { machineId: string; serverId?: string | null }): void {
    if (typeof input.serverId === 'string' || input.serverId === null) {
        const key = getRootsCacheKey(input.machineId, input.serverId);
        rootsCache.delete(key);
        rootsWarmInFlight.delete(key);
        return;
    }
    for (const key of rootsCache.keys()) {
        if (readMachineIdFromRootsCacheKey(key) === input.machineId) {
            rootsCache.delete(key);
        }
    }
    for (const key of rootsWarmInFlight.keys()) {
        if (readMachineIdFromRootsCacheKey(key) === input.machineId) {
            rootsWarmInFlight.delete(key);
        }
    }
}

export function getCachedMachineFileBrowserEntries(input: {
    machineId: string;
    directoryPath: string;
    includeFiles?: boolean;
    serverId?: string | null;
}): MachineFileBrowserEntry[] | null {
    const key = getDirectoryCacheKey(input.machineId, input.directoryPath, input.includeFiles !== false, input.serverId);
    const cached = directoryEntriesCache.get(key);
    return cached ? cached.entries.slice() : null;
}

export function getCachedMachineFileBrowserDirectoryMetadata(input: {
    machineId: string;
    directoryPath: string;
    includeFiles?: boolean;
    serverId?: string | null;
}): Readonly<{ truncated: boolean }> | null {
    const key = getDirectoryCacheKey(input.machineId, input.directoryPath, input.includeFiles !== false, input.serverId);
    const cached = directoryEntriesCache.get(key);
    return cached ? { truncated: cached.truncated } : null;
}

/** Null until the directory is first listed. */
export function getMachineFileBrowserDirectoryState(input: {
    machineId: string;
    directoryPath: string;
    includeFiles?: boolean;
    serverId?: string | null;
}): MachineFileBrowserDirectoryState | null {
    const key = getDirectoryCacheKey(input.machineId, input.directoryPath, input.includeFiles !== false, input.serverId);
    const cached = directoryEntriesCache.get(key) ?? null;
    const loading = (directoryLoadingCounts.get(key) ?? 0) > 0;
    const error = directoryErrors.get(key) ?? null;
    if (!cached && !loading && error === null) return null;
    return { entries: cached ? cached.entries : null, truncated: cached?.truncated === true, loading, error };
}

export function clearCachedMachineFileBrowserEntries(input: {
    machineId: string;
    directoryPath?: string | null;
    serverId?: string | null;
}): void {
    directoryClearEpoch += 1;
    const serverPrefix = typeof input.serverId === 'string' || input.serverId === null ? `${input.serverId ?? ''}:${input.machineId}:` : null;
    const directoryPath = typeof input.directoryPath === 'string' ? input.directoryPath : null;
    if (directoryPath != null) {
        for (const key of new Set([...directoryEntriesCache.keys(), ...directoryErrors.keys()])) {
            const matchesScope = serverPrefix ? key.startsWith(serverPrefix) : readMachineIdFromDirectoryCacheKey(key) === input.machineId;
            if (matchesScope && key.endsWith(`:${directoryPath}`)) {
                directoryEntriesCache.delete(key);
                directoryWarmInFlight.delete(key);
                directoryErrors.delete(key);
            }
        }
        notifyDirectoryListeners();
        return;
    }

    for (const key of directoryEntriesCache.keys()) {
        const matchesScope = serverPrefix ? key.startsWith(serverPrefix) : readMachineIdFromDirectoryCacheKey(key) === input.machineId;
        if (matchesScope) {
            directoryEntriesCache.delete(key);
        }
    }
    for (const key of directoryWarmInFlight.keys()) {
        const matchesScope = serverPrefix ? key.startsWith(serverPrefix) : readMachineIdFromDirectoryCacheKey(key) === input.machineId;
        if (matchesScope) {
            directoryWarmInFlight.delete(key);
        }
    }
    for (const key of [...directoryErrors.keys()]) {
        const matchesScope = serverPrefix ? key.startsWith(serverPrefix) : readMachineIdFromDirectoryCacheKey(key) === input.machineId;
        if (matchesScope) {
            directoryErrors.delete(key);
        }
    }
    notifyDirectoryListeners();
}

function setCachedMachineFileBrowserRoots(input: {
    machineId: string;
    serverId?: string | null;
    roots: MachineFileBrowserRoot[];
}): void {
    const key = getRootsCacheKey(input.machineId, input.serverId);
    const unchanged = JSON.stringify(rootsCache.get(key) ?? null) === JSON.stringify(input.roots);
    rootsCache.set(key, input.roots.slice());
    // Readers of the directories also read the roots (the explorer's shared folders): they hear of a change.
    if (!unchanged) notifyDirectoryListeners();
}

function setCachedMachineFileBrowserEntries(input: {
    machineId: string;
    directoryPath: string;
    includeFiles: boolean;
    serverId?: string | null;
    entries: MachineFileBrowserEntry[];
    truncated: boolean;
}): void {
    directoryEntriesCache.set(
        getDirectoryCacheKey(input.machineId, input.directoryPath, input.includeFiles, input.serverId),
        {
            entries: input.entries.slice(),
            truncated: input.truncated,
        },
    );
}

export async function listMachineFileBrowserRoots(input: {
    machineId: string;
    serverId?: string | null;
}): Promise<ListMachineFileBrowserRootsResult> {
    const response = await machineFilesystemListRoots(input.machineId, { serverId: input.serverId });
    if (!response.ok) {
        return toListingRefusal(response);
    }

    const roots = response.roots
        .filter((root): root is MachineFileBrowserRoot => {
            return !!root
                && typeof root.id === 'string'
                && typeof root.label === 'string'
                && typeof root.path === 'string'
                && root.id.trim().length > 0
                && root.label.trim().length > 0
                && root.path.trim().length > 0;
        })
        .map((root) => ({
            id: root.id.trim(),
            label: root.label.trim(),
            path: root.path.trim(),
            ...(root.sharedFolder ? {
                sharedFolder: {
                    folder: root.sharedFolder.folder,
                    ...(root.sharedFolder.computerMachineId ? { computerMachineId: root.sharedFolder.computerMachineId } : {}),
                    ...(root.sharedFolder.computerLabel ? { computerLabel: root.sharedFolder.computerLabel } : {}),
                },
            } : {}),
        }));

    setCachedMachineFileBrowserRoots({ machineId: input.machineId, serverId: input.serverId, roots });
    return { ok: true, roots };
}

export async function warmMachineFileBrowserRoots(input: {
    machineId: string;
    serverId?: string | null;
}): Promise<ListMachineFileBrowserRootsResult> {
    const cached = getCachedMachineFileBrowserRoots(input);
    if (cached) return { ok: true, roots: cached };

    const key = getRootsCacheKey(input.machineId, input.serverId);
    return await warmInFlight(rootsWarmInFlight, key, async () => await listMachineFileBrowserRoots(input));
}

export async function listMachineFileBrowserDirectoryEntries(input: {
        machineId: string;
        directoryPath: string;
        includeFiles: boolean;
        serverId?: string | null;
}): Promise<ListMachineFileBrowserDirectoryEntriesResult> {
    const key = getDirectoryCacheKey(input.machineId, input.directoryPath, input.includeFiles, input.serverId);
    directoryListingStarts.set(key, (directoryListingStarts.get(key) ?? 0) + 1);
    directoryLoadingCounts.set(key, (directoryLoadingCounts.get(key) ?? 0) + 1);
    notifyDirectoryListeners();
    try {
        const response = await machineFilesystemListDirectory(input.machineId, {
            path: input.directoryPath,
            includeFiles: input.includeFiles,
        }, { serverId: input.serverId });

        if (!response.ok) {
            const refusal = toListingRefusal(response);
            directoryErrors.set(key, refusal.error);
            return refusal;
        }

        const entries = normalizeDirectoryEntries(response.entries);

        setCachedMachineFileBrowserEntries({
            machineId: input.machineId,
            serverId: input.serverId,
            directoryPath: input.directoryPath,
            includeFiles: input.includeFiles,
            entries,
            truncated: response.truncated === true,
        });
        directoryErrors.delete(key);
        return { ok: true, entries, truncated: response.truncated === true };
    } finally {
        const remaining = (directoryLoadingCounts.get(key) ?? 1) - 1;
        if (remaining > 0) directoryLoadingCounts.set(key, remaining);
        else directoryLoadingCounts.delete(key);
        notifyDirectoryListeners();
    }
}

function toListingRefusal(response: Readonly<{ error?: unknown; failureReason?: FailureReasonWire }>): ListingRefusal {
    const error = (typeof response.error === 'string' ? response.error.trim() : '') || 'unknown_error';
    return { ok: false, error, ...(response.failureReason ? { failureReason: response.failureReason } : {}) };
}

type RawDirectoryEntry = Readonly<{ name?: unknown; path?: unknown; type?: unknown; size?: unknown; modified?: unknown }> | null | undefined;

function normalizeDirectoryEntries(raw: ReadonlyArray<RawDirectoryEntry>): MachineFileBrowserEntry[] {
    return sortDirectoryEntries(raw.flatMap((entry) => {
        if (!entry || typeof entry.name !== 'string' || typeof entry.path !== 'string') return [];
        const rawName = entry.name.trim();
        const rawPath = entry.path.trim();
        if (!rawName || !rawPath) return [];
        if (entry.type !== 'file' && entry.type !== 'directory') return [];
        return [{
            name: rawName,
            path: rawPath,
            type: entry.type as MachineFileBrowserEntry['type'],
            sizeBytes: typeof entry.size === 'number' && Number.isFinite(entry.size) && entry.size >= 0 ? Math.floor(entry.size) : undefined,
            modifiedMs: typeof entry.modified === 'number' && Number.isFinite(entry.modified) && entry.modified >= 0 ? Math.floor(entry.modified) : undefined,
        } satisfies MachineFileBrowserEntry];
    }));
}

function sameDirectoryEntries(left: ReadonlyArray<MachineFileBrowserEntry>, right: ReadonlyArray<MachineFileBrowserEntry>): boolean {
    return left.length === right.length && left.every((entry, index) => {
        const other = right[index]!;
        return entry.name === other.name
            && entry.path === other.path
            && entry.type === other.type
            && entry.sizeBytes === other.sizeBytes
            && entry.modifiedMs === other.modifiedMs;
    });
}

/**
 * Lists a directory again in the background, for a view that keeps it current (the explorer while it shows):
 * no loading state, and readers hear only of a change (other entries, cut short or not, a failure that came or
 * went). Skipped while that directory is being listed or revalidated. A failed request leaves the cache as it
 * was. Resolves to whether readers were told of a change.
 */
export async function revalidateMachineFileBrowserDirectory(input: {
    machineId: string;
    directoryPath: string;
    includeFiles: boolean;
    serverId?: string | null;
}): Promise<boolean> {
    const key = getDirectoryCacheKey(input.machineId, input.directoryPath, input.includeFiles, input.serverId);
    if (directoryRevalidateInFlight.has(key) || (directoryLoadingCounts.get(key) ?? 0) > 0) return false;
    directoryRevalidateInFlight.add(key);
    const clearEpoch = directoryClearEpoch;
    const listingStarts = directoryListingStarts.get(key) ?? 0;
    try {
        const response = await machineFilesystemListDirectory(input.machineId, {
            path: input.directoryPath,
            includeFiles: input.includeFiles,
        }, { serverId: input.serverId });
        // A listing or a clear since this was sent (a refresh, a folder opened, deleted or renamed) is newer.
        if (directoryClearEpoch !== clearEpoch || (directoryListingStarts.get(key) ?? 0) !== listingStarts) return false;
        if (!response.ok) {
            const { error } = toListingRefusal(response);
            if (directoryErrors.get(key) === error) return false;
            directoryErrors.set(key, error);
            notifyDirectoryListeners();
            return true;
        }
        const entries = normalizeDirectoryEntries(response.entries);
        const truncated = response.truncated === true;
        const cached = directoryEntriesCache.get(key);
        const hadError = directoryErrors.delete(key);
        const unchanged = cached !== undefined && cached.truncated === truncated && sameDirectoryEntries(cached.entries, entries);
        if (unchanged && !hadError) return false;
        if (!unchanged) directoryEntriesCache.set(key, { entries, truncated });
        notifyDirectoryListeners();
        return true;
    } catch {
        return false;
    } finally {
        directoryRevalidateInFlight.delete(key);
    }
}

export async function warmMachineFileBrowserDirectoryCache(input: {
    machineId: string;
    directoryPath: string;
    includeFiles: boolean;
    serverId?: string | null;
}): Promise<ListMachineFileBrowserDirectoryEntriesResult> {
    const cachedEntries = getCachedMachineFileBrowserEntries(input);
    const cachedMetadata = getCachedMachineFileBrowserDirectoryMetadata(input);
    if (cachedEntries) {
        return { ok: true, entries: cachedEntries, truncated: cachedMetadata?.truncated === true };
    }

    const key = getDirectoryCacheKey(input.machineId, input.directoryPath, input.includeFiles, input.serverId);
    return await warmInFlight(directoryWarmInFlight, key, async () => await listMachineFileBrowserDirectoryEntries(input));
}
