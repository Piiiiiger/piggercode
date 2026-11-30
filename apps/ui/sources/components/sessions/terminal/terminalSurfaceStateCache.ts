import type { DaemonTerminalStreamEventUrl } from '@piggercode/protocol';

export type TerminalSurfaceState = Readonly<{
    terminalId: string | null;
    cursor: number;
    /** The latest output, kept to show the terminal again in a view that opens; at most the last 64,000 characters. */
    output: string;
    /** How many characters of output the terminal has had since it started or was cleared; `output` is the end of them. */
    outputEnd: number;
    detectedUrl: DaemonTerminalStreamEventUrl | null;
}>;

const TERMINAL_SURFACE_CACHE_MAX_ENTRIES = 12;
const TERMINAL_SURFACE_CACHE_MAX_OUTPUT_CHARS = 64_000;

const terminalSurfaceStateCache = new Map<string, TerminalSurfaceState>();
const terminalSurfaceStateListeners = new Map<string, Set<(state: TerminalSurfaceState) => void>>();

export function createEmptyTerminalSurfaceState(): TerminalSurfaceState {
    return {
        terminalId: null,
        cursor: 0,
        output: '',
        outputEnd: 0,
        detectedUrl: null,
    };
}

export function readTerminalSurfaceState(terminalKey: string): TerminalSurfaceState | null {
    const cached = terminalSurfaceStateCache.get(terminalKey) ?? null;
    if (!cached) {
        return null;
    }
    terminalSurfaceStateCache.delete(terminalKey);
    terminalSurfaceStateCache.set(terminalKey, cached);
    return cached;
}

export function replaceTerminalSurfaceState(terminalKey: string, state: TerminalSurfaceState): TerminalSurfaceState {
    const nextState = {
        ...state,
        output: trimTerminalSurfaceOutput(state.output),
    } satisfies TerminalSurfaceState;

    terminalSurfaceStateCache.delete(terminalKey);
    terminalSurfaceStateCache.set(terminalKey, nextState);
    evictOverflowTerminalSurfaceStates();
    notifyTerminalSurfaceStateListeners(terminalKey, nextState);
    return nextState;
}

export function updateTerminalSurfaceState(
    terminalKey: string,
    updater: (current: TerminalSurfaceState) => TerminalSurfaceState,
): TerminalSurfaceState {
    const current = readTerminalSurfaceState(terminalKey) ?? createEmptyTerminalSurfaceState();
    return replaceTerminalSurfaceState(terminalKey, updater(current));
}

function evictOverflowTerminalSurfaceStates(): void {
    while (terminalSurfaceStateCache.size > TERMINAL_SURFACE_CACHE_MAX_ENTRIES) {
        const oldestKey = terminalSurfaceStateCache.keys().next().value;
        if (typeof oldestKey !== 'string') {
            return;
        }
        terminalSurfaceStateCache.delete(oldestKey);
    }
}

export function subscribeTerminalSurfaceState(
    terminalKey: string,
    listener: (state: TerminalSurfaceState) => void,
): () => void {
    const existing = terminalSurfaceStateListeners.get(terminalKey);
    const listeners = existing ?? new Set<(state: TerminalSurfaceState) => void>();
    listeners.add(listener);
    if (!existing) {
        terminalSurfaceStateListeners.set(terminalKey, listeners);
    }

    return () => {
        const current = terminalSurfaceStateListeners.get(terminalKey);
        if (!current) {
            return;
        }
        current.delete(listener);
        if (current.size === 0) {
            terminalSurfaceStateListeners.delete(terminalKey);
        }
    };
}

function notifyTerminalSurfaceStateListeners(terminalKey: string, state: TerminalSurfaceState): void {
    const listeners = terminalSurfaceStateListeners.get(terminalKey);
    if (!listeners || listeners.size === 0) {
        return;
    }
    for (const listener of listeners) {
        listener(state);
    }
}

function trimTerminalSurfaceOutput(output: string): string {
    if (output.length <= TERMINAL_SURFACE_CACHE_MAX_OUTPUT_CHARS) {
        return output;
    }
    let start = output.length - TERMINAL_SURFACE_CACHE_MAX_OUTPUT_CHARS;
    const firstUnit = output.charCodeAt(start);
    if (firstUnit >= 0xdc00 && firstUnit <= 0xdfff) {
        start += 1;
    }
    return output.slice(start);
}
