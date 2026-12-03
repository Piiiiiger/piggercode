import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@piggercode/protocol/rpc';
import { createRpcCallError, createSocketIoAckTimeoutError } from '@piggercode/protocol/rpcErrors';

import { resolveTerminalAutoRetryDelayMs, TERMINAL_AUTO_RETRY_MAX_ATTEMPTS } from '@/components/sessions/terminal/terminalRpcRecovery';
import { flushHookEffects, renderHook } from '@/dev/testkit';

import { useMachineTerminalSession } from './useMachineTerminalSession';

const machineTerminalEnsureMock = vi.hoisted(() => vi.fn());
const machineTerminalRestartMock = vi.hoisted(() => vi.fn());
const machineTerminalRepaintMock = vi.hoisted(() => vi.fn());
const machineTerminalStreamReadMock = vi.hoisted(() => vi.fn());
const machineTerminalCloseMock = vi.hoisted(() => vi.fn());
const clearTerminalOutputMock = vi.hoisted(() => vi.fn());
const surfaceClearNonceRef = vi.hoisted(() => ({ current: null as null | { current: number } }));
const hydrateTerminalRendererIfNeededMock = vi.hoisted(() => vi.fn());
const replaceSurfaceStateMock = vi.hoisted(() => vi.fn());
const setDetectedUrlMock = vi.hoisted(() => vi.fn());
const syncDetectedUrlMock = vi.hoisted(() => vi.fn());
const updateSurfaceStateMock = vi.hoisted(() => vi.fn());
const writeTerminalOutputMock = vi.hoisted(() => vi.fn());
const onInputMock = vi.hoisted(() => vi.fn());
const onResizeMock = vi.hoisted(() => vi.fn());
const onReadyMock = vi.hoisted(() => vi.fn());
const initialTerminalSize = vi.hoisted(() => ({
    cols: 80,
    rows: 24,
}));
const latestTerminalSizeRef = vi.hoisted(() => ({
    current: initialTerminalSize,
}));
// One launch object for every render: a new one each render would re-run the connection effect forever.
const agentLaunch = { kind: 'session_attach', sessionId: 'session-1' } as const;
const otherAgentLaunch = { kind: 'session_attach', sessionId: 'session-2' } as const;

// What the kept output says about a terminal, and whether the view shows its output from the start.
const surfaceWorld = vi.hoisted(() => ({
    cached: null as null | { terminalId: string | null; cursor: number; output: string; outputEnd: number; detectedUrl: null },
    screenWhole: true,
}));
// Stable like the real hook's callback (a new function each render would re-run the connection effect forever).
const isScreenWholeMock = vi.hoisted(() => () => surfaceWorld.screenWhole);
// Whether this device's view is in use (app in front, window focused), and who listens for changes of it.
const viewWorld = vi.hoisted(() => ({
    visible: true,
    focused: true as boolean | undefined,
    listeners: new Set<() => void>(),
}));
const terminalReaderLeaseState = vi.hoisted(() => ({
    ownerByKey: new Map<string, symbol>(),
    confirmedByKey: new Map<string, { machineId: string; terminalId: string }>(),
    confirmedListenersByKey: new Map<string, Set<() => void>>(),
    restartHandlersByKey: new Map<string, Map<symbol, () => void>>(),
}));

const transportWorld = vi.hoisted(() => ({
    fencedByTarget: new Map<string, string>(),
    errorHandlers: new Set<(failure: { machineId: string; terminalId: string; errorCode: string }) => void>(),
    clearedTargets: [] as Array<{ machineId: string; terminalId: string }>,
}));

vi.mock('@/components/sessions/terminal/terminalSurfaceStateCache', () => ({
    createEmptyTerminalSurfaceState: () => ({
        terminalId: null,
        cursor: 0,
        output: '',
        outputEnd: 0,
        detectedUrl: null,
    }),
    readTerminalSurfaceState: () => surfaceWorld.cached,
}));

vi.mock('@/components/sessions/terminal/useEmbeddedTerminalTransportHandlers', () => ({
    useEmbeddedTerminalTransportHandlers: (params: Record<string, unknown>) => {
        const handler = params.onTerminalInputError as ((failure: { machineId: string; terminalId: string; errorCode: string }) => void) | undefined;
        React.useEffect(() => {
            if (!handler) return;
            transportWorld.errorHandlers.add(handler);
            return () => {
                transportWorld.errorHandlers.delete(handler);
            };
        }, [handler]);
        return {
            initialTerminalSize,
            latestTerminalSizeRef,
            onInput: onInputMock,
            onResize: onResizeMock,
            onReady: onReadyMock,
        };
    },
    readTerminalInputFenceError: (machineId: string, terminalId: string) =>
        transportWorld.fencedByTarget.get(`${machineId}\u0000${terminalId}`) ?? null,
    clearTerminalInputTargetState: (machineId: string, terminalId: string) => {
        transportWorld.fencedByTarget.delete(`${machineId}\u0000${terminalId}`);
        transportWorld.clearedTargets.push({ machineId, terminalId });
    },
}));

vi.mock('@/components/sessions/terminal/useTerminalSurfaceState', () => ({
    useTerminalSurfaceState: (params: { clearNonceRef: { current: number } }) => ({
        ...((surfaceClearNonceRef.current = params.clearNonceRef), {}),
        detectedUrl: null,
        clearTerminalOutput: clearTerminalOutputMock,
        hydrateTerminalRendererIfNeeded: hydrateTerminalRendererIfNeededMock,
        isScreenWhole: isScreenWholeMock,
        replaceSurfaceState: replaceSurfaceStateMock,
        setDetectedUrl: setDetectedUrlMock,
        syncDetectedUrl: syncDetectedUrlMock,
        updateSurfaceState: updateSurfaceStateMock,
        writeTerminalOutput: writeTerminalOutputMock,
    }),
}));

vi.mock('@/sync/ops/machineTerminal', () => ({
    machineTerminalEnsure: (...args: unknown[]) => machineTerminalEnsureMock(...args),
    machineTerminalRestart: (...args: unknown[]) => machineTerminalRestartMock(...args),
    machineTerminalRepaint: (...args: unknown[]) => machineTerminalRepaintMock(...args),
    machineTerminalStreamRead: (...args: unknown[]) => machineTerminalStreamReadMock(...args),
    machineTerminalClose: (...args: unknown[]) => machineTerminalCloseMock(...args),
}));

