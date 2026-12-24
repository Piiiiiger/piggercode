import * as React from 'react';

/** What the bar over a session can do with the terminal under it. */
export type SessionTerminalActions = Readonly<{
    /** Attaches again. */
    refresh: () => void;
    clear: () => void;
}>;

type Host = Readonly<{
    read: () => SessionTerminalActions | null;
    offer: (actions: SessionTerminalActions) => () => void;
    subscribe: (listener: () => void) => () => void;
}>;

function createHost(): Host {
    let current: SessionTerminalActions | null = null;
    const listeners = new Set<() => void>();
    const set = (next: SessionTerminalActions | null) => {
        if (current === next) return;
        current = next;
        for (const listener of listeners) listener();
    };
    return {
        read: () => current,
        offer: (actions) => {
            set(actions);
            return () => {
                if (current === actions) set(null);
            };
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}

const HostContext = React.createContext<Host | null>(null);
const subscribeToNothing = () => () => {};
const readNothing = () => null;

/** Around one session's page: its bar and its terminal. */
export function SessionTerminalActionsProvider(props: Readonly<{ children: React.ReactNode }>) {
    const [host] = React.useState(createHost);
    return <HostContext.Provider value={host}>{props.children}</HostContext.Provider>;
}

/** The terminal offers these for as long as it is on the page. `actions` must keep its identity. */
export function useOfferSessionTerminalActions(actions: SessionTerminalActions): void {
    const host = React.useContext(HostContext);
    React.useEffect(() => host?.offer(actions), [actions, host]);
}

/** Null while the page shows no terminal: a session that is starting, has ended, or still runs as a chat. */
export function useSessionTerminalActions(): SessionTerminalActions | null {
    const host = React.useContext(HostContext);
    return React.useSyncExternalStore(host?.subscribe ?? subscribeToNothing, host?.read ?? readNothing, readNothing);
}
