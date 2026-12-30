import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SCM_RPC_TIMEOUT_MS } from '@piggercode/protocol';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES, RPC_METHODS } from '@piggercode/protocol/rpc';
import { RpcError } from '@piggercode/protocol/rpcErrors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import type { MachineCall } from '@/integrations/folderShare/askSharingComputer';
import { serveSharedFolderSearch } from '@/integrations/folderShare/serveSharedFolderSearch';
import { createSharedFolderHealth } from '@/integrations/folderShare/sharedFolderHealth';
import { mountLine, shareLine } from '@/integrations/folderShare/sharedFolderLines.testkit';
import { updateSettings } from '@/persistence';
import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { createEnvKeyScope } from '@/testkit/env/envScope';

import { createSharedFolderSearch, type AskReadingLimits } from './createSharedFolderSearch';

const CREDENTIALS = { token: 'account-token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };

const homeScope = createEnvKeyScope(['HOME', 'USERPROFILE']);
const atEnd: (() => unknown)[] = [];

afterEach(async () => {
  for (const end of atEnd.splice(0).reverse()) await end();
  homeScope.restore();
});

function newHome(name: string): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), `piggercode-search-${name}-`)));
  atEnd.push(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

function write(home: string, files: Readonly<Record<string, string>>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(home, name)), { recursive: true });
    writeFileSync(join(home, name), text);
  }
}

const PROJECT = {
  'code/app/.git/HEAD': 'ref: refs/heads/main\n',
  'code/app/lib/a.ts': 'needle one\n',
  'code/app/secrets/key.txt': 'needle two\n',
  'code/app/sub/b.ts': 'needle three\n',
};

type Asked = Parameters<MachineCall>[0];

/**
 * The computer `mac` (machine `mac-1`) shares its folder `code`, which this server has at ~/code, and a run that may
 * only look is in the project `code/app`. The relay is the boundary: what the computer is asked reaches its own search.
 */
async function withRun(
  run: (at: Readonly<{
    home: string;
    asked: Asked[];
    /** Starts a run in `folder` of this server's home, and gives its agent's connection to the search. */
    agent: (options?: Readonly<{ folder?: string; limits?: AskReadingLimits; accessPolicy?: FilesystemAccessPolicy; callMachine?: MachineCall }>) => Promise<Readonly<{
      url: string;
      client: Client;
      call: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<Readonly<{ text: string; failed: boolean }>>;
      stop: () => Promise<void>;
    }>>;
  }>) => Promise<void>,
  options: Readonly<{ remoteCommandsEnabled?: boolean }> = {},
): Promise<void> {
  await withConfiguredDaemonTestHome({ prefix: 'piggercode-search-' }, async () => {
    const computer = newHome('computer');
    const home = newHome('server');
    write(computer, PROJECT);
    write(home, PROJECT);
    homeScope.patch({ HOME: computer, USERPROFILE: computer });
    await updateSettings((current) => ({
      ...current,
      remoteCommandsEnabled: options.remoteCommandsEnabled ?? true,
      sharedFolders: [{ folder: 'code', serverMachineId: 'vm-1' }],
    }));
    const health = createSharedFolderHealth({
      homeDir: () => home,
      readMountinfo: () => mountLine(join(home, 'code'), 'piggercode:mac:code'),
      readAuthorizedKeys: () => shareLine('mac', ['code'], 'mac-1'),
      probe: () => ({ result: Promise.resolve('answers') as never, answers: Promise.resolve(true), exited: Promise.resolve() }),
    });
    const asked: Asked[] = [];
    await run({
      home,
      asked,
      agent: async ({ folder = 'code/app', limits = async () => ({ forbidden: [] }), accessPolicy = { kind: 'osUser' } as const, callMachine } = {}) => {
        const search = createSharedFolderSearch({
          cwd: join(home, folder),
          deps: {
            locate: health.locate,
            check: health.check,
            accessPolicy: () => accessPolicy,
            readCredentials: async () => CREDENTIALS,
            now: () => 1_000,
            callMachine: async (params) => {
              asked.push(params);
              return callMachine
                ? await callMachine(params)
                : JSON.parse(JSON.stringify(await serveSharedFolderSearch(JSON.parse(JSON.stringify(params.request)), params.signal))) as unknown;
            },
          },
        });
        atEnd.push(search.stop);
        const url = await search.offer.start(limits);
        const client = new Client({ name: 'agent', version: '1' }, { capabilities: {} });
        await client.connect(new StreamableHTTPClientTransport(new URL(url)));
        atEnd.push(() => client.close());
        return {
          url,
          client,
          stop: search.stop,
          call: async (name, args, signal) => {
            const result = await client.callTool({ name, arguments: args }, undefined, signal ? { signal } : undefined);
            return { text: (result.content as { text: string }[])[0]!.text, failed: result.isError === true };
          },
        };
      },
    });
  });
}