vi.mock('@/components/sessions/terminal/terminalReaderLeaseRegistry', () => {
    const notifyConfirmed = (terminalKey: string) => {
        const listeners = terminalReaderLeaseState.confirmedListenersByKey.get(terminalKey);
        if (!listeners) return;
        for (const listener of [...listeners]) listener();
    };
    return {
        claimTerminalReaderLease: (terminalKey: string, ownerToken: symbol) => {
            const currentOwner = terminalReaderLeaseState.ownerByKey.get(terminalKey);
            if (currentOwner && currentOwner !== ownerToken) {
                return false;
            }
            terminalReaderLeaseState.ownerByKey.set(terminalKey, ownerToken);
            return true;
        },
        hasTerminalReaderLease: (terminalKey: string, ownerToken: symbol) =>
            terminalReaderLeaseState.ownerByKey.get(terminalKey) === ownerToken,
        releaseTerminalReaderLease: (terminalKey: string, ownerToken: symbol) => {
            if (terminalReaderLeaseState.ownerByKey.get(terminalKey) === ownerToken) {
                terminalReaderLeaseState.ownerByKey.delete(terminalKey);
                if (terminalReaderLeaseState.confirmedByKey.delete(terminalKey)) {
                    notifyConfirmed(terminalKey);
                }
            }
        },
        subscribeTerminalReaderLeaseAvailability: () => () => {},
        setTerminalReaderConfirmedTarget: (
            terminalKey: string,
            ownerToken: symbol,
            target: { machineId: string; terminalId: string } | null,
        ) => {
            if (terminalReaderLeaseState.ownerByKey.get(terminalKey) !== ownerToken) return;
            const prev = terminalReaderLeaseState.confirmedByKey.get(terminalKey) ?? null;
            if (target === null) {
                if (!prev) return;
                terminalReaderLeaseState.confirmedByKey.delete(terminalKey);
                notifyConfirmed(terminalKey);
                return;
            }
            if (prev && prev.machineId === target.machineId && prev.terminalId === target.terminalId) return;
            terminalReaderLeaseState.confirmedByKey.set(terminalKey, target);
            notifyConfirmed(terminalKey);
        },
        readTerminalReaderConfirmedTarget: (terminalKey: string) =>
            terminalReaderLeaseState.confirmedByKey.get(terminalKey) ?? null,
        subscribeTerminalReaderConfirmedTarget: (terminalKey: string, listener: () => void) => {
            const set = terminalReaderLeaseState.confirmedListenersByKey.get(terminalKey) ?? new Set<() => void>();
            set.add(listener);
            terminalReaderLeaseState.confirmedListenersByKey.set(terminalKey, set);
            return () => {
                set.delete(listener);
                if (set.size === 0) terminalReaderLeaseState.confirmedListenersByKey.delete(terminalKey);
            };
        },
        registerTerminalReaderRestartHandler: (terminalKey: string, ownerToken: symbol, onRestart: () => void) => {
            const byOwner = terminalReaderLeaseState.restartHandlersByKey.get(terminalKey) ?? new Map<symbol, () => void>();
            byOwner.set(ownerToken, onRestart);
            terminalReaderLeaseState.restartHandlersByKey.set(terminalKey, byOwner);
            return () => {
                const current = terminalReaderLeaseState.restartHandlersByKey.get(terminalKey);
                if (!current) return;
                if (current.get(ownerToken) === onRestart) current.delete(ownerToken);
                if (current.size === 0) terminalReaderLeaseState.restartHandlersByKey.delete(terminalKey);
            };
        },
        requestTerminalReaderRestart: (terminalKey: string) => {
            const owner = terminalReaderLeaseState.ownerByKey.get(terminalKey);
            const onRestart = owner ? terminalReaderLeaseState.restartHandlersByKey.get(terminalKey)?.get(owner) : undefined;
            if (terminalReaderLeaseState.confirmedByKey.delete(terminalKey)) {
                notifyConfirmed(terminalKey);
            }
            if (onRestart) {
                onRestart();
                return true;
            }
            return false;
        },
    };
});

// The app's lifecycle signals (AppState, page visibility, window focus): an environment adapter.
vi.mock('@/utils/runtime/isRuntimeActive', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/runtime/isRuntimeActive')>()),
    isHostVisible: () => viewWorld.visible,
    subscribeToRuntimeActiveChange: (listener: () => void) => {
        viewWorld.listeners.add(listener);
        return () => {
            viewWorld.listeners.delete(listener);
        };
    },
}));
vi.mock('@/utils/runtime/readHostWindowFocus', () => ({
    readHostWindowFocus: () => viewWorld.focused,
}));

function changeViewInUse(change: Readonly<{ visible?: boolean; focused?: boolean }>) {
    if (change.visible !== undefined) viewWorld.visible = change.visible;
    if (change.focused !== undefined) viewWorld.focused = change.focused;
    for (const listener of [...viewWorld.listeners]) listener();
}

vi.mock('@/utils/timing/time', () => ({
    delay: vi.fn(async () => undefined),
}));

