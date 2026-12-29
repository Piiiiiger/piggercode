import { spawnSync } from 'node:child_process';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Credentials } from '@/persistence';
import type { TrackedSession } from '@/daemon/types';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { createHttpStatusError } from '@/api/client/httpStatusError';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

import { findConversationHolder } from './findConversationHolder';

// The relay is the only thing replaced: which processes run is asked of the operating system.
vi.mock('@/session/transport/http/sessionsHttp', () => ({ fetchSessionByIdCompat: vi.fn() }));

const CREDENTIALS: Credentials = { token: 't', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } };
const RUNNING = process.pid;

function claudeSession(overrides: Partial<TrackedSession> = {}): TrackedSession {
  return {
    startedBy: 'daemon',
    pid: RUNNING,
    happySessionId: 'sess-other',
    vendorResumeId: 'started-with',
    spawnOptions: { directory: '/tmp', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, resume: 'started-with' },
    ...overrides,
  };
}

function atRelay(metadata: Record<string, unknown> | string) {
  return createSessionRecordFixture({
    id: 'sess-other', encryptionMode: 'plain', dataEncryptionKey: null,
    metadata: typeof metadata === 'string' ? metadata : JSON.stringify(metadata),
  });
}

const holderOf = async (
  conversationId: string,
  trackedSessions: readonly TrackedSession[] = [claudeSession()],
  openingSessionId: string | undefined = 'sess-to-open',
) => await findConversationHolder({ conversationId, agentId: 'claude', openingSessionId, trackedSessions, credentials: CREDENTIALS });

describe('findConversationHolder', () => {
  beforeEach(() => {
    vi.mocked(fetchSessionByIdCompat).mockReset();
  });

  it('looks at the conversation a running session shows now, not at the one it started with', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValue(atRelay({ flavor: 'claude', claudeSessionId: 'shown-now' }));

    expect(await holderOf('shown-now')).toEqual({ kind: 'session', sessionId: 'sess-other' });
    expect(await holderOf('started-with')).toEqual({ kind: 'none' });
  });

  it('goes by the conversation a session started with while its metadata name none yet', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValue(atRelay({ flavor: 'claude' }));

    expect(await holderOf('started-with')).toEqual({ kind: 'session', sessionId: 'sess-other' });
    expect(await holderOf('shown-now')).toEqual({ kind: 'none' });
  });

  it.each([
    ['cannot be reached', () => { throw new Error('connect ECONNREFUSED'); }],
    ['refuses the login', () => { throw createHttpStatusError(401, 'Unauthorized (401)', 'not_authenticated'); }],
    ['has metadata this computer cannot read', () => atRelay('not readable')],
  ])('cannot tell where the session moved to while the relay %s', async (_state, answer) => {
    vi.mocked(fetchSessionByIdCompat).mockImplementation(async () => answer());

    expect(await holderOf('shown-now')).toEqual({ kind: 'unknown', sessionId: 'sess-other' });
    expect(await holderOf('started-with')).toEqual({ kind: 'started-with', sessionId: 'sess-other' });
  });

  it('says of a session that was deleted for good that nobody will ever tell where it went', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValue(null);

    expect(await holderOf('shown-now')).toEqual({ kind: 'gone', sessionId: 'sess-other' });
    expect(await holderOf('started-with')).toEqual({ kind: 'started-with', sessionId: 'sess-other' });
  });

  it('knows the conversation of a terminal that has not reported yet by its command', async () => {
    const starting = claudeSession({
      happySessionId: undefined, vendorResumeId: undefined, processCommand: 'piggercode claude --resume started-with',
      spawnOptions: { directory: '/tmp', backendTarget: { kind: 'builtInAgent', agentId: 'claude' } },
    });

    expect(await holderOf('started-with', [starting])).toEqual({ kind: 'session', sessionId: null });
    expect(await holderOf('shown-now', [starting])).toEqual({ kind: 'none' });
    expect(fetchSessionByIdCompat).not.toHaveBeenCalled();
  });

  it('leaves out the session that is being opened, other agents and sessions whose process is gone', async () => {
    vi.mocked(fetchSessionByIdCompat).mockRejectedValue(new Error('connect ECONNREFUSED'));
    const ended = spawnSync(process.execPath, ['-e', '']).pid;

    expect(await holderOf('started-with', [
      claudeSession({ happySessionId: 'sess-to-open' }),
      claudeSession({ spawnOptions: { directory: '/tmp', backendTarget: { kind: 'builtInAgent', agentId: 'codex' } } }),
      claudeSession({ pid: ended }),
    ])).toEqual({ kind: 'none' });
  });

  it('counts every session when none is to open the conversation', async () => {
    vi.mocked(fetchSessionByIdCompat).mockResolvedValue(atRelay({ flavor: 'claude', claudeSessionId: 'shown-now' }));

    expect(await holderOf('shown-now', [claudeSession({ happySessionId: 'sess-to-open' })], ''))
      .toEqual({ kind: 'session', sessionId: 'sess-to-open' });
  });

  it('names the session about which most is known', async () => {
    vi.mocked(fetchSessionByIdCompat).mockImplementation(async ({ sessionId }) => {
      if (sessionId === 'sess-gone') return null;
      if (sessionId === 'sess-unreadable') throw new Error('connect ECONNREFUSED');
      return atRelay({ flavor: 'claude', claudeSessionId: 'shown-now' });
    });
    const gone = claudeSession({ happySessionId: 'sess-gone' });
    const unreadable = claudeSession({ happySessionId: 'sess-unreadable' });
    const startedWithIt = claudeSession({ happySessionId: 'sess-unreadable', vendorResumeId: 'shown-now' });

    expect(await holderOf('shown-now', [gone, unreadable])).toEqual({ kind: 'unknown', sessionId: 'sess-unreadable' });
    expect(await holderOf('shown-now', [gone, unreadable, startedWithIt])).toEqual({ kind: 'started-with', sessionId: 'sess-unreadable' });
    expect(await holderOf('shown-now', [startedWithIt, claudeSession()])).toEqual({ kind: 'session', sessionId: 'sess-other' });
  });
});
