import { MMKV } from 'react-native-mmkv';

import { readStorageScopeFromEnv, scopedStorageId } from '@/utils/system/storageScope';

const STORE_KEY = 'avatar-generation-cache-v4';
const MAX_RASTER_ENTRIES = 64;
const isWebRuntime = typeof window !== 'undefined' && typeof document !== 'undefined';

type CacheEntry = Readonly<{ updatedAt: number; value: string }>;

let storage: MMKV | null = null;
let rasterEntries: Record<string, CacheEntry> | null = null;
let lastGeneratedUpdatedAt = 0;

if (isWebRuntime) {
    // A browser keeps no generated avatars; earlier versions left theirs in its storage.
    for (const version of ['v1', 'v2', 'v3', 'v4']) {
        try {
            globalThis.localStorage?.removeItem(`avatar-generation-cache-${version}`);
        } catch {
            // Cleaning up is best-effort.
        }
    }
}

function getStorage(): MMKV {
    if (storage) return storage;
    const storageScope = readStorageScopeFromEnv();
    storage = storageScope ? new MMKV({ id: scopedStorageId('avatar-generation', storageScope) }) : new MMKV();
    return storage;
}

function readRawState(): string | null {
    try {
        return getStorage().getString(STORE_KEY) ?? null;
    } catch {
        return null;
    }
}

function writeRawState(raw: string): void {
    try {
        getStorage().set(STORE_KEY, raw);
    } catch {
        // Cache writes are best-effort.
    }
}

function isCacheEntry(value: unknown): value is CacheEntry {
    return Boolean(
        value
        && typeof value === 'object'
        && typeof (value as CacheEntry).updatedAt === 'number'
        && typeof (value as CacheEntry).value === 'string'
    );
}

function readEntries(value: unknown): Record<string, CacheEntry> {
    const entries: Record<string, CacheEntry> = {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) return entries;
    for (const [key, entry] of Object.entries(value)) {
        if (!key || !isCacheEntry(entry)) continue;
        entries[key] = entry;
    }
    return entries;
}

function hydrateRasterEntries(): Record<string, CacheEntry> {
    if (rasterEntries) return rasterEntries;
    const raw = readRawState();
    if (!raw) {
        rasterEntries = {};
        return rasterEntries;
    }

    try {
        const parsed = JSON.parse(raw);
        rasterEntries = readEntries(parsed && typeof parsed === 'object'
            ? (parsed as { rasterEntries?: unknown }).rasterEntries
            : null);
    } catch {
        rasterEntries = {};
    }
    return rasterEntries;
}

function allocateUpdatedAt(entries: Record<string, CacheEntry>): number {
    let baseline = Math.max(Date.now(), lastGeneratedUpdatedAt);
    for (const entry of Object.values(entries)) {
        baseline = Math.max(baseline, entry.updatedAt);
    }
    lastGeneratedUpdatedAt = baseline + 1;
    return lastGeneratedUpdatedAt;
}

function keepNewest(entries: Record<string, CacheEntry>, maxEntries: number): Record<string, CacheEntry> {
    return Object.fromEntries(
        Object.entries(entries)
            .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
            .slice(0, maxEntries),
    );
}

export function readAvatarRasterFromStore(key: string): string | null {
    if (isWebRuntime) return null;
    return hydrateRasterEntries()[key]?.value ?? null;
}

export function writeAvatarRasterToStore(key: string, dataUri: string): void {
    if (isWebRuntime) return;
    const current = hydrateRasterEntries();
    rasterEntries = keepNewest({
        ...current,
        [key]: { updatedAt: allocateUpdatedAt(current), value: dataUri },
    }, MAX_RASTER_ENTRIES);
    writeRawState(JSON.stringify({ rasterEntries }));
}
