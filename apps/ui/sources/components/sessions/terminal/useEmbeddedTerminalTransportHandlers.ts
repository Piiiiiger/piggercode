import * as React from 'react';
import { RPC_ERROR_CODES } from '@piggercode/protocol/rpc';
import { readRpcErrorCode } from '@piggercode/protocol/rpcErrors';

import { machineTerminalInput, machineTerminalResize } from '@/sync/ops/machineTerminal';
import { isSocketIoDisconnectedError } from '@/sync/runtime/socketIoAckTimeout';

import type { TerminalConfirmedTarget } from './terminalReaderLeaseRegistry';
import { isTerminalRpcTimeoutError, safeTimeoutClear, safeTimeoutSet } from './terminalRpcRecovery';

export type TerminalSize = Readonly<{ cols: number; rows: number }>;

export type TerminalInputFailure = Readonly<{
    machineId: string;
    terminalId: string;
    errorCode: string;
}>;

type HookTargetObserver = Readonly<{
    usesConfirmedLifecycle: boolean;
    isTargetLive: (target: TerminalConfirmedTarget) => boolean;
    onError: (failure: TerminalInputFailure) => void;
}>;

type TargetInputRuntime = {
    target: TerminalConfirmedTarget;
    pendingData: string;
    drainScheduled: boolean;
    drainPromise: Promise<void>;
    fencedErrorCode: string | null;
    // Counts the times every view bound to this terminal left it (moved to another terminal, or unmounted). Input
    // typed before that is never sent, also when a view comes back to the same PTY (its conversation shown again).
    bindingEpoch: number;
    // The views bound to this terminal now; a view is bound to one terminal at a time.
    observers: Set<HookTargetObserver>;
};

const targetInputRuntimes = new Map<string, TargetInputRuntime>();

function targetKey(target: TerminalConfirmedTarget): string {
    return `${target.machineId}\u0000${target.terminalId}`;
}

function sameTarget(a: TerminalConfirmedTarget | null | undefined, b: TerminalConfirmedTarget | null | undefined): boolean {
    return Boolean(a && b && a.machineId === b.machineId && a.terminalId === b.terminalId);
}

function getOrCreateTargetRuntime(target: TerminalConfirmedTarget): TargetInputRuntime {
    const key = targetKey(target);
    let runtime = targetInputRuntimes.get(key);
    if (!runtime) {
        runtime = {
            target,
            pendingData: '',
            drainScheduled: false,
            drainPromise: Promise.resolve(),
            fencedErrorCode: null,
            bindingEpoch: 0,
            observers: new Set(),
        };
        targetInputRuntimes.set(key, runtime);
    }
    return runtime;
}

function notifyTargetError(runtime: TargetInputRuntime, errorCode: string): void {
    const failure: TerminalInputFailure = {
        machineId: runtime.target.machineId,
        terminalId: runtime.target.terminalId,
        errorCode,
    };
    for (const observer of [...runtime.observers]) {
        observer.onError(failure);
    }
}

function isRuntimeTargetLive(runtime: TargetInputRuntime, allowUnmountedStandalone: boolean): boolean {
    if (runtime.fencedErrorCode !== null) {
        return false;
    }
    let sawConfirmedObserver = false;
    for (const observer of runtime.observers) {
        if (observer.usesConfirmedLifecycle) {
            sawConfirmedObserver = true;
        }
        if (observer.isTargetLive(runtime.target)) {
            return true;
        }
    }
    if (!sawConfirmedObserver && allowUnmountedStandalone && runtime.observers.size === 0) {
        return true;
    }
    return false;
}

function unbindObserver(runtime: TargetInputRuntime, observer: HookTargetObserver): void {
    if (!runtime.observers.delete(observer)) return;
    if (runtime.observers.size === 0) {
        runtime.pendingData = '';
        runtime.bindingEpoch += 1;
    }
}

export function readTerminalInputFenceError(machineId: string, terminalId: string): string | null {
    return targetInputRuntimes.get(`${machineId}\u0000${terminalId}`)?.fencedErrorCode ?? null;
}

export function resetTerminalInputRuntimeForTests(): void {
    targetInputRuntimes.clear();
}

