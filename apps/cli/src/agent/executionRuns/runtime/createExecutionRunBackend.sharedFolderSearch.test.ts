import { beforeEach, expect, it, vi } from 'vitest';

import type { AgentBackend } from '@/agent/core/AgentBackend';
import type { ExecutionRunBackendFactoryOptions } from '@/agent/executionRuns/registry/executionRunBackendTypes';

const agent = vi.hoisted(() => ({
  shared: true,
  given: null as ExecutionRunBackendFactoryOptions | null,
  prompts: [] as string[],
}));

// Whether a folder is another computer's: the mount table of this machine.
vi.mock('@/integrations/folderShare/sharedFolderHealth', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/integrations/folderShare/sharedFolderHealth')>(),
  isInSharedFolder: () => agent.shared,
}));
// The agent's program.
vi.mock('@/agent/executionRuns/registry/executionRunBackendRegistry', () => ({
  getExecutionRunBackendDescriptor: () => ({
    factory: (options: ExecutionRunBackendFactoryOptions): AgentBackend => {
      agent.given = options;
      return {
        startSession: async () => ({ sessionId: 'session' }),
        sendPrompt: async (_sessionId: string, prompt: string) => void agent.prompts.push(prompt),
        cancel: async () => {},
        onMessage: () => {},
        dispose: async () => {},
      };
    },
  }),
}));

const { createExecutionRunBackend } = await import('./createExecutionRunBackend');

type Options = Partial<Parameters<typeof createExecutionRunBackend>[0]>;

function start(options: Options = {}) {
  const backend = createExecutionRunBackend({ cwd: '/tmp', backendId: 'claude', permissionMode: 'read_only', ...options });
  return { backend, offer: agent.given?.sharedFolderSearch };
}

beforeEach(() => {
  agent.shared = true;
  agent.prompts.length = 0;
});

it('offers a run that may only look in a shared folder a search, tells it about it, and ends it with the run', async () => {
  const { backend, offer } = start();
  const url = await offer!.start(async () => ({ forbidden: [] }));
  const ask = () => agent.given!.permissionHandler.handleToolCall('call', 'mcp__piggercode_search__search_text', {});

  expect((await fetch(url, { method: 'POST', body: '{}' })).status).not.toBe(403);
  expect(await ask()).toEqual({ decision: 'approved_for_session' });
  await backend.sendPrompt('session', 'Look around');
  expect(agent.prompts[0]).toContain('search_text');
  await backend.dispose();
  await expect(fetch(url, { method: 'POST', body: '{}' })).rejects.toThrow();
});

it('says nothing about a search that the agent was not given', async () => {
  const { backend } = start();
  await backend.sendPrompt('session', 'Look around');

  expect(agent.prompts[0]).toContain('This run cannot search');
  await backend.dispose();
});

it.each<Readonly<{ title: string; options?: Options; shared?: boolean }>>([
  { title: 'works in a folder of this machine', shared: false },
  { title: 'may change files', options: { permissionMode: 'safe-yolo' } },
  { title: 'has no tools', options: { permissionMode: 'no_tools' } },
  { title: 'is told everything in its prompt', options: { start: { standsAlone: true } } },
])('offers no search to a run that $title', async ({ options, shared = true }) => {
  agent.shared = shared;
  const { backend, offer } = start(options);

  expect(offer).toBeUndefined();
  if (options?.permissionMode !== 'safe-yolo') {
    expect(await agent.given!.permissionHandler.handleToolCall('call', 'mcp__piggercode_search__search_text', {})).toEqual({ decision: 'denied' });
  }
  await backend.dispose();
});
