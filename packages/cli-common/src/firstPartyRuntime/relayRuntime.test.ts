import { describe, expect, it, vi } from 'vitest';

import {
  checkRelayRuntimeHealth,
  resolveRelayRuntimeDefaults,
} from './relayRuntime';

describe('resolveRelayRuntimeDefaults', () => {
  it('returns cross-platform install roots and service labels for user mode', () => {
    expect(resolveRelayRuntimeDefaults({
      platform: 'darwin',
      mode: 'user',
      channel: 'stable',
      homeDir: '/Users/alex',
    })).toMatchObject({
      installRoot: '/Users/alex/.piggercode/self-host',
      configDir: '/Users/alex/.piggercode/self-host/config',
      dataDir: '/Users/alex/.piggercode/self-host/data',
      logDir: '/Users/alex/.piggercode/self-host/logs',
      serviceName: 'happier-server',
    });

    expect(resolveRelayRuntimeDefaults({
      platform: 'win32',
      mode: 'user',
      channel: 'preview',
      homeDir: 'C:\\Users\\alex',
    })).toMatchObject({
      installRoot: 'C:\\Users\\alex\\.piggercode\\self-host-preview',
      binDir: 'C:\\Users\\alex\\.piggercode\\bin',
      serviceName: 'happier-server-preview',
    });
  });

  it('returns system-mode locations without depending on a home directory', () => {
    expect(resolveRelayRuntimeDefaults({
      platform: 'linux',
      mode: 'system',
      channel: 'publicdev',
      homeDir: '/ignored',
    })).toMatchObject({
      installRoot: '/opt/happier-dev',
      configDir: '/etc/happier-dev',
      dataDir: '/var/lib/happier-dev',
      logDir: '/var/log/happier-dev',
      serviceName: 'happier-server-dev',
    });

    expect(resolveRelayRuntimeDefaults({
      platform: 'linux',
      mode: 'system',
      channel: 'stable',
      homeDir: '/ignored',
    })).toMatchObject({
      installRoot: '/opt/happier',
      binDir: '/usr/local/bin',
      configDir: '/etc/happier',
      dataDir: '/var/lib/happier',
      logDir: '/var/log/happier',
      serviceName: 'happier-server',
      serverHost: '127.0.0.1',
      serverPort: 3005,
      healthPath: '/v1/version',
    });
  });
});

describe('checkRelayRuntimeHealth', () => {
  it('requires both the port probe and the app ping to succeed', async () => {
    await expect(checkRelayRuntimeHealth({
      host: '127.0.0.1',
      port: 3005,
      path: '/v1/version',
      timeoutMs: 100,
      probePortOpen: async () => true,
      fetchJson: async () => ({ ok: true, status: 200, body: { version: '1.2.3' } }),
    })).resolves.toEqual({
      reachable: true,
      portOpen: true,
      pingOk: true,
      url: 'http://127.0.0.1:3005/v1/version',
      statusCode: 200,
      version: '1.2.3',
    });

    await expect(checkRelayRuntimeHealth({
      host: '127.0.0.1',
      port: 3005,
      path: '/v1/version',
      timeoutMs: 100,
      probePortOpen: async () => true,
      fetchJson: async () => ({ ok: false, status: 503, body: null }),
    })).resolves.toEqual({
      reachable: false,
      portOpen: true,
      pingOk: false,
      url: 'http://127.0.0.1:3005/v1/version',
      statusCode: 503,
      version: null,
    });
  });

  it('retries until the runtime becomes reachable within the timeout window', async () => {
    vi.useFakeTimers();
    try {
      let probeAttempts = 0;
      const healthPromise = checkRelayRuntimeHealth({
        host: '127.0.0.1',
        port: 3005,
        path: '/v1/version',
        timeoutMs: 1_000,
        probePortOpen: async () => {
          probeAttempts += 1;
          return probeAttempts >= 3;
        },
        fetchJson: async () => ({ ok: true, status: 200, body: { version: '1.2.3' } }),
      });

      await vi.runAllTimersAsync();
      await expect(healthPromise).resolves.toMatchObject({
        reachable: true,
        pingOk: true,
      });
      expect(probeAttempts).toBeGreaterThanOrEqual(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
