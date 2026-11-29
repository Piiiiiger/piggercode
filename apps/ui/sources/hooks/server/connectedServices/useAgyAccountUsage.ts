import * as React from 'react';

import type { AgyAccountUsageV1 } from '@piggercode/protocol';

import { readAgyAccountUsage, type AgyAccountUsageRead } from '@/sync/ops/agyAccountUsage';
import { useAllMachines } from '@/sync/store/hooks';
import { isRuntimeActive, subscribeToRuntimeActiveChange } from '@/utils/runtime/isRuntimeActive';
import { getMachineDisplayName, isMachineOnline } from '@/utils/sessions/machineUtils';

/** The cadence of the other accounts' usage on this page. */
const AGY_USAGE_READ_INTERVAL_MS = 30_000;

/** The pages reading Gemini usage now: a login just added asks them to read at once. */
const readNowListeners = new Set<() => void>();

/** A login was added on a machine: every open usage page reads its machines now instead of at its next turn. */
export function requestAgyAccountUsageRead(): void {
    for (const readNow of readNowListeners) readNow();
}

type MachineReading = Readonly<{
    status: AgyAccountUsageRead['kind'];
    accounts: readonly AgyAccountUsageV1[];
    /** A Google login can be added on this machine from here, even while it lists none. */
    canAddLogins: boolean;
    /** Monotonic start order of the newest RPC that produced this machine's list and priorities. */
    landedSeq?: number;
}>;

export type AgyMachineUsage = MachineReading & Readonly<{
    machineId: string;
    machineName: string;
    /** The machine's OS as it reports it (`linux`, `darwin`, …): only Linux keeps a second agy login apart. */
    platform: string | null;
}>;

type RefreshFailure = Readonly<{
    observedAtMs: number | null;
    accountEntry: string | undefined;
}>;

type UsageState = Readonly<{
    byMachine: ReadonlyMap<string, MachineReading>;
    nowMs: number;
    refreshing: ReadonlySet<string>;
    /** Logins whose last press got no reading, bound to the instance and reading shown then. */
    refreshFailed: ReadonlyMap<string, RefreshFailure>;
}>;

export type AgyAccountUsageView = Pick<UsageState, 'nowMs' | 'refreshing'> & Readonly<{
    machines: readonly AgyMachineUsage[];
    /** Whether this login's last press got no reading and nothing newer has come since. */
    didRefreshFail: (machineId: string, account: AgyAccountUsageV1) => boolean;
    refreshAccount: (machineId: string, accountId: string) => Promise<void>;
}>;

export function agyAccountKey(machineId: string, accountId: string): string {
    return `${machineId}:${accountId}`;
}

function withMetadataFrom(
    quotaSource: AgyAccountUsageV1,
    metadataSource: AgyAccountUsageV1,
): AgyAccountUsageV1 {
    const { priority: _p, accountEntry: _e, ...rest } = quotaSource;
    const priority = metadataSource.priority;
    const accountEntry = metadataSource.accountEntry ?? quotaSource.accountEntry;
    return {
        ...rest,
        ...(accountEntry ? { accountEntry } : {}),
        ...(priority !== undefined && priority !== 0 ? { priority } : {}),
    };
}

function sameAccountInstance(left: AgyAccountUsageV1, right: AgyAccountUsageV1): boolean {
    if (left.accountEntry && right.accountEntry) return left.accountEntry === right.accountEntry;
    if (left.accountEntry !== right.accountEntry) return false;
    return !(left.email && right.email && left.email !== right.email);
}

function nextReading(previous: MachineReading | undefined, read: AgyAccountUsageRead, callSeq: number): MachineReading {
    const previousSeq = previous?.landedSeq ?? 0;
    // An RPC started before an already-landed read (e.g. a manual refresh begun before a priority save or removal)
    // may contribute strictly newer quota numbers for the same login instance, never an authoritative status, list or priority.
    if (previous && callSeq < previousSeq) {
        if (read.kind !== 'ok') return previous;
        const incoming = new Map(read.accounts.map((account) => [account.accountId, account]));
        return {
            ...previous,
            accounts: previous.accounts.map((before) => {
                const candidate = incoming.get(before.accountId);
                return candidate
                    && sameAccountInstance(before, candidate)
                    && candidate.observedAtMs !== null
                    && candidate.observedAtMs > (before.observedAtMs ?? 0)
                    ? withMetadataFrom(candidate, before)
                    : before;
            }),
        };
    }
    if (read.kind === 'view_on_machine') return { status: 'view_on_machine', accounts: [], canAddLogins: false, landedSeq: callSeq };
    // A machine that stopped answering keeps what this screen last saw from it.
    if (read.kind !== 'ok') {
        return {
            status: 'unavailable',
            accounts: previous?.accounts ?? [],
            canAddLogins: false,
            landedSeq: callSeq,
        };
    }
    // Chronologically newer RPC: its list, instance tokens and priorities are current; quota numbers never go back in time
    // for the same login instance, while an unprobed replacement (`observedAtMs === null`) starts clean.
    const shown = new Map((previous?.accounts ?? []).map((account) => [account.accountId, account]));
    return {
        status: 'ok',
        canAddLogins: read.canAddLogins,
        landedSeq: callSeq,
        accounts: read.accounts.map((account) => {
            const before = shown.get(account.accountId);
            return before
                && account.observedAtMs !== null
                && sameAccountInstance(before, account)
                && (before.observedAtMs ?? 0) > account.observedAtMs
                ? withMetadataFrom(before, account)
                : account;
        }),
    };
}