export function useEmbeddedTerminalTransportHandlers(params: Readonly<{
    machineId: string | null;
    terminalIdRef: React.MutableRefObject<string | null>;
    confirmedTarget?: TerminalConfirmedTarget | null;
    onTerminalInputError?: (failure: TerminalInputFailure) => void;
}>) {
    const [initialTerminalSize, setInitialTerminalSize] = React.useState<TerminalSize | null>(null);
    const latestTerminalSizeRef = React.useRef<TerminalSize | null>(null);

    const usesConfirmedLifecycle = params.confirmedTarget !== undefined;
    const confirmedTargetRef = React.useRef<TerminalConfirmedTarget | null>(params.confirmedTarget ?? null);
    confirmedTargetRef.current = params.confirmedTarget ?? null;
    const machineIdRef = React.useRef<string | null>(params.machineId);
    machineIdRef.current = params.machineId;
    const onTerminalInputErrorRef = React.useRef(params.onTerminalInputError);
    onTerminalInputErrorRef.current = params.onTerminalInputError;

    const lastBoundTargetRef = React.useRef<TerminalConfirmedTarget | null>(null);
    const unassignedPendingInputRef = React.useRef('');
    const inputFlushTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const hookDrainTailRef = React.useRef<Promise<void>>(Promise.resolve());

    const observerRef = React.useRef<HookTargetObserver | null>(null);
    if (!observerRef.current) {
        observerRef.current = {
            usesConfirmedLifecycle,
            isTargetLive: (target) => {
                if (confirmedTargetRef.current !== null || usesConfirmedLifecycle) {
                    return sameTarget(confirmedTargetRef.current, target);
                }
                return machineIdRef.current === target.machineId && params.terminalIdRef.current === target.terminalId;
            },
            onError: (failure) => {
                onTerminalInputErrorRef.current?.(failure);
            },
        };
    }
    const observer = observerRef.current;

    const resolveActiveTarget = React.useCallback((): TerminalConfirmedTarget | null => {
        if (usesConfirmedLifecycle) {
            return confirmedTargetRef.current;
        }
        const machineId = machineIdRef.current;
        const terminalId = params.terminalIdRef.current;
        if (!machineId || !terminalId) {
            return null;
        }
        return { machineId, terminalId };
    }, [params.terminalIdRef, usesConfirmedLifecycle]);

    const bindObserverToTarget = React.useCallback((target: TerminalConfirmedTarget): TargetInputRuntime => {
        const prev = lastBoundTargetRef.current;
        if (prev && !sameTarget(prev, target)) {
            const prevRuntime = targetInputRuntimes.get(targetKey(prev));
            if (prevRuntime) {
                unbindObserver(prevRuntime, observer);
            }
        }
        lastBoundTargetRef.current = target;
        const runtime = getOrCreateTargetRuntime(target);
        runtime.observers.add(observer);
        return runtime;
    }, [observer]);

    // Terminal input must be serialized per terminal instance: async encryption and relay validation happen
    // per RPC call, so concurrent machineTerminalInput calls could otherwise reach the PTY out of order.
    const enqueueDrainForTarget = React.useCallback((
        target: TerminalConfirmedTarget,
        options?: Readonly<{ allowUnmountedStandalone?: boolean }>,
    ) => {
        const runtime = getOrCreateTargetRuntime(target);
        const allowUnmountedStandalone = options?.allowUnmountedStandalone === true;
        if (runtime.drainScheduled && !allowUnmountedStandalone) {
            return;
        }
        runtime.drainScheduled = true;

        const step = async () => {
            try {
                while (runtime.pendingData.length > 0) {
                    if (runtime.fencedErrorCode !== null) {
                        runtime.pendingData = '';
                        return;
                    }
                    if (!isRuntimeTargetLive(runtime, allowUnmountedStandalone)) {
                        return;
                    }

                    const data = runtime.pendingData;
                    runtime.pendingData = '';
                    const bindingEpoch = runtime.bindingEpoch;
                    let issued = false;

                    try {
                        const res = await machineTerminalInput(
                            target.machineId,
                            { terminalId: target.terminalId, data },
                            {
                                onIssued: () => {
                                    if (
                                        runtime.bindingEpoch !== bindingEpoch
                                        || !isRuntimeTargetLive(runtime, allowUnmountedStandalone)
                                    ) {
                                        throw new Error('Terminal input target superseded before emission');
                                    }
                                    issued = true;
                                },
                            },
                        );
                        if (res && typeof res === 'object' && 'ok' in res && res.ok === false) {
                            runtime.pendingData = '';
                            notifyTargetError(runtime, res.errorCode);
                            return;
                        }
                    } catch (error) {
                        const rpcErrorCode = readRpcErrorCode(error);
                        if (!issued || rpcErrorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) {
                            if (runtime.bindingEpoch !== bindingEpoch) {
                                // Typed before every view left this terminal: dropped. What was typed since goes now.
                                continue;
                            }
                            runtime.pendingData = data + runtime.pendingData;
                            return;
                        }

                        if (isTerminalRpcTimeoutError(error) || isSocketIoDisconnectedError(error)) {
                            runtime.fencedErrorCode = 'terminal_rpc_target_unavailable';
                            runtime.pendingData = '';
                            notifyTargetError(runtime, 'terminal_rpc_target_unavailable');
                            return;
                        }

                        runtime.pendingData = '';
                        notifyTargetError(
                            runtime,
                            error instanceof Error && error.message.trim().length > 0
                                ? error.message
                                : 'terminal_error',
                        );
                        return;
                    }
                }
            } finally {
                runtime.drainScheduled = false;
            }
        };

        const chained = Promise.all([hookDrainTailRef.current, runtime.drainPromise])
            .then(step)
            .catch(() => {
                // Defensive: keep drain chains alive across unexpected rejections.
            });
        hookDrainTailRef.current = chained;
        runtime.drainPromise = chained;
    }, []);

    const flushActiveInput = React.useCallback((options?: Readonly<{ allowUnmountedStandalone?: boolean }>) => {
        const target = resolveActiveTarget();
        if (!target) {
            return;
        }
        const runtime = bindObserverToTarget(target);
        if (unassignedPendingInputRef.current.length > 0) {
            runtime.pendingData = unassignedPendingInputRef.current + runtime.pendingData;
            unassignedPendingInputRef.current = '';
        }
        if (runtime.fencedErrorCode !== null) {
            runtime.pendingData = '';
            return;
        }
        if (runtime.pendingData.length === 0) {
            return;
        }
        enqueueDrainForTarget(target, options);
    }, [bindObserverToTarget, enqueueDrainForTarget, resolveActiveTarget]);

    const flushActiveInputRef = React.useRef(flushActiveInput);
    React.useEffect(() => {
        flushActiveInputRef.current = flushActiveInput;
    }, [flushActiveInput]);

    const onInput = React.useCallback((data: string) => {
        if (!data) return;
        const target = resolveActiveTarget();
        if (target) {
            const runtime = bindObserverToTarget(target);
            if (runtime.fencedErrorCode !== null) {
                runtime.pendingData = '';
                return;
            }
            if (unassignedPendingInputRef.current.length > 0) {
                runtime.pendingData = unassignedPendingInputRef.current + runtime.pendingData;
                unassignedPendingInputRef.current = '';
            }
            runtime.pendingData += data;
        } else if (!usesConfirmedLifecycle) {
            unassignedPendingInputRef.current += data;
        } else {
            return;
        }

        if (inputFlushTimeoutRef.current !== null) {
            return;
        }

        inputFlushTimeoutRef.current = safeTimeoutSet(() => {
            inputFlushTimeoutRef.current = null;
            flushActiveInputRef.current();
        }, 0);
    }, [bindObserverToTarget, resolveActiveTarget, usesConfirmedLifecycle]);

    const confirmedMachineId = params.confirmedTarget?.machineId ?? null;
    const confirmedTerminalId = params.confirmedTarget?.terminalId ?? null;
    React.useEffect(() => {
        if (usesConfirmedLifecycle) {
            if (!confirmedMachineId || !confirmedTerminalId) {
                return;
            }
            const target: TerminalConfirmedTarget = {
                machineId: confirmedMachineId,
                terminalId: confirmedTerminalId,
            };
            const runtime = bindObserverToTarget(target);
            if (runtime.fencedErrorCode !== null) {
                runtime.pendingData = '';
                notifyTargetError(runtime, runtime.fencedErrorCode);
                return;
            }
            if (runtime.pendingData.length > 0) {
                enqueueDrainForTarget(target);
            }
            return;
        }

        if (!params.machineId || !params.terminalIdRef.current) {
            return;
        }
        flushActiveInput();
    }, [
        bindObserverToTarget,
        confirmedMachineId,
        confirmedTerminalId,
        enqueueDrainForTarget,
        flushActiveInput,
        params.machineId,
        params.terminalIdRef,
        usesConfirmedLifecycle,
    ]);

    const resizeDebounceTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingResizeRef = React.useRef<TerminalSize | null>(null);

    const onResize = React.useCallback((cols: number, rows: number) => {
        const nextSize: TerminalSize = { cols, rows };
        latestTerminalSizeRef.current = nextSize;
        setInitialTerminalSize((current) => current ?? nextSize);
        pendingResizeRef.current = nextSize;

        if (!params.machineId) {
            return;
        }
        const machineId = params.machineId;

        const terminalId = params.terminalIdRef.current;
        if (!terminalId) {
            return;
        }

        safeTimeoutClear(resizeDebounceTimeoutRef.current);
        resizeDebounceTimeoutRef.current = safeTimeoutSet(() => {
            resizeDebounceTimeoutRef.current = null;
            const pending = pendingResizeRef.current;
            if (!pending) return;
            void machineTerminalResize(machineId, { terminalId, cols: pending.cols, rows: pending.rows }).catch(() => {});
        }, 120);
    }, [params.machineId, params.terminalIdRef]);

    const onReady = React.useCallback((cols: number, rows: number) => {
        const nextSize: TerminalSize = { cols, rows };
        latestTerminalSizeRef.current = nextSize;
        setInitialTerminalSize((current) => current ?? nextSize);
    }, []);

    React.useEffect(() => {
        return () => {
            if (!usesConfirmedLifecycle) {
                flushActiveInputRef.current({ allowUnmountedStandalone: true });
            }
            for (const runtime of targetInputRuntimes.values()) {
                if (usesConfirmedLifecycle) {
                    unbindObserver(runtime, observer);
                } else {
                    // A standalone view sends what was typed in it before it went (flushed above).
                    runtime.observers.delete(observer);
                }
            }
            safeTimeoutClear(inputFlushTimeoutRef.current);
            inputFlushTimeoutRef.current = null;
            safeTimeoutClear(resizeDebounceTimeoutRef.current);
            resizeDebounceTimeoutRef.current = null;
        };
    }, [observer, usesConfirmedLifecycle]);

    return {
        initialTerminalSize,
        latestTerminalSizeRef,
        onInput,
        onResize,
        onReady,
    } as const;
}
