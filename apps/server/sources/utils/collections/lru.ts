type NowFn = () => number;

export class LRUTtlMap<K, V> {
    private readonly maxSize: number;
    private readonly ttlMs: number | null;
    private readonly now: NowFn;
    private readonly map = new Map<K, { value: V; lastAccessedAt: number }>();

    constructor(options: { maxSize: number; ttlMs?: number | null; now?: NowFn }) {
        const { maxSize, ttlMs, now } = options;
        if (maxSize <= 0) {
            throw new Error("LRUTtlMap maxSize must be greater than 0");
        }
        this.maxSize = maxSize;
        this.ttlMs = typeof ttlMs === "number" && Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : null;
        this.now = now ?? Date.now;
    }

    get size(): number {
        return this.map.size;
    }

    clear(): void {
        this.map.clear();
    }

    delete(key: K): boolean {
        return this.map.delete(key);
    }

    private pruneExpiredWithNow(nowMs: number): void {
        if (this.ttlMs === null) {
            return;
        }

        const cutoffMs = nowMs - this.ttlMs;
        while (this.map.size > 0) {
            const oldestEntry = this.map.values().next().value as
                | { value: V; lastAccessedAt: number }
                | undefined;
            if (!oldestEntry || oldestEntry.lastAccessedAt > cutoffMs) {
                break;
            }
            const oldestKey = this.map.keys().next().value as K | undefined;
            if (oldestKey === undefined) {
                break;
            }
            this.map.delete(oldestKey);
        }
    }

    peekOldestAccessedAt(): number | null {
        const oldest = this.map.values().next().value as
            | { value: V; lastAccessedAt: number }
            | undefined;
        return oldest ? oldest.lastAccessedAt : null;
    }

    *entries(): IterableIterator<[K, V]> {
        for (const [key, entry] of this.map.entries()) {
            yield [key, entry.value];
        }
    }

    get(key: K): V | undefined {
        const nowMs = this.now();
        this.pruneExpiredWithNow(nowMs);

        const entry = this.map.get(key);
        if (!entry) {
            return undefined;
        }

        // Refresh LRU position + idle TTL window.
        entry.lastAccessedAt = nowMs;
        this.map.delete(key);
        this.map.set(key, entry);
        return entry.value;
    }

    set(key: K, value: V): void {
        const nowMs = this.now();
        this.pruneExpiredWithNow(nowMs);

        if (this.map.has(key)) {
            this.map.delete(key);
        }
        this.map.set(key, { value, lastAccessedAt: nowMs });

        while (this.map.size > this.maxSize) {
            const oldestKey = this.map.keys().next().value as K | undefined;
            if (oldestKey === undefined) {
                break;
            }
            this.map.delete(oldestKey);
        }
    }
}
