import { describe, expect, it, vi } from 'vitest';

import { createExecutionRunPermissionHandler } from './createExecutionRunBackend';

describe('createExecutionRunPermissionHandler', () => {
  it('auto-approves write-like ACP tools for safe-yolo execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      backendId: 'codex',
      permissionMode: 'safe-yolo',
    });

    await expect(handler.handleToolCall('tool-1', 'bash', { command: 'bash -lc "echo hi"' })).resolves.toEqual({
      decision: 'approved_for_session',
    });
  });

  it('denies write-like ACP tools for read-only execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      backendId: 'codex',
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
        backendId: 'codex',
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
        backendId: 'codex',
        permissionMode,
      });

      await expect(handler.handleToolCall('tool-unavailable', 'bash', { command: 'echo write' })).rejects.toMatchObject({
        executionRunErrorCode: 'execution_run_interaction_unavailable',
      });
    },
  );

  it('auto-approves read-like ACP tools for read-only execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      backendId: 'codex',
      permissionMode: 'read_only',
    });

    await expect(handler.handleToolCall('tool-3', 'read', { path: 'README.md' })).resolves.toEqual({
      decision: 'approved_for_session',
    });
  });

  it('denies unknown, external MCP, and safe-name substring collisions in read-only execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      backendId: 'codex',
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

  it('allows only the curated exact git inspection commands in read-only execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      backendId: 'claude',
      permissionMode: 'read_only',
    });

    await expect(handler.handleToolCall('git-status', 'Bash', { command: 'git status' })).resolves.toEqual({
      decision: 'approved_for_session',
    });
    await expect(handler.handleToolCall('git-prefix', 'Bash', { command: 'PATH=/tmp/evil git status' })).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('git-args', 'Bash', { command: 'git status --porcelain' })).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('git-compound', 'Bash', { command: 'git status && id' })).resolves.toEqual({
      decision: 'denied',
    });
  });

  it('denies all ACP tools for no_tools execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      backendId: 'codex',
      permissionMode: 'no_tools',
    });

    await expect(handler.handleToolCall('tool-4', 'read', { path: 'README.md' })).resolves.toEqual({
      decision: 'denied',
    });
  });

  it('still auto-approves session_title_set for no_tools execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      backendId: 'codex',
      permissionMode: 'no_tools',
    });

    await expect(handler.handleToolCall('tool-5', 'session_title_set', {})).resolves.toEqual({
      decision: 'approved_for_session',
    });
  });

  it('denies git shell inspection, grep, search, and glob when sharedFolderReadOnly is enabled while keeping direct file reads approved', async () => {
    const handler = createExecutionRunPermissionHandler({
      backendId: 'agy',
      permissionMode: 'read-only',
      sharedFolderReadOnly: true,
    } as any);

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
