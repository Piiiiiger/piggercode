import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Credentials } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';

const SESSION_ID = 'sess-earlier-voice';

const credentials: Credentials = {
  token: 'token-1',
  encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
};

type Answer = Readonly<{ status: number; body: unknown }>;

const session: Answer = {
  status: 200,
  body: {
    session: {
      id: SESSION_ID,
      seq: 2,
      createdAt: 1,
      updatedAt: 2,
      active: false,
      activeAt: 0,
      archivedAt: null,
      encryptionMode: 'plain',
      metadata: JSON.stringify({ flavor: 'claude', path: '/tmp/project' }),
      metadataVersion: 0,
      agentState: null,
      agentStateVersion: 0,
      pendingCount: 0,
      pendingVersion: 0,
      dataEncryptionKey: null,
      share: null,
    },
  },
};

function voiceTurn(seq: number, epoch: number, role: 'user' | 'assistant', text: string) {
  return {
    seq,
    createdAt: seq * 1_000,
    content: {
      t: 'plain',
      v: {
        role: role === 'user' ? 'user' : 'agent',
        content: { type: 'text', text },
        meta: {
          happier: {
            kind: 'voice_agent_turn.v1',
            payload: { v: 1, epoch, role, voiceAgentId: 'voice-agent-1', ts: seq * 1_000 },
          },
        },
      },
    },
  };
}

describe('resolveReplaySeedDraft', () => {
  let server: Server | null = null;
  let homeDir = '';
  let envScope = createEnvKeyScope(['PIGGERCODE_SERVER_URL', 'PIGGERCODE_WEBAPP_URL', 'PIGGERCODE_HOME_DIR']);

  beforeEach(async () => {
    envScope = createEnvKeyScope(['PIGGERCODE_SERVER_URL', 'PIGGERCODE_WEBAPP_URL', 'PIGGERCODE_HOME_DIR']);
    homeDir = await createTempDir('happier-cli-replay-seed-');
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => (error ? reject(error) : resolve()));
      });
    }
    server = null;
    if (homeDir) {
      await removeTempDir(homeDir);
    }
    envScope.restore();
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
  });

  async function resolveSeed(relay: Readonly<{ session: Answer; messages: Answer }>): Promise<string | null> {
    server = createServer((req, res) => {
      const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
      const answer: Answer = pathname === `/v2/sessions/${SESSION_ID}`
        ? relay.session
        : pathname === `/v1/sessions/${SESSION_ID}/messages`
          ? relay.messages
          : { status: 404, body: {} };
      res.statusCode = answer.status;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(answer.body));
    });
    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Failed to resolve test server address');

    envScope.patch({
      PIGGERCODE_SERVER_URL: `http://127.0.0.1:${address.port}`,
      PIGGERCODE_WEBAPP_URL: 'http://127.0.0.1:3000',
      PIGGERCODE_HOME_DIR: homeDir,
    });
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { resolveReplaySeedDraft } = await import('./resolveReplaySeedDraft');
    return await resolveReplaySeedDraft({
      credentials,
      cwd: '/tmp/project',
      previousSessionId: SESSION_ID,
      transcriptEpoch: 1,
      strategy: 'recent_messages',
      recentMessagesCount: 16,
      maxSeedChars: 4_000,
      candidateLimit: 50,
    });
  }

  it('carries over the turns of the earlier voice session, and only those of the asked epoch', async () => {
    const seed = await resolveSeed({
      session,
      messages: {
        status: 200,
        body: {
          hasMore: false,
          messages: [
            voiceTurn(1, 0, 'user', 'a turn of an older epoch'),
            voiceTurn(2, 1, 'user', 'where did we stop?'),
            voiceTurn(3, 1, 'assistant', 'at the second test'),
          ],
        },
      },
    });

    expect(seed).toContain(SESSION_ID);
    expect(seed).toContain('where did we stop?');
    expect(seed).toContain('at the second test');
    expect(seed).not.toContain('a turn of an older epoch');
  });

  it('gives nothing when the earlier session has no turns to carry over', async () => {
    await expect(resolveSeed({
      session,
      messages: { status: 200, body: { hasMore: false, messages: [voiceTurn(1, 0, 'user', 'a turn of an older epoch')] } },
    })).resolves.toBeNull();
  });

  it.each([
    ['the earlier session does not exist', { session: { status: 404, body: { error: 'Session not found' } }, messages: { status: 404, body: {} } }],
    ['its messages cannot be read right now', { session, messages: { status: 500, body: { error: 'temporary failure' } } }],
  ])('gives nothing when %s', async (_name, relay) => {
    await expect(resolveSeed(relay)).resolves.toBeNull();
  });

  it('reports a refused sign-in', async () => {
    await expect(resolveSeed({ session, messages: { status: 401, body: {} } })).rejects.toMatchObject({
      name: 'HttpStatusError',
      response: { status: 401 },
      code: 'not_authenticated',
    });
  });
});
