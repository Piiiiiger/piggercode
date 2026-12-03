import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectedServiceIdSchema } from '@piggercode/protocol';

import type { ScopedSocketClient } from './serverScopedRpcTypes';
import { createServerScopedRpcSocketPool } from './serverScopedRpcSocketPool';

type Listener = (...args: any[]) => void;

function createFakeSocket(options: Readonly<{ disconnectEventDelayMs?: number }> = {}): Readonly<{
    socket: any;
    connectSpy: ReturnType<typeof vi.fn>;
    disconnectSpy: ReturnType<typeof vi.fn>;
    emitWithAckSpy: ReturnType<typeof vi.fn>;
    emitEvent: (event: string, ...args: any[]) => void;
}> {
    const listeners = new Map<string, Set<Listener>>();

    const on = (event: string, cb: Listener) => {
        const set = listeners.get(event) ?? new Set<Listener>();
        set.add(cb);
        listeners.set(event, set);
    };

    const off = (event: string, cb: Listener) => {
        const set = listeners.get(event);
        set?.delete(cb);
    };

    const emit = (event: string, ...args: any[]) => {
        const set = listeners.get(event);
        if (!set) return;
        for (const cb of Array.from(set)) {
            cb(...args);
        }
    };

    const connectSpy = vi.fn(() => {
        socket.connected = true;
        emit('connect');
    });

    const disconnectSpy = vi.fn(() => {
        socket.connected = false;
        if (typeof options.disconnectEventDelayMs === 'number') {
            setTimeout(() => emit('disconnect', 'io client disconnect'), Math.max(0, options.disconnectEventDelayMs));
            return;
        }
        emit('disconnect', 'io client disconnect');
    });

    const emitWithAckSpy = vi.fn(async () => ({ ok: true }));
    const socket: any = {
        connected: false,
        on,
        off,
        connect: connectSpy,
        disconnect: disconnectSpy,
        timeout: (_ms: number) => ({
            emitWithAck: emitWithAckSpy,
        }),
        emitWithAck: emitWithAckSpy,
        emit: vi.fn(),
    };

    return { socket, connectSpy, disconnectSpy, emitWithAckSpy, emitEvent: emit };
}

