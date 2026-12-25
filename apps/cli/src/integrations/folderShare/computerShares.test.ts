import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FolderShareAcceptRequest, FolderShareAcceptResponse } from '@piggercode/protocol';

import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { readSettings, updateSettings } from '@/persistence';

import { createComputerShares, type AcceptOnServer } from './computerShares';
import type { FolderConnectionEvents, FolderConnectionTarget } from './folderConnection';
import type { SharingToolsResult } from './sharingTools';
import type { ShellLinkEvents, ShellLinkTarget } from './shellLink';

const COMPUTER_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAJVPx8qobM6cn2cdoT1VJ30fi/QBW/E9V0nQAWskEj9';
const HOST_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINQKK0TckxnFot3LMp0B+2WElapYHkD6E8fo78SadK/n';
const TOOLS: SharingToolsResult = { ok: true, tools: { ssh: 'ssh', sftpServer: '/usr/lib/ssh/sftp-server', sandbox: { kind: 'bubblewrap', command: 'bwrap' } } };
const ACCEPTED: FolderShareAcceptResponse = {
  ok: true,
  ssh: { user: 'pigger', host: 'server.example.test', port: 2200, hostKeys: [HOST_KEY] },
  root: '~/local/laptop',
};

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function createHome(): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'piggercode-shared-folders-computer-')));
  directories.push(home);
  mkdirSync(join(home, 'code', 'app'), { recursive: true });
  mkdirSync(join(home, 'notes'));
  writeFileSync(join(home, 'notes', 'todo.txt'), 'x');
  return home;
}

/** The server end (its accept answer) and the connections, recorded instead of reaching a network. */
function createComputer(options: Readonly<{
  accept?: FolderShareAcceptResponse | 'unavailable';
  /** A server from before places: it agrees to none and mounts every folder under `~/local`. */
  serverBeforePlaces?: boolean;
  /** Called as the server is asked, with the connections so far. */
  onAccept?: (connections: ReadonlyArray<{ closed: boolean }>) => void;
  /** Holds each answer until it resolves, as a slow server would. */
  acceptGate?: () => Promise<void>;
  tools?: SharingToolsResult;
  retryDelayMs?: number;
  now?: () => number;
  /** Whether remote commands are on (the consent for a server's `ssh <computer>`). */
  shellAllowed?: boolean;
}> = {}) {
  const home = createHome();
  const acceptCalls: Array<Readonly<{ serverMachineId: string; request: FolderShareAcceptRequest }>> = [];
  const connections: Array<{ target: FolderConnectionTarget; events: FolderConnectionEvents; closed: boolean }> = [];
  const shellLinks: Array<{ target: ShellLinkTarget; events: ShellLinkEvents; mayServe: () => Promise<boolean>; closed: boolean }> = [];
  const acceptOnServer: AcceptOnServer = async (serverMachineId, request) => {
    acceptCalls.push({ serverMachineId, request });
    options.onAccept?.(connections);
    await options.acceptGate?.();
    if (options.accept) return options.accept;
    // The server agrees to the places it is asked for (its own checks are `acceptedComputers.ts`'s).
    return options.serverBeforePlaces ? ACCEPTED : { ...ACCEPTED, places: request.places ?? [] };
  };
  const shares = createComputerShares({
    machineId: 'machine-laptop',
    machineName: 'laptop',
    homeDir: home,
    stateDir: join(home, '.piggercode-state'),
    acceptOnServer,
    resolveTools: () => options.tools ?? TOOLS,
    ensureKey: async (dir) => ({ keyPath: join(dir, 'id_ed25519'), publicKey: COMPUTER_KEY }),
    openConnection: (target, events) => {
      const connection = { target, events, closed: false };
      connections.push(connection);
      return { close: () => { connection.closed = true; } };
    },
    retryDelayMs: options.retryDelayMs ?? 5,
    ...(options.now ? { now: options.now } : {}),
    shellAllowed: async () => options.shellAllowed ?? true,
    computerUser: 'pigger',
    platform: 'darwin',
    ensureShellFiles: async ({ shellDir }) => ({ configPath: join(shellDir, 'sshd_config'), hostPublicKey: HOST_KEY }),
    openShell: (target, events, deps) => {
      const link = { target, events, mayServe: deps.mayServe, closed: false };
      shellLinks.push(link);
      return { close: () => { link.closed = true; } };
    },
  });
  return { home, shares, acceptCalls, connections, shellLinks };
}

