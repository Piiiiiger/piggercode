import { describe, expect, it, vi } from 'vitest';

const spawnDaemonSession = vi.hoisted(() => vi.fn());

vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/daemon/controlClient')>()),
  spawnDaemonSession,
}));

import { createCliActionDeps } from './createCliActionDeps';

describe('createCliActionDeps session.spawn_new', () => {
  it('refuses to start a session from the messages of another one, rather than one without them', async () => {
    const deps = createCliActionDeps({
      token: 'token',
      credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } },
      sessionId: 'sess_1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'legacy' },
      mode: 'plain',
      rawSession: { metadata: {} },
    } as any);

    await expect(deps.sessionSpawnNew({
      directory: '/repo',
      agentId: 'claude',
      sourceContext: { v: 1, kind: 'session_replay', sourceSessionId: 'sess_source', forkPoint: { type: 'latest' } },
    })).resolves.toEqual({
      type: 'error',
      errorCode: 'unsupported',
      errorMessage: expect.stringContaining('messages of another session'),
    });
    expect(spawnDaemonSession).not.toHaveBeenCalled();
  });
});
