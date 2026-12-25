import { describe, expect, it, vi } from 'vitest';
import { createConnection, type Socket } from 'node:net';
import { Duplex } from 'node:stream';
import { access } from 'node:fs/promises';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

vi.mock('node:net', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:net')>();
  return { ...original, createConnection: vi.fn(original.createConnection) };
});

const inventory = vi.hoisted(() => ({ socketPath: '' }));
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: Object.assign(vi.fn(), {
    [Symbol.for('nodejs.util.promisify.custom')]: async () => ({
      stdout: JSON.stringify({ sessions: [{ name: 'work', socket_path: inventory.socketPath, running: true }] }),
      stderr: '',
    }),
  }),
}));

import { createHerdrClient } from './client';
import { withHerdrApi } from './herdrApi.testkit';

const clientFor = (socketPath: string) => {
  inventory.socketPath = socketPath;
  return createHerdrClient({ binary: 'herdr', sessionName: 'work', actionTimeoutMs: 100, startupTimeoutMs: 100 });
};

describe('createHerdrClient', () => {
  it.skipIf(process.platform === 'win32')('serves and cleans up a socket fixture when TMPDIR exceeds the Unix socket path budget', async () => {
    const env = createEnvKeyScope(['TMPDIR']);
    let socketPath = '';
    try {
      await withTempDir(`herdr-${'long-'.repeat(24)}`, async directory => {
        env.patch({ TMPDIR: directory });
        await withHerdrApi(async api => {
          socketPath = api.socketPath;
          await expect(clientFor(socketPath).ensureServer()).resolves.toBe(socketPath);
          await api.stop();
          await api.start();
          await expect(clientFor(socketPath).ensureServer()).resolves.toBe(socketPath);
        });
        await expect(access(socketPath)).rejects.toMatchObject({ code: 'ENOENT' });
      });
    } finally {
      env.restore();
    }
  });

  it('retains an admitted server socket when the ambient named-server inventory changes', async () => {
    await withHerdrApi(async selected => {
      await withHerdrApi(async ambient => {
        inventory.socketPath = ambient.socketPath;
        const client = createHerdrClient({ binary: 'herdr', sessionName: 'work', socketPath: selected.socketPath,
          actionTimeoutMs: 100, startupTimeoutMs: 100 });
        await expect(client.ensureServer()).resolves.toBe(selected.socketPath);
        expect(ambient.requests).toEqual([]);
        expect(selected.requests.map(request => request.method)).toEqual(['session.snapshot']);
      });
    });
  });

  it('does not substitute a live ambient server for an unreachable admitted socket', async () => {
    await withHerdrApi(async ambient => {
      inventory.socketPath = ambient.socketPath;
      const client = createHerdrClient({ binary: 'herdr', sessionName: 'work', socketPath: `${ambient.socketPath}.absent`,
        actionTimeoutMs: 100, startupTimeoutMs: 100 });
      await expect(client.ensureServer()).rejects.toMatchObject({ code: 'unreachable' });
      expect(ambient.requests).toEqual([]);
    });
  });

  it('keeps a character whole that two socket chunks share', async () => {
    const pane = { paneId: '你好 🌈', terminalId: 'terminal_1', workspaceId: 'w1', tabId: 'w1:t1' };
    const response = Buffer.from(`${JSON.stringify({
      id: 'happier',
      result: { pane: { pane_id: pane.paneId, terminal_id: pane.terminalId, workspace_id: pane.workspaceId, tab_id: pane.tabId } },
    })}\n`);
    const split = response.indexOf(Buffer.from('你')) + 1;
    const socket = new Duplex({
      read() {},
      write(_chunk, _encoding, callback) {
        callback();
        this.push(response.subarray(0, split));
        this.push(response.subarray(split));
      },
    });
    Object.assign(socket, { setTimeout: () => socket });
    // Only the OS socket is substituted; Node's readable UTF-8 decoding remains real.
    vi.mocked(createConnection).mockReturnValueOnce(socket as unknown as Socket);
    const client = createHerdrClient({
      binary: 'herdr', sessionName: 'work', socketPath: 'test-socket',
      actionTimeoutMs: 100, startupTimeoutMs: 100,
    });
    const result = client.getPane(pane.paneId);
    socket.emit('connect');
    await expect(result).resolves.toEqual(pane);
  });
});
