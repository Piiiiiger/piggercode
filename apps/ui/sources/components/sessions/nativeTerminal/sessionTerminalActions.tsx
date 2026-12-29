import * as React from 'react';

import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { resolveSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { useSessionCockpitSurfaceNavigation } from '@/components/workspaceCockpit/session/SessionCockpitSurfaceNavigation';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { deferOnWeb } from '@/utils/platform/deferOnWeb';
import { fireAndForget } from '@/utils/system/fireAndForget';

/** What the rest of a session's page can do with the terminal on it. */
export type SessionTerminalActions = Readonly<{
    /** Attaches again. */
    refresh: () => void;
    clear: () => void;
    /** Gives it the keyboard. */
    focus: () => void;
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

/** Goes to a session's terminal from whatever shows something of that session: a pane over it, a phone's other surface, a page of its own. */
export function useShowSessionTerminal(sessionId: string): () => void {
    const host = React.useContext(HostContext);
    const { closeDetails, closeRight } = useAppPaneScope(resolveSessionPaneScopeId(sessionId));
    const cockpit = useSessionCockpitSurfaceNavigation();
    const navigateToSession = useNavigateToSession();
    return React.useCallback(() => {
        deferOnWeb(() => {
            if (!host) {
                fireAndForget(navigateToSession(sessionId, { query: { mobileSurface: 'chat' } }), { tag: 'useShowSessionTerminal' });
                return;
            }
            // Closing leaves the tabs and what was open in them.
            closeDetails();
            closeRight();
            cockpit?.switchSurface('chat');
            requestAnimationFrame(() => host.read()?.focus());
        });
    }, [closeDetails, closeRight, cockpit, host, navigateToSession, sessionId]);
}