describe('folders this computer shares with a server', () => {
  it('shares a folder: the server accepts this computer’s key, then the folder connects', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-folders-' }, async () => {
      const { home, shares, acceptCalls, connections } = createComputer();

      const added = await shares.add({ folder: join(home, 'code'), serverMachineId: 'machine-server' });

      expect(acceptCalls).toEqual([{
        serverMachineId: 'machine-server',
        request: { publicKey: COMPUTER_KEY, computerMachineId: 'machine-laptop', computerName: 'laptop', places: ['code'] },
      }]);
      expect(added).toEqual({
        ok: true,
        // On the server it shows beside the home's other folders, under its own name.
        shares: [{ folder: 'code', serverMachineId: 'machine-server', serverPath: '~/code', state: 'connecting' }],
      });
      expect(connections).toHaveLength(1);
      expect(connections[0]!.target).toMatchObject({
        folder: 'code',
        at: 'code',
        folderPath: join(home, 'code'),
        homeDir: home,
        server: { user: 'pigger', host: 'server.example.test', port: 2200 },
      });
      expect(readFileSync(connections[0]!.target.knownHostsPath, 'utf8')).toBe(`[server.example.test]:2200 ${HOST_KEY}\n`);

      connections[0]!.events.onConnected();
      expect((await shares.list()).shares[0]).toMatchObject({ folder: 'code', state: 'connected' });
      expect((await readSettings()).sharedFolders).toEqual([{ folder: 'code', serverMachineId: 'machine-server', at: 'code' }]);
      shares.stop();
    });
  });

  it('reconnects by itself after a connection ends, showing why it is not connected meanwhile', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-folders-' }, async () => {
      const { shares, connections } = createComputer();
      await shares.add({ folder: 'code', serverMachineId: 'machine-server' });
      connections[0]!.events.onConnected();

      connections[0]!.events.onClosed('The connection to the server was lost.', { code: 'share_connection_lost' });

      expect((await shares.list()).shares[0]).toMatchObject({
        state: 'retrying',
        error: 'The connection to the server was lost.',
        failureReason: { code: 'share_connection_lost' },
      });
      await vi.waitFor(() => expect(connections).toHaveLength(2));
      expect((await shares.list()).shares[0]).toEqual({
        folder: 'code', serverMachineId: 'machine-server', serverPath: '~/code', state: 'connecting',
      });

      // What only ssh can say has no code; an earlier reason does not stay beside it.
      connections[1]!.events.onClosed('Connection reset by peer');
      expect((await shares.list()).shares[0]).toMatchObject({ state: 'retrying', error: 'Connection reset by peer' });
      expect((await shares.list()).shares[0]!.failureReason).toBeUndefined();
      shares.stop();
    });
  });

  it('comes straight back after a connection that had been working ends, and waits after one that failed at once', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-folders-' }, async () => {
      let now = 0;
      const { shares, connections } = createComputer({ retryDelayMs: 60_000, now: () => now });
      await shares.add({ folder: 'code', serverMachineId: 'machine-server' });
      connections[0]!.events.onConnected();

      // Up for a whole retry interval, then a network change or a restart ends it: no wait.
      now = 60_000;
      connections[0]!.events.onClosed('Connection reset by peer');
      await vi.waitFor(() => expect(connections).toHaveLength(2));

      // The next attempt fails before it ever worked: that one waits the retry interval.
      connections[1]!.events.onClosed('Connection refused');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(connections).toHaveLength(2);
      expect((await shares.list()).shares[0]).toMatchObject({ state: 'retrying', error: 'Connection refused' });
      shares.stop();
    });
  });

  it('stops sharing: the connection ends and the folder leaves the list for good', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-folders-' }, async () => {
      const { shares, connections } = createComputer();
      await shares.add({ folder: 'code', serverMachineId: 'machine-server' });

      const removed = await shares.remove({ folder: 'code', serverMachineId: 'machine-server' });

      expect(removed).toEqual({ ok: true, shares: [] });
      expect(connections[0]!.closed).toBe(true);
      connections[0]!.events.onClosed('closed');
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(connections).toHaveLength(1);
      expect((await readSettings()).sharedFolders).toEqual([]);
    });
  });

  it('places a share where the user names it on the server, and moves it there later once the server agrees', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-folders-' }, async () => {
      const { shares, acceptCalls, connections } = createComputer();

      const added = await shares.add({ folder: 'code', serverMachineId: 'machine-server', at: '~/projects/code' });
      expect(added.ok && added.shares[0]!.serverPath).toBe('~/projects/code');
      expect(connections[0]!.target.at).toBe('projects/code');

      // Moving it: the old connection ends (the server unmounts it), a new one mounts it at the new place.
      const moved = await shares.add({ folder: 'code', serverMachineId: 'machine-server', at: 'work/code' });
      expect(moved.ok && moved.shares.map((share) => share.serverPath)).toEqual(['~/work/code']);
      expect(connections[0]!.closed).toBe(true);
      expect(connections).toHaveLength(2);
      expect(connections[1]!.target.at).toBe('work/code');
      expect(acceptCalls.map((call) => call.request.places)).toEqual([['projects/code'], ['work/code']]);
      shares.stop();
    });
  });

  it('refuses a place that is hidden, outside the home, or already holds another of its shares there', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-folders-' }, async () => {
      const { shares } = createComputer();
      await shares.add({ folder: 'code', serverMachineId: 'machine-server' });

      for (const [at, failureReason] of [
        ['.config/code', { code: 'share_place_hidden' }],
        ['/srv/code', { code: 'share_place_outside_home' }],
        ['bin', { code: 'share_place_reserved', params: { place: '~/bin' } }],
        ['code', { code: 'share_place_taken', params: { place: '~/code', folder: '~/code' } }],
        ['code/notes', { code: 'share_place_taken', params: { place: '~/code/notes', folder: '~/code' } }],
      ] as const) {
        expect(await shares.add({ folder: 'notes', serverMachineId: 'machine-server', at }))
          .toMatchObject({ ok: false, errorCode: 'folder_not_allowed', failureReason });
      }
      expect((await shares.list()).shares.map((share) => share.folder)).toEqual(['code']);
      shares.stop();
    });
  });

  /** Shares of these folders as a CLI from before places recorded them: no place, so under `~/local` on the server. */
  async function recordShareBeforePlaces(...folders: string[]): Promise<void> {
    const first = createComputer();
    for (const folder of folders) await first.shares.add({ folder, serverMachineId: 'machine-server' });
    first.shares.stop();
    await updateSettings((current) => ({
      ...current,
      sharedFolders: (current.sharedFolders ?? []).map((share) => ({ folder: share.folder, serverMachineId: share.serverMachineId })),
    }));
  }

  it('moves a share recorded before places to its folder\'s own name as the daemon starts, once the server agrees', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-folders-' }, async () => {
      await recordShareBeforePlaces('code');

      const restarted = createComputer();
      await restarted.shares.start();

      // It connected where it was, then the server agreed to ~/code and it connected there.
      expect(restarted.connections[0]!.target.at).toBeUndefined();
      expect(restarted.connections[0]!.closed).toBe(true);
      expect(restarted.connections.at(-1)!.target.at).toBe('code');
      expect((await restarted.shares.list()).shares[0]!.serverPath).toBe('~/code');
      expect(restarted.acceptCalls.map((call) => call.request.places)).toEqual([['code']]);
      restarted.shares.stop();
    });
  });

  it('lets the app change shares while older ones move as the daemon starts, and never moves one it stopped', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-folders-' }, async () => {
      await recordShareBeforePlaces('code', 'notes');
      let answer!: () => void;
      const slowServer = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const restarted = createComputer({ acceptGate: () => slowServer });

      const starting = restarted.shares.start();
      await vi.waitFor(() => expect(restarted.acceptCalls).toHaveLength(1));
      // The app stops sharing notes while the server still weighs ~/code.
      const stopping = restarted.shares.remove({ folder: 'notes', serverMachineId: 'machine-server' });
      answer();
      await Promise.all([starting, stopping]);

      expect((await restarted.shares.list()).shares.map((share) => share.serverPath)).toEqual(['~/code']);
      expect(restarted.acceptCalls.map((call) => call.request.places)).toEqual([['code']]);
      restarted.shares.stop();
    });
  });

  it('keeps a share recorded before places where it was while its server refuses that place or cannot place it', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-folders-' }, async () => {
      await recordShareBeforePlaces('code');
      const refusing = { ok: false, errorCode: 'invalid_request', error: '~/code on this machine already has files in it, so no folder is shared there.' } as const;

      for (const options of [{ accept: refusing }, { serverBeforePlaces: true }]) {
        const restarted = createComputer(options);
        await restarted.shares.start();

        expect((await restarted.shares.list()).shares[0]!.serverPath).toBe('~/local/laptop/code');
        expect(restarted.connections.every((connection) => connection.target.at === undefined)).toBe(true);
        restarted.shares.stop();
      }
    });
  });

  it('puts a folder under ~/local on a server from before places, and cannot move it there', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-folders-' }, async () => {
      const { shares, connections } = createComputer({ serverBeforePlaces: true });

      const added = await shares.add({ folder: 'code', serverMachineId: 'machine-server' });
      expect(added.ok && added.shares[0]!.serverPath).toBe('~/local/laptop/code');
      expect(connections[0]!.target.at).toBeUndefined();

      expect(await shares.add({ folder: 'code', serverMachineId: 'machine-server', at: 'work/code' }))
        .toMatchObject({ ok: false, errorCode: 'server_refused', failureReason: { code: 'share_machine_outdated' } });
      shares.stop();
    });
  });

  it('withdraws a share\'s place on the server before its connection ends, so the server clears the place then', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-folders-' }, async () => {
      const openAsAsked: boolean[] = [];
      const { shares, acceptCalls, connections } = createComputer({
        onAccept: (sofar) => openAsAsked.push(sofar.length > 0 && !sofar[0]!.closed),
      });
      await shares.add({ folder: 'code', serverMachineId: 'machine-server' });
      await shares.add({ folder: 'notes', serverMachineId: 'machine-server' });

      await shares.remove({ folder: 'code', serverMachineId: 'machine-server' });

      expect(acceptCalls.map((call) => call.request.places)).toEqual([['code'], ['code', 'notes'], ['notes']]);
      expect(openAsAsked.at(-1)).toBe(true);
      expect(connections[0]!.closed).toBe(true);
      shares.stop();
    });
  });

  it('connects the shares it already has when the daemon starts, and ends them when it stops', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-folders-' }, async () => {
      const first = createComputer();
      await first.shares.add({ folder: 'code', serverMachineId: 'machine-server' });
      first.shares.stop();
      expect(first.connections[0]!.closed).toBe(true);

      const restarted = createComputer();
      await restarted.shares.start();

      expect(restarted.connections.map((connection) => connection.target.folder)).toEqual(['code']);
      expect(restarted.acceptCalls).toEqual([]);
      restarted.shares.stop();
    });
  });

  it('keeps one spare shell connection to each server it shares with, opening the next as one is used', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-folders-' }, async () => {
      const sshd: SharingToolsResult = TOOLS.ok ? { ok: true, tools: { ...TOOLS.tools, sshd: '/usr/sbin/sshd' } } : TOOLS;
      const computer = createComputer({ tools: sshd, shellAllowed: false });
      await computer.shares.add({ folder: 'code', serverMachineId: 'machine-server' });
      await vi.waitFor(() => expect(computer.shellLinks).toHaveLength(1));

      const [spare] = computer.shellLinks;
      expect(spare!.target).toMatchObject({
        server: { user: 'pigger', host: 'server.example.test', port: 2200 },
        sshd: '/usr/sbin/sshd',
        user: 'pigger',
        authorizedKeysPath: expect.stringMatching(/shell[/\\]authorized_keys\.machine-server$/),
      });
      // The consent is read when the server uses the link, so turning remote commands off stops shells at once.
      await expect(spare!.mayServe()).resolves.toBe(false);

      spare!.events.onReady();
      spare!.events.onInUse();
      await vi.waitFor(() => expect(computer.shellLinks).toHaveLength(2));
      expect(spare!.closed).toBe(false);

      // An older server refuses `shell`: it is asked again when the shares change, not on a timer.
      computer.shellLinks[1]!.events.onClosed('this key can only mount a folder', 'announce');
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(computer.shellLinks).toHaveLength(2);
      await computer.shares.add({ folder: 'notes', serverMachineId: 'machine-server' });
      await vi.waitFor(() => expect(computer.shellLinks).toHaveLength(3));

      // A spare that drops comes back by itself.
      computer.shellLinks[2]!.events.onClosed('The connection to the server was lost.', 'waiting');
      await vi.waitFor(() => expect(computer.shellLinks).toHaveLength(4));

      // So does one that could not reach the server at all (2026-11-11: a drop while it connected left remote commands
      // off for good, taken for a server that refuses shells).
      computer.shellLinks[3]!.events.onClosed('ssh: connect to host server.example.test port 2200: Connection timed out', 'unreachable');
      await vi.waitFor(() => expect(computer.shellLinks).toHaveLength(5));

      computer.shares.stop();
      expect(computer.shellLinks.map((link) => link.closed)).toEqual([true, false, false, false, true]);
    });
  });

  it('shares only folders inside the home, and nothing that overlaps a folder already shared there', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-folders-' }, async () => {
      const { home, shares, acceptCalls } = createComputer();
      for (const [folder, code] of [
        [home, 'share_outside_home'],
        ['/', 'share_outside_home'],
        [join(home, '..'), 'share_outside_home'],
        [join(home, 'missing'), 'path_missing'],
        [join(home, 'notes', 'todo.txt'), 'path_not_folder'],
      ] as const) {
        expect(await shares.add({ folder, serverMachineId: 'machine-server' }), folder).toMatchObject({
          ok: false,
          errorCode: 'folder_not_allowed',
          failureReason: { code },
        });
      }
      expect(await shares.add({ folder: 'code', serverMachineId: 'machine-laptop' }))
        .toMatchObject({ ok: false, failureReason: { code: 'share_same_computer' } });
      expect(acceptCalls).toEqual([]);

      await shares.add({ folder: 'code', serverMachineId: 'machine-server' });
      expect(await shares.add({ folder: 'code/app', serverMachineId: 'machine-server' })).toMatchObject({
        ok: false,
        errorCode: 'folder_not_allowed',
        error: expect.stringContaining('~/code'),
        failureReason: { code: 'share_overlaps', params: { folder: '~/code/app', other: '~/code' } },
      });
      expect(await shares.add({ folder: '~/code', serverMachineId: 'machine-server' })).toMatchObject({ ok: true });
      expect((await shares.list()).shares.map((share) => share.folder)).toEqual(['code']);
      shares.stop();
    });
  });

  it('says why nothing was shared when the server is away, declines, or this computer lacks the tools', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'piggercode-shared-folders-' }, async () => {
      const away = createComputer({ accept: 'unavailable' });
      expect(await away.shares.add({ folder: 'code', serverMachineId: 'machine-server' })).toMatchObject({
        ok: false,
        errorCode: 'server_unavailable',
        failureReason: { code: 'share_machine_unavailable' },
      });

      const declined = createComputer({ accept: { ok: false, errorCode: 'sshfs_missing', error: 'sshfs is not installed there.' } });
      expect(await declined.shares.add({ folder: 'code', serverMachineId: 'machine-server' })).toEqual({
        ok: false,
        errorCode: 'server_refused',
        error: 'sshfs is not installed there.',
        failureReason: { code: 'share_needs_sshfs' },
      });

      const occupied = { code: 'share_place_not_empty', params: { place: '~/code' } } as const;
      const refusing = createComputer({ accept: { ok: false, errorCode: 'invalid_request', error: '~/code has files.', failureReason: occupied } });
      expect(await refusing.shares.add({ folder: 'code', serverMachineId: 'machine-server' }))
        .toMatchObject({ ok: false, errorCode: 'server_refused', failureReason: occupied });

      const odd = createComputer({ accept: { ...ACCEPTED, ssh: { ...ACCEPTED.ssh, hostKeys: [`${HOST_KEY}\n@revoked * ssh-ed25519 AAAA`] } } as FolderShareAcceptResponse });
      expect(await odd.shares.add({ folder: 'code', serverMachineId: 'machine-server' }))
        .toMatchObject({ ok: false, errorCode: 'server_refused', failureReason: { code: 'share_machine_address_unusable' } });

      const missing = { ok: false, reason: 'Install bubblewrap on this computer to share folders.', failureReason: { code: 'sharing_needs_bubblewrap' } } as const;
      const unsupported = createComputer({ tools: missing });
      expect(await unsupported.shares.add({ folder: 'code', serverMachineId: 'machine-server' })).toMatchObject({
        ok: false,
        errorCode: 'unsupported',
        failureReason: missing.failureReason,
      });
      expect(await unsupported.shares.list()).toEqual({ shares: [], unsupported: missing.reason, failureReason: missing.failureReason });
      expect(unsupported.acceptCalls).toEqual([]);

      for (const computer of [away, declined, refusing, odd, unsupported]) expect(computer.connections).toEqual([]);
      expect((await readSettings()).sharedFolders ?? []).toEqual([]);
    });
  });
});
