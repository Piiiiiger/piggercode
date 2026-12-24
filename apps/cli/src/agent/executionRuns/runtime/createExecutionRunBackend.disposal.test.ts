import { expect, it, vi } from 'vitest';

import type { ExecutionRunBackendFactoryOptions } from '@/agent/executionRuns/registry/executionRunBackendTypes';

const appServer = vi.hoisted(() => ({
  startOrLoad: vi.fn(async () => undefined),
  sendPrompt: vi.fn(async () => undefined),
  reset: vi.fn(async () => undefined),
  getSessionId: () => 'thread_1',
}));
const sharedFolder = vi.hoisted(() => ({ answerWithPrefix: (_prefix: string): void => {} }));

vi.mock('@/backends/codex/appServer/runtime', () => ({ createCodexAppServerRuntime: () => appServer }));
vi.mock('@/integrations/folderShare/sharedFolderHealth', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/integrations/folderShare/sharedFolderHealth')>(),
  isInSharedFolder: () => true,
}));
// Reads what the computer that shares the folder allows, so it takes a moment.
vi.mock('@/agent/prompting/coding/sharedFoldersPromptBlocks', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/agent/prompting/coding/sharedFoldersPromptBlocks')>(),
  resolveReadOnlyExecutionRunSharedFoldersPrompt: () => new Promise<string>((resolve) => {
    sharedFolder.answerWithPrefix = resolve;
  }),
}));
vi.mock('@/agent/executionRuns/registry/executionRunBackendRegistry', async () => {
  const { createCodexAppServerExecutionRunBackend } = await import(
    '@/backends/codex/executionRuns/createCodexAppServerExecutionRunBackend'
  );
  return {
    getExecutionRunBackendDescriptor: () => ({
      factory: (options: ExecutionRunBackendFactoryOptions) => createCodexAppServerExecutionRunBackend({
        cwd: options.cwd,
        env: {},
        permissionMode: 'read-only',
      }),
    }),
  };
});

it('starts no agent again for a prompt that was still being prepared when the run was closed', async () => {
  const { createExecutionRunBackend } = await import('./createExecutionRunBackend');
  const backend = createExecutionRunBackend({
    cwd: '/tmp/workspace',
    backendId: 'codex',
    backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    permissionMode: 'read-only',
  });
  const { sessionId } = await backend.startSession();
  const sending = backend.sendPrompt(sessionId, 'Look around');
  await backend.dispose();

  sharedFolder.answerWithPrefix('This folder is shared.');
  await expect(sending).rejects.toThrow('Backend disposed');
  expect(appServer.startOrLoad).toHaveBeenCalledTimes(1);
  expect(appServer.sendPrompt).not.toHaveBeenCalled();
});
