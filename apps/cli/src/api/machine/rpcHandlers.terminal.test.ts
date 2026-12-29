import { mkdtemp, mkdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@piggercode/protocol/rpc';

import type { RpcHandlerManager } from '../rpc/RpcHandlerManager';
import { registerMachineTerminalRpcHandlers } from './rpcHandlers.terminal';
import { createTerminalPtySessionManager } from '@/daemon/terminalPty/terminalPtySessionManager';
import type { PtyProcess, PtyProvider, PtySpawnParams } from '@/integrations/pty/ptyProvider';
import { addAwaySharedFolder } from '@/testkit/fs/awaySharedFolder';

class FakePty implements PtyProcess {
  private static nextPid = 7100;
  public readonly pid = FakePty.nextPid++;
  public readonly writes: string[] = [];
  /** What the launched program puts on the screen. */
  public draw: (data: string) => void = () => { };
  write(data: string): void { this.writes.push(data); }
  resize(): void { }
  kill(): void { }
  onData(listener: (data: string) => void): { dispose: () => void } {
    this.draw = listener;
    return { dispose: () => { } };
  }
  onExit(_listener: (e: { exitCode: number; signal?: number | undefined }) => void): { dispose: () => void } {
    return { dispose: () => { } };
  }
}

class FakePtyProvider implements PtyProvider {
  public readonly spawned: PtySpawnParams[] = [];
  public readonly ptys: FakePty[] = [];

  spawn(params: PtySpawnParams): PtyProcess {
    this.spawned.push(params);
    const pty = new FakePty();
    this.ptys.push(pty);
    return pty;
  }
}

describe('registerMachineTerminalRpcHandlers', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('gives each app install its own attach of a session, and redraws a tmux-hosted one in place', async () => {
    const suiteDir = await mkdtemp(join(tmpdir(), 'happier-terminal-attach-viewer-'));
    const provider = new FakePtyProvider();
    const signalled: Array<readonly [number, string]> = [];
    const sessionManager = createTerminalPtySessionManager({
      ptyProvider: provider,
      env: { SHELL: '/bin/bash' } as any,
      platform: 'linux',
      now: () => 0,
      signalProcessGroup: (pid, signal) => signalled.push([pid, signal]),
      config: {
        maxSessions: 10,
        idleTimeoutMs: 60_000,
        bufferMaxBytes: 1_000_000,
        bufferMaxEvents: 1000,
        urlParseBufferLimit: 32_768,
        maxWriteChunkBytes: 16_384,
        defaultCols: 80,
        defaultRows: 24,
      },
    });
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => registered.set(method, handler),
    } as unknown as RpcHandlerManager;
    const hosts: Record<string, string> = { 'tmux-session': 'tmux', 'zellij-session': 'zellij' };

    registerMachineTerminalRpcHandlers({
      rpcHandlerManager,
      deps: {
        env: { PIGGERCODE_DAEMON_TERMINAL_ENABLED: '1' },
        platform: 'linux',
        workingDirectory: suiteDir,
        sessionManager,
        buildHappyCliSubprocessLaunchSpecFn: (args) => ({ runtime: 'binary' as const, filePath: '/opt/piggercode', args }),
        readTerminalAttachmentInfoFn: async ({ sessionId }) => (hosts[sessionId]
          ? { version: 1, sessionId, terminal: { mode: hosts[sessionId] }, updatedAt: 0 } as any
          : null),
      },
    });
    const ensure = registered.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE)!;
    const repaint = registered.get(RPC_METHODS.DAEMON_TERMINAL_REPAINT)!;

    const phone = await ensure({ launch: { kind: 'session_attach', sessionId: 'tmux-session', viewerId: 'phone' }, cols: 50, rows: 30 });
    const desktop = await ensure({ launch: { kind: 'session_attach', sessionId: 'tmux-session', viewerId: 'desktop' }, cols: 160, rows: 45 });
    const phoneAgain = await ensure({ launch: { kind: 'session_attach', sessionId: 'tmux-session', viewerId: 'phone' }, cols: 50, rows: 30 });
    expect(phone).toEqual(expect.objectContaining({ ok: true, reused: false }));
    expect(desktop).toEqual(expect.objectContaining({ ok: true, reused: false }));
    expect(desktop.terminalId).not.toBe(phone.terminalId);
    expect(phoneAgain).toEqual(expect.objectContaining({ ok: true, reused: true, terminalId: phone.terminalId }));
    expect(provider.spawned.map((spawn) => spawn.options.cols)).toEqual([50, 160]);

    await expect(repaint({ terminalId: phone.terminalId })).resolves.toEqual({ ok: true, cursor: 0 });
    expect(signalled).toHaveLength(1);
    expect(signalled[0]![1]).toBe('SIGWINCH');

    // Another host, or no record of one: the view attaches afresh instead.
    const zellij = await ensure({ launch: { kind: 'session_attach', sessionId: 'zellij-session', viewerId: 'phone' }, cols: 50, rows: 30 });
    const unknown = await ensure({ launch: { kind: 'session_attach', sessionId: 'gone-session', viewerId: 'phone' }, cols: 50, rows: 30 });
    await expect(repaint({ terminalId: zellij.terminalId })).resolves.toMatchObject({ ok: false, errorCode: 'terminal_repaint_unsupported' });
    await expect(repaint({ terminalId: unknown.terminalId })).resolves.toMatchObject({ ok: false, errorCode: 'terminal_repaint_unsupported' });
    expect(signalled).toHaveLength(1);
  });

  it('hands what is typed into a session before its attach has drawn over then, in one piece, and to a shell at once', async () => {
    const provider = new FakePtyProvider();
    const registered = new Map<string, (params: any) => Promise<any>>();
    registerMachineTerminalRpcHandlers({
      rpcHandlerManager: {
        registerHandler: (method: string, handler: (params: any) => Promise<any>) => registered.set(method, handler),
      } as unknown as RpcHandlerManager,
      deps: {
        env: { PIGGERCODE_DAEMON_TERMINAL_ENABLED: '1' },
        platform: 'linux',
        workingDirectory: tmpdir(),
        sessionManager: createTerminalPtySessionManager({
          ptyProvider: provider,
          env: { SHELL: '/bin/bash' } as any,
          platform: 'linux',
          now: () => 0,
          config: {
            maxSessions: 10,
            idleTimeoutMs: 60_000,
            bufferMaxBytes: 1_000_000,
            bufferMaxEvents: 1000,
            urlParseBufferLimit: 32_768,
            maxWriteChunkBytes: 16_384,
            defaultCols: 80,
            defaultRows: 24,
          },
        }),
        buildHappyCliSubprocessLaunchSpecFn: (args) => ({ runtime: 'binary' as const, filePath: '/opt/piggercode', args }),
        readTerminalAttachmentInfoFn: async () => null,
      },
    });
    const type = async (terminalId: string, data: string) => {
      expect(await registered.get(RPC_METHODS.DAEMON_TERMINAL_INPUT)!({ terminalId, data })).toEqual({ ok: true });
    };
    const attachLaunch = { launch: { kind: 'session_attach', sessionId: 'session-1' }, cols: 80, rows: 24 };
    const attach = await registered.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE)!(attachLaunch);
    const shell = await registered.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE)!({ terminalKey: 'shell', cols: 80, rows: 24 });
    const [attachPty, shellPty] = provider.ptys;

    await type(attach.terminalId, 'typed early');
    await type(attach.terminalId, '\r');
    await type(shell.terminalId, 'ls\r');
    expect(attachPty!.writes).toEqual([]);
    expect(shellPty!.writes).toEqual(['ls\r']);

    attachPty!.draw('the session');
    attachPty!.draw('more of it');
    await type(attach.terminalId, 'typed later\r');
    expect(attachPty!.writes).toEqual(['typed early\r', 'typed later\r']);

    // Attached afresh, it takes a moment again.
    const again = await registered.get(RPC_METHODS.DAEMON_TERMINAL_RESTART)!(attachLaunch);
    await type(again.terminalId, 'typed at once\r');
    expect(provider.ptys[2]!.writes).toEqual([]);
    provider.ptys[2]!.draw('the session');
    expect(provider.ptys[2]!.writes).toEqual(['typed at once\r']);
  });

  it('launches a typed PiggerCode CLI intent through the daemon current-runtime resolver', async () => {
    const suiteDir = await mkdtemp(join(tmpdir(), 'happier-terminal-cli-'));
    const provider = new FakePtyProvider();
    const sessionManager = createTerminalPtySessionManager({
      ptyProvider: provider,
      env: { SHELL: '/bin/bash' } as any,
      platform: 'linux',
      now: () => 0,
      config: {
        maxSessions: 10,
        idleTimeoutMs: 60_000,
        bufferMaxBytes: 1_000_000,
        bufferMaxEvents: 1000,
        urlParseBufferLimit: 32_768,
        maxWriteChunkBytes: 16_384,
        defaultCols: 80,
        defaultRows: 24,
      },
    });
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => registered.set(method, handler),
    } as unknown as RpcHandlerManager;
    const buildLaunchSpec = vi.fn(() => ({
      runtime: 'binary' as const,
      filePath: '/opt/happier/bin/happier',
      args: ['codex', 'auth', 'login'],
      env: { PIGGERCODE_CLI_TEST: '1' },
    }));

    registerMachineTerminalRpcHandlers({
      rpcHandlerManager,
      deps: {
        env: { PIGGERCODE_DAEMON_TERMINAL_ENABLED: '1' },
        workingDirectory: suiteDir,
        sessionManager,
        buildHappyCliSubprocessLaunchSpecFn: buildLaunchSpec,
      },
    });

    const ensure = registered.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE)!;
    const result = await ensure({
      terminalKey: 'provider-login:machine-1:codex:primary',
      launch: { kind: 'happier_cli', args: ['codex', 'auth', 'login'] },
    });

    expect(result).toEqual(expect.objectContaining({ ok: true, reused: false }));
    expect(buildLaunchSpec).toHaveBeenCalledWith(['codex', 'auth', 'login']);
    expect(provider.spawned[0]).toEqual(expect.objectContaining({
      file: '/opt/happier/bin/happier',
      args: ['codex', 'auth', 'login'],
      options: expect.objectContaining({
        env: expect.objectContaining({ PIGGERCODE_CLI_TEST: '1' }),
      }),
    }));
  });

  it('launches typed session attach through the current CLI entrypoint and daemon-owned terminal key', async () => {
    const suiteDir = await mkdtemp(join(tmpdir(), 'happier-terminal-attach-'));
    const provider = new FakePtyProvider();
    const sessionManager = createTerminalPtySessionManager({
      ptyProvider: provider,
      env: { SHELL: '/bin/bash' } as any,
      platform: 'linux',
      now: () => 0,
      config: {
        maxSessions: 10,
        idleTimeoutMs: 60_000,
        bufferMaxBytes: 1_000_000,
        bufferMaxEvents: 1000,
        urlParseBufferLimit: 32_768,
        maxWriteChunkBytes: 16_384,
        defaultCols: 80,
        defaultRows: 24,
      },
    });
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => registered.set(method, handler),
    } as unknown as RpcHandlerManager;
    const buildLaunchSpec = vi.fn(() => ({
      runtime: 'binary' as const,
      filePath: '/opt/happier/bin/happier',
      args: ['attach', 'session-1'],
      env: { PIGGERCODE_ATTACH_TEST: '1' },
    }));

    registerMachineTerminalRpcHandlers({
      rpcHandlerManager,
      deps: {
        env: { PIGGERCODE_DAEMON_TERMINAL_ENABLED: '1' },
        workingDirectory: suiteDir,
        sessionManager,
        buildHappyCliSubprocessLaunchSpecFn: buildLaunchSpec,
      },
    });

    const ensure = registered.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE)!;
    const first = await ensure({
      terminalKey: 'caller-must-not-own-this-key',
      launch: { kind: 'session_attach', sessionId: 'session-1' },
      cols: 90,
      rows: 30,
    });
    const second = await ensure({
      terminalKey: 'different-caller-key',
      launch: { kind: 'session_attach', sessionId: 'session-1' },
      cols: 100,
      rows: 40,
    });

    expect(first).toEqual(expect.objectContaining({ ok: true, reused: false }));
    expect(second).toEqual(expect.objectContaining({ ok: true, reused: true, terminalId: first.terminalId }));
    expect(buildLaunchSpec).toHaveBeenCalledTimes(2);
    expect(buildLaunchSpec).toHaveBeenCalledWith(['attach', 'session-1']);
    expect(provider.spawned).toHaveLength(1);
    expect(provider.spawned[0]).toEqual(expect.objectContaining({
      file: '/opt/happier/bin/happier',
      args: ['attach', 'session-1'],
      options: expect.objectContaining({
        env: expect.objectContaining({ PIGGERCODE_ATTACH_TEST: '1' }),
      }),
    }));
  });

  it('fails closed when explicitly disabled', async () => {
    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => registered.set(method, handler),
    } as unknown as RpcHandlerManager;

    registerMachineTerminalRpcHandlers({
      rpcHandlerManager,
      deps: {
        env: { PIGGERCODE_DAEMON_TERMINAL_ENABLED: '0' },
        workingDirectory: process.cwd(),
      },
    });

    const ensure = registered.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE);
    expect(ensure).toBeDefined();

    await expect(ensure!({ terminalKey: 'k', cols: 80, rows: 24 })).resolves.toEqual({
      ok: false,
      errorCode: 'terminal_disabled',
      error: 'terminal_disabled',
    });
  });

  it('spawns a PTY session by default when cwd is allowed', async () => {
    const suiteDir = await mkdtemp(join(tmpdir(), 'happier-terminal-'));
    const rootDir = join(suiteDir, 'root');
    const subDir = join(rootDir, 'subdir');
    await mkdir(rootDir, { recursive: true });
    await mkdir(subDir, { recursive: true });
    const realSubDir = await realpath(subDir);

    const provider = new FakePtyProvider();
    const sessionManager = createTerminalPtySessionManager({
      ptyProvider: provider,
      env: { SHELL: '/bin/bash' } as any,
      platform: 'linux',
      now: () => 0,
      config: {
        maxSessions: 10,
        idleTimeoutMs: 60_000,
        bufferMaxBytes: 1_000_000,
        bufferMaxEvents: 1000,
        urlParseBufferLimit: 32_768,
        maxWriteChunkBytes: 16_384,
        defaultCols: 80,
        defaultRows: 24,
      },
    });

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => registered.set(method, handler),
    } as unknown as RpcHandlerManager;

    registerMachineTerminalRpcHandlers({
      rpcHandlerManager,
      deps: {
        env: {},
        workingDirectory: rootDir,
        sessionManager,
      },
    });

    const ensure = registered.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE);
    expect(ensure).toBeDefined();

    const result = await ensure!({ terminalKey: 'k', cwd: 'subdir', cols: 90, rows: 30 });
    expect(result).toEqual(expect.objectContaining({ ok: true, reused: false }));
    expect(provider.spawned).toHaveLength(1);
    expect(await realpath(provider.spawned[0]?.options.cwd ?? '')).toBe(realSubDir);
  });

  it('allows an absolute cwd outside the default directory when no restricted policy is configured', async () => {
    const suiteDir = await mkdtemp(join(tmpdir(), 'happier-terminal-'));
    const defaultDir = join(suiteDir, 'default');
    const externalDir = join(suiteDir, 'external');
    await mkdir(defaultDir, { recursive: true });
    await mkdir(externalDir, { recursive: true });
    const realExternalDir = await realpath(externalDir);

    const provider = new FakePtyProvider();
    const sessionManager = createTerminalPtySessionManager({
      ptyProvider: provider,
      env: { SHELL: '/bin/bash' } as any,
      platform: 'linux',
      now: () => 0,
      config: {
        maxSessions: 10,
        idleTimeoutMs: 60_000,
        bufferMaxBytes: 1_000_000,
        bufferMaxEvents: 1000,
        urlParseBufferLimit: 32_768,
        maxWriteChunkBytes: 16_384,
        defaultCols: 80,
        defaultRows: 24,
      },
    });

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => registered.set(method, handler),
    } as unknown as RpcHandlerManager;

    registerMachineTerminalRpcHandlers({
      rpcHandlerManager,
      deps: {
        env: { PIGGERCODE_DAEMON_TERMINAL_ENABLED: '1' },
        workingDirectory: defaultDir,
        sessionManager,
      },
    });

    const ensure = registered.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE);
    expect(ensure).toBeDefined();

    const result = await ensure!({ terminalKey: 'k', cwd: externalDir, cols: 80, rows: 24 });
    expect(result).toEqual(expect.objectContaining({ ok: true, reused: false }));
    expect(provider.spawned).toHaveLength(1);
    expect(await realpath(provider.spawned[0]?.options.cwd ?? '')).toBe(realExternalDir);
  });

  it('rejects an absolute cwd outside every restricted root', async () => {
    const suiteDir = await mkdtemp(join(tmpdir(), 'happier-terminal-'));
    const defaultDir = join(suiteDir, 'default');
    const restrictedRoot = join(suiteDir, 'allowed');
    const outsideDir = join(suiteDir, 'outside');
    await mkdir(defaultDir, { recursive: true });
    await mkdir(restrictedRoot, { recursive: true });
    await mkdir(outsideDir, { recursive: true });

    const provider = new FakePtyProvider();
    const sessionManager = createTerminalPtySessionManager({
      ptyProvider: provider,
      env: { SHELL: '/bin/bash' } as any,
      platform: 'linux',
      now: () => 0,
      config: {
        maxSessions: 10,
        idleTimeoutMs: 60_000,
        bufferMaxBytes: 1_000_000,
        bufferMaxEvents: 1000,
        urlParseBufferLimit: 32_768,
        maxWriteChunkBytes: 16_384,
        defaultCols: 80,
        defaultRows: 24,
      },
    });

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => registered.set(method, handler),
    } as unknown as RpcHandlerManager;

    registerMachineTerminalRpcHandlers({
      rpcHandlerManager,
      deps: {
        env: { PIGGERCODE_DAEMON_TERMINAL_ENABLED: '1' },
        workingDirectory: defaultDir,
        accessPolicy: {
          kind: 'restrictedRoots',
          roots: [restrictedRoot],
        },
        sessionManager,
      },
    });

    const ensure = registered.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE);
    expect(ensure).toBeDefined();

    await expect(ensure!({ terminalKey: 'k', cwd: outsideDir, cols: 80, rows: 24 })).resolves.toEqual({
      ok: false,
      errorCode: 'terminal_cwd_denied',
      error: 'terminal_cwd_denied',
    });
    expect(provider.spawned).toHaveLength(0);
  });

  it('uses comma-delimited PIGGERCODE_MACHINE_RPC_WORKING_DIRECTORY as restricted roots', async () => {
    const suiteDir = await mkdtemp(join(tmpdir(), 'happier-terminal-'));
    const rootA = join(suiteDir, 'allowed-a');
    const rootB = join(suiteDir, 'allowed-b');
    const outsideDir = join(suiteDir, 'outside');
    await mkdir(rootA, { recursive: true });
    await mkdir(rootB, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    const realRootB = await realpath(rootB);

    const provider = new FakePtyProvider();
    const sessionManager = createTerminalPtySessionManager({
      ptyProvider: provider,
      env: { SHELL: '/bin/bash' } as any,
      platform: 'linux',
      now: () => 0,
      config: {
        maxSessions: 10,
        idleTimeoutMs: 60_000,
        bufferMaxBytes: 1_000_000,
        bufferMaxEvents: 1000,
        urlParseBufferLimit: 32_768,
        maxWriteChunkBytes: 16_384,
        defaultCols: 80,
        defaultRows: 24,
      },
    });

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => registered.set(method, handler),
    } as unknown as RpcHandlerManager;

    registerMachineTerminalRpcHandlers({
      rpcHandlerManager,
      deps: {
        env: {
          PIGGERCODE_DAEMON_TERMINAL_ENABLED: '1',
          PIGGERCODE_MACHINE_RPC_WORKING_DIRECTORY: `${rootA}, ${rootB}`,
        },
        sessionManager,
      },
    });

    const ensure = registered.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE);
    expect(ensure).toBeDefined();

    await expect(ensure!({ terminalKey: 'outside', cwd: outsideDir, cols: 80, rows: 24 })).resolves.toEqual({
      ok: false,
      errorCode: 'terminal_cwd_denied',
      error: 'terminal_cwd_denied',
    });

    const result = await ensure!({ terminalKey: 'allowed', cwd: rootB, cols: 80, rows: 24 });
    expect(result).toEqual(expect.objectContaining({ ok: true, reused: false }));
    expect(provider.spawned).toHaveLength(1);
    expect(await realpath(provider.spawned[0]?.options.cwd ?? '')).toBe(realRootB);
  });

  it('rejects cwd outside the configured restricted root', async () => {
    const suiteDir = await mkdtemp(join(tmpdir(), 'happier-terminal-'));
    const rootDir = join(suiteDir, 'root');
    await mkdir(rootDir, { recursive: true });

    const provider = new FakePtyProvider();
    const sessionManager = createTerminalPtySessionManager({
      ptyProvider: provider,
      env: { SHELL: '/bin/bash' } as any,
      platform: 'linux',
      now: () => 0,
      config: {
        maxSessions: 10,
        idleTimeoutMs: 60_000,
        bufferMaxBytes: 1_000_000,
        bufferMaxEvents: 1000,
        urlParseBufferLimit: 32_768,
        maxWriteChunkBytes: 16_384,
        defaultCols: 80,
        defaultRows: 24,
      },
    });

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => registered.set(method, handler),
    } as unknown as RpcHandlerManager;

    registerMachineTerminalRpcHandlers({
      rpcHandlerManager,
      deps: {
        env: { PIGGERCODE_DAEMON_TERMINAL_ENABLED: '1' },
        workingDirectory: rootDir,
        accessPolicy: {
          kind: 'restrictedRoots',
          roots: [rootDir],
        },
        sessionManager,
      },
    });

    const ensure = registered.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE);
    expect(ensure).toBeDefined();

    await expect(ensure!({ terminalKey: 'k', cwd: '/etc', cols: 80, rows: 24 })).resolves.toEqual({
      ok: false,
      errorCode: 'terminal_cwd_denied',
      error: 'terminal_cwd_denied',
    });
  });

  it('expands ~/ cwd against env HOME before validating terminal sessions', async () => {
    const suiteDir = await mkdtemp(join(tmpdir(), 'happier-terminal-home-'));
    const homeDir = join(suiteDir, 'home');
    const rootDir = join(homeDir, 'workspace');
    await mkdir(rootDir, { recursive: true });

    const provider = new FakePtyProvider();
    const sessionManager = createTerminalPtySessionManager({
      ptyProvider: provider,
      env: { SHELL: '/bin/bash' } as any,
      platform: 'linux',
      now: () => 0,
      config: {
        maxSessions: 10,
        idleTimeoutMs: 60_000,
        bufferMaxBytes: 1_000_000,
        bufferMaxEvents: 1000,
        urlParseBufferLimit: 32_768,
        maxWriteChunkBytes: 16_384,
        defaultCols: 80,
        defaultRows: 24,
      },
    });

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => registered.set(method, handler),
    } as unknown as RpcHandlerManager;

    registerMachineTerminalRpcHandlers({
      rpcHandlerManager,
      deps: {
        env: { HOME: homeDir, PIGGERCODE_DAEMON_TERMINAL_ENABLED: '1' },
        workingDirectory: rootDir,
        sessionManager,
      },
    });

    const ensure = registered.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE);
    expect(ensure).toBeDefined();

    const result = await ensure!({ terminalKey: 'k', cwd: '~/workspace', cols: 80, rows: 24 });
    expect(result).toEqual(expect.objectContaining({ ok: true, reused: false }));
    expect(provider.spawned).toHaveLength(1);
    expect(await realpath(provider.spawned[0]?.options.cwd ?? '')).toBe(await realpath(rootDir));
  });

  it("attaches a session's view while the computer that shares its folder is away, and starts no shell there", async () => {
    const home = await mkdtemp(join(tmpdir(), "happier-terminal-sf-"));
    const awaySharedDir = join(home, "code");
    await mkdir(awaySharedDir);
    addAwaySharedFolder(home, "laptop", "code");
    vi.stubEnv("HOME", home);

    const provider = new FakePtyProvider();
    const sessionManager = createTerminalPtySessionManager({
      ptyProvider: provider,
      env: { SHELL: "/bin/bash" } as any,
      platform: "linux",
      now: () => 0,
      config: {
        maxSessions: 10,
        idleTimeoutMs: 60_000,
        bufferMaxBytes: 1_000_000,
        bufferMaxEvents: 1000,
        urlParseBufferLimit: 32_768,
        maxWriteChunkBytes: 16_384,
        defaultCols: 80,
        defaultRows: 24,
      },
    });

    const registered = new Map<string, (params: any) => Promise<any>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: any) => Promise<any>) => registered.set(method, handler),
    } as unknown as RpcHandlerManager;

    registerMachineTerminalRpcHandlers({
      rpcHandlerManager,
      deps: {
        env: { PIGGERCODE_DAEMON_TERMINAL_ENABLED: "1" },
        workingDirectory: awaySharedDir,
        accessPolicy: { kind: "osUser" },
        sessionManager,
        buildHappyCliSubprocessLaunchSpecFn: (args: readonly string[]) => ({ filePath: "/opt/piggercode", args: [...args] }),
        readTerminalAttachmentInfoFn: async () => ({ version: 1, sessionId: "sid-1", terminal: { mode: "tmux", requested: "tmux", tmux: { target: "happy:1" } } } as any),
      } as any,
    });

    const ensure = registered.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE)!;
    const attachRes = await ensure({
      cols: 100,
      rows: 30,
      launch: { kind: "session_attach", sessionId: "sid-1", viewerId: "v-1" },
    });
    expect(attachRes).toEqual(expect.objectContaining({ ok: true }));
    expect(provider.spawned[0]?.options.cwd).toBe(tmpdir());

    const shellRes = await ensure({
      terminalKey: "ws-shell",
      cwd: awaySharedDir,
      cols: 100,
      rows: 30,
    });
    expect(shellRes).toEqual({
      ok: false,
      errorCode: "terminal_cwd_denied",
      error: expect.stringContaining("the computer laptop shares here"),
      failureReason: { code: "shared_folder_unavailable", params: { path: "~/code", computer: "laptop" } },
    });
    expect(provider.spawned).toHaveLength(1);
  });

});