describe.skipIf(process.platform === 'win32')('the search PiggerCode offers a run that may only look in a shared folder', () => {
  it('is done by the computer that has the folder, for the whole project, without what the agent may not read', async () => {
    await withRun(async ({ home, asked, agent }) => {
      const { client, call } = await agent({
        folder: 'code/app/sub',
        limits: async () => ({ forbidden: [{ base: home, pattern: 'code/*/secrets' }] }),
      });

      const { tools } = await client.listTools();
      expect(tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint])).toEqual([['search_text', true], ['find_files', true]]);
      expect(client.getInstructions()).toContain(JSON.stringify(join(home, 'code/app')));
      expect(await call('search_text', { pattern: 'needle', path: join(home, 'code/app') }))
        .toEqual({ text: 'lib/a.ts\n1:needle one\n\nsub/b.ts\n1:needle three\n', failed: false });
      expect(await call('search_text', { pattern: 'needle' })).toEqual({ text: 'sub/b.ts\n1:needle three\n', failed: false });
      expect(await call('find_files', { path: '../lib', globs: ['*.ts'] })).toEqual({ text: 'lib/a.ts\n', failed: false });
      expect(await call('find_files', { path: '../secrets' })).toEqual({ text: 'Nothing found.', failed: false });
      expect(asked[0]).toMatchObject({
        machineId: 'mac-1',
        method: RPC_METHODS.SHARED_FOLDER_SEARCH,
        request: { folder: 'code', path: 'app', search: { in: '.', leaveOut: ['/secrets'] } },
      });
      // The whole search is over before the agent's own limit for a tool.
      expect(asked[0]?.deadlineAtMs).toBeGreaterThan(1_000);
      expect(asked[0]?.deadlineAtMs).toBeLessThan(1_000 + SCM_RPC_TIMEOUT_MS);

      expect(await call('find_files', { path: '../../other' })).toEqual({ text: expect.stringContaining('all that can be searched'), failed: true });
    });
  });

  it('holds what is forbidden under the name the run has for its folder and under its real one', async () => {
    await withRun(async ({ home, agent }) => {
      symlinkSync(join(home, 'code/app'), join(home, 'linked'));
      for (const forbidden of [join(home, 'linked'), join(home, 'code/app')]) {
        const { call } = await agent({ folder: 'linked', limits: async () => ({ forbidden: [{ base: '/', pattern: `${forbidden}/secrets` }] }) });

        expect(await call('search_text', { pattern: 'two' }), forbidden).toEqual({ text: 'Nothing found.', failed: false });
        expect(await call('search_text', { pattern: 'one', path: join(home, 'code/app/lib') })).toMatchObject({ text: expect.stringContaining('needle one') });
      }
    });
  });

  it('stays in the folder of the run when the user lets the agent read nothing outside it', async () => {
    await withRun(async ({ home, agent }) => {
      const { call } = await agent({ folder: 'code/app/sub', limits: async () => ({ forbidden: [], onlyRunFolder: true }) });

      const place = JSON.stringify(join(home, 'code/app/sub'));
      expect(await call('find_files', {})).toEqual({ text: `(Paths count from ${place}.)\nb.ts\n`, failed: false });
      for (const path of ['..', join(home, 'code/app/lib')]) {
        expect(await call('find_files', { path }), path).toEqual({ text: expect.stringContaining(place), failed: true });
      }
    });
  });

  it('asks nothing of the computer when it may not or cannot tell what is forbidden, and says why', async () => {
    await withRun(async ({ asked, agent }) => {
      const said = async (options: Parameters<typeof agent>[0]) => await (await agent(options)).call('find_files', {});

      expect(await said({ limits: async () => null })).toEqual({ text: expect.stringContaining('may not read'), failed: true });
      expect(await said({ limits: async () => { throw new Error('gone'); } })).toEqual({ text: expect.stringContaining('may not read'), failed: true });
      expect(await said({ limits: async () => ({ forbidden: [{ base: '/', pattern: '**' }] }) })).toEqual({ text: expect.stringContaining('Nothing of this project'), failed: true });
      expect(await said({ accessPolicy: { kind: 'restrictedRoots', roots: ['/srv'] } })).toEqual({ text: expect.stringContaining('limits the folders'), failed: true });
      expect(asked).toEqual([]);

      const asleep = new RpcError(RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE, RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
      expect(await said({ callMachine: async () => { throw asleep; } })).toEqual({ text: expect.stringContaining('asleep or offline'), failed: true });
      expect(await said({ callMachine: async () => ({ success: true }) })).toEqual({ text: expect.stringContaining('Update PiggerCode'), failed: true });
    });
    await withRun(async ({ agent }) => {
      expect(await (await agent()).call('find_files', {})).toEqual({ text: expect.stringContaining('Remote commands are turned off'), failed: true });
    }, { remoteCommandsEnabled: false });
  });

  it('ends a search nobody waits for any more, and is gone with its run', async () => {
    await withRun(async ({ asked, agent }) => {
      const callMachine: MachineCall = ({ signal }) => new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('cancelled'))));
      const { url, stop } = await agent({ callMachine });
      const ask = (signal?: AbortSignal) => fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'find_files', arguments: {} } }),
        ...(signal ? { signal } : {}),
      }).then((response) => response.text()).then(() => 'answered', () => 'broken off');

      const agentGone = new AbortController();
      const dropped = ask(agentGone.signal);
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      agentGone.abort();
      await dropped;
      await vi.waitFor(() => expect(asked[0]?.signal?.aborted).toBe(true));

      const running = ask();
      await vi.waitFor(() => expect(asked).toHaveLength(2));
      expect(asked[1]?.signal?.aborted).toBe(false);
      await stop();
      await running;
      expect(asked[1]?.signal?.aborted).toBe(true);
      await expect(fetch(url, { method: 'POST' })).rejects.toThrow();
    });
  });

  it('answers only its own run', async () => {
    await withRun(async ({ agent, asked }) => {
      const { url } = await agent();
      const { origin, pathname } = new URL(url);

      for (const path of ['/', pathname.slice(0, -1), `${pathname}0`, pathname.replace(/.$/u, (last) => (last === '0' ? '1' : '0'))]) {
        expect((await fetch(`${origin}${path}`, { method: 'POST', body: '{}' })).status, path).toBe(403);
      }
      expect(asked).toEqual([]);
    });
  });
});