function land(state: UsageState, machineId: string, read: AgyAccountUsageRead, callSeq: number): UsageState {
    const byMachine = new Map(state.byMachine);
    byMachine.set(machineId, nextReading(byMachine.get(machineId), read, callSeq));
    return { ...state, byMachine, nowMs: Date.now() };
}

/** Each machine's Gemini accounts, read from the machine while the screen is open. Nothing is stored here. */
export function useAgyAccountUsage(): AgyAccountUsageView {
    const allMachines = useAllMachines();
    const targets = React.useMemo(() => allMachines.map((machine) => ({
        machineId: machine.id,
        machineName: getMachineDisplayName(machine) ?? machine.id,
        platform: machine.metadata?.platform ?? null,
        online: isMachineOnline(machine),
    })), [allMachines]);
    // Machine records change with every heartbeat: only these two facts start a new read.
    const readKey = targets.map((target) => `${target.machineId}:${target.online ? 1 : 0}`).join('|');
    const [state, setState] = React.useState<UsageState>(() => ({
        byMachine: new Map(),
        nowMs: Date.now(),
        refreshing: new Set(),
        refreshFailed: new Map(),
    }));
    const pressing = React.useRef(new Set<string>());
    const callSeqRef = React.useRef(0);
    const byMachineRef = React.useRef(state.byMachine);
    byMachineRef.current = state.byMachine;

    React.useEffect(() => {
        let cancelled = false;
        // One read per machine at a time, so a machine that does not answer never holds up the others.
        const reading = new Set<string>();
        /** Machines asked to read now while a read was out: that read may predate the change, so one more follows. */
        const readAgain = new Set<string>();
        const readMachine = async (target: (typeof targets)[number]) => {
            reading.add(target.machineId);
            const callSeq = (callSeqRef.current += 1);
            const result: AgyAccountUsageRead = target.online
                ? await readAgyAccountUsage({ machineId: target.machineId })
                : { kind: 'unavailable' };
            reading.delete(target.machineId);
            if (cancelled) return;
            setState((previous) => land(previous, target.machineId, result, callSeq));
            if (readAgain.delete(target.machineId)) void readMachine(target);
        };
        const readAll = (requested: boolean) => {
            if (!isRuntimeActive()) return;
            // Ages and countdowns move on even while a machine does not answer.
            setState((previous) => ({ ...previous, nowMs: Date.now() }));
            for (const target of targets) {
                if (!reading.has(target.machineId)) void readMachine(target);
                else if (requested) readAgain.add(target.machineId);
            }
        };
        // Listeners and timers pass arguments of their own (an event): each entry says what it is.
        const readOnSchedule = () => readAll(false);
        const readNow = () => readAll(true);
        readOnSchedule();
        const timer = setInterval(readOnSchedule, AGY_USAGE_READ_INTERVAL_MS);
        const unsubscribe = subscribeToRuntimeActiveChange(readOnSchedule);
        readNowListeners.add(readNow);
        return () => {
            cancelled = true;
            clearInterval(timer);
            unsubscribe();
            readNowListeners.delete(readNow);
        };
        // `readKey` stands for the ids and online flags `targets` holds.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [readKey]);

    const refreshAccount = React.useCallback(async (machineId: string, accountId: string) => {
        const key = agyAccountKey(machineId, accountId);
        if (pressing.current.has(key)) return;
        pressing.current.add(key);
        const targetAccount = byMachineRef.current.get(machineId)?.accounts
            .find((account) => account.accountId === accountId);
        const startedEntry = targetAccount?.accountEntry;
        const startedObservedAtMs = targetAccount?.observedAtMs ?? null;
        setState((previous) => {
            const refreshFailed = new Map(previous.refreshFailed);
            refreshFailed.delete(key);
            return { ...previous, refreshing: new Set(previous.refreshing).add(key), refreshFailed };
        });
        const callSeq = (callSeqRef.current += 1);
        const result = await readAgyAccountUsage({
            machineId,
            refreshAccountId: accountId,
            ...(startedEntry ? { refreshAccountEntry: startedEntry } : {}),
        });
        pressing.current.delete(key);
        setState((previous) => {
            const landed = land(previous, machineId, result, callSeq);
            const refreshing = new Set(landed.refreshing);
            refreshing.delete(key);
            if (result.kind === 'ok' && result.refreshed === true) return { ...landed, refreshing };
            const current = landed.byMachine.get(machineId)?.accounts
                .find((account) => account.accountId === accountId);
            if (
                !current
                || (startedEntry !== undefined && current.accountEntry !== startedEntry)
                || (current.observedAtMs !== null && current.observedAtMs > (startedObservedAtMs ?? 0))
            ) {
                return { ...landed, refreshing };
            }
            return {
                ...landed,
                refreshing,
                refreshFailed: new Map(landed.refreshFailed).set(key, {
                    observedAtMs: current.observedAtMs,
                    accountEntry: current.accountEntry,
                }),
            };
        });
    }, []);

    const { refreshFailed } = state;
    const didRefreshFail = React.useCallback((machineId: string, account: AgyAccountUsageV1) => {
        const key = agyAccountKey(machineId, account.accountId);
        const failed = refreshFailed.get(key);
        return Boolean(failed && failed.observedAtMs === account.observedAtMs && failed.accountEntry === account.accountEntry);
    }, [refreshFailed]);

    const machines = React.useMemo(() => targets.flatMap((target) => {
        const reading = state.byMachine.get(target.machineId);
        return reading ? [{ machineId: target.machineId, machineName: target.machineName, platform: target.platform, ...reading }] : [];
    }), [targets, state.byMachine]);

    return { machines, nowMs: state.nowMs, refreshing: state.refreshing, didRefreshFail, refreshAccount };
}
