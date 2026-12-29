import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { decodeBase64, decrypt, encodeBase64, encrypt } from '@/api/encryption';
import type { Credentials } from '@/persistence';
import {
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { accountSettingsParse } from '@piggercode/protocol';
import { RPC_ERROR_CODES, RPC_METHODS } from '@piggercode/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@piggercode/protocol/socketRpc';
import type { AccountMachineInventoryRow } from '@/api/machine/fetchAccountMachines';
import { encodeMachineStoredContent } from '@/api/machine/machineStoredContent';
import { resolvePublishedMachineContent } from '@/api/machine/resolveMachineRegistrationContent';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const boundary = vi.hoisted(() => ({
  spawn: vi.fn(), resolve: vi.fn(), io: vi.fn(), serviceIsThisVersion: vi.fn(), service: vi.fn(),
}));
// HTTP, local daemon control, and Socket.IO are the actual process/network boundaries.
vi.mock('socket.io-client', () => ({ io: boundary.io }));
vi.mock('@/daemon/controlClient', async (original) => ({
  ...await original<typeof import('@/daemon/controlClient')>(),
  spawnDaemonSession: boundary.spawn,
  resolveDaemonSpawnSessionByNonce: boundary.resolve,
  isDaemonRunningCurrentlyInstalledHappyVersion: boundary.serviceIsThisVersion,
  inspectDaemonRunningStateAndCleanupStaleState: boundary.service,
}));

import { createSpawnedSession } from './createSpawnedSession';

const key = new Uint8Array(32).fill(7);
const credentials: Credentials = { token: 'account-token', encryption: { type: 'legacy', secret: key } };
const session = createSessionRecordFixture({
  id: 'remote-session', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
  encryptionMode: 'plain', metadata: JSON.stringify({ path: '/remote-only/repo', host: 'remote', machineId: 'remote' }),
  metadataVersion: 1, agentState: null, agentStateVersion: 0, dataEncryptionKey: null,
});
function publishedMachine(metadata: Record<string, unknown>): AccountMachineInventoryRow {
  return {
    id: 'remote', replacedByMachineId: 'local', dataEncryptionKey: null,
    metadata: encodeMachineStoredContent(resolvePublishedMachineContent(credentials, null, 'e2ee').context, metadata),
  };
}

describe('createSpawnedSession exact remote routing', () => {
  let calls: Array<{ method: string; request: unknown }>;
  let answer: (method: string, request: unknown) => unknown;
  let disconnectNextSpawn: boolean;
  let relay: FastifyInstance;
  let restoreHttp: () => void;
  let httpPaths: string[];
  let machine: AccountMachineInventoryRow;
  let successor: AccountMachineInventoryRow | null;
  beforeEach(async () => {
    vi.clearAllMocks();
    calls = [];
    disconnectNextSpawn = false;
    boundary.spawn.mockResolvedValue({ success: true, sessionId: 'local-session' });
    boundary.serviceIsThisVersion.mockImplementation(async ({ expectedMachineId }) => !expectedMachineId || expectedMachineId === 'local');
    boundary.service.mockResolvedValue({ status: 'running', state: { machineId: 'local' } });
    machine = publishedMachine({ host: 'studio', daemonNativeTerminalSessionsSupported: true });
    successor = null;
    httpPaths = [];
    relay = Fastify();
    relay.addHook('onRequest', async (request) => {
      expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
      httpPaths.push(new URL(request.url, 'http://relay.test').pathname);
    });
    relay.get('/v1/machines/remote', async () => ({ machine }));
    relay.get('/v1/machines/successor', async () => ({ machine: successor }));
    relay.get('/v1/machines', async () => [machine, ...(successor ? [successor] : [])]);
    relay.get<{ Params: { sessionId: string } }>('/v2/sessions/:sessionId', async (request) => ({
      session: { ...session, id: request.params.sessionId },
    }));
    await relay.ready();
    restoreHttp = installAxiosFastifyAdapter({ app: relay, origin: new URL(resolveServerHttpBaseUrl()).origin });
    answer = () => ({ type: 'success', sessionId: session.id });
    boundary.io.mockImplementation(() => {
      const events = new EventEmitter();
      return {
        on: events.on.bind(events), off: events.off.bind(events),
        connect: () => events.emit('connect'), disconnect: vi.fn(), close: vi.fn(),
        emit: (event: string, payload: { method: string; params: string }, ack: (value: unknown) => void) => {
          if (event !== SOCKET_RPC_EVENTS.CALL) return;
          const request = decrypt(key, 'legacy', decodeBase64(payload.params, 'base64'));
          calls.push({ method: payload.method, request });
          if (disconnectNextSpawn) {
            disconnectNextSpawn = false;
            events.emit('disconnect');
            return;
          }
          const result = answer(payload.method, request);
          ack(result === null
            ? { ok: false, error: 'Machine method unavailable', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE }
            : { ok: true, result: encodeBase64(encrypt(key, 'legacy', result)) });
        },
      };
    });
  });

  afterEach(async () => {
    resetActiveAccountSettingsSnapshotForTests();
    restoreHttp?.();
    await relay?.close();
  });

  it.each([false, true])('spawns on remote and resolves its nonce without local execution (legacy=%s)', async (legacy) => {
    let resolutions = 0;
    answer = (method) => {
      if (method === `remote:${RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE}` && legacy) return null;
      if (method.endsWith(RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE)) {
        return ++resolutions === 1 ? { status: 'pending' } : { status: 'success', sessionId: session.id };
      }
      return { type: 'success', sessionIdStatus: 'pending', spawnNonce: 'remote-attempt' };
    };
    const result = await createSpawnedSession({
      credentials, machineId: 'remote', directory: '/remote-only/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      spawnNonce: 'remote-attempt', permissionMode: 'safe-yolo',
    });
    expect(result).toMatchObject({ sessionId: 'remote-session', session: { host: 'remote', path: '/remote-only/repo' } });
    expect(calls.map((call) => call.method)).toEqual([
      `remote:${RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE}`,
      ...(legacy ? [`remote:${RPC_METHODS.SPAWN_HAPPY_SESSION}`] : []),
      `remote:${RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE}`,
      `remote:${RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE}`,
    ]);
    expect(calls[0]?.request).toMatchObject({ directory: '/remote-only/repo', machineId: 'remote', permissionMode: 'safe-yolo', spawnNonce: 'remote-attempt', nativeTerminal: true });
    expect(boundary.spawn).not.toHaveBeenCalled();
    expect(boundary.resolve).not.toHaveBeenCalled();
  });

  it('fails unavailable explicit targets without executing locally or following a replacement', async () => {
    answer = () => null;
    await expect(createSpawnedSession({
      credentials, machineId: 'remote', directory: '/remote-only/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    })).rejects.toMatchObject({ code: 'DAEMON_RPC_UNAVAILABLE' });
    expect(calls.every((call) => call.method.startsWith('remote:'))).toBe(true);
    expect(boundary.spawn).not.toHaveBeenCalled();
    expect(httpPaths.filter((path) => path.startsWith('/v1/machines'))).toEqual(expect.arrayContaining(['/v1/machines/remote']));
    expect(httpPaths).not.toContain('/v1/machines/local');
  });

  it('accepts a synchronous typed remote response without resolving a nonce', async () => {
    const result = await createSpawnedSession({
      credentials, machineId: 'remote', directory: '/remote-only/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    });
    expect(result.sessionId).toBe(session.id);
    expect(calls.map((call) => call.method)).toEqual([`remote:${RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE}`]);
    expect(boundary.spawn).not.toHaveBeenCalled();
  });

  it('preserves remote directory approval rather than executing locally', async () => {
    answer = () => ({ type: 'requestToApproveDirectoryCreation', directory: '/remote-only/new' });
    await expect(createSpawnedSession({
      credentials, machineId: 'remote', directory: '/remote-only/new',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    })).rejects.toMatchObject({ code: 'conflict', details: { directory: '/remote-only/new' } });
    expect(boundary.spawn).not.toHaveBeenCalled();
  });

  it('preserves the selected daemon rejection and its recovery details', async () => {
    const errorDetail = { kind: 'terminal_host_unavailable', host: 'herdr', reason: 'installation_unavailable' };
    answer = () => ({
      type: 'error', errorCode: 'SPAWN_VALIDATION_FAILED',
      errorMessage: 'Selected target refused the launch', errorDetail,
    });
    await expect(createSpawnedSession({
      credentials, machineId: 'remote', directory: '/remote-only/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    })).rejects.toMatchObject({
      code: 'SPAWN_VALIDATION_FAILED', message: 'Selected target refused the launch',
      details: { errorDetail },
    });
    expect(boundary.spawn).not.toHaveBeenCalled();
    expect(calls.map((call) => call.method)).toEqual([`remote:${RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE}`]);
  });

  it.each<[string, () => AccountMachineInventoryRow, RegExp]>([
    ['says nothing about terminals', () => publishedMachine({ host: 'studio', happyCliVersion: '0.3.20' }), /0\.3\.20 on "studio"/],
    ['published nothing this login can open', () => ({ ...publishedMachine({}), metadata: 'not-machine-content' }), /on "remote"/],
  ])('asks nothing of a machine that %s', async (_what, row, named) => {
    machine = row();
    await expect(createSpawnedSession({
      credentials, machineId: 'remote', directory: '/remote-only/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    })).rejects.toMatchObject({ code: 'DAEMON_UPGRADE_REQUIRED', message: expect.stringMatching(named) });
    expect(calls).toEqual([]);
    expect(boundary.spawn).not.toHaveBeenCalled();
  });

  it('judges a machine that was replaced by the one that took its place', async () => {
    const start = () => createSpawnedSession({
      credentials, machineId: 'remote', directory: '/remote-only/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    });
    // What the replaced one published last says nothing about its successor, in either direction.
    machine = { ...publishedMachine({ host: 'studio', daemonNativeTerminalSessionsSupported: true }), replacedByMachineId: 'successor' };
    successor = { ...publishedMachine({ host: 'studio', happyCliVersion: '0.3.20' }), id: 'successor', replacedByMachineId: null };
    await expect(start()).rejects.toMatchObject({ code: 'DAEMON_UPGRADE_REQUIRED', message: expect.stringContaining('0.3.20') });
    expect(calls).toEqual([]);

    machine = { ...publishedMachine({ host: 'studio', happyCliVersion: '0.3.20' }), replacedByMachineId: 'successor' };
    successor = { ...publishedMachine({ host: 'studio', daemonNativeTerminalSessionsSupported: true }), id: 'successor', replacedByMachineId: null };
    await expect(start()).resolves.toMatchObject({ sessionId: session.id });
  });

  it('judges a service here of another version by what its machine says', async () => {
    const start = () => createSpawnedSession({
      credentials, directory: '/local/repo', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
    });
    boundary.serviceIsThisVersion.mockResolvedValue(false);
    boundary.service.mockResolvedValue({ status: 'running', state: { machineId: 'remote' } });
    machine = publishedMachine({ host: 'studio', happyCliVersion: '0.3.20' });
    await expect(start()).rejects.toMatchObject({ code: 'DAEMON_UPGRADE_REQUIRED' });
    expect(boundary.spawn).not.toHaveBeenCalled();

    machine = publishedMachine({ host: 'studio', happyCliVersion: '0.3.80', daemonNativeTerminalSessionsSupported: true });
    await expect(start()).resolves.toMatchObject({ sessionId: 'local-session' });
    expect(boundary.spawn).toHaveBeenCalledWith(expect.objectContaining({ nativeTerminal: true }));
  });

  it('keeps implicit local creation on the local control transport', async () => {
    const result = await createSpawnedSession({
      credentials, directory: '/local/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    });
    expect(result.sessionId).toBe('local-session');
    expect(calls).toEqual([]);
    expect(boundary.spawn).toHaveBeenCalledOnce();
    // The service here is this very version: the relay was not asked what it can do.
    expect(httpPaths.filter((path) => path.startsWith('/v1/machines'))).toEqual([]);
  });

  it('has the service look for newer account settings before the start, here and on another machine', async () => {
    const start = (machineId?: string) => createSpawnedSession({
      credentials, directory: '/repo', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      ...(machineId ? { machineId } : {}),
    });
    // This program has read no settings: any version the relay has will do, once the service has asked it.
    await start();
    expect(boundary.spawn).toHaveBeenLastCalledWith(expect.objectContaining({ accountSettingsVersionHint: 0 }));

    setActiveAccountSettingsSnapshot({
      source: 'cache', settings: accountSettingsParse({}), settingsVersion: 12, loadedAtMs: 1, settingsSecretsReadKeys: [],
    });
    await start('remote');
    expect(calls.map((call) => call.request)).toEqual([expect.objectContaining({ accountSettingsVersionHint: 12 })]);
  });

  it('retains caller nonce custody after a lost acknowledgement and recovers on the same target', async () => {
    disconnectNextSpawn = true;
    const attempt = {
      credentials, machineId: 'remote', directory: '/remote-only/repo',
      backendTarget: { kind: 'builtInAgent' as const, agentId: 'codex' as const },
      spawnNonce: 'remote-attempt',
    };
    await expect(createSpawnedSession(attempt)).rejects.toMatchObject({ details: { spawnNonce: 'remote-attempt' } });
    answer = () => ({ status: 'success', sessionId: session.id });
    expect((await createSpawnedSession({ ...attempt, resumeOnly: true })).sessionId).toBe(session.id);
    expect(calls.map((call) => call.method)).toEqual([
      `remote:${RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE}`,
      `remote:${RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE}`,
    ]);
    expect(boundary.spawn).not.toHaveBeenCalled();
  });

  it('rejects a blank explicit target rather than choosing the local daemon', async () => {
    await expect(createSpawnedSession({
      credentials, machineId: ' ', directory: '/remote-only/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(boundary.spawn).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('retains nonce custody when the relay reports forwarding failure without an error code', async () => {
    const createSocket = boundary.io.getMockImplementation()!;
    boundary.io.mockImplementationOnce(() => {
      const socket = createSocket();
      return {
        ...socket,
        emit: (event: string, payload: { method: string; params: string }, ack: (value: unknown) => void) => {
          socket.emit(event, payload, () => ack({ ok: false, error: 'operation has timed out' }));
        },
      };
    });
    const attempt = {
      credentials, machineId: 'remote', directory: '/remote-only/repo',
      backendTarget: { kind: 'builtInAgent' as const, agentId: 'codex' as const },
      spawnNonce: 'remote-forwarding-failure',
    };
    await expect(createSpawnedSession(attempt)).rejects.toMatchObject({
      details: { spawnNonce: attempt.spawnNonce },
    });
    answer = () => ({ status: 'success', sessionId: session.id });
    expect((await createSpawnedSession({ ...attempt, resumeOnly: true })).sessionId).toBe(session.id);
    expect(calls.map((call) => call.method)).toEqual([
      `remote:${RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE}`,
      `remote:${RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE}`,
    ]);
    expect(boundary.spawn).not.toHaveBeenCalled();
  });
});
