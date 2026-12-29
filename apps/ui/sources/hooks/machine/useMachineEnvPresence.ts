import * as React from 'react';

import { machinePreviewEnv, type PreviewEnvValue } from '@/sync/ops';
import { ProbedResourceCache } from '@piggercode/protocol';
import { fireAndForget } from '@/utils/system/fireAndForget';

export type EnvPresenceMeta = Record<string, { isSet: boolean; display: PreviewEnvValue['display'] }>;

export type UseMachineEnvPresenceResult = Readonly<{
    isLoading: boolean;
    isPreviewEnvSupported: boolean;
    meta: EnvPresenceMeta;
    refreshedAt: number | null;
    refresh: () => void;
}>;

type CacheEntry = {
    updatedAt: number;
    isPreviewEnvSupported: boolean;
    meta: EnvPresenceMeta;
};

const cache = new ProbedResourceCache<CacheEntry>({
    // Call sites may use per-hook `ttlMs` freshness checks.
    staleTimeMs: 0,
    errorCooldownMs: 5_000,
});

function makeCacheKey(machineId: string, keys: string[]): string {
    const sorted = [...keys].sort((a, b) => a.localeCompare(b)).join(',');
    return `${machineId}::${sorted}`;
}

function makeServerScopedMachineKey(machineId: string, serverId?: string | null): string {
    const sid = String(serverId ?? '').trim();
    if (!sid) return machineId;
    return `${sid}::${machineId}`;
}

function normalizeKeys(keys: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of keys) {
        if (typeof raw !== 'string') continue;
        const name = raw.trim();
        if (!name) continue;
        // Match the daemon-side var name validation.
        if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) continue;
        if (seen.has(name)) continue;
        seen.add(name);
        out.push(name);
    }
    return out;
}

export function useMachineEnvPresence(
    machineId: string | null,
    keys: string[],
    opts?: {
        ttlMs?: number;
        serverId?: string | null;
    },
): UseMachineEnvPresenceResult {
    const ttlMs = opts?.ttlMs ?? 2 * 60_000;
    const serverId = opts?.serverId ?? null;
    const [refreshNonce, setRefreshNonce] = React.useState(0);

    const normalizedKeys = React.useMemo(() => normalizeKeys(keys), [keys]);
    const cacheKey = React.useMemo(() => {
        if (!machineId || normalizedKeys.length === 0) return null;
        const scopedMachineId = makeServerScopedMachineKey(machineId, serverId);
        return makeCacheKey(scopedMachineId, normalizedKeys);
    }, [machineId, normalizedKeys, serverId]);

    const [state, setState] = React.useState<{
        isLoading: boolean;
        isPreviewEnvSupported: boolean;
        meta: EnvPresenceMeta;
        refreshedAt: number | null;
    }>(() => ({
        isLoading: false,
        isPreviewEnvSupported: false,
        meta: {},
        refreshedAt: null,
    }));

    const refresh = React.useCallback(() => {
        if (cacheKey) cache.delete(cacheKey);
        setRefreshNonce((n) => n + 1);
    }, [cacheKey]);

    React.useEffect(() => {
        if (!machineId || normalizedKeys.length === 0 || !cacheKey) {
            setState({
                isLoading: false,
                isPreviewEnvSupported: false,
                meta: {},
                refreshedAt: null,
            });
            return;
        }

        let cancelled = false;
        const now = Date.now();
        const cached = cache.getSnapshot(cacheKey, now).data;
        const isFresh = cached ? now - cached.updatedAt <= ttlMs : false;

        if (cached && isFresh) {
            setState({
                isLoading: false,
                isPreviewEnvSupported: cached.isPreviewEnvSupported,
                meta: cached.meta,
                refreshedAt: cached.updatedAt,
            });
            return;
        }

        // Keep any cached meta while refreshing (so UI doesn't flicker).
        setState((prev) => ({
            isLoading: true,
            isPreviewEnvSupported: cached?.isPreviewEnvSupported ?? prev.isPreviewEnvSupported,
            meta: cached?.meta ?? prev.meta,
            refreshedAt: cached?.updatedAt ?? prev.refreshedAt,
        }));

        const run = async (): Promise<CacheEntry> => {
            const preview = await machinePreviewEnv(machineId, {
                keys: normalizedKeys,
                // Never fetch secret values for presence-only checks.
                sensitiveKeys: normalizedKeys,
            }, {
                serverId,
            });

            if (!preview.supported) {
                return {
                    updatedAt: Date.now(),
                    isPreviewEnvSupported: false,
                    meta: {},
                };
            }

            const meta: EnvPresenceMeta = {};
            for (const name of normalizedKeys) {
                const entry = preview.response.values[name];
                meta[name] = {
                    isSet: Boolean(entry?.isSet),
                    display: entry?.display ?? 'unset',
                };
            }

            return {
                updatedAt: Date.now(),
                isPreviewEnvSupported: true,
                meta,
            };
        };

        const p = cache.ensure(cacheKey, run, { force: true });

        fireAndForget(
            p.then((next) => {
                if (cancelled) return;
                if (!next) {
                    setState((prev) => ({ ...prev, isLoading: false }));
                    return;
                }
                setState({
                    isLoading: false,
                    isPreviewEnvSupported: next.isPreviewEnvSupported,
                    meta: next.meta,
                    refreshedAt: next.updatedAt,
                });
            }),
            {
                tag: 'useMachineEnvPresence.refresh',
                onError: () => {
                    if (cancelled) return;
                    setState((prev) => ({ ...prev, isLoading: false }));
                },
            },
        );

        return () => {
            cancelled = true;
        };
    }, [cacheKey, machineId, normalizedKeys, refreshNonce, ttlMs]);

    return {
        ...state,
        refresh,
    };
}
