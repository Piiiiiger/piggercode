import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import {
    deriveAccountMachineKeyFromRecoverySecret,
    sealEncryptedDataKeyEnvelopeV1,
} from '@piggercode/protocol';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createServerFetchWithReachabilityProbe } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { decrypt, encrypt } from '../../../../../../cli/src/api/encryption';

installTokenStorageWebPlatformMocks();

type RpcCall = { method: string; params: string };
type Listener = (...args: unknown[]) => void;

const network = vi.hoisted(() => ({
    sockets: [] as Array<{ sleepPastHeartbeat: () => void }>,
    heldCalls: [] as RpcCall[],
    respond: null as null | ((call: RpcCall) => unknown),
}));

// Socket.IO is the network boundary. Each socket keeps the socket.io rules this test depends on: connect() and
// disconnect() change `connected` and fire their events at once, connecting again starts a new heartbeat, and a call
// sent past the server's heartbeat is held, never delivered, until its acknowledgement times out. The pool, the scoped
// context, the machine key and the RPC encoder stay real.
vi.mock('socket.io-client', () => ({
    io: () => {
        const listeners = new Map<string, Set<Listener>>();
        const fire = (event: string, ...args: unknown[]) => {
            for (const listener of Array.from(listeners.get(event) ?? [])) listener(...args);
        };
        let heartbeatExpired = false;
        const socket = {
            connected: false,
            io: { engine: { _hasPingExpired: () => heartbeatExpired } },
            sleepPastHeartbeat: () => {
                heartbeatExpired = true;
            },
            on: (event: string, listener: Listener) => {
                listeners.set(event, (listeners.get(event) ?? new Set<Listener>()).add(listener));
                return socket;
            },
            off: (event: string, listener: Listener) => {
                listeners.get(event)?.delete(listener);
                return socket;
            },
            onAny: () => socket,
            offAny: () => socket,
            connect: () => {
                heartbeatExpired = false;
                socket.connected = true;
                fire('connect');
                return socket;
            },
            disconnect: () => {
                if (socket.connected) {
                    socket.connected = false;
                    fire('disconnect', 'io client disconnect');
                }
                return socket;
            },
            emit: () => socket,
            timeout: (_ms: number) => socket,
            emitWithAck: async (_event: string, call: RpcCall) => {
                if (!socket.connected || heartbeatExpired) {
                    network.heldCalls.push(call);
                    throw new Error('operation has timed out');
                }
                return network.respond?.(call);
            },
        };
        network.sockets.push(socket);
        return socket;
    },
}));

const MACHINE_ID = 'machine-stale-socket';

describe('terminal input over the server-scoped connection pool', () => {
    let restoreLocalStorage: (() => void) | undefined;

    /** A machine reached only through the scoped path (this app's own connection has no key for it); returns what its daemon receives. */
    async function prepareMachine(): Promise<string[]> {
        restoreLocalStorage = installLocalStorageMock().restore;
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        upsertAndActivateServer({ serverUrl: 'http://localhost:41741' });
        const recoverySecret = new Uint8Array(randomBytes(32));
        const machineKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
        const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
        const envelope = sealEncryptedDataKeyEnvelopeV1({ dataKey: machineKey, recipientPublicKey: publicKey, randomBytes });
        await TokenStorage.setCredentials({ token: 'stale-socket-account-token', secret: encodeBase64(recoverySecret, 'base64url') });
        const features = createRootLayoutFeaturesResponse({ features: { machines: { enabled: true } } });
        vi.stubGlobal('fetch', vi.fn(createServerFetchWithReachabilityProbe(async (input) => Response.json(
            new URL(String(input)).pathname === '/v1/features'
                ? features
                : [{ id: MACHINE_ID, dataEncryptionKey: encodeBase64(envelope) }],
        ))));
        const received: string[] = [];
        network.respond = (call) => {
            expect(call.method).toBe(`${MACHINE_ID}:daemon.terminal.input`);
            received.push((decrypt(machineKey, 'dataKey', decodeBase64(call.params)) as { data: string }).data);
            return { ok: true, result: encodeBase64(encrypt(machineKey, 'dataKey', { ok: true })) };
        };
        return received;
    }

    afterEach(async () => {
        const { serverScopedRpcSocketPool } = await import('./serverScopedRpcSocketPool');
        const { resetScopedMachineDataKeyCacheForTests } = await import('./serverScopedRpcPool');
        const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        await serverScopedRpcSocketPool.stopAll();
        serverScopedRpcSocketPool.resetForTests();
        await resetServerReachabilitySupervisors();
        resetScopedMachineDataKeyCacheForTests();
        network.sockets.length = 0;
        network.heldCalls.length = 0;
        network.respond = null;
        vi.unstubAllGlobals();
        restoreLocalStorage?.();
    });

    it('issues a keystroke only on a connection that can deliver it: one past the server heartbeat is connected again first', async () => {
        const received = await prepareMachine();
        const { machineTerminalInput } = await import('@/sync/ops/machineTerminal');
        const type = (data: string, onIssued: () => void) =>
            machineTerminalInput(MACHINE_ID, { terminalId: 'terminal-1', data }, { onIssued });

        await expect(type('a', vi.fn())).resolves.toEqual({ ok: true });
        expect(network.sockets).toHaveLength(1);
        // The computer slept while the pooled connection was idle: by the wall clock its heartbeat has run out.
        network.sockets[0]!.sleepPastHeartbeat();

        const issued = vi.fn();
        await expect(type('b', issued)).resolves.toEqual({ ok: true });
        expect(issued).toHaveBeenCalledTimes(1);
        expect(network.heldCalls).toEqual([]);
        expect(received).toEqual(['a', 'b']);
    });
});
