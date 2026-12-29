import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { writeDaemonState } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

import { readDaemonRelayConnection } from './controlClient';
import { createDaemonControlApp } from './controlServer';
import { createRelayConnectionRecord } from './relayConnection';

const state = {
  phase: 'connecting',
  reason: 'initial_connect',
  attempt: 1,
  nextRetryAt: null,
  lastConnectedAt: null,
  lastDisconnectedAt: null,
  lastErrorMessage: null,
} as const;

describe('what the service knows about its connection to the relay', () => {
  it('keeps the reason of the last failure until the connection is up', () => {
    const record = createRelayConnectionRecord();
    expect(record.read()).toEqual({ connected: false, problem: null });

    record.failed(new Error('unable to get local issuer certificate'));
    // Every new attempt starts without an error of its own.
    record.changed(state);
    expect(record.read()).toEqual({ connected: false, problem: 'unable to get local issuer certificate' });

    record.changed({ ...state, phase: 'offline', reason: 'server_unreachable', lastErrorMessage: 'xhr poll error' });
    expect(record.read()).toEqual({ connected: false, problem: 'xhr poll error' });

    record.changed({ ...state, phase: 'online' });
    expect(record.read()).toEqual({ connected: true, problem: null });

    record.changed({ ...state, phase: 'offline', reason: 'transport_disconnect' });
    expect(record.read()).toEqual({ connected: false, problem: null });
  });

  it('gives out neither the password of an address nor a sign-in', () => {
    const record = createRelayConnectionRecord();

    record.failed(new Error('connect to http://someone:pass-word@proxy.example.test:8080 failed'));
    expect(record.read().problem).toContain('proxy.example.test:8080');
    expect(record.read().problem).not.toContain('pass-word');

    record.changed({ ...state, phase: 'offline', reason: 'probe_failed', lastErrorMessage: 'refused Authorization: Bearer made-up-token' });
    expect(record.read().problem).toContain('refused');
    expect(record.read().problem).not.toContain('made-up-token');
  });
});

describe('asking the running service for it', () => {
  const envScope = createEnvKeyScope(['PIGGERCODE_HOME_DIR']);

  afterEach(() => {
    envScope.restore();
    reloadConfiguration();
  });

  async function askServiceWith(overrides: Partial<Parameters<typeof createDaemonControlApp>[0]>) {
    const app = createDaemonControlApp({
      getChildren: () => [],
      machineId: 'machine_local',
      stopSession: async () => ({ status: 'not_found' as const }),
      spawnSession: async () => ({ type: 'success', sessionId: 'session-1' }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      controlToken: 'test-token',
      ...overrides,
    });
    try {
      return await withTempDir('piggercode-relay-connection-', async (home) => {
        process.env.PIGGERCODE_HOME_DIR = home;
        reloadConfiguration();
        await app.listen({ port: 0, host: '127.0.0.1' });
        const { port } = app.server.address() as AddressInfo;
        writeDaemonState({
          pid: process.pid, httpPort: port, startedAt: Date.now(), startedWithCliVersion: '0.0.0', controlToken: 'test-token',
        });
        return await readDaemonRelayConnection();
      });
    } finally {
      await app.close();
    }
  }

  it.each([
    { connected: true, problem: null },
    { connected: false, problem: 'connect ETIMEDOUT' },
    { connected: false, problem: null },
  ])('answers $connected with the problem $problem', async (connection) => {
    await expect(askServiceWith({ readRelayConnection: () => connection })).resolves.toEqual(connection);
  });

  it('knows nothing when the service does not say, or none runs', async () => {
    await expect(askServiceWith({})).resolves.toBeNull();
    await withTempDir('piggercode-relay-connection-', async (home) => {
      process.env.PIGGERCODE_HOME_DIR = home;
      reloadConfiguration();
      await expect(readDaemonRelayConnection()).resolves.toBeNull();
    });
  });
});
