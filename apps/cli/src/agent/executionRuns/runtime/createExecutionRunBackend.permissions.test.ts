import { describe, expect, it, vi } from 'vitest';

import { createExecutionRunPermissionHandler } from './createExecutionRunBackend';

describe('createExecutionRunPermissionHandler', () => {
  it('auto-approves write-like ACP tools for safe-yolo execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      permissionMode: 'safe-yolo',
    });

    await expect(handler.handleToolCall('tool-1', 'bash', { command: 'bash -lc "echo hi"' })).resolves.toEqual({
      decision: 'approved_for_session',
    });
  });

  it('denies write-like ACP tools for read-only execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      permissionMode: 'read_only',
    });

    await expect(handler.handleToolCall('tool-2', 'bash', { command: 'bash -lc "echo hi"' })).resolves.toEqual({
      decision: 'denied',
    });
  });

  it.each(['default', 'not-a-mode'])(
    'routes write-like tools in admitted %s mode through the available permission response route',
    async (permissionMode) => {
      const interactiveHandler = {
        handleToolCall: vi.fn(async () => ({ decision: 'approved' as const })),
        cancelPendingRequest: vi.fn(() => true),
      };
      const handler = createExecutionRunPermissionHandler({
        permissionMode,
        interactiveHandler,
      });

      await expect(handler.handleToolCall('tool-default', 'bash', { command: 'echo write' })).resolves.toEqual({
        decision: 'approved',
      });
      expect(interactiveHandler.handleToolCall).toHaveBeenCalledWith(
        'tool-default',
        'bash',
        { command: 'echo write' },
        { permissionMode: 'default' },
      );
      expect(handler.cancelPendingRequest?.('tool-default', 'run cancelled')).toBe(true);
      expect(interactiveHandler.cancelPendingRequest).toHaveBeenCalledWith('tool-default', 'run cancelled');
    },
  );

  it.each(['default', 'not-a-mode'])(
    'fails with a typed interaction-unavailable error when %s mode needs approval but no response route exists',
    async (permissionMode) => {
      const handler = createExecutionRunPermissionHandler({
        permissionMode,
      });

      await expect(handler.handleToolCall('tool-unavailable', 'bash', { command: 'echo write' })).rejects.toMatchObject({
        executionRunErrorCode: 'execution_run_interaction_unavailable',
      });
    },
  );

  it('auto-approves read-like ACP tools for read-only execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      permissionMode: 'read_only',
    });

    await expect(handler.handleToolCall('tool-3', 'read', { path: 'README.md' })).resolves.toEqual({
      decision: 'approved_for_session',
    });
  });

  it('denies unknown, external MCP, and safe-name substring collisions in read-only execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      permissionMode: 'read_only',
    });

    await expect(handler.handleToolCall('tool-unknown', 'mcp__db__drop_table', {})).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('tool-k8s', 'mcp__k8s__apply_manifest', {})).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('tool-substring', 'rethinking_write', {})).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('tool-punctuation', 'r-e-a-d', {})).resolves.toEqual({
      decision: 'denied',
    });
  });

  it('answers a plain git look of Claude in a read-only run with the form that writes nothing, and no other command', async () => {
    const handler = createExecutionRunPermissionHandler({ permissionMode: 'read_only' });

    const allowed = await handler.handleToolCall('git-status', 'Bash', { command: 'git status', description: 'Look' });
    expect(allowed).toEqual({
      decision: 'approved',
      updatedInput: { command: expect.stringMatching(/^GIT_ALLOW_PROTOCOL= git .* status$/), description: 'Look' },
    });
    // The agent learns what it can do instead.
    await expect(handler.handleToolCall('git-compound', 'Bash', { command: 'git status && id' })).resolves.toEqual({
      decision: 'denied',
      reason: expect.stringContaining('Grep'),
    });
    // Only Claude's tool takes the changed command.
    for (const toolName of ['bash', 'shell', 'execute']) {
      await expect(handler.handleToolCall('git-other', toolName, { command: 'git status' })).resolves.toEqual({ decision: 'denied' });
    }
  });

  it.each(['read-only', 'readonly', 'ro', 'plan'])('denies writes in a run started as "%s"', async (permissionMode) => {
    const handler = createExecutionRunPermissionHandler({ permissionMode });

    await expect(handler.handleToolCall('write', 'Write', { file_path: 'a.txt', content: 'x' })).resolves.toEqual({ decision: 'denied' });
  });

  it.each(['no_tools', 'no-tools', 'notools'])('denies every tool in a run started as "%s"', async (permissionMode) => {
    const handler = createExecutionRunPermissionHandler({ permissionMode });

    for (const [toolName, input] of [
      ['read', { path: 'README.md' }],
      ['Bash', { command: 'git status' }],
      ['session_title_set', {}],
      ['think', {}],
    ] as const) {
      await expect(handler.handleToolCall('tool', toolName, input)).resolves.toEqual({ decision: 'denied' });
    }
  });

  it('denies git shell inspection, grep, search, and glob when sharedFolderReadOnly is enabled while keeping direct file reads approved', async () => {
    const handler = createExecutionRunPermissionHandler({
      permissionMode: 'read-only',
      sharedFolderReadOnly: true,
    });

    await expect(handler.handleToolCall('sf-git', 'Bash', { command: 'git status' })).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('sf-run', 'run_command', { CommandLine: 'rg foo' })).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('sf-grep', 'grep', { pattern: 'foo', path: '.' })).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('sf-grep-search', 'grep_search', { Query: 'foo' })).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('sf-find', 'find_by_name', { Pattern: '*.ts' })).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('sf-codebase', 'codebase_search', { Query: 'foo' })).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('sf-search', 'search', { query: 'foo' })).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('sf-glob', 'glob', { pattern: '*.ts' })).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('sf-read', 'read_file', { path: 'Makefile' })).resolves.toEqual({
      decision: 'approved_for_session',
    });
    await expect(handler.handleToolCall('sf-view', 'view_file', { AbsolutePath: 'Makefile' })).resolves.toEqual({
      decision: 'approved_for_session',
    });
    await expect(handler.handleToolCall('sf-outline', 'view_file_outline', { AbsolutePath: 'Makefile' })).resolves.toEqual({
      decision: 'approved_for_session',
    });
    await expect(handler.handleToolCall('sf-listdir', 'list_dir', { DirectoryPath: '.' })).resolves.toEqual({
      decision: 'approved_for_session',
    });
  });

  it('allows a run that only looks no MCP tool but the search PiggerCode offers it, whatever else is trusted elsewhere', async () => {
    const decide = async (toolName: string, sharedFolderSearch: boolean) =>
      (await createExecutionRunPermissionHandler({ permissionMode: 'read_only', sharedFolderReadOnly: true, sharedFolderSearch })
        .handleToolCall('call', toolName, {})).decision;

    for (const tool of ['mcp__piggercode_search__search_text', 'mcp__piggercode_search__find_files']) {
      expect(await decide(tool, true), tool).toBe('approved_for_session');
      expect(await decide(tool, false), tool).toBe('denied');
    }
    for (const tool of ['mcp__piggercode_search__delete_file', 'mcp__other__search_text', 'mcp__piggercode__change_title', 'mcp__piggercode__think']) {
      expect(await decide(tool, true), tool).toBe('denied');
    }
  });

  it('evaluates isSharedFolderReadOnlyExecutionRun from mode and injected shared-folder predicate', async () => {
    const { isSharedFolderReadOnlyExecutionRun } = await import('@/agent/executionRuns/policy/executionRunPermissionDecision');
    expect(
      isSharedFolderReadOnlyExecutionRun({
        cwd: '/home/user/code/repo',
        permissionMode: 'read-only',
        inSharedFolder: (p) => p.startsWith('/home/user/code'),
      }),
    ).toBe(true);
    expect(
      isSharedFolderReadOnlyExecutionRun({
        cwd: '/home/user/code/repo',
        permissionMode: 'safe-yolo',
        inSharedFolder: () => true,
      }),
    ).toBe(false);
    expect(
      isSharedFolderReadOnlyExecutionRun({
        cwd: '/tmp/local-repo',
        permissionMode: 'read-only',
        inSharedFolder: () => false,
      }),
    ).toBe(false);
  });
});
