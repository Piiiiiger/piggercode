import { describe, expect, it } from 'vitest';

import type { ExecutionRunBackendFactoryOptions, ExecutionRunBackendStartContext } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import {
  PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY,
  PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { configOptionOverrides } from '@/terminal/nativeTerminal/nativeTerminalSession.testkit';
import { executionRunBackendFactory } from './executionRunBackendFactory';

const permissionHandler = { handleToolCall: async () => ({ decision: 'denied' as const }) };

function startedWith(options: Partial<ExecutionRunBackendFactoryOptions>): Readonly<{ modelId: string; extraArgs?: string[]; env: Record<string, string>; permissionHandler: unknown }> {
  return (executionRunBackendFactory({
    cwd: '/tmp',
    backendId: 'claude',
    permissionMode: 'workspace_write',
    permissionHandler,
    ...options,
  }) as any).opts;
}

/** What Claude is told in a run that only looks: which tools there are, and rules that nothing of the user's outranks. */
function readOnlyArgs(tools: string, permissions: object = { ask: ['Bash'], deny: ['mcp__*'] }): string[] {
  const rules = JSON.stringify({
    permissions,
    sandbox: { autoAllowBashIfSandboxed: false },
  });
  return ['--tools', tools, '--settings', rules, '--managed-settings', rules];
}

describe('claude execution runs', () => {
  it('asks the canonical execution-run permission handler', () => {
    expect(startedWith({}).permissionHandler).toBe(permissionHandler);
  });

  it.each(['read_only', 'readonly', 'ro', 'plan'])(
    'gives a run started as "%s" only tools that look, and is asked about every command',
    (permissionMode) => {
      expect(startedWith({ permissionMode }).extraArgs).toEqual(
        readOnlyArgs('Read,Grep,Glob,Bash,Skill,ToolSearch,WebFetch,WebSearch'),
      );
    },
  );

  it('leaves out what goes through whole folders where the folder is a shared one', () => {
    expect(startedWith({ permissionMode: 'read_only', sharedFolderReadOnly: true }).extraArgs).toEqual(
      readOnlyArgs('Read,Skill,ToolSearch,WebFetch,WebSearch'),
    );
  });

  it('has PiggerCode asked about the tools of the search it offers in a shared folder, and reached without a proxy', () => {
    const sharedFolderSearch = { start: async () => 'http://127.0.0.1:1/secret' };
    const isolation = { env: { NO_PROXY: 'corp.example', HTTP_PROXY: 'http://proxy.example:3128' } };
    const run = { permissionMode: 'read_only', sharedFolderReadOnly: true, isolation };
    const offered = startedWith({ ...run, sharedFolderSearch }) as ReturnType<typeof startedWith> & { sharedFolderSearch?: unknown };

    expect(offered.extraArgs).toEqual(readOnlyArgs('Read,Skill,ToolSearch,WebFetch,WebSearch', { ask: ['Bash', 'mcp__*'] }));
    expect(offered.sharedFolderSearch).toBe(sharedFolderSearch);
    expect(offered.env).toMatchObject({ NO_PROXY: 'corp.example,127.0.0.1', no_proxy: 'corp.example,127.0.0.1' });
    expect(startedWith(run).env.NO_PROXY).toBe('corp.example');
  });

  it.each(['no_tools', 'no-tools', 'notools'])('gives a run started as "%s" no tool', (permissionMode) => {
    expect(startedWith({ permissionMode }).extraArgs).toEqual(readOnlyArgs(''));
  });

  it.each(['workspace_write', 'default', 'yolo'])('leaves a run started as "%s" to the settings of the user', (permissionMode) => {
    expect(startedWith({ permissionMode }).extraArgs).toBeUndefined();
  });

  it('names no Claude model and no thinking level to a third-party service', () => {
    const own = { ANTHROPIC_AUTH_TOKEN: 'key', ANTHROPIC_BASE_URL: 'https://api.example.test/anthropic', ANTHROPIC_MODEL: 'big-model' };
    const startOn = (env: Record<string, string>, modelId?: string) => {
      const { modelId: named, extraArgs } = startedWith({
        isolation: { env },
        modelId,
        sessionConfigOptionOverrides: configOptionOverrides({ reasoning_effort: 'high' }) ?? undefined,
      });
      return { named, extraArgs };
    };
    const thirdParty = {
      ...own,
      [PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{ kind: 'profile', serviceId: 'anthropic-compatible', profileId: 'other' }]),
      [PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY]: JSON.stringify(Object.keys(own)),
    };

    expect(startOn(thirdParty, 'claude-opus-5-6')).toEqual({ named: 'default', extraArgs: undefined });
    expect(startOn(thirdParty, 'opus')).toEqual({ named: 'opus', extraArgs: undefined });
    expect(startOn({}, 'claude-opus-5-6')).toEqual({ named: 'claude-opus-5-6', extraArgs: ['--effort', 'high'] });
    expect(startOn({})).toEqual({ named: 'default', extraArgs: undefined });
  });

  it('keeps nothing of a conversation that is to leave none', () => {
    expect(startedWith({ start: { retentionPolicy: 'ephemeral', leavesNoConversation: true } }).extraArgs).toEqual(['--no-session-persistence']);
    expect(startedWith({ start: { retentionPolicy: 'ephemeral' } }).extraArgs).toBeUndefined();
  });

  it('pays for a prompt cache only as the run needs one, and leaves the choice to Claude otherwise', () => {
    const cacheEnv = (start: ExecutionRunBackendStartContext): Record<string, string> => (
      Object.fromEntries(Object.entries(startedWith({ start }).env).filter(([name]) => /CACHING|CACHE_TTL/.test(name)))
    );
    expect(cacheEnv({ promptCache: 'none' })).toEqual({ DISABLE_PROMPT_CACHING: '1' });
    expect(cacheEnv({ promptCache: '5m' })).toEqual({ FORCE_PROMPT_CACHING_5M: '1' });
    expect(cacheEnv({})).toEqual({});
  });

  it('gives a question that says everything itself no tools and nothing to read', () => {
    const alone = startedWith({ permissionMode: 'read_only', start: { standsAlone: true } });
    expect(alone.extraArgs).toEqual(readOnlyArgs(''));
    expect(alone.env).toMatchObject({ CLAUDE_CODE_SAFE_MODE: '1' });
    expect(startedWith({}).env).not.toHaveProperty('CLAUDE_CODE_SAFE_MODE');
  });
});
