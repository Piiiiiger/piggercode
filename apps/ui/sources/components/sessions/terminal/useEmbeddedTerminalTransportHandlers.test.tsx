import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_ERROR_CODES } from '@piggercode/protocol/rpc';

import { flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type InputOpts = { onIssued?: () => void };
const inputSpy = vi.fn(async (_machineId: string, _input: { terminalId: string; data: string }, opts?: InputOpts) => {
    opts?.onIssued?.();
    return { ok: true as const };
});
const resizeSpy = vi.fn(async () => ({ ok: true as const }));

vi.mock('@/sync/ops/machineTerminal', () => ({
    machineTerminalInput: (...args: Parameters<typeof inputSpy>) => inputSpy(...args),
    machineTerminalResize: (...args: Parameters<typeof resizeSpy>) => resizeSpy(...args),
}));

type TerminalIdRef = { current: string | null };

describe('useEmbeddedTerminalTransportHandlers', () => {
    beforeEach(async () => {
        vi.useFakeTimers();
        inputSpy.mockReset();
        inputSpy.mockImplementation(async (_machineId, _input, opts) => {
            opts?.onIssued?.();
            return { ok: true as const };
        });
        resizeSpy.mockClear();
        const mod = await import('./useEmbeddedTerminalTransportHandlers') as Record<string, unknown>;
        if (typeof mod.resetTerminalInputRuntimeForTests === 'function') {
            (mod.resetTerminalInputRuntimeForTests as () => void)();
        }
    });

    afterEach(() => {
        standardCleanup();
        vi.useRealTimers();
    });

    it('keeps buffered input until machine and terminal ids are available', async () => {
        const { useEmbeddedTerminalTransportHandlers } = await import('./useEmbeddedTerminalTransportHandlers');

        const terminalIdRef: TerminalIdRef = { current: null };
        const initialProps: Readonly<{ machineId: string | null; terminalIdRef: TerminalIdRef }> = {
            machineId: null,
            terminalIdRef,
        };
        const hook = await renderHook(
            (props: Readonly<{ machineId: string | null; terminalIdRef: TerminalIdRef }>) =>
                useEmbeddedTerminalTransportHandlers(props),
            {
                initialProps,
            },
        );

        hook.getCurrent().onInput('hello');

        await flushHookEffects({ cycles: 1, turns: 0, runOnlyPendingTimers: true });

        expect(inputSpy).not.toHaveBeenCalled();

        await hook.rerender({ machineId: 'machine-1', terminalIdRef });
        terminalIdRef.current = 'term-1';

        hook.getCurrent().onInput('!');

        await flushHookEffects({ cycles: 1, turns: 0, runOnlyPendingTimers: true });

        expect(inputSpy).toHaveBeenCalledTimes(1);
        expect(inputSpy).toHaveBeenCalledWith(
            'machine-1',
            { terminalId: 'term-1', data: 'hello!' },
            expect.objectContaining({ onIssued: expect.any(Function) }),
        );

        await hook.unmount();
    });

    it('flushes buffered input during unmount when transport is ready', async () => {
        const { useEmbeddedTerminalTransportHandlers } = await import('./useEmbeddedTerminalTransportHandlers');

        const terminalIdRef: TerminalIdRef = { current: 'term-1' };
        const initialProps: Readonly<{ machineId: string | null; terminalIdRef: TerminalIdRef }> = {
            machineId: 'machine-1',
            terminalIdRef,
        };
        const hook = await renderHook(
            (props: Readonly<{ machineId: string | null; terminalIdRef: TerminalIdRef }>) =>
                useEmbeddedTerminalTransportHandlers(props),
            {
                initialProps,
            },
        );

        hook.getCurrent().onInput('buffered');

        expect(inputSpy).not.toHaveBeenCalled();

        await hook.unmount();

        expect(inputSpy).toHaveBeenCalledTimes(1);
        expect(inputSpy).toHaveBeenCalledWith(
            'machine-1',
            { terminalId: 'term-1', data: 'buffered' },
            expect.objectContaining({ onIssued: expect.any(Function) }),
        );
    });

    it('does not start a second terminal input send while the previous send is still in flight', async () => {
        let resolveFirst: (() => void) | undefined;
        inputSpy
            .mockImplementationOnce((_m, _i, opts) => {
                opts?.onIssued?.();
                return new Promise<{ ok: true }>((resolve) => {
                    resolveFirst = () => resolve({ ok: true });
                });
            })
            .mockImplementationOnce(async (_m, _i, opts) => {
                opts?.onIssued?.();
                return { ok: true };
            });

        const { useEmbeddedTerminalTransportHandlers } = await import('./useEmbeddedTerminalTransportHandlers');
        const terminalIdRef: TerminalIdRef = { current: 'term-1' };
        const hook = await renderHook(() =>
            useEmbeddedTerminalTransportHandlers({ machineId: 'machine-1', terminalIdRef }),
        );

        hook.getCurrent().onInput('g');
        await flushHookEffects({ cycles: 1, turns: 0, runOnlyPendingTimers: true });
        expect(inputSpy).toHaveBeenNthCalledWith(
            1,
            'machine-1',
            { terminalId: 'term-1', data: 'g' },
            expect.objectContaining({ onIssued: expect.any(Function) }),
        );

        hook.getCurrent().onInput('it status');
        await flushHookEffects({ cycles: 1, turns: 0, runOnlyPendingTimers: true });
        expect(inputSpy).toHaveBeenCalledTimes(1);

        expect(resolveFirst).toBeDefined();
        resolveFirst?.();
        await flushHookEffects({ cycles: 3, turns: 3, runOnlyPendingTimers: true });

        expect(inputSpy).toHaveBeenNthCalledWith(
            2,
            'machine-1',
            { terminalId: 'term-1', data: 'it status' },
            expect.objectContaining({ onIssued: expect.any(Function) }),
        );
    });

    it('restores an unsent batch intact (even >64 KiB) without spinning when send fails before issuance, and flushes in order on reconnect', async () => {
        const largePaste = 'x'.repeat(70_000);
        inputSpy
            .mockImplementationOnce(async () => {
                throw new Error('Socket not connected');
            })
            .mockImplementationOnce(async (_m, _i, opts) => {
                opts?.onIssued?.();
                return { ok: true as const };
            });

        const { useEmbeddedTerminalTransportHandlers } = await import('./useEmbeddedTerminalTransportHandlers');
        const terminalIdRef: TerminalIdRef = { current: 'term-1' };
        type Props = Readonly<{
            machineId: string | null;
            terminalIdRef: TerminalIdRef;
            confirmedTarget: { machineId: string; terminalId: string } | null;
        }>;
        const hook = await renderHook(
            (props: Props) => useEmbeddedTerminalTransportHandlers(props),
            {
                initialProps: {
                    machineId: 'machine-1',
                    terminalIdRef,
                    confirmedTarget: { machineId: 'machine-1', terminalId: 'term-1' },
                } as Props,
            },
        );

        hook.getCurrent().onInput(largePaste);
        await flushHookEffects({ cycles: 2, turns: 2, runOnlyPendingTimers: true });
        // Failed before onIssued: does not spin in a tight retry loop.
        expect(inputSpy).toHaveBeenCalledTimes(1);

        // Reconnect temporarily clears confirmedTarget, then confirms the same PTY again.
        await hook.rerender({ machineId: 'machine-1', terminalIdRef, confirmedTarget: null });
        await hook.rerender({
            machineId: 'machine-1',
            terminalIdRef,
            confirmedTarget: { machineId: 'machine-1', terminalId: 'term-1' },
        });
        await flushHookEffects({ cycles: 3, turns: 3, runOnlyPendingTimers: true });

        expect(inputSpy).toHaveBeenCalledTimes(2);
        expect(inputSpy).toHaveBeenNthCalledWith(
            2,
            'machine-1',
            { terminalId: 'term-1', data: largePaste },
            expect.objectContaining({ onIssued: expect.any(Function) }),
        );
    });

    it('discards unsent buffered input from an older PTY and aborts pre-emission encryption if the confirmed target changes', async () => {
        let triggerDelayedIssued: (() => void) | undefined;
        inputSpy
            .mockImplementationOnce(async (_m, _i, opts) => {
                await new Promise<void>((resolve) => {
                    triggerDelayedIssued = resolve;
                });
                opts?.onIssued?.();
                return { ok: true as const };
            })
            .mockImplementationOnce(async (_m, _i, opts) => {
                opts?.onIssued?.();
                return { ok: true as const };
            });

        const { useEmbeddedTerminalTransportHandlers } = await import('./useEmbeddedTerminalTransportHandlers');
        const terminalIdRef: TerminalIdRef = { current: 'term-1' };
        type Props = Readonly<{
            machineId: string | null;
            terminalIdRef: TerminalIdRef;
            confirmedTarget: { machineId: string; terminalId: string } | null;
        }>;
        const hook = await renderHook(
            (props: Props) => useEmbeddedTerminalTransportHandlers(props),
            {
                initialProps: {
                    machineId: 'machine-1',
                    terminalIdRef,
                    confirmedTarget: { machineId: 'machine-1', terminalId: 'term-1' },
                } as Props,
            },
        );

        hook.getCurrent().onInput('stale-cmd\r');
        await flushHookEffects({ cycles: 1, turns: 0, runOnlyPendingTimers: true });
        expect(inputSpy).toHaveBeenCalledTimes(1);

        // Restart switches confirmedTarget to term-2 while term-1's encryption is still awaiting pre-emission.
        terminalIdRef.current = 'term-2';
        await hook.rerender({
            machineId: 'machine-1',
            terminalIdRef,
            confirmedTarget: { machineId: 'machine-1', terminalId: 'term-2' },
        });

        let issuedThrew = false;
        triggerDelayedIssued?.();
        try {
            await inputSpy.mock.results[0]?.value;
        } catch {
            issuedThrew = true;
        }
        expect(issuedThrew).toBe(true);
        await flushHookEffects({ cycles: 3, turns: 3, runOnlyPendingTimers: true });

        // Stale input from term-1 is NOT replayed onto term-2; new input on term-2 goes cleanly to term-2.
        expect(inputSpy).toHaveBeenCalledTimes(1);
        hook.getCurrent().onInput('fresh\r');
        await flushHookEffects({ cycles: 2, turns: 2, runOnlyPendingTimers: true });
        expect(inputSpy).toHaveBeenCalledTimes(2);
        expect(inputSpy).toHaveBeenNthCalledWith(
            2,
            'machine-1',
            { terminalId: 'term-2', data: 'fresh\r' },
            expect.objectContaining({ onIssued: expect.any(Function) }),
        );
    });

    it('serializes two views of the same PTY, fences both views after an ambiguous issued timeout until PTY replacement, and recovers without fencing on METHOD_NOT_AVAILABLE', async () => {
        let resolveView1Send: (() => void) | undefined;
        inputSpy
            // 1. View 1 send stays in flight while View 2 queues input -> serialized on one shared drain.
            .mockImplementationOnce((_m, _i, opts) => {
                opts?.onIssued?.();
                return new Promise<{ ok: true }>((resolve) => {
                    resolveView1Send = () => resolve({ ok: true });
                });
            })
            // 2. View 2's queued input receives definitive relay non-forwarding METHOD_NOT_AVAILABLE -> restored, NOT fenced.
            .mockImplementationOnce(async (_m, _i, opts) => {
                opts?.onIssued?.();
                throw Object.assign(new Error('RPC method not available'), {
                    rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
                });
            })
            // 3. Re-confirmed flush sends View 2's restored input, which hits an ambiguous post-issuance timeout -> fences term-1 across both views!
            .mockImplementationOnce(async (_m, _i, opts) => {
                opts?.onIssued?.();
                throw Object.assign(new Error('Machine RPC timed out after 30000ms'), {
                    code: 'MACHINE_RPC_TIMEOUT',
                });
            });

        const { useEmbeddedTerminalTransportHandlers } = await import('./useEmbeddedTerminalTransportHandlers');
        const errorSpy1 = vi.fn();
        const errorSpy2 = vi.fn();
        const ref1: TerminalIdRef = { current: 'term-1' };
        const ref2: TerminalIdRef = { current: 'term-1' };
        type Props = Readonly<{
            machineId: string | null;
            terminalIdRef: TerminalIdRef;
            confirmedTarget: { machineId: string; terminalId: string } | null;
            onTerminalInputError?: (e: { machineId: string; terminalId: string; errorCode: string }) => void;
        }>;
        const view1 = await renderHook((props: Props) => useEmbeddedTerminalTransportHandlers(props), {
            initialProps: {
                machineId: 'machine-1',
                terminalIdRef: ref1,
                confirmedTarget: { machineId: 'machine-1', terminalId: 'term-1' },
                onTerminalInputError: errorSpy1,
            } as Props,
        });
        const view2 = await renderHook((props: Props) => useEmbeddedTerminalTransportHandlers(props), {
            initialProps: {
                machineId: 'machine-1',
                terminalIdRef: ref2,
                confirmedTarget: { machineId: 'machine-1', terminalId: 'term-1' },
                onTerminalInputError: errorSpy2,
            },
        });

        view1.getCurrent().onInput('a');
        await flushHookEffects({ cycles: 1, turns: 0, runOnlyPendingTimers: true });
        expect(inputSpy).toHaveBeenCalledTimes(1);

        // View 2 types while View 1's send is still in flight -> must NOT start a concurrent RPC!
        view2.getCurrent().onInput('b');
        await flushHookEffects({ cycles: 1, turns: 0, runOnlyPendingTimers: true });
        expect(inputSpy).toHaveBeenCalledTimes(1);

        resolveView1Send?.();
        await flushHookEffects({ cycles: 3, turns: 3, runOnlyPendingTimers: true });
        // Call 2 attempted 'b' and got METHOD_NOT_AVAILABLE -> NOT fenced, 'b' preserved!
        expect(inputSpy).toHaveBeenCalledTimes(2);
        expect(errorSpy1).not.toHaveBeenCalled();

        // Reconnect confirms term-1 again -> 'b' flushes on Call 3, which times out AFTER onIssued -> fences term-1!
        await view1.rerender({
            machineId: 'machine-1',
            terminalIdRef: ref1,
            confirmedTarget: null,
            onTerminalInputError: errorSpy1,
        });
        await view1.rerender({
            machineId: 'machine-1',
            terminalIdRef: ref1,
            confirmedTarget: { machineId: 'machine-1', terminalId: 'term-1' },
            onTerminalInputError: errorSpy1,
        });
        await flushHookEffects({ cycles: 3, turns: 3, runOnlyPendingTimers: true });
        expect(inputSpy).toHaveBeenCalledTimes(3);
        expect(errorSpy1).toHaveBeenCalledWith({
            machineId: 'machine-1',
            terminalId: 'term-1',
            errorCode: 'terminal_rpc_target_unavailable',
        });
        expect(errorSpy2).toHaveBeenCalledWith({
            machineId: 'machine-1',
            terminalId: 'term-1',
            errorCode: 'terminal_rpc_target_unavailable',
        });

        // Even if View 1 unmounts, View 2 CANNOT bypass term-1's fence!
        await view1.unmount();
        view2.getCurrent().onInput('c');
        await flushHookEffects({ cycles: 2, turns: 2, runOnlyPendingTimers: true });
        expect(inputSpy).toHaveBeenCalledTimes(3);

        await view2.unmount();
    });

    it('keeps sending what a second view of a terminal types after the first view moved on to another terminal', async () => {
        const { useEmbeddedTerminalTransportHandlers } = await import('./useEmbeddedTerminalTransportHandlers');
        type Props = Readonly<{
            machineId: string | null;
            terminalIdRef: TerminalIdRef;
            confirmedTarget: { machineId: string; terminalId: string } | null;
        }>;
        const term1 = { machineId: 'machine-1', terminalId: 'term-1' };
        const view1Ref: TerminalIdRef = { current: 'term-1' };
        const view1Props: Props = { machineId: 'machine-1', terminalIdRef: view1Ref, confirmedTarget: term1 };
        const view2Props: Props = { machineId: 'machine-1', terminalIdRef: { current: 'term-1' }, confirmedTarget: term1 };
        const view1 = await renderHook((props: Props) => useEmbeddedTerminalTransportHandlers(props), { initialProps: view1Props });
        const view2 = await renderHook((props: Props) => useEmbeddedTerminalTransportHandlers(props), { initialProps: view2Props });

        // The first view shows another conversation's terminal now; the second still shows term-1.
        view1Ref.current = 'term-2';
        await view1.rerender({ ...view1Props, confirmedTarget: null });
        await view1.rerender({ ...view1Props, confirmedTarget: { machineId: 'machine-1', terminalId: 'term-2' } });

        view2.getCurrent().onInput('y');
        await flushHookEffects({ cycles: 2, turns: 2, runOnlyPendingTimers: true });

        expect(inputSpy.mock.calls.map(([, input]) => input)).toEqual([{ terminalId: 'term-1', data: 'y' }]);
        await view1.unmount();
        await view2.unmount();
    });

    it('drops what was typed but not yet sent when the last view of a terminal goes, instead of sending it once the terminal is shown again', async () => {
        const { useEmbeddedTerminalTransportHandlers } = await import('./useEmbeddedTerminalTransportHandlers');
        type Props = Readonly<{
            machineId: string | null;
            terminalIdRef: TerminalIdRef;
            confirmedTarget: { machineId: string; terminalId: string } | null;
        }>;
        const props: Props = {
            machineId: 'machine-1',
            terminalIdRef: { current: 'term-1' },
            confirmedTarget: { machineId: 'machine-1', terminalId: 'term-1' },
        };
        const first = await renderHook((p: Props) => useEmbeddedTerminalTransportHandlers(p), { initialProps: props });
        first.getCurrent().onInput('stale\r');
        // The view goes before what was typed in it was sent.
        await first.unmount();

        const again = await renderHook((p: Props) => useEmbeddedTerminalTransportHandlers(p), { initialProps: props });
        again.getCurrent().onInput('fresh');
        await flushHookEffects({ cycles: 2, turns: 2, runOnlyPendingTimers: true });

        expect(inputSpy.mock.calls.map(([, input]) => input)).toEqual([{ terminalId: 'term-1', data: 'fresh' }]);
        await again.unmount();
    });

    it('never sends a batch taken before its last view left, also once a view is back on the same terminal, and sends what is typed after without waiting for another key', async () => {
        const emitted: Array<{ terminalId: string; data: string }> = [];
        let releaseHeldBatch: (() => void) | undefined;
        inputSpy.mockImplementation(async (_m, input, opts) => {
            opts?.onIssued?.();
            emitted.push(input);
            return { ok: true as const };
        });
        // The first batch is taken for sending but is still being prepared (not out yet).
        inputSpy.mockImplementationOnce(async (_m, input, opts) => {
            await new Promise<void>((resolve) => {
                releaseHeldBatch = resolve;
            });
            opts?.onIssued?.();
            emitted.push(input);
            return { ok: true as const };
        });

        const { useEmbeddedTerminalTransportHandlers } = await import('./useEmbeddedTerminalTransportHandlers');
        type Target = { machineId: string; terminalId: string };
        type Props = Readonly<{ machineId: string | null; terminalIdRef: TerminalIdRef; confirmedTarget: Target | null }>;
        const terminalIdRef: TerminalIdRef = { current: 'term-a' };
        const shown = (confirmedTarget: Target | null): Props => ({ machineId: 'machine-1', terminalIdRef, confirmedTarget });
        const termA: Target = { machineId: 'machine-1', terminalId: 'term-a' };
        const view = await renderHook((props: Props) => useEmbeddedTerminalTransportHandlers(props), { initialProps: shown(termA) });

        view.getCurrent().onInput('cmd\r');
        await flushHookEffects({ cycles: 1, turns: 0, runOnlyPendingTimers: true });
        expect(inputSpy).toHaveBeenCalledTimes(1);

        // The view shows another conversation, and is back on the same PTY before the batch went out.
        terminalIdRef.current = 'term-b';
        await view.rerender(shown(null));
        await view.rerender(shown({ machineId: 'machine-1', terminalId: 'term-b' }));
        terminalIdRef.current = 'term-a';
        await view.rerender(shown(null));
        await view.rerender(shown(termA));
        // Typed back on the PTY while the old batch is still held.
        view.getCurrent().onInput('fresh');
        await flushHookEffects({ cycles: 2, turns: 2, runOnlyPendingTimers: true });
        releaseHeldBatch?.();
        await flushHookEffects({ cycles: 3, turns: 3, runOnlyPendingTimers: true });

        expect(emitted).toEqual([{ terminalId: 'term-a', data: 'fresh' }]);
        await view.unmount();
    });

    it('uses the latest machine after rerender while a previous send is still in flight', async () => {
        let resolveFirst: (() => void) | undefined;
        inputSpy
            .mockImplementationOnce((_m, _i, opts) => {
                opts?.onIssued?.();
                return new Promise<{ ok: true }>((resolve) => {
                    resolveFirst = () => resolve({ ok: true });
                });
            })
            .mockImplementationOnce(async (_m, _i, opts) => {
                opts?.onIssued?.();
                return { ok: true };
            });

        const { useEmbeddedTerminalTransportHandlers } = await import('./useEmbeddedTerminalTransportHandlers');
        const terminalIdRef: TerminalIdRef = { current: 'term-1' };
        const hook = await renderHook(
            (props: Readonly<{ machineId: string | null; terminalIdRef: TerminalIdRef }>) =>
                useEmbeddedTerminalTransportHandlers(props),
            {
                initialProps: { machineId: 'machine-1', terminalIdRef },
            },
        );

        hook.getCurrent().onInput('git ');
        await flushHookEffects({ cycles: 1, turns: 0, runOnlyPendingTimers: true });
        expect(inputSpy).toHaveBeenNthCalledWith(
            1,
            'machine-1',
            { terminalId: 'term-1', data: 'git ' },
            expect.objectContaining({ onIssued: expect.any(Function) }),
        );

        await hook.rerender({ machineId: 'machine-2', terminalIdRef });
        hook.getCurrent().onInput('status');
        await flushHookEffects({ cycles: 1, turns: 0, runOnlyPendingTimers: true });
        expect(inputSpy).toHaveBeenCalledTimes(1);

        expect(resolveFirst).toBeDefined();
        resolveFirst?.();
        await flushHookEffects({ cycles: 3, turns: 3, runOnlyPendingTimers: true });

        expect(inputSpy).toHaveBeenNthCalledWith(
            2,
            'machine-2',
            { terminalId: 'term-1', data: 'status' },
            expect.objectContaining({ onIssued: expect.any(Function) }),
        );
    });
});
