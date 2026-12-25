import { createServer, type Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { withSocketTempDir } from '@/testkit/fs/tempDir';
import { writeExecutableShim } from '@/testkit/fs/executableShim';

type ApiFault = 'error' | 'disconnect' | 'timeout';

/** The real client talks to this external Herdr socket boundary. No Happier logic is replaced. */
export async function withHerdrApi<T>(run: (api: Readonly<{
  socketPath: string;
  binary: string;
  faults: Map<string, ApiFault>;
  panes: Set<string>;
  requests: Array<{ method: string; params: Record<string, unknown> }>;
  start(): Promise<void>;
  stop(): Promise<void>;
}>) => Promise<T>, options: Readonly<{ serverVersion?: string; socketPath?: string;
  response?: (method: string, params: Record<string, unknown>) => Record<string, unknown> | undefined | Promise<Record<string, unknown> | undefined>;
}> = {}): Promise<T> {
  return await withSocketTempDir(async (directory) => {
    // Only the version probe crosses this executable boundary. All Herdr API
    // operations still use the real socket client and the server below.
    const binary = await writeExecutableShim({ dir: directory,
      fileName: process.platform === 'win32' ? 'herdr.cmd' : 'herdr',
      contents: process.platform === 'win32'
        ? '@echo off\r\nif "%1"=="--version" (echo herdr 0.9.2 & exit /b 0)\r\nexit /b 1\r\n'
        : '#!/bin/sh\nif [ "$1" = "--version" ]; then\n  echo "herdr 0.9.2"\n  exit 0\nfi\nexit 1\n',
    });
    const socketPath = options.socketPath ?? (process.platform === 'win32'
      ? `\\\\.\\pipe\\happier-herdr-test-${randomUUID()}`
      : join(directory, 'api.sock'));
    if (process.platform !== 'win32') await mkdir(dirname(socketPath), { recursive: true });
    const faults = new Map<string, ApiFault>();
    const panes = new Set<string>();
    const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      socket.setEncoding('utf8');
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      let buffer = '';
      socket.on('data', async (chunk) => {
        buffer += chunk;
        const newline = buffer.indexOf('\n');
        if (newline < 0) return;
        const request = JSON.parse(buffer.slice(0, newline)) as {
          id: string; method: string; params: Record<string, unknown>;
        };
        requests.push({ method: request.method, params: request.params });
        const fault = faults.get(request.method);
        let result: Record<string, unknown> = {};
        if (fault !== 'error') {
          switch (request.method) {
            case 'session.snapshot':
              result = { snapshot: { version: options.serverVersion ?? '0.9.2', workspaces: [{ workspace_id: 'w1', focused: true }] } };
              break;
            case 'pane.get':
              result = { pane: { pane_id: 'managed', terminal_id: 'terminal_1', workspace_id: 'w1', tab_id: 'managed-tab' } };
              break;
            case 'pane.list':
              result = { panes: panes.has('managed') ? [{ pane_id: 'managed', terminal_id: 'terminal_1', workspace_id: 'w1', tab_id: 'managed-tab' }] : [] };
              break;
            case 'pane.close':
              panes.delete(String(request.params.pane_id));
              break;
          }
        }
        if (fault === 'timeout') return;
        if (fault === 'disconnect') {
          socket.end();
          return;
        }
        result = await options.response?.(request.method, request.params) ?? result;
        socket.end(`${JSON.stringify(fault === 'error'
          ? { id: request.id, error: { code: `${request.method}_failed` } }
          : { id: request.id, result })}\n`);
      });
    });
    const start = async () => {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(socketPath, resolve);
      });
    };
    const stop = async () => {
      for (const socket of sockets) socket.destroy();
      if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    };
    await start();
    try {
      return await run({ socketPath, binary, faults, panes, requests, start, stop });
    } finally {
      await stop();
    }
  });
}
