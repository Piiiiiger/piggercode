import * as React from 'react';

import { AGY_DEFAULT_ACCOUNT_ID, type AgyAccountUsageV1 } from '@piggercode/protocol';

import { agyAccountLabel } from '@/sync/domains/connectedServices/agyAccountLabel';
import { readAgyAccountUsage } from '@/sync/ops/agyAccountUsage';
import { isRuntimeActive, subscribeToRuntimeActiveChange } from '@/utils/runtime/isRuntimeActive';

const MACHINE_AGY_POLL_MS = 30_000;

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
    const [accounts, setAccounts] = React.useState<readonly AgyAccountUsageV1[]>([]);

    React.useEffect(() => {
        if (!enabled || !normalizedMachineId) {
            setAccounts([]);
            return;
        }
        let cancelled = false;
        let inFlight = false;
        const load = async () => {
            if (!isRuntimeActive() || inFlight) return;
            inFlight = true;
            try {
                const res = await readAgyAccountUsage({ machineId: normalizedMachineId });
                if (!cancelled && res.kind === 'ok') {
                    setAccounts(res.accounts);
                }
            } catch {
                // Keep last known accounts when machine is temporarily unreachable.
            } finally {
                inFlight = false;
            }
        };
        void load();
        const timer = setInterval(() => void load(), MACHINE_AGY_POLL_MS);
        const unsubscribe = subscribeToRuntimeActiveChange(() => {
            if (isRuntimeActive()) void load();
        });
        return () => {
            cancelled = true;
            clearInterval(timer);
            unsubscribe();
        };
    }, [enabled, normalizedMachineId]);

    return accounts;
}
