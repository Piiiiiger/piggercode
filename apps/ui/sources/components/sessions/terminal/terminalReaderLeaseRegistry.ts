export type TerminalReaderListener = () => void;

export type TerminalConfirmedTarget = Readonly<{
    machineId: string;
    terminalId: string;
}>;

const terminalReaderOwners = new Map<string, symbol>();
const terminalReaderListeners = new Map<string, Set<TerminalReaderListener>>();
const terminalConfirmedTargets = new Map<string, TerminalConfirmedTarget>();
const terminalConfirmedTargetListeners = new Map<string, Set<TerminalReaderListener>>();
const terminalRestartHandlers = new Map<string, Map<symbol, () => void>>();

function notifyListeners(map: Map<string, Set<TerminalReaderListener>>, terminalKey: string): void {
    const listeners = map.get(terminalKey);
    if (!listeners || listeners.size === 0) {
        return;
    }
    for (const listener of [...listeners]) {
        listener();
    }
}

export function claimTerminalReaderLease(terminalKey: string, ownerToken: symbol): boolean {
    const currentOwner = terminalReaderOwners.get(terminalKey);
    if (currentOwner && currentOwner !== ownerToken) {
        return false;
    }
    terminalReaderOwners.set(terminalKey, ownerToken);
    return true;
}

export function releaseTerminalReaderLease(terminalKey: string, ownerToken: symbol): void {
    if (terminalReaderOwners.get(terminalKey) !== ownerToken) {
        return;
    }
    terminalReaderOwners.delete(terminalKey);
    if (terminalConfirmedTargets.delete(terminalKey)) {
        notifyListeners(terminalConfirmedTargetListeners, terminalKey);
    }
    notifyListeners(terminalReaderListeners, terminalKey);
}

export function hasTerminalReaderLease(terminalKey: string, ownerToken: symbol): boolean {
    return terminalReaderOwners.get(terminalKey) === ownerToken;
}

export function subscribeTerminalReaderLeaseAvailability(
    terminalKey: string,
    listener: TerminalReaderListener,
): () => void {
    const existing = terminalReaderListeners.get(terminalKey);
    const listeners = existing ?? new Set<TerminalReaderListener>();
    listeners.add(listener);
    if (!existing) {
        terminalReaderListeners.set(terminalKey, listeners);
    }

    return () => {
        const current = terminalReaderListeners.get(terminalKey);
        if (!current) {
            return;
        }
        current.delete(listener);
        if (current.size === 0) {
            terminalReaderListeners.delete(terminalKey);
        }
    };
}

export function setTerminalReaderConfirmedTarget(
    terminalKey: string,
    ownerToken: symbol,
    target: TerminalConfirmedTarget | null,
): void {
    if (terminalReaderOwners.get(terminalKey) !== ownerToken) {
        return;
    }
    const previous = terminalConfirmedTargets.get(terminalKey) ?? null;
    if (target === null) {
        if (!previous) {
            return;
        }
        terminalConfirmedTargets.delete(terminalKey);
        notifyListeners(terminalConfirmedTargetListeners, terminalKey);
        return;
    }
    if (previous && previous.machineId === target.machineId && previous.terminalId === target.terminalId) {
        return;
    }
    terminalConfirmedTargets.set(terminalKey, target);
    notifyListeners(terminalConfirmedTargetListeners, terminalKey);
}

export function readTerminalReaderConfirmedTarget(terminalKey: string): TerminalConfirmedTarget | null {
    return terminalConfirmedTargets.get(terminalKey) ?? null;
}

export function subscribeTerminalReaderConfirmedTarget(
    terminalKey: string,
    listener: TerminalReaderListener,
): () => void {
    const existing = terminalConfirmedTargetListeners.get(terminalKey);
    const listeners = existing ?? new Set<TerminalReaderListener>();
    listeners.add(listener);
    if (!existing) {
        terminalConfirmedTargetListeners.set(terminalKey, listeners);
    }

    return () => {
        const current = terminalConfirmedTargetListeners.get(terminalKey);
        if (!current) {
            return;
        }
        current.delete(listener);
        if (current.size === 0) {
            terminalConfirmedTargetListeners.delete(terminalKey);
        }
    };
}

export function registerTerminalReaderRestartHandler(
    terminalKey: string,
    ownerToken: symbol,
    onRestart: () => void,
): () => void {
    const existing = terminalRestartHandlers.get(terminalKey);
    const byOwner = existing ?? new Map<symbol, () => void>();
    byOwner.set(ownerToken, onRestart);
    if (!existing) {
        terminalRestartHandlers.set(terminalKey, byOwner);
    }
    return () => {
        const current = terminalRestartHandlers.get(terminalKey);
        if (!current) {
            return;
        }
        if (current.get(ownerToken) === onRestart) {
            current.delete(ownerToken);
        }
        if (current.size === 0) {
            terminalRestartHandlers.delete(terminalKey);
        }
    };
}

export function requestTerminalReaderRestart(terminalKey: string): boolean {
    const owner = terminalReaderOwners.get(terminalKey);
    const onRestart = owner ? terminalRestartHandlers.get(terminalKey)?.get(owner) : undefined;
    if (terminalConfirmedTargets.delete(terminalKey)) {
        notifyListeners(terminalConfirmedTargetListeners, terminalKey);
    }
    if (onRestart) {
        onRestart();
        return true;
    }
    return false;
}