describe('useMachineTerminalSession', () => {
    beforeEach(() => {
        machineTerminalEnsureMock.mockReset();
        machineTerminalRestartMock.mockReset();
        machineTerminalRepaintMock.mockReset();
        machineTerminalStreamReadMock.mockReset();
        machineTerminalCloseMock.mockReset();
        terminalReaderLeaseState.ownerByKey.clear();
        terminalReaderLeaseState.confirmedByKey.clear();
        terminalReaderLeaseState.confirmedListenersByKey.clear();
        terminalReaderLeaseState.restartHandlersByKey.clear();
        transportWorld.fencedByTarget.clear();
        transportWorld.errorHandlers.clear();
        transportWorld.clearedTargets.length = 0;
        viewWorld.visible = true;
        viewWorld.focused = true;
        viewWorld.listeners.clear();
        surfaceWorld.cached = null;
        surfaceWorld.screenWhole = true;
        clearTerminalOutputMock.mockReset();
        // As the real surface state: a cleared view shows the output from its (new) start.
        clearTerminalOutputMock.mockImplementation(() => {
            surfaceWorld.screenWhole = true;
        });
        hydrateTerminalRendererIfNeededMock.mockReset();
        replaceSurfaceStateMock.mockReset();
        setDetectedUrlMock.mockReset();
        syncDetectedUrlMock.mockReset();
        updateSurfaceStateMock.mockReset();
        writeTerminalOutputMock.mockReset();
        onInputMock.mockReset();
        onResizeMock.mockReset();
        onReadyMock.mockReset();

        machineTerminalEnsureMock.mockResolvedValue({
            ok: true,
            terminalId: 'terminal-1',
            reused: false,
        });
        machineTerminalRestartMock.mockResolvedValue({
            ok: true,
            terminalId: 'terminal-2',
            reused: false,
        });
        // The machine redraws the screen; its output starts at 900.
        machineTerminalRepaintMock.mockResolvedValue({ ok: true, cursor: 900 });
        machineTerminalStreamReadMock.mockResolvedValue({
            ok: true,
            terminalId: 'terminal-1',
            events: [],
            nextCursor: 0,
            done: true,
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('asks the machine to hold each read open, and pauses between empty answers only for a machine that answers at once', async () => {
        const { delay } = await import('@/utils/timing/time');
        const order: string[] = [];
        vi.mocked(delay).mockImplementation(async () => {
            order.push('pause');
        });
        const empty = { ok: true, terminalId: 'terminal-1', events: [], nextCursor: 0, done: false } as const;
        machineTerminalStreamReadMock
            // Held open until its wait ran out: ask again at once.
            .mockImplementationOnce(async () => {
                order.push('read');
                return { ...empty, waited: true };
            })
            // An older machine answers empty at once: pause before asking again.
            .mockImplementationOnce(async () => {
                order.push('read');
                return empty;
            })
            .mockImplementation(async () => {
                order.push('read');
                return { ...empty, done: true };
            });

        const terminalRef = { current: null };
        const launch = { kind: 'session_attach', sessionId: 'session-1' } as const;
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session:session-1:attached',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            await flushHookEffects();

            expect(machineTerminalStreamReadMock.mock.calls[0]?.[1]).toMatchObject({ waitMs: 15_000 });
            expect(machineTerminalStreamReadMock.mock.calls[0]?.[2]?.timeoutMs).toBeGreaterThan(15_000);
            expect(order.slice(0, 4)).toEqual(['read', 'read', 'pause', 'read']);
        } finally {
            vi.mocked(delay).mockImplementation(async () => undefined);
            await hook.unmount();
        }
    });

    it('shows what was typed after Clear while a read was held open', async () => {
        let answerHeldRead: (value: unknown) => void = () => undefined;
        machineTerminalStreamReadMock
            .mockImplementationOnce(() => new Promise((resolve) => {
                answerHeldRead = resolve;
            }))
            .mockResolvedValue({ ok: true, terminalId: 'terminal-1', events: [], nextCursor: 1, done: true });
        const terminalRef = { current: null };
        const launch = { kind: 'session_attach', sessionId: 'session-1' } as const;
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session:session-1:attached',
            terminalRef,
        }));
        clearTerminalOutputMock.mockImplementation(() => {
            if (surfaceClearNonceRef.current) surfaceClearNonceRef.current.current += 1;
        });
        try {
            await flushHookEffects();
            hook.getCurrent().clearTerminal();
            answerHeldRead({ ok: true, terminalId: 'terminal-1', events: [{ t: 'data', data: 'typed' }], nextCursor: 1, done: false, waited: true });
            await flushHookEffects();

            expect(writeTerminalOutputMock).toHaveBeenCalledWith('typed');
        } finally {
            await hook.unmount();
        }
    });

    it('keeps the stable terminal key on a typed session-attach request', async () => {
        const terminalRef = { current: null };
        const launch = { kind: 'session_attach', sessionId: 'session-1' } as const;
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session:session-1:attached',
            terminalRef,
        }));
        await flushHookEffects();

        expect(machineTerminalEnsureMock).toHaveBeenCalledWith('machine-1', expect.objectContaining({
            terminalKey: 'session:session-1:attached',
            launch: { kind: 'session_attach', sessionId: 'session-1' },
        }));

        await hook.unmount();
    });

    it('waits for the session\'s computer while it is offline, instead of calling the session one without a computer', async () => {
        // An offline computer is no target for calls, so the session has no machine id to call until it is back.
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: null,
            cwd: null,
            launch: { kind: 'session_attach', sessionId: 'session-offline' },
            machineReachable: false,
            machineRpcTargetAvailable: false,
            terminalKey: 'terminal-key-offline-machine',
            terminalRef: { current: null },
        }));
        await flushHookEffects();

        expect(hook.getCurrent().error).toBe('terminal_machine_waiting');
        expect(hook.getCurrent().status).not.toBe('error');

        await hook.unmount();
    });

    it('releases the reader lease after an early validation error so another pane can connect', async () => {
        const terminalRef = { current: null };
        const failed = await renderHook(() => useMachineTerminalSession({
            machineId: null,
            cwd: '/repo',
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'terminal-key-validation',
            terminalRef,
        }));
        await flushHookEffects();

        expect(failed.getCurrent().error).toBe('terminal_missing_machine_target');

        const next = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: '/repo',
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'terminal-key-validation',
            terminalRef,
        }));
        await flushHookEffects();

        expect(machineTerminalEnsureMock).toHaveBeenCalledTimes(1);

        await failed.unmount();
        await next.unmount();
    });

    it('reconnects by itself when the connection drops during a read, instead of showing an error', async () => {
        const terminalRef = { current: null };
        machineTerminalStreamReadMock.mockRejectedValueOnce(new Error('socket has been disconnected'));

        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: '/repo',
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'terminal-key-socket-drop',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            expect(hook.getCurrent().error).toBeNull();
            await vi.waitFor(async () => {
                await flushHookEffects();
                expect(machineTerminalEnsureMock).toHaveBeenCalledTimes(2);
            }, { timeout: 3_000 });
        } finally {
            await hook.unmount();
        }
    });

    it('releases the reader lease after a fatal RPC failure so another pane can retry', async () => {
        const terminalRef = { current: null };
        machineTerminalEnsureMock.mockRejectedValueOnce(new Error('rpc exploded'));

        const failed = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: '/repo',
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'terminal-key-rpc-error',
            terminalRef,
        }));
        await flushHookEffects();

        expect(failed.getCurrent().error).toBe('rpc exploded');

        const next = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: '/repo',
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'terminal-key-rpc-error',
            terminalRef,
        }));
        await flushHookEffects();

        expect(machineTerminalEnsureMock).toHaveBeenCalledTimes(2);

        await failed.unmount();
        await next.unmount();
    });

    it.each([
        {
            name: 'the stream finishes with done',
            firstReadResult: {
                ok: true,
                terminalId: 'terminal-1',
                events: [],
                nextCursor: 0,
                done: true,
            },
        },
        {
            name: 'the stream emits exit',
            firstReadResult: {
                ok: true,
                terminalId: 'terminal-1',
                events: [{ t: 'exit', exitCode: 0 }],
                nextCursor: 0,
                done: false,
            },
        },
        {
            name: 'the stream fails with a non-recoverable error',
            firstReadResult: {
                ok: false,
                errorCode: 'terminal_session_missing',
            },
        },
    ])('releases the reader lease after $name so another pane can reconnect', async ({ firstReadResult }) => {
        const terminalRef = { current: null };
        machineTerminalStreamReadMock
            .mockResolvedValueOnce(firstReadResult)
            .mockResolvedValue({
                ok: true,
                terminalId: 'terminal-2',
                events: [],
                nextCursor: 0,
                done: true,
            });

        const finished = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: '/repo',
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'terminal-key-stream-release',
            terminalRef,
        }));
        await flushHookEffects();

        const next = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: '/repo',
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'terminal-key-stream-release',
            terminalRef,
        }));
        await flushHookEffects();

        expect(machineTerminalEnsureMock).toHaveBeenCalledTimes(2);

        await finished.unmount();
        await next.unmount();
    });
    it.each([
        { known: 'its id known', offline: { machineId: 'machine-1' as string | null, targetAvailable: true } },
        // An offline machine is no target for calls either: its id comes back in the same update as its presence.
        { known: 'no id while offline', offline: { machineId: null as string | null, targetAvailable: false } },
    ])('waits for a machine this app sees as offline instead of failing, and connects once it is back ($known)', async ({ offline }) => {
        const terminalRef = { current: null };
        const launch = { kind: 'session_attach', sessionId: 'session-1' } as const;
        type Props = { machineId: string | null; targetAvailable: boolean; reachable: boolean };
        const hook = await renderHook((props: Props) => useMachineTerminalSession({
            machineId: props.machineId,
            cwd: null,
            launch,
            machineReachable: props.reachable,
            machineRpcTargetAvailable: props.targetAvailable,
            terminalKey: 'session-attach:waiting',
            terminalRef,
        }), { initialProps: { ...offline, reachable: false } });
        try {
            await flushHookEffects();
            expect(hook.getCurrent().status).toBe('connecting');
            expect(hook.getCurrent().error).toBe('terminal_machine_waiting');
            expect(machineTerminalEnsureMock).not.toHaveBeenCalled();

            await hook.rerender({ machineId: 'machine-1', targetAvailable: true, reachable: true });
            await flushHookEffects();
            expect(machineTerminalEnsureMock).toHaveBeenCalledTimes(1);
            expect(hook.getCurrent().error).toBeNull();
        } finally {
            await hook.unmount();
        }
    });

    it('keeps reading a connected terminal while this app sees its machine as offline for a moment', async () => {
        // Presence comes from heartbeats read against this device's clock, so it can say offline while the
        // terminal still answers: only a read that fails ends a working connection.
        const terminalRef = { current: null };
        // A held read: the view stays connected.
        machineTerminalStreamReadMock.mockImplementation(() => new Promise(() => {}));
        const hook = await renderHook((reachable: boolean) => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: '/repo',
            machineReachable: reachable,
            machineRpcTargetAvailable: true,
            terminalKey: 'terminal-key-presence-flicker',
            terminalRef,
        }), { initialProps: true });
        try {
            await flushHookEffects();
            expect(hook.getCurrent().status).toBe('connected');

            await hook.rerender(false);
            await flushHookEffects();
            expect(hook.getCurrent().status).toBe('connected');
            expect(hook.getCurrent().error).toBeNull();

            await hook.rerender(true);
            await flushHookEffects();
            expect(hook.getCurrent().status).toBe('connected');
            expect(machineTerminalEnsureMock).toHaveBeenCalledTimes(1);
            expect(machineTerminalStreamReadMock).toHaveBeenCalledTimes(1);
        } finally {
            await hook.unmount();
        }
    });

    it('keeps reconnecting for as long as this app is offline, instead of giving up with an error', async () => {
        vi.useFakeTimers();
        const terminalRef = { current: null };
        // Offline, nothing reaches the machine: connecting fails as well as reading.
        const offline = () => Promise.reject(new Error('socket has been disconnected'));
        for (let i = 0; i < 9; i += 1) machineTerminalEnsureMock.mockImplementationOnce(offline);
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: '/repo',
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'terminal-key-offline',
            terminalRef,
        }));
        try {
            for (let i = 0; i < 12; i += 1) {
                await vi.advanceTimersByTimeAsync(5_000);
                expect(hook.getCurrent().status).not.toBe('error');
            }
            // Back online: the tenth attempt connects.
            expect(machineTerminalEnsureMock.mock.calls.length).toBeGreaterThanOrEqual(10);
        } finally {
            await hook.unmount();
            vi.useRealTimers();
        }
    });

    it('has an agent terminal\'s screen drawn again in place when output was dropped before the view read it', async () => {
        const terminalRef = { current: null };
        machineTerminalStreamReadMock.mockResolvedValueOnce({
            ok: true,
            terminalId: 'terminal-1',
            events: [{ t: 'gap', droppedBefore: 120 }, { t: 'data', data: '\x1b[27;54H7' }],
            nextCursor: 500,
            done: false,
        });
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:gap',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            await flushHookEffects();
            expect(machineTerminalRepaintMock).toHaveBeenCalledWith('machine-1', { terminalId: 'terminal-1' });
            expect(clearTerminalOutputMock).toHaveBeenCalled();
            expect(machineTerminalRestartMock).not.toHaveBeenCalled();
            expect(writeTerminalOutputMock).not.toHaveBeenCalledWith('\r\n[Output truncated]\r\n');
            expect(writeTerminalOutputMock).not.toHaveBeenCalledWith('\x1b[27;54H7');
            // It reads on from the redrawn screen, not from the older output after the gap.
            expect(machineTerminalStreamReadMock.mock.calls[1]?.[1]).toMatchObject({ terminalId: 'terminal-1', cursor: 900 });
        } finally {
            await hook.unmount();
        }
    });

    it('has an agent terminal\'s screen drawn again in place when a new view could be given only the end of its output', async () => {
        const terminalRef = { current: null };
        // The kept output of this attach no longer reaches back to its start.
        surfaceWorld.cached = { terminalId: 'terminal-1', cursor: 4_000, output: 'tail of the output', outputEnd: 90_000, detectedUrl: null };
        surfaceWorld.screenWhole = false;
        machineTerminalEnsureMock.mockResolvedValueOnce({ ok: true, terminalId: 'terminal-1', reused: true });
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:reopened',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            await flushHookEffects();
            expect(machineTerminalRepaintMock).toHaveBeenCalledWith('machine-1', { terminalId: 'terminal-1' });
            expect(clearTerminalOutputMock).toHaveBeenCalled();
            expect(machineTerminalRestartMock).not.toHaveBeenCalled();
            expect(machineTerminalStreamReadMock.mock.calls[0]?.[1]).toMatchObject({ terminalId: 'terminal-1', cursor: 900 });
        } finally {
            await hook.unmount();
        }
    });
    it('has an agent terminal\'s screen drawn again for a second view that could be given only the end of its output', async () => {
        const terminalRef = { current: null };
        // Another view already reads this terminal.
        terminalReaderLeaseState.ownerByKey.set('session-attach:second-view', Symbol('other view'));
        surfaceWorld.cached = { terminalId: 'terminal-1', cursor: 4_000, output: 'tail of the output', outputEnd: 90_000, detectedUrl: null };
        surfaceWorld.screenWhole = false;
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:second-view',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            expect(machineTerminalEnsureMock).not.toHaveBeenCalled();
            expect(machineTerminalRepaintMock).toHaveBeenCalledWith('machine-1', { terminalId: 'terminal-1' });
            expect(machineTerminalRestartMock).not.toHaveBeenCalled();
            // The view that reads the terminal reads on from where it is, and nothing it shows is cleared.
            expect(machineTerminalStreamReadMock).not.toHaveBeenCalled();
            expect(clearTerminalOutputMock).not.toHaveBeenCalled();
        } finally {
            await hook.unmount();
        }
    });

    it('keeps a second view\'s screen when its redraw did not get through, without attaching afresh or connecting again', async () => {
        const terminalRef = { current: null };
        terminalReaderLeaseState.ownerByKey.set('session-attach:second-view-dropped', Symbol('other view'));
        surfaceWorld.cached = { terminalId: 'terminal-1', cursor: 4_000, output: 'tail of the output', outputEnd: 90_000, detectedUrl: null };
        surfaceWorld.screenWhole = false;
        machineTerminalRepaintMock.mockRejectedValueOnce(new Error('socket has been disconnected'));
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:second-view-dropped',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            expect(machineTerminalRepaintMock).toHaveBeenCalledTimes(1);
            // Past the first pause a retry would take: it asks again the next time it opens, and meanwhile nothing
            // is attached afresh, cleared or asked again.
            await new Promise((resolve) => setTimeout(resolve, resolveTerminalAutoRetryDelayMs(1) * 2));
            await flushHookEffects();
            expect(machineTerminalRepaintMock).toHaveBeenCalledTimes(1);
            expect(machineTerminalRestartMock).not.toHaveBeenCalled();
            expect(machineTerminalEnsureMock).not.toHaveBeenCalled();
            expect(clearTerminalOutputMock).not.toHaveBeenCalled();
            expect(hook.getCurrent().error).toBeNull();
        } finally {
            await hook.unmount();
        }
    });

    it('gives up with an error when the screen is never drawn again in time, instead of connecting again forever', async () => {
        const terminalRef = { current: null };
        surfaceWorld.cached = { terminalId: 'terminal-1', cursor: 4_000, output: 'tail of the output', outputEnd: 90_000, detectedUrl: null };
        surfaceWorld.screenWhole = false;
        machineTerminalEnsureMock.mockResolvedValue({ ok: true, terminalId: 'terminal-1', reused: true });
        // The machine takes every attach, but no redraw is answered in time.
        machineTerminalRepaintMock.mockRejectedValue(createSocketIoAckTimeoutError());
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:redraw-timeouts',
            terminalRef,
        }));
        try {
            await vi.waitFor(async () => {
                await flushHookEffects();
                expect(hook.getCurrent().status).toBe('error');
            }, { timeout: 3_000 });
            expect(hook.getCurrent().error).toBe('terminal_rpc_target_unavailable');
            expect(machineTerminalEnsureMock.mock.calls.length).toBeLessThanOrEqual(TERMINAL_AUTO_RETRY_MAX_ATTEMPTS + 1);
            expect(machineTerminalRestartMock).not.toHaveBeenCalled();
        } finally {
            await hook.unmount();
        }
    });

    it('keeps a view before the gap until its redraw is answered, so a dropped connection or a reopened view asks again', async () => {
        const terminalRef = { current: null };
        const gapRead = {
            ok: true,
            terminalId: 'terminal-1',
            events: [{ t: 'gap', droppedBefore: 120 }, { t: 'data', data: '\x1b[27;54H7' }],
            nextCursor: 500,
            done: false,
        };
        // The machine reports the gap to every read that starts before it.
        machineTerminalStreamReadMock.mockResolvedValueOnce(gapRead).mockResolvedValueOnce(gapRead);
        // The connection drops while the first redraw is on its way.
        machineTerminalRepaintMock.mockRejectedValueOnce(new Error('socket has been disconnected'));
        // The cursor each change of the kept output would leave (what a reopened view would start from).
        const keptCursors = () => updateSurfaceStateMock.mock.calls.map(([update]) =>
            (update as (current: { cursor: number }) => { cursor: number })({ cursor: -1 }).cursor);
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:dropped-redraw',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            expect(keptCursors()).not.toContain(500);
            // A redraw that did not get through is no answer that the machine cannot redraw: the view connects
            // again by itself and asks again from before the gap, without attaching afresh.
            await vi.waitFor(async () => {
                await flushHookEffects();
                expect(machineTerminalRepaintMock).toHaveBeenCalledTimes(2);
            }, { timeout: 3_000 });
            await flushHookEffects();
            expect(machineTerminalRestartMock).not.toHaveBeenCalled();
            expect(machineTerminalStreamReadMock.mock.calls.map(([, request]) => (request as { cursor: number }).cursor)).toEqual([0, 0, 900]);
            expect(writeTerminalOutputMock).not.toHaveBeenCalledWith('\x1b[27;54H7');
        } finally {
            await hook.unmount();
        }
    });

    it('drops a read that was on its way when the view was cleared, a gap in it too, and still ends with the terminal', async () => {
        let answerRead: (value: unknown) => void = () => undefined;
        machineTerminalStreamReadMock.mockImplementationOnce(() => new Promise((resolve) => {
            answerRead = resolve;
        }));
        const terminalRef = { current: null };
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:cleared-gap',
            terminalRef,
        }));
        clearTerminalOutputMock.mockImplementation(() => {
            if (surfaceClearNonceRef.current) surfaceClearNonceRef.current.current += 1;
        });
        try {
            await flushHookEffects();
            hook.getCurrent().clearTerminal();
            answerRead({
                ok: true,
                terminalId: 'terminal-1',
                events: [{ t: 'gap', droppedBefore: 120 }, { t: 'exit', exitCode: 0, signal: null }],
                nextCursor: 500,
                done: true,
            });
            await flushHookEffects();

            expect(machineTerminalRepaintMock).not.toHaveBeenCalled();
            expect(machineTerminalRestartMock).not.toHaveBeenCalled();
            expect(hook.getCurrent().status).toBe('exited');
        } finally {
            await hook.unmount();
        }
    });

    it('takes the window for this device when its view opens on an attach that already ran, and again each time it comes back into use', async () => {
        const terminalRef = { current: null };
        machineTerminalEnsureMock.mockResolvedValueOnce({ ok: true, terminalId: 'terminal-1', reused: true });
        // A held read: the view stays connected.
        machineTerminalStreamReadMock.mockImplementation(() => new Promise(() => {}));
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:claim',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            expect(machineTerminalRepaintMock).toHaveBeenCalledTimes(1);
            expect(machineTerminalRepaintMock).toHaveBeenCalledWith('machine-1', { terminalId: 'terminal-1' });

            // Another window or device is used meanwhile, then this one again.
            changeViewInUse({ focused: false });
            changeViewInUse({ focused: true });
            await flushHookEffects();
            expect(machineTerminalRepaintMock).toHaveBeenCalledTimes(2);
            changeViewInUse({ visible: false });
            changeViewInUse({ visible: true });
            await flushHookEffects();
            expect(machineTerminalRepaintMock).toHaveBeenCalledTimes(3);

            // Still in use: nothing more to tell.
            changeViewInUse({});
            await flushHookEffects();
            expect(machineTerminalRepaintMock).toHaveBeenCalledTimes(3);
            // Its screen was whole: nothing was cleared.
            expect(clearTerminalOutputMock).not.toHaveBeenCalled();
        } finally {
            await hook.unmount();
        }
    });

    it('does not take the window for a terminal covered by another screen, and takes it once its screen is shown again', async () => {
        const terminalRef = { current: null };
        machineTerminalEnsureMock.mockResolvedValueOnce({ ok: true, terminalId: 'terminal-1', reused: true });
        machineTerminalStreamReadMock.mockImplementation(() => new Promise(() => {}));
        const hook = await renderHook((props: Readonly<{ viewFocused: boolean }>) => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:covered',
            terminalRef,
            viewFocused: props.viewFocused,
        }), { initialProps: { viewFocused: false } });
        try {
            await flushHookEffects();
            // The app goes to the background and comes back while the session's files are shown.
            changeViewInUse({ visible: false });
            changeViewInUse({ visible: true });
            await flushHookEffects();
            expect(machineTerminalRepaintMock).not.toHaveBeenCalled();

            await hook.rerender({ viewFocused: true });
            await flushHookEffects();
            expect(machineTerminalRepaintMock).toHaveBeenCalledTimes(1);
            expect(machineTerminalRepaintMock).toHaveBeenCalledWith('machine-1', { terminalId: 'terminal-1' });
        } finally {
            await hook.unmount();
        }
    });

    it('takes the window of the next conversation a view is reused for', async () => {
        const terminalRef = { current: null };
        machineTerminalEnsureMock
            .mockResolvedValueOnce({ ok: true, terminalId: 'terminal-1', reused: true })
            .mockResolvedValueOnce({ ok: true, terminalId: 'terminal-2', reused: true });
        machineTerminalStreamReadMock.mockImplementation(() => new Promise(() => {}));
        const hook = await renderHook((props: Readonly<{ second: boolean }>) => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: props.second ? otherAgentLaunch : agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: props.second ? 'session-attach:session-2' : 'session-attach:session-1',
            terminalRef,
        }), { initialProps: { second: false } });
        try {
            await flushHookEffects();
            expect(machineTerminalRepaintMock).toHaveBeenCalledWith('machine-1', { terminalId: 'terminal-1' });

            await hook.rerender({ second: true });
            await flushHookEffects();
            await flushHookEffects();
            expect(machineTerminalRepaintMock).toHaveBeenCalledTimes(2);
            expect(machineTerminalRepaintMock).toHaveBeenLastCalledWith('machine-1', { terminalId: 'terminal-2' });
        } finally {
            await hook.unmount();
        }
    });

    it('leaves the window alone after a new attach, which already has it, and for a shell terminal', async () => {
        const terminalRef = { current: null };
        machineTerminalEnsureMock
            .mockResolvedValueOnce({ ok: true, terminalId: 'terminal-1', reused: false })
            .mockResolvedValueOnce({ ok: true, terminalId: 'shell-1', reused: true });
        machineTerminalStreamReadMock.mockImplementation(() => new Promise(() => {}));
        const agent = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:fresh',
            terminalRef,
        }));
        const shell = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: '/home/me/project',
            launch: null,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session:shell',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            expect(machineTerminalEnsureMock).toHaveBeenCalledTimes(2);
            expect(machineTerminalRepaintMock).not.toHaveBeenCalled();
        } finally {
            await shell.unmount();
            await agent.unmount();
        }
    });

    it('attaches an agent terminal afresh when its machine cannot draw the screen again (an older CLI or another host)', async () => {
        const terminalRef = { current: null };
        surfaceWorld.cached = { terminalId: 'terminal-1', cursor: 4_000, output: 'tail of the output', outputEnd: 90_000, detectedUrl: null };
        surfaceWorld.screenWhole = false;
        machineTerminalEnsureMock.mockResolvedValueOnce({ ok: true, terminalId: 'terminal-1', reused: true });
        machineTerminalRepaintMock
            .mockResolvedValueOnce({ ok: false, errorCode: 'terminal_repaint_unsupported', error: 'terminal_repaint_unsupported' })
            // An older CLI offers no redraw: the relay answers that no such method is available.
            .mockRejectedValueOnce(createRpcCallError({
                error: RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE,
                errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
            }));
        terminalReaderLeaseState.ownerByKey.set('session-attach:old-second-view', Symbol('other view'));
        // The second pane first: it clears nothing, while the reading view's fallback clears the shared screen.
        const secondView = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:old-second-view',
            terminalRef,
        }));
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:no-repaint',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            await flushHookEffects();
            expect(machineTerminalRepaintMock).toHaveBeenCalledTimes(2);
            expect(machineTerminalRestartMock).toHaveBeenCalledTimes(2);
            expect(machineTerminalRestartMock).toHaveBeenCalledWith('machine-1', expect.objectContaining({ terminalKey: 'session-attach:no-repaint' }));
            expect(machineTerminalRestartMock).toHaveBeenCalledWith('machine-1', expect.objectContaining({ terminalKey: 'session-attach:old-second-view' }));
        } finally {
            await secondView.unmount();
            await hook.unmount();
        }
    });
    it('keeps the screen in sight while it connects again after a dropped connection', async () => {
        const terminalRef = { current: null };
        machineTerminalStreamReadMock
            .mockResolvedValueOnce({ ok: true, terminalId: 'terminal-1', events: [{ t: 'data', data: '> ' }], nextCursor: 1, done: false })
            .mockRejectedValueOnce(new Error('socket has been disconnected'));
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:reconnecting',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            await flushHookEffects();
            expect(hook.getCurrent().status).toBe('reconnecting');
            expect(hook.getCurrent().error).toBeNull();
        } finally {
            await hook.unmount();
        }
    });

    it('puts only the login links of an agent terminal in the link bar', async () => {
        const terminalRef = { current: null };
        const login = { t: 'url', url: 'https://claude.ai/oauth/authorize?code=1', kind: 'auth' } as const;
        machineTerminalStreamReadMock.mockResolvedValueOnce({
            ok: true,
            terminalId: 'terminal-1',
            events: [{ t: 'url', url: 'https://example.com/docs', kind: 'generic' }, login],
            nextCursor: 2,
            done: false,
        });
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:links',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            await flushHookEffects();
            expect(syncDetectedUrlMock.mock.calls).toEqual([[login]]);
        } finally {
            await hook.unmount();
        }
    });

    it('coalesces multiple data chunks from a single stream read into one renderer write', async () => {
        const terminalRef = { current: null };
        machineTerminalStreamReadMock.mockResolvedValueOnce({
            ok: true,
            terminalId: 'terminal-1',
            events: [
                { t: 'data', data: '╭──╮\r\n' },
                { t: 'data', data: '│中文│\r\n' },
                { t: 'data', data: '╰──╯\r\n' },
            ],
            nextCursor: 3,
            done: false,
        });
        const hook = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:coalesced-read',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            await flushHookEffects();
            expect(writeTerminalOutputMock).toHaveBeenCalledTimes(1);
            expect(writeTerminalOutputMock).toHaveBeenCalledWith('╭──╮\r\n│中文│\r\n╰──╯\r\n');
        } finally {
            await hook.unmount();
        }
    });

    it('surfaces specific daemon error messages (such as an offline shared folder) while keeping generic error codes intact, and caps initial ack-timeout retries to 1', async () => {
        const terminalRef = { current: null };
        machineTerminalEnsureMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'terminal_cwd_denied',
            error: '~/code is a folder the computer laptop shares here, and that computer is not answering now.',
        });

        const specific = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: '~/code/repo',
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'ws-shared-offline',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            expect(specific.getCurrent().status).toBe('error');
            expect(specific.getCurrent().error).toBe(
                '~/code is a folder the computer laptop shares here, and that computer is not answering now.',
            );
        } finally {
            await specific.unmount();
        }

        // Ack timeouts during initial connecting (before any screen is shown) retry once, then surface error + Retry
        machineTerminalEnsureMock.mockReset();
        const ackTimeoutErr = Object.assign(new Error('operation has timed out'), {
            code: 'SOCKET_ACK_TIMEOUT',
            rpcErrorCode: 'SOCKET_ACK_TIMEOUT',
        });
        machineTerminalEnsureMock
            .mockRejectedValueOnce(ackTimeoutErr)
            .mockRejectedValueOnce(ackTimeoutErr);

        const timedOut = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:ack-timeout',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            await vi.waitFor(async () => {
                await flushHookEffects();
                expect(timedOut.getCurrent().status).toBe('error');
            }, { timeout: 2_500 });
            expect(machineTerminalEnsureMock).toHaveBeenCalledTimes(2);
            expect(timedOut.getCurrent().error).toBe('terminal_rpc_target_unavailable');
        } finally {
            await timedOut.unmount();
        }

        // Outer server-scoped MACHINE_RPC_TIMEOUT is classified identically to socket ack timeout
        machineTerminalEnsureMock.mockReset();
        const machineTimeoutErr = Object.assign(
            new Error('Machine RPC timed out after 12000ms while using active scope for daemon.terminal.ensure'),
            { code: 'MACHINE_RPC_TIMEOUT' },
        );
        machineTerminalEnsureMock
            .mockRejectedValueOnce(machineTimeoutErr)
            .mockRejectedValueOnce(machineTimeoutErr);

        const machineTimedOut = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:machine-rpc-timeout',
            terminalRef,
        }));
        try {
            await flushHookEffects();
            await vi.waitFor(async () => {
                await flushHookEffects();
                expect(machineTimedOut.getCurrent().status).toBe('error');
            }, { timeout: 2_500 });
            expect(machineTerminalEnsureMock).toHaveBeenCalledTimes(2);
            expect(machineTimedOut.getCurrent().error).toBe('terminal_rpc_target_unavailable');
        } finally {
            await machineTimedOut.unmount();
        }

        // Timed-out restart does not run destructive restart a second time on retry; unmount close swallows rejections
        machineTerminalEnsureMock.mockReset();
        machineTerminalRestartMock.mockReset();
        machineTerminalCloseMock.mockReset();
        machineTerminalEnsureMock.mockResolvedValue({ ok: true, terminalId: 'terminal-1', reused: false });
        machineTerminalStreamReadMock.mockImplementation(() => new Promise(() => {}));
        machineTerminalRestartMock.mockRejectedValueOnce(machineTimeoutErr);
        machineTerminalCloseMock.mockRejectedValueOnce(machineTimeoutErr);

        const restartable = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: '/tmp',
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'restart-timeout-once',
            terminalRef,
            closeOnUnmount: true,
        }));
        await flushHookEffects();
        expect(machineTerminalEnsureMock).toHaveBeenCalledTimes(1);

        restartable.getCurrent().requestRestart();
        await flushHookEffects();
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(machineTerminalEnsureMock).toHaveBeenCalledTimes(2);
        }, { timeout: 2_500 });
        expect(machineTerminalRestartMock).toHaveBeenCalledTimes(1);

        await restartable.unmount();
        await flushHookEffects();
        expect(machineTerminalCloseMock).toHaveBeenCalledTimes(1);
    });

    it('gates second-view connection on lease-owner confirmation, routes second-view repaint restart through the lease owner, and keeps a fenced PTY in error until replaced', async () => {
        let resolvePrimaryEnsure!: (res: { ok: true; terminalId: string; reused: boolean }) => void;
        machineTerminalEnsureMock.mockImplementationOnce(
            () => new Promise((resolve) => {
                resolvePrimaryEnsure = resolve;
            }),
        );
        machineTerminalStreamReadMock.mockImplementation(() => new Promise(() => {}));
        surfaceWorld.cached = { terminalId: 'terminal-1', cursor: 50, output: 'cached', outputEnd: 500, detectedUrl: null };
        surfaceWorld.screenWhole = true;

        const primaryRef = { current: null };
        const secondRef = { current: null };
        const primary = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:shared-confirm',
            terminalRef: primaryRef,
        }));
        const second = await renderHook(() => useMachineTerminalSession({
            machineId: 'machine-1',
            cwd: null,
            launch: agentLaunch,
            machineReachable: true,
            machineRpcTargetAvailable: true,
            terminalKey: 'session-attach:shared-confirm',
            terminalRef: secondRef,
        }));

        try {
            await flushHookEffects();
            // While primary ensure is still pending, second view must NOT mark cached terminal-1 as confirmed connected.
            expect(second.getCurrent().status).not.toBe('connected');

            resolvePrimaryEnsure({ ok: true, terminalId: 'terminal-1', reused: true });
            await flushHookEffects();
            await flushHookEffects();
            expect(primary.getCurrent().status).toBe('connected');
            expect(second.getCurrent().status).toBe('connected');

            // When a second view opens incomplete and repaint fails, it delegates restart to the primary lease owner (withdrawing confirmation first).
            surfaceWorld.screenWhole = false;
            machineTerminalRepaintMock.mockResolvedValueOnce({
                ok: false,
                errorCode: 'terminal_repaint_unsupported',
                error: 'terminal_repaint_unsupported',
            });
            machineTerminalRestartMock.mockResolvedValueOnce({
                ok: true,
                terminalId: 'terminal-2',
                reused: false,
            });
            const thirdRef = { current: null };
            const third = await renderHook(() => useMachineTerminalSession({
                machineId: 'machine-1',
                cwd: null,
                launch: agentLaunch,
                machineReachable: true,
                machineRpcTargetAvailable: true,
                terminalKey: 'session-attach:shared-confirm',
                terminalRef: thirdRef,
            }));
            await flushHookEffects();
            await flushHookEffects();
            expect(machineTerminalRestartMock).toHaveBeenCalledTimes(1);
            await third.unmount();

            // Late ambiguous input failure from old terminal-1 must NOT mark active terminal-2 as errored.
            transportWorld.fencedByTarget.set('machine-1\u0000terminal-1', 'terminal_rpc_target_unavailable');
            for (const handler of [...transportWorld.errorHandlers]) {
                handler({
                    machineId: 'machine-1',
                    terminalId: 'terminal-1',
                    errorCode: 'terminal_rpc_target_unavailable',
                });
            }
            await flushHookEffects();
            expect(primary.getCurrent().status).toBe('connected');

            // Ambiguous input failure on current terminal-2 transitions to error, and Retry returning fenced terminal-2 stays error until Restart replaces it with terminal-3.
            transportWorld.fencedByTarget.set('machine-1\u0000terminal-2', 'terminal_rpc_target_unavailable');
            for (const handler of [...transportWorld.errorHandlers]) {
                handler({
                    machineId: 'machine-1',
                    terminalId: 'terminal-2',
                    errorCode: 'terminal_rpc_target_unavailable',
                });
            }
            await flushHookEffects();
            expect(primary.getCurrent().status).toBe('error');
            expect(primary.getCurrent().error).toBe('terminal_rpc_target_unavailable');

            machineTerminalEnsureMock.mockResolvedValueOnce({ ok: true, terminalId: 'terminal-2', reused: true });
            primary.getCurrent().retryConnect();
            await flushHookEffects();
            await flushHookEffects();
            expect(primary.getCurrent().status).toBe('error');

            machineTerminalRestartMock.mockResolvedValueOnce({ ok: true, terminalId: 'terminal-3', reused: false });
            primary.getCurrent().requestRestart();
            await flushHookEffects();
            await flushHookEffects();
            expect(primary.getCurrent().status).toBe('connected');
        } finally {
            await second.unmount();
            await primary.unmount();
        }
    });
});
