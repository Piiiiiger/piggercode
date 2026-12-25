import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import type { ExecutionRunBackendStartContext } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { reloadConfiguration, configuration } from '@/configuration';
import { executionRunBackendFactory, resolveIsolation } from './executionRunBackendFactory';

describe('claude execution run isolation', () => {
  let prevHomeDir: string | undefined;
  let homeDir: string | null = null;

  beforeEach(async () => {
    prevHomeDir = process.env.PIGGERCODE_HOME_DIR;
    homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-home-'));
    process.env.PIGGERCODE_HOME_DIR = homeDir;
    reloadConfiguration();
  });

  afterEach(async () => {
    if (prevHomeDir === undefined) delete process.env.PIGGERCODE_HOME_DIR;
    else process.env.PIGGERCODE_HOME_DIR = prevHomeDir;
    reloadConfiguration();
    if (homeDir) {
      await rm(homeDir, { recursive: true, force: true });
    }
    homeDir = null;
  });

  it('isolates only Claude settings and preserves inherited user cache directories', async () => {
    const env = {
      HOME: '/user/home',
      XDG_CONFIG_HOME: '/user/config',
      XDG_DATA_HOME: '/user/data',
      XDG_STATE_HOME: '/user/state',
      XDG_CACHE_HOME: '/user/cache',
    };
    const bundle = resolveIsolation(
      {
        backendId: 'claude',
        isolationId: 'run_1',
        scope: 'execution_run',
        cwd: '/tmp',
      },
      { env },
    );

    expect(bundle.env).toEqual(env);
    expect(bundle.settingsPath).toBe(join(configuration.activeServerDir, 'isolation', 'claude', 'execution_run', 'run_1', 'claude', 'settings.json'));
    expect(JSON.parse(await readFile(bundle.settingsPath!, 'utf8'))).toEqual({});
    await bundle.cleanup?.();
    // Nothing of a run stays behind, not even an empty folder: there is a new one for each.
    await expect(access(join(configuration.activeServerDir, 'isolation', 'claude', 'execution_run', 'run_1'))).rejects.toThrow();
  });

  it('uses the canonical execution-run permission handler', () => {
    const permissionHandler = {
      handleToolCall: async () => ({ decision: 'denied' as const }),
    };
    const backend = executionRunBackendFactory({
      cwd: '/tmp',
      backendId: 'claude',
      permissionMode: 'read_only',
      permissionHandler,
    });

    expect((backend as any).opts.permissionHandler).toBe(permissionHandler);
    expect((backend as any).opts.extraArgs).toBeUndefined();

    const sharedFolderBackend = executionRunBackendFactory({
      cwd: '/tmp',
      backendId: 'claude',
      permissionMode: 'read_only',
      sharedFolderReadOnly: true,
      permissionHandler,
    } as any);
    expect((sharedFolderBackend as any).opts.extraArgs).toEqual([
      '--disallowedTools',
      'Bash,Grep,Glob',
    ]);
  });

  const startedWith = (start: ExecutionRunBackendStartContext): Readonly<{ extraArgs?: string[]; env: Record<string, string> }> => (executionRunBackendFactory({
    cwd: '/tmp',
    backendId: 'claude',
    permissionMode: 'read_only',
    permissionHandler: { handleToolCall: async () => ({ decision: 'denied' as const }) },
    start,
  }) as any).opts;

  it('keeps nothing of a conversation that is to leave none', () => {
    expect(startedWith({ retentionPolicy: 'ephemeral', leavesNoConversation: true }).extraArgs).toEqual(['--no-session-persistence']);
    expect(startedWith({ retentionPolicy: 'ephemeral' }).extraArgs).toBeUndefined();
  });

  it('pays for a prompt cache only as the run needs one, and leaves the choice to Claude otherwise', () => {
    const cacheEnv = (start: ExecutionRunBackendStartContext): Record<string, string> => (
      Object.fromEntries(Object.entries(startedWith(start).env).filter(([name]) => /CACHING|CACHE_TTL/.test(name)))
    );
    expect(cacheEnv({ promptCache: 'none' })).toEqual({ DISABLE_PROMPT_CACHING: '1' });
    expect(cacheEnv({ promptCache: '5m' })).toEqual({ FORCE_PROMPT_CACHING_5M: '1' });
    expect(cacheEnv({})).toEqual({});
  });

  it('gives a question that says everything itself no tools and nothing to read', () => {
    const alone = startedWith({ standsAlone: true });
    expect(alone.extraArgs).toEqual(['--tools', '']);
    expect(alone.env).toMatchObject({ CLAUDE_CODE_SAFE_MODE: '1' });
    expect(startedWith({}).env).not.toHaveProperty('CLAUDE_CODE_SAFE_MODE');
  });
});
