import * as React from 'react';

/** Opens the search of the session list on screen. `returnFocus` runs when the user closes it again. */
export type OpenSessionListSearch = (returnFocus?: () => void) => void;

let currentHost: OpenSessionListSearch | null = null;
const listeners = new Set<() => void>();

function setHost(next: OpenSessionListSearch | null): void {
    if (currentHost === next) return;
    currentHost = next;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

const readHost = () => currentHost;

/** A session list offers its search to the bar above it while it is the one in use; null while it is not. */
export function useSessionListSearchHost(open: OpenSessionListSearch | null): void {
    React.useEffect(() => {
        if (!open) return;
        setHost(open);
        return () => {
            if (currentHost === open) setHost(null);
        };
    }, [open]);
}

/** The search of the session list on screen, for the button in the bar; null while no list is there to search. */
export function useSessionListSearch(): OpenSessionListSearch | null {
    return React.useSyncExternalStore(subscribe, readHost, readHost);
}
