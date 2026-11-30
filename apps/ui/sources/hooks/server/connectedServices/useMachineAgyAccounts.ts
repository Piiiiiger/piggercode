import * as React from 'react';

import { AGY_DEFAULT_ACCOUNT_ID, type AgyAccountUsageV1 } from '@piggercode/protocol';

import { agyAccountLabel } from '@/sync/domains/connectedServices/agyAccountLabel';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { readAgyAccountUsage } from '@/sync/ops/agyAccountUsage';
import { isRuntimeActive, subscribeToRuntimeActiveChange } from '@/utils/runtime/isRuntimeActive';

const MACHINE_AGY_POLL_MS = 30_000;
const MACHINE_AGY_FRESH_MS = 5_000;
const EMPTY_AGY_ACCOUNTS: readonly AgyAccountUsageV1[] = [];

type MachineAgyCacheEntry = {
    accounts: readonly AgyAccountUsageV1[];
    fetchedAtMs: number;
    inFlight: boolean;
    listeners: Set<() => void>;
    timer: ReturnType<typeof setInterval> | null;
    unsubscribeRuntime: (() => void) | null;
};

const entriesByScopedKey = new Map<string, MachineAgyCacheEntry>();

function resolveMachineScopePrefix(): string {
    let serverId = 'default';
    let accountId = 'anon';
    try {
        const snap = getActiveServerSnapshot?.();
        if (snap?.serverId) serverId = snap.serverId;
    } catch {
        // Fallback in isolated unit tests.
    }
    try {
        const profileId = storage?.getState?.()?.profile?.id;
        if (typeof profileId === 'string' && profileId.trim()) {
            accountId = profileId.trim();
        }
    } catch {
        // Fallback in isolated unit tests.
    }
    return `${serverId}::${accountId}`;
}

function buildScopedMachineKey(scopePrefix: string, machineId: string): string {
    return `${scopePrefix}::${machineId}`;
}

function getOrCreateEntry(scopedKey: string): MachineAgyCacheEntry {
    let entry = entriesByScopedKey.get(scopedKey);
    if (!entry) {
        entry = {
            accounts: [],
            fetchedAtMs: 0,
            inFlight: false,
            listeners: new Set(),
            timer: null,
            unsubscribeRuntime: null,
        };
        entriesByScopedKey.set(scopedKey, entry);
    }
    return entry;
}

async function pollMachineEntry(scopedKey: string, machineId: string, force = false): Promise<void> {
    const entry = getOrCreateEntry(scopedKey);
    if (!isRuntimeActive() || entry.inFlight) return;
    if (!force && entry.fetchedAtMs > 0 && Date.now() - entry.fetchedAtMs < MACHINE_AGY_FRESH_MS) {
        return;
    }
    entry.inFlight = true;
    try {
        const res = await readAgyAccountUsage({ machineId });
        if (res.kind === 'ok') {
            entry.accounts = res.accounts;
            entry.fetchedAtMs = Date.now();
            for (const listener of entry.listeners) {
                listener();
            }
        } else if (res.kind === 'view_on_machine') {
            entry.accounts = [];
            entry.fetchedAtMs = Date.now();
            for (const listener of entry.listeners) {
                listener();
            }
        }
    } catch {
        // Keep last known accounts when machine is temporarily unreachable.
    } finally {
        entry.inFlight = false;
    }
}

function subscribeMachineEntry(scopedKey: string, machineId: string, listener: () => void): () => void {
    const entry = getOrCreateEntry(scopedKey);
    const wasEmpty = entry.listeners.size === 0;
    entry.listeners.add(listener);

    if (wasEmpty) {
        entry.timer = setInterval(() => {
            void pollMachineEntry(scopedKey, machineId, true);
        }, MACHINE_AGY_POLL_MS);
        entry.unsubscribeRuntime = subscribeToRuntimeActiveChange(() => {
            if (isRuntimeActive()) void pollMachineEntry(scopedKey, machineId, true);
        });
    }
    // Force a fresh read when transitioning from 0 -> 1 active subscribers (e.g. returning from Settings),
    // while simultaneous mounts on the same screen (`wasEmpty === false`) coalesce onto that single in-flight read.
    void pollMachineEntry(scopedKey, machineId, wasEmpty);

    return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size === 0) {
            if (entry.timer !== null) {
                clearInterval(entry.timer);
                entry.timer = null;
            }
            if (entry.unsubscribeRuntime) {
                entry.unsubscribeRuntime();
                entry.unsubscribeRuntime = null;
            }
        }
    };
}

export function resetMachineAgyAccountsCacheForTests(): void {
    for (const entry of entriesByScopedKey.values()) {
        if (entry.timer !== null) clearInterval(entry.timer);
        entry.unsubscribeRuntime?.();
    }
    entriesByScopedKey.clear();
}

export function formatAgyAccountWithSlot(account: Readonly<{ accountId: string; email?: string | null }>): string {
    if (account.email && account.accountId !== AGY_DEFAULT_ACCOUNT_ID) {
        return `${account.accountId} · ${account.email}`;
    }
    return agyAccountLabel(account);
}

export function formatAgyLowestRemainingPercent(account: AgyAccountUsageV1): string | null {
    if (account.meters.length === 0) return null;
    const lowest = Math.min(...account.meters.map((m) => Math.max(0, Math.min(100, Math.round(m.remainingFraction * 100)))));
    return `${lowest}%`;
}

export function useMachineAgyAccounts(machineId: string | null | undefined, enabled = true): readonly AgyAccountUsageV1[] {
    const normalizedMachineId = typeof machineId === 'string' && machineId.trim().length > 0 ? machineId.trim() : null;
    const scopePrefix = resolveMachineScopePrefix();
    const scopedKey = normalizedMachineId ? buildScopedMachineKey(scopePrefix, normalizedMachineId) : null;
    const [accounts, setAccounts] = React.useState<readonly AgyAccountUsageV1[]>(() => (
        enabled && scopedKey ? getOrCreateEntry(scopedKey).accounts : EMPTY_AGY_ACCOUNTS
    ));

    React.useEffect(() => {
        if (!enabled || !normalizedMachineId || !scopedKey) {
            setAccounts((prev) => (prev.length === 0 ? prev : EMPTY_AGY_ACCOUNTS));
            return;
        }
        const entry = getOrCreateEntry(scopedKey);
        setAccounts(entry.accounts);
        return subscribeMachineEntry(scopedKey, normalizedMachineId, () => {
            setAccounts(getOrCreateEntry(scopedKey).accounts);
        });
    }, [enabled, normalizedMachineId, scopedKey]);

    return accounts;
}
