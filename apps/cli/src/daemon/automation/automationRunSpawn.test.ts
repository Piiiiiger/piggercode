import { describe, expect, it, vi } from 'vitest';

import type { SpawnSessionOptions } from '@/rpc/handlers/registerSessionHandlers';
import { runAutomationSpawn } from './automationRunSpawn';

describe('runAutomationSpawn', () => {
  it('uses stable launch identity and explicit child-owned first-input custody', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'success' as const,
      sessionId: 'session-automation',
    }));

    await runAutomationSpawn({
      spawnSession,
      runId: 'run-new-prompt',
      firstInputText: 'Inspect this workspace.',
      template: { directory: '/tmp/happier-automation' },
    });

    const firstOptions = spawnSession.mock.calls[0]?.[0];
    expect(firstOptions).toEqual(expect.objectContaining({
      directory: '/tmp/happier-automation',
      spawnNonce: 'automation:run-new-prompt',
      pendingFirstInput: expect.objectContaining({
        text: 'Inspect this workspace.',
        localId: expect.stringMatching(/^spawn-first:/),
      }),
    }));
    expect(firstOptions).not.toHaveProperty('initialPrompt');

    await runAutomationSpawn({
      spawnSession,
      runId: 'run-new-prompt',
      firstInputText: 'Inspect this workspace.',
      template: { directory: '/tmp/happier-automation' },
    });
    expect(spawnSession.mock.calls[1]?.[0].pendingFirstInput).toEqual(firstOptions?.pendingFirstInput);
  });

  it('does not create an empty first-input handoff', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({
      type: 'success' as const,
      sessionId: 'session-automation',
    }));

    await runAutomationSpawn({
      spawnSession,
      runId: 'run-without-prompt',
      firstInputText: '   ',
      template: { directory: '/tmp/happier-automation' },
    });

    expect(spawnSession.mock.calls[0]?.[0]).not.toHaveProperty('pendingFirstInput');
  });

  it('starts nothing for a run without an id: two such runs would share one start', async () => {
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({ type: 'success' as const, sessionId: 'session-automation' }));
    await expect(runAutomationSpawn({ spawnSession, runId: '  ', template: { directory: '/tmp/happier-automation' } }))
      .resolves.toMatchObject({ type: 'error', errorCode: 'INVALID_REQUEST' });
    expect(spawnSession).not.toHaveBeenCalled();
  });
});