describe('serverScopedRpcSocketPool', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('exposes direct acknowledgement emission without adding a Socket.IO timeout', async () => {
        const { socket, emitWithAckSpy } = createFakeSocket();
        const pool = createServerScopedRpcSocketPool({
            createSocket: () => socket,
            reachability: {
                waitForReachable: async () => {},
                startReachability: async () => {},
                reportUnreachable: () => {},
                subscribeNetworkAllowed: () => () => {},
            },
            readIdleDisconnectMs: () => 0,
        });
        const client = await pool.acquire({
            serverUrl: 'https://server.example.test',
            token: 'token-a',
            timeoutMs: 1_000,
        });

        await expect(client.emitWithAck('rpc-call', { value: 1 })).resolves.toEqual({ ok: true });
        expect(emitWithAckSpy).toHaveBeenCalledWith('rpc-call', { value: 1 });

        client.disconnect();
        await pool.stopAll();
        pool.resetForTests();
    });

    it('uses the canonical Socket.IO updates path', async () => {
        vi.resetModules();
        const { socket } = createFakeSocket();
        const ioSpy = vi.fn(() => socket);
        vi.doMock('socket.io-client', () => ({
            io: ioSpy,
        }));

        const { createServerScopedRpcSocketPool } = await import('./serverScopedRpcSocketPool');
        const pool = createServerScopedRpcSocketPool({
            reachability: {
                waitForReachable: async () => {},
                startReachability: async () => {},
                reportUnreachable: () => {},
                subscribeNetworkAllowed: () => () => {},
            },
            readIdleDisconnectMs: () => 0,
        });

        const client: ScopedSocketClient = await pool.acquire({
            serverUrl: 'https://server.example.test',
            token: 'token-a',
            timeoutMs: 1000,
        });
        client.disconnect();

        expect(ioSpy).toHaveBeenCalledWith(
            'https://server.example.test',
            expect.objectContaining({
                path: '/v1/updates/',
                auth: expect.objectContaining({ connectedServiceIds: ConnectedServiceIdSchema.options }),
                withCredentials: false,
            }),
        );

        await pool.stopAll();
        pool.resetForTests();
    });

    it('reuses a single underlying socket across sequential acquires within the idle window', async () => {
        const ioSpy = vi.fn();
        const { socket, disconnectSpy } = createFakeSocket();
        ioSpy.mockReturnValue(socket);

	        const pool = createServerScopedRpcSocketPool({
	            createSocket: () => ioSpy(),
	            reachability: {
	                waitForReachable: async () => {},
	                startReachability: async () => {},
	                reportUnreachable: () => {},
	                subscribeNetworkAllowed: () => () => {},
	            },
	            readIdleDisconnectMs: () => 5_000,
	        });

        vi.useFakeTimers();

        const c1: ScopedSocketClient = await pool.acquire({ serverUrl: 'https://server.example.test', token: 't', timeoutMs: 1000 });
        expect(ioSpy).toHaveBeenCalledTimes(1);
        c1.disconnect();

        // No immediate disconnect; should remain cached/connected for the idle window.
        expect(disconnectSpy).toHaveBeenCalledTimes(0);

        const c2: ScopedSocketClient = await pool.acquire({ serverUrl: 'https://server.example.test', token: 't', timeoutMs: 1000 });
        expect(ioSpy).toHaveBeenCalledTimes(1);
        c2.disconnect();

        vi.advanceTimersByTime(5_000);
        expect(disconnectSpy).toHaveBeenCalledTimes(1);

        await pool.stopAll();
        pool.resetForTests();
    });

    it('hands out only a connection that can send: one past the server heartbeat is connected again first', async () => {
        const { socket, connectSpy, disconnectSpy, emitEvent } = createFakeSocket();
        // socket.io's engine tells whether the server's heartbeat ran out by the wall clock, which keeps counting
        // while the computer sleeps; socket.io holds what is sent on such a connection. A new connection starts afresh.
        let heartbeatExpired = false;
        socket.io = { engine: { _hasPingExpired: () => heartbeatExpired } };
        connectSpy.mockImplementation(() => {
            heartbeatExpired = false;
            socket.connected = true;
            emitEvent('connect');
        });
        const pool = createServerScopedRpcSocketPool({
            createSocket: () => socket,
            reachability: {
                waitForReachable: async () => {},
                startReachability: async () => {},
                reportUnreachable: () => {},
                subscribeNetworkAllowed: () => () => {},
            },
            readIdleDisconnectMs: () => 5_000,
        });
        const params = { serverUrl: 'https://server.example.test', token: 't', timeoutMs: 1000 };

        const first = await pool.acquire(params);
        first.disconnect();
        heartbeatExpired = true;

        const second = await pool.acquire(params);
        expect(disconnectSpy).toHaveBeenCalledTimes(1);
        expect(connectSpy).toHaveBeenCalledTimes(2);
        expect(second.connected).toBe(true);

        // A heartbeat that runs out while the connection is held counts as not connected: nothing is issued on it.
        heartbeatExpired = true;
        expect(second.connected).toBe(false);

        second.disconnect();
        await pool.stopAll();
        pool.resetForTests();
    });

	    it('disconnects pooled sockets when reachability network becomes disallowed', async () => {
	        const ioSpy = vi.fn();
	        const { socket, disconnectSpy } = createFakeSocket();
	        ioSpy.mockReturnValue(socket);

	        let capturedListener: ((allowed: boolean) => void) | null = null;
	        const pool = createServerScopedRpcSocketPool({
	            createSocket: () => ioSpy(),
	            reachability: {
	                waitForReachable: async () => {},
	                startReachability: async () => {},
	                reportUnreachable: () => {},
	                subscribeNetworkAllowed: (listener: (allowed: boolean) => void) => {
	                    capturedListener = listener;
	                    return () => {
	                        if (capturedListener === listener) {
	                            capturedListener = null;
	                        }
	                    };
	                },
	            },
	            readIdleDisconnectMs: () => 5_000,
	        });

        const c1: ScopedSocketClient = await pool.acquire({ serverUrl: 'https://server.example.test', token: 't', timeoutMs: 1000 });
	        c1.disconnect();

	        expect(disconnectSpy).toHaveBeenCalledTimes(0);
	        if (!capturedListener) {
	            throw new Error('Expected reachability.subscribeNetworkAllowed to capture a listener');
	        }
	        const listenerFn: (allowed: boolean) => void = capturedListener as unknown as (allowed: boolean) => void;
	        listenerFn(false);
	        await vi.waitFor(() => {
	            expect(disconnectSpy).toHaveBeenCalledTimes(1);
	        });

	        await pool.stopAll();
	        pool.resetForTests();
	    });

    it('does not report unreachable when an intentional disconnect emits asynchronously', async () => {
        vi.useFakeTimers();
        const ioSpy = vi.fn();
        const { socket } = createFakeSocket({ disconnectEventDelayMs: 0 });
        ioSpy.mockReturnValue(socket);
        const reportUnreachableSpy = vi.fn();

        const pool = createServerScopedRpcSocketPool({
            createSocket: () => ioSpy(),
            reachability: {
                waitForReachable: async () => {},
                startReachability: async () => {},
                reportUnreachable: reportUnreachableSpy,
                subscribeNetworkAllowed: () => () => {},
            },
            readIdleDisconnectMs: () => 5_000,
        });

        const c1: ScopedSocketClient = await pool.acquire({ serverUrl: 'https://server.example.test', token: 't', timeoutMs: 1000 });
        c1.disconnect();

        await pool.stopAll();
        await vi.runAllTimersAsync();
        expect(reportUnreachableSpy).not.toHaveBeenCalled();

        pool.resetForTests();
    });

    it('does not report upgrade-required connect errors as server reachability failures', async () => {
        const { socket, emitEvent } = createFakeSocket();
        const reportUnreachableSpy = vi.fn();
        const pool = createServerScopedRpcSocketPool({
            createSocket: () => socket,
            reachability: {
                waitForReachable: async () => {},
                startReachability: async () => {},
                reportUnreachable: reportUnreachableSpy,
                subscribeNetworkAllowed: () => () => {},
            },
            readIdleDisconnectMs: () => 5_000,
        });

        const client = await pool.acquire({
            serverUrl: 'https://server.example.test',
            token: 't',
            timeoutMs: 1_000,
        });
        emitEvent('connect_error', {
            data: {
                error: 'client-upgrade-required',
                requirement: {
                    v: 1,
                    clientKind: 'ui-web',
                    minimumAppVersion: '0.3.0',
                    updateUrl: null,
                },
            },
        });

        expect(reportUnreachableSpy).not.toHaveBeenCalled();

        client.disconnect();
        await pool.stopAll();
        pool.resetForTests();
    });
});

