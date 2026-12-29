import { describe, expect, it } from 'vitest';

import type { ExecutionRunBackendFactoryOptions, ExecutionRunBackendStartContext } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { executionRunBackendFactory } from './executionRunBackendFactory';

const permissionHandler = { handleToolCall: async () => ({ decision: 'denied' as const }) };

function startedWith(options: Partial<ExecutionRunBackendFactoryOptions>): Readonly<{ extraArgs?: string[]; env: Record<string, string>; permissionHandler: unknown }> {
  return (executionRunBackendFactory({
    cwd: '/tmp',
    backendId: 'claude',
    permissionMode: 'workspace_write',
    permissionHandler,
    ...options,
  }) as any).opts;
}

/** What Claude is told in a run that only looks: which tools there are, and rules that nothing of the user's outranks. */
function readOnlyArgs(tools: string): string[] {
  const rules = JSON.stringify({
    permissions: { ask: ['Bash'], deny: ['mcp__*'] },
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

  it.each(['no_tools', 'no-tools', 'notools'])('gives a run started as "%s" no tool', (permissionMode) => {
    expect(startedWith({ permissionMode }).extraArgs).toEqual(readOnlyArgs(''));
  });

  it.each(['workspace_write', 'default', 'yolo'])('leaves a run started as "%s" to the settings of the user', (permissionMode) => {
    expect(startedWith({ permissionMode }).extraArgs).toBeUndefined();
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
