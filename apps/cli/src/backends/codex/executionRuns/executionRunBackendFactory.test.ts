import { afterEach, describe, expect, it, vi } from 'vitest';

const { probeCodexAppServerExecutionRunAvailabilityMock } = vi.hoisted(() => ({
  probeCodexAppServerExecutionRunAvailabilityMock: vi.fn(() => true),
}));

vi.mock('./probeCodexAppServerExecutionRunAvailability', () => ({
  probeCodexAppServerExecutionRunAvailability: probeCodexAppServerExecutionRunAvailabilityMock,
}));

describe('executionRunBackendFactory (codex)', () => {
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    probeCodexAppServerExecutionRunAvailabilityMock.mockImplementation(() => true);
  });

  it('inherits the parent process environment when execution-run isolation is absent', async () => {
    const appServerCalls: Array<Record<string, unknown>> = [];

    vi.stubEnv('PATH', 'C:\\Users\\alice\\AppData\\Roaming\\npm;C:\\Windows\\System32');
    vi.stubEnv('PATHEXT', '.COM;.EXE;.CMD');
    vi.stubEnv('PIGGERCODE_CODEX_PARENT_SENTINEL', 'inherited');
    vi.stubEnv('PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT', 'appServer');

    vi.doMock('./createCodexAppServerExecutionRunBackend', () => ({
      createCodexAppServerExecutionRunBackend: (options: Record<string, unknown>) => {
        appServerCalls.push(options);
        return { dispose: async () => undefined };
      },
    }));

    const { executionRunBackendFactory } = await import('./executionRunBackendFactory');

    executionRunBackendFactory({
      cwd: '/tmp/happier-worktree',
      backendId: 'codex',
      permissionMode: 'read_only',
    } as any);

    expect(appServerCalls).toHaveLength(1);
    expect(appServerCalls[0]?.env).toMatchObject({
      PATH: 'C:\\Users\\alice\\AppData\\Roaming\\npm;C:\\Windows\\System32',
      PATHEXT: '.COM;.EXE;.CMD',
      PIGGERCODE_CODEX_PARENT_SENTINEL: 'inherited',
    });
  });

  it('scrubs Codex session attach env while preserving isolated execution-run env', async () => {
    const captured: Array<Record<string, unknown>> = [];

    vi.doMock('@/backends/codex/acp/backend', () => ({
      createCodexAcpBackend: (options: Record<string, unknown>) => {
        captured.push(options);
        return { backend: { dispose: async () => undefined } };
      },
    }));
    vi.doMock('@/backends/codex/acp/resolveCommand', () => ({
      resolveCodexAcpSpawn: () => ({ command: 'codex-acp', args: [] }),
    }));
    vi.doMock('@/backends/codex/acp/spawnAvailability', () => ({
      validateCodexAcpSpawnAvailability: () => ({ ok: true }),
    }));

    const { executionRunBackendFactory } = await import('./executionRunBackendFactory');

    executionRunBackendFactory({
      cwd: '/tmp/happier-worktree',
      backendId: 'codex',
      permissionMode: 'workspace_write',
      isolation: {
        env: {
          PATH: '/tmp/isolated-bin:/usr/bin',
          PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT: 'acp',
          XDG_STATE_HOME: '/tmp/state',
          CODEX_THREAD_ID: 'poisoned-thread',
          CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'poisoned-origin',
          CODEX_SHELL: '/bin/zsh',
        },
      },
    } as any);

    expect(captured).toHaveLength(1);
    expect(captured[0]?.env).toMatchObject({
      XDG_STATE_HOME: '/tmp/state',
      PATH: '/tmp/isolated-bin:/usr/bin',
    });
    expect(captured[0]?.env).not.toHaveProperty('CODEX_THREAD_ID');
    expect(captured[0]?.env).not.toHaveProperty('CODEX_INTERNAL_ORIGINATOR_OVERRIDE');
    expect(captured[0]?.env).not.toHaveProperty('CODEX_SHELL');
  });

  it('falls back to MCP when Codex ACP is selected but codex-acp is unavailable', async () => {
    const acpCalls: Array<Record<string, unknown>> = [];
    const mcpCalls: Array<Record<string, unknown>> = [];

    vi.doMock('@/backends/codex/acp/backend', () => ({
      createCodexAcpBackend: (options: Record<string, unknown>) => {
        acpCalls.push(options);
        return { backend: { dispose: async () => undefined } };
      },
    }));
    vi.doMock('./createCodexMcpExecutionRunBackend', () => ({
      createCodexMcpExecutionRunBackend: (options: Record<string, unknown>) => {
        mcpCalls.push(options);
        return { dispose: async () => undefined };
      },
    }));
    vi.doMock('@/backends/codex/acp/resolveCommand', () => ({
      resolveCodexAcpSpawn: () => ({ command: 'codex-acp', args: [] }),
    }));
    vi.doMock('@/backends/codex/acp/spawnAvailability', () => ({
      validateCodexAcpSpawnAvailability: () => ({ ok: false, errorMessage: 'codex-acp is not available on PATH' }),
    }));

    const { executionRunBackendFactory } = await import('./executionRunBackendFactory');

    executionRunBackendFactory({
      cwd: '/tmp/happier-worktree',
      backendId: 'codex',
      permissionMode: 'workspace_write',
      start: {
        intent: 'delegate',
        retentionPolicy: 'ephemeral',
      },
      isolation: {
        env: {
          PATH: '/tmp/isolated-bin:/usr/bin',
          PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT: 'acp',
        },
      },
    } as any);

    expect(acpCalls).toHaveLength(0);
    expect(mcpCalls).toHaveLength(1);
    expect(mcpCalls[0]?.env).toMatchObject({
      PATH: '/tmp/isolated-bin:/usr/bin',
    });
  });

  it('resolves Codex ACP against the isolated env when deciding whether to fall back to MCP', async () => {
    const acpCalls: Array<Record<string, unknown>> = [];
    const mcpCalls: Array<Record<string, unknown>> = [];
    const spawnResolutionCalls: Array<Record<string, unknown>> = [];

    vi.doMock('@/backends/codex/acp/backend', () => ({
      createCodexAcpBackend: (options: Record<string, unknown>) => {
        acpCalls.push(options);
        return { backend: { dispose: async () => undefined } };
      },
    }));
    vi.doMock('./createCodexMcpExecutionRunBackend', () => ({
      createCodexMcpExecutionRunBackend: (options: Record<string, unknown>) => {
        mcpCalls.push(options);
        return { dispose: async () => undefined };
      },
    }));
    vi.doMock('@/backends/codex/acp/resolveCommand', () => ({
      resolveCodexAcpSpawn: (options: Record<string, unknown>) => {
        spawnResolutionCalls.push(options);
        return { command: '/tmp/isolated-bin/codex-acp', args: [] };
      },
    }));
    vi.doMock('@/backends/codex/acp/spawnAvailability', () => ({
      validateCodexAcpSpawnAvailability: (_spec: Record<string, unknown>, opts?: Record<string, unknown>) => {
        const env = opts?.env as NodeJS.ProcessEnv | undefined;
        return env?.PATH?.includes('/tmp/isolated-bin') ? { ok: true } : { ok: false, errorMessage: 'missing isolated bin' };
      },
    }));

    const { executionRunBackendFactory } = await import('./executionRunBackendFactory');

    executionRunBackendFactory({
      cwd: '/tmp/happier-worktree',
      backendId: 'codex',
      permissionMode: 'workspace_write',
      start: {
        intent: 'delegate',
        retentionPolicy: 'ephemeral',
      },
      isolation: {
        env: {
          PATH: '/tmp/isolated-bin:/usr/bin',
          PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT: 'acp',
        },
      },
    } as any);

    expect(acpCalls).toHaveLength(1);
    expect(mcpCalls).toHaveLength(0);
    expect(spawnResolutionCalls).toEqual([
      expect.objectContaining({
        permissionMode: 'safe-yolo',
        env: expect.objectContaining({
          PATH: '/tmp/isolated-bin:/usr/bin',
          PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT: 'acp',
        }),
      }),
    ]);
  });

  it('creates the app-server backend when the isolated execution-run transport opts into it', async () => {
    const acpCalls: Array<Record<string, unknown>> = [];
    const appServerCalls: Array<Record<string, unknown>> = [];

    vi.doMock('@/backends/codex/acp/backend', () => ({
      createCodexAcpBackend: (options: Record<string, unknown>) => {
        acpCalls.push(options);
        return { backend: { dispose: async () => undefined } };
      },
    }));
    vi.doMock('./createCodexAppServerExecutionRunBackend', () => ({
      createCodexAppServerExecutionRunBackend: (options: Record<string, unknown>) => {
        appServerCalls.push(options);
        return { dispose: async () => undefined };
      },
    }));

    const { executionRunBackendFactory } = await import('./executionRunBackendFactory');

    executionRunBackendFactory({
      cwd: '/tmp/happier-worktree',
      backendId: 'codex',
      permissionMode: 'read_only',
      start: {
        intent: 'delegate',
        retentionPolicy: 'ephemeral',
      },
      isolation: {
        env: {
          PATH: '/tmp/isolated-bin:/usr/bin',
          PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT: 'appServer',
        },
      },
    } as any);

    expect(acpCalls).toHaveLength(0);
    expect(appServerCalls).toHaveLength(1);
    expect(appServerCalls[0]).toMatchObject({
      cwd: '/tmp/happier-worktree',
      permissionMode: 'read-only',
      start: {
        intent: 'delegate',
        retentionPolicy: 'ephemeral',
      },
      env: expect.objectContaining({
        PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT: 'appServer',
        PATH: '/tmp/isolated-bin:/usr/bin',
      }),
    });
  });

  it('resolves PIGGERCODE_CODEX_BACKEND_MODE against the isolated env (not process.env) when selecting the transport', async () => {
    const mcpCalls: Array<Record<string, unknown>> = [];
    const appServerCalls: Array<Record<string, unknown>> = [];

    vi.doMock('./createCodexMcpExecutionRunBackend', () => ({
      createCodexMcpExecutionRunBackend: (options: Record<string, unknown>) => {
        mcpCalls.push(options);
        return { dispose: async () => undefined };
      },
    }));
    vi.doMock('./createCodexAppServerExecutionRunBackend', () => ({
      createCodexAppServerExecutionRunBackend: (options: Record<string, unknown>) => {
        appServerCalls.push(options);
        return { dispose: async () => undefined };
      },
    }));
    vi.doMock('@/backends/codex/acp/resolveCommand', () => ({
      resolveCodexAcpSpawn: () => ({ command: 'codex-acp', args: [] }),
    }));
    vi.doMock('@/backends/codex/acp/spawnAvailability', () => ({
      validateCodexAcpSpawnAvailability: () => ({ ok: true }),
    }));

    const { executionRunBackendFactory } = await import('./executionRunBackendFactory');

    executionRunBackendFactory({
      cwd: '/tmp/happier-worktree',
      backendId: 'codex',
      permissionMode: 'workspace_write',
      accountSettings: {},
      start: {
        intent: 'delegate',
        retentionPolicy: 'ephemeral',
      },
      isolation: {
        env: {
          PATH: '/tmp/isolated-bin:/usr/bin',
          PIGGERCODE_CODEX_BACKEND_MODE: 'mcp',
        },
      },
    } as any);

    expect(appServerCalls).toHaveLength(0);
    expect(mcpCalls).toHaveLength(1);
  });

  it('prefers the app-server backend by default when probing succeeds', async () => {
    const acpCalls: Array<Record<string, unknown>> = [];
    const appServerCalls: Array<Record<string, unknown>> = [];

    vi.doMock('@/backends/codex/acp/backend', () => ({
      createCodexAcpBackend: (options: Record<string, unknown>) => {
        acpCalls.push(options);
        return { backend: { dispose: async () => undefined } };
      },
    }));
    vi.doMock('./createCodexAppServerExecutionRunBackend', () => ({
      createCodexAppServerExecutionRunBackend: (options: Record<string, unknown>) => {
        appServerCalls.push(options);
        return { dispose: async () => undefined };
      },
    }));

    const { executionRunBackendFactory } = await import('./executionRunBackendFactory');

    executionRunBackendFactory({
      cwd: '/tmp/happier-worktree',
      backendId: 'codex',
      permissionMode: 'workspace_write',
      start: {
        intent: 'delegate',
        retentionPolicy: 'ephemeral',
      },
      isolation: {
        env: {
          PATH: '/tmp/isolated-bin:/usr/bin',
        },
      },
    } as any);

    expect(acpCalls).toHaveLength(0);
    expect(appServerCalls).toHaveLength(1);
    expect(appServerCalls[0]).toMatchObject({
      cwd: '/tmp/happier-worktree',
      permissionMode: 'safe-yolo',
      env: expect.objectContaining({
        PATH: '/tmp/isolated-bin:/usr/bin',
      }),
    });
  });

  it('honors the account-settings Codex backend mode when no execution-run override is set', async () => {
    const acpCalls: Array<Record<string, unknown>> = [];
    const appServerCalls: Array<Record<string, unknown>> = [];
    const mcpCalls: Array<Record<string, unknown>> = [];

    vi.doMock('@/backends/codex/acp/backend', () => ({
      createCodexAcpBackend: (options: Record<string, unknown>) => {
        acpCalls.push(options);
        return { backend: { dispose: async () => undefined } };
      },
    }));
    vi.doMock('./createCodexAppServerExecutionRunBackend', () => ({
      createCodexAppServerExecutionRunBackend: (options: Record<string, unknown>) => {
        appServerCalls.push(options);
        return { dispose: async () => undefined };
      },
    }));
    vi.doMock('./createCodexMcpExecutionRunBackend', () => ({
      createCodexMcpExecutionRunBackend: (options: Record<string, unknown>) => {
        mcpCalls.push(options);
        return { dispose: async () => undefined };
      },
    }));
    vi.doMock('@/backends/codex/acp/resolveCommand', () => ({
      resolveCodexAcpSpawn: () => ({ command: 'codex-acp', args: [] }),
    }));
    vi.doMock('@/backends/codex/acp/spawnAvailability', () => ({
      validateCodexAcpSpawnAvailability: () => ({ ok: true }),
    }));

    const { executionRunBackendFactory } = await import('./executionRunBackendFactory');

    executionRunBackendFactory({
      cwd: '/tmp/happier-worktree',
      backendId: 'codex',
      permissionMode: 'workspace_write',
      accountSettings: { codexBackendMode: 'mcp' },
      start: {
        intent: 'delegate',
        retentionPolicy: 'ephemeral',
      },
      isolation: {
        env: {
          PATH: '/tmp/isolated-bin:/usr/bin',
        },
      },
    } as any);

    expect(mcpCalls).toHaveLength(1);
    expect(acpCalls).toHaveLength(0);
    expect(appServerCalls).toHaveLength(0);
  });

  it('prefers the app-server backend by default for voice_agent runs when probing succeeds', async () => {
    const acpCalls: Array<Record<string, unknown>> = [];
    const appServerCalls: Array<Record<string, unknown>> = [];

    vi.doMock('@/backends/codex/acp/backend', () => ({
      createCodexAcpBackend: (options: Record<string, unknown>) => {
        acpCalls.push(options);
        return { backend: { dispose: async () => undefined } };
      },
    }));
    vi.doMock('./createCodexAppServerExecutionRunBackend', () => ({
      createCodexAppServerExecutionRunBackend: (options: Record<string, unknown>) => {
        appServerCalls.push(options);
        return { dispose: async () => undefined };
      },
    }));

    const { executionRunBackendFactory } = await import('./executionRunBackendFactory');

    executionRunBackendFactory({
      cwd: '/tmp/happier-worktree',
      backendId: 'codex',
      permissionMode: 'read_only',
      start: {
        intent: 'voice_agent',
        retentionPolicy: 'resumable',
      },
      isolation: {
        env: {
          PATH: '/tmp/isolated-bin:/usr/bin',
        },
      },
    } as any);

    expect(acpCalls).toHaveLength(0);
    expect(appServerCalls).toHaveLength(1);
    expect(appServerCalls[0]).toMatchObject({
      cwd: '/tmp/happier-worktree',
      permissionMode: 'read-only',
      env: expect.objectContaining({
        PATH: '/tmp/isolated-bin:/usr/bin',
      }),
    });
  });

  it('falls back to ACP when the isolated execution-run transport opts into app-server but probing fails', async () => {
    const acpCalls: Array<Record<string, unknown>> = [];
    const appServerCalls: Array<Record<string, unknown>> = [];

    vi.doMock('@/backends/codex/acp/backend', () => ({
      createCodexAcpBackend: (options: Record<string, unknown>) => {
        acpCalls.push(options);
        return { backend: { dispose: async () => undefined } };
      },
    }));
    vi.doMock('./createCodexAppServerExecutionRunBackend', () => ({
      createCodexAppServerExecutionRunBackend: (options: Record<string, unknown>) => {
        appServerCalls.push(options);
        return { dispose: async () => undefined };
      },
    }));
    vi.doMock('@/backends/codex/acp/resolveCommand', () => ({
      resolveCodexAcpSpawn: () => ({ command: 'codex-acp', args: [] }),
    }));
    vi.doMock('@/backends/codex/acp/spawnAvailability', () => ({
      validateCodexAcpSpawnAvailability: () => ({ ok: true }),
    }));

    probeCodexAppServerExecutionRunAvailabilityMock.mockReturnValue(false);

    const { executionRunBackendFactory } = await import('./executionRunBackendFactory');

    await executionRunBackendFactory({
      cwd: '/tmp/happier-worktree',
      backendId: 'codex',
      permissionMode: 'workspace_write',
      start: {
        intent: 'delegate',
        retentionPolicy: 'ephemeral',
      },
      isolation: {
        env: {
          PATH: '/tmp/isolated-bin:/usr/bin',
          PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT: 'appServer',
        },
      },
    } as any);

    expect(appServerCalls).toHaveLength(0);
    expect(acpCalls).toHaveLength(1);
    expect(acpCalls[0]).toMatchObject({
      cwd: '/tmp/happier-worktree',
      permissionMode: 'safe-yolo',
      env: expect.objectContaining({
        PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT: 'appServer',
        PATH: '/tmp/isolated-bin:/usr/bin',
      }),
    });
  });

  it.each([
    ['the environment chooses ACP', { env: { PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT: 'acp' } }],
    ['the environment chooses MCP', { env: { PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT: 'mcp' } }],
    ['the account chooses MCP', { accountSettings: { codexBackendMode: 'mcp' } }],
    ['the app-server is not found', { available: false }],
  ])('keeps a run that only looks on the app-server when %s', async (_name, { env, accountSettings, available }: {
    env?: Record<string, string>;
    accountSettings?: Record<string, unknown>;
    available?: boolean;
  }) => {
    const started: Array<Readonly<{ transport: string; options: Record<string, unknown> }>> = [];
    const record = (transport: string) => (options: Record<string, unknown>) => {
      started.push({ transport, options });
      return { dispose: async () => undefined };
    };
    vi.doMock('./createCodexAppServerExecutionRunBackend', () => ({ createCodexAppServerExecutionRunBackend: record('appServer') }));
    vi.doMock('./createCodexMcpExecutionRunBackend', () => ({ createCodexMcpExecutionRunBackend: record('mcp') }));
    vi.doMock('@/backends/codex/acp/backend', () => ({
      createCodexAcpBackend: (options: Record<string, unknown>) => ({ backend: record('acp')(options) }),
    }));
    probeCodexAppServerExecutionRunAvailabilityMock.mockReturnValue(available ?? true);
    const { executionRunBackendFactory } = await import('./executionRunBackendFactory');

    for (const permissionMode of ['read_only', 'no_tools']) {
      executionRunBackendFactory({
        cwd: '/tmp/happier-worktree',
        backendId: 'codex',
        permissionMode,
        ...(accountSettings ? { accountSettings } : {}),
        start: { intent: 'delegate', retentionPolicy: 'ephemeral' },
        isolation: { env: { PATH: '/usr/bin', ...env } },
      } as any);
    }

    expect(started.map(({ transport, options }) => [transport, options.permissionMode, options.withoutTools])).toEqual([
      ['appServer', 'read-only', false],
      ['appServer', 'read-only', true],
    ]);
  });
});