describe('serverScopedRpcSocketPool Android reconnect wedge regression', () => {
    // Socket.IO ignores connect() while its manager is opening. A suspended
    // handshake need not report an error before the pool needs to retry it.
    function createWedgeableSocket() {
        const { socket, connectSpy, disconnectSpy, emitEvent } = createFakeSocket();
        let managerState: 'closed' | 'opening' | 'open' = 'closed';
        let blackholeNext = true;
        connectSpy.mockImplementation(() => {
            if (managerState !== 'closed') return;
            managerState = 'opening';
            if (blackholeNext) {
                blackholeNext = false;
                return;
            }
            managerState = 'open';
            socket.connected = true;
            emitEvent('connect');
        });
        disconnectSpy.mockImplementation(() => {
            managerState = 'closed';
            socket.connected = false;
            emitEvent('disconnect', 'io client disconnect');
        });
        return { socket, disconnectSpy };
    }

    it('resets a wedged pooled socket after a connect timeout without false unreachable reports so the next acquire reconnects', async () => {
        vi.useFakeTimers();
        const { socket } = createWedgeableSocket();
        const reportUnreachableSpy = vi.fn();
        const pool = createServerScopedRpcSocketPool({
            createSocket: () => socket,
            reachability: {
                waitForReachable: async () => {},
                startReachability: async () => {},
                reportUnreachable: reportUnreachableSpy,
                subscribeNetworkAllowed: () => () => {},
            },
            readIdleDisconnectMs: () => 5000,
        });

        const scope = { serverUrl: 'https://server.example.test', token: 'token-a', timeoutMs: 1000 };
        let client: ScopedSocketClient | undefined;
        try {
            const firstAttempt = pool.acquire(scope);
            const firstAssertion = expect(firstAttempt).rejects.toThrow('Scoped RPC socket connection timeout');
            await vi.advanceTimersByTimeAsync(1000);
            await firstAssertion;

            expect(reportUnreachableSpy).not.toHaveBeenCalled();

            client = await pool.acquire(scope);
            await expect(client.emitWithAck('rpc-call', {})).resolves.toEqual({ ok: true });
        } finally {
            client?.disconnect();
            await pool.stopAll();
            pool.resetForTests();
            vi.useRealTimers();
        }
    });

    it('starts a new handshake on resume while the interrupted acquisition would still be pending', async () => {
        vi.useFakeTimers();
        const { socket } = createWedgeableSocket();
        let setNetworkAllowed = (_allowed: boolean) => {};
        const pool = createServerScopedRpcSocketPool({
            createSocket: () => socket,
            reachability: {
                waitForReachable: async () => {},
                startReachability: async () => {},
                reportUnreachable: () => {},
                subscribeNetworkAllowed: (listener) => {
                    setNetworkAllowed = listener;
                    return () => {};
                },
            },
            readIdleDisconnectMs: () => 5_000,
        });
        const scope = { serverUrl: 'https://server.example.test', token: 'token-a', timeoutMs: 1_000 };
        try {
            const interrupted = pool.acquire(scope).catch((error: unknown) => error);
            await vi.advanceTimersByTimeAsync(0);

            setNetworkAllowed(false);
            setNetworkAllowed(true);
            const resumed = pool.acquire({ ...scope, timeoutMs: 100 }).catch((error: unknown) => error);
            await vi.advanceTimersByTimeAsync(100);

            const stillPending = Symbol('still pending');
            const result = await Promise.race([resumed, Promise.resolve(stillPending)]);
            expect(result).toMatchObject({ emitWithAck: expect.any(Function) });
            expect(await Promise.race([interrupted, Promise.resolve(stillPending)])).toBeInstanceOf(Error);
        } finally {
            await pool.stopAll();
            pool.resetForTests();
            vi.useRealTimers();
        }
    });

    it('keeps inUseCount balanced across stopAll so an older holder releasing later does not disconnect a newly acquired socket', async () => {
        const { socket, disconnectSpy } = createFakeSocket();
        const pool = createServerScopedRpcSocketPool({
            createSocket: () => socket,
            reachability: {
                waitForReachable: async () => {},
                startReachability: async () => {},
                reportUnreachable: () => {},
                subscribeNetworkAllowed: () => () => {},
            },
            readIdleDisconnectMs: () => 0,
        });
        const scope = { serverUrl: 'https://server.example.test', token: 'token-a', timeoutMs: 1_000 };
        try {
            const olderHolder = await pool.acquire(scope);
            await pool.stopAll();
            expect(disconnectSpy).toHaveBeenCalledTimes(1);

            const newerHolder = await pool.acquire(scope);
            expect(socket.connected).toBe(true);

            // Releasing the pre-stopAll handle must decrement only its own lease, leaving newerHolder connected.
            olderHolder.disconnect();
            expect(disconnectSpy).toHaveBeenCalledTimes(1);
            expect(socket.connected).toBe(true);

            newerHolder.disconnect();
            expect(disconnectSpy).toHaveBeenCalledTimes(2);
        } finally {
            await pool.stopAll();
            pool.resetForTests();
        }
    });
});
