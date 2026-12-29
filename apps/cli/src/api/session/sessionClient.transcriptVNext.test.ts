import { describe, expect, it, vi } from 'vitest';

import { createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import {
  type ApiSessionSocketStub,
  createApiSessionSocketStub,
  flushApiSessionClientMessageCommitQueue,
} from '@/testkit/backends/apiSessionSocketHarness';

type ClientWithQueuedCommits = {
  messageCommitQueueTail: Promise<void>;
};

async function flushQueuedCommits(client: ClientWithQueuedCommits): Promise<void> {
  await flushApiSessionClientMessageCommitQueue(client);
}

let sessionSocketStub: ApiSessionSocketStub | null = null;
let userSocketStub: ApiSessionSocketStub | null = null;

vi.mock('./sockets', () => ({
  createUserScopedSocket: () => {
    if (!userSocketStub) throw new Error('Missing user socket stub');
    return userSocketStub as any;
  },
}));

vi.mock('./connection/createSessionSocketTransport', () => ({
  createSessionSocketTransport: () => {
    if (!sessionSocketStub) throw new Error('Missing session socket stub');
    return {
      socket: sessionSocketStub as any,
      transport: {
        connect: async () => {},
        disconnect: async () => {},
        destroy: async () => {},
        isConnected: () => sessionSocketStub?.connected === true,
        onConnected: () => () => {},
        onDisconnected: () => () => {},
        onError: () => () => {},
      },
    };
  },
}));

vi.mock('@piggercode/connection-supervisor', () => ({
  DEFAULT_MANAGED_CONNECTION_POLICY: {},
  createManagedConnectionSupervisor: (params: { createTransport: () => unknown; onConnected?: () => Promise<void> | void }) => ({
    start: async () => {
      params.createTransport();
      await params.onConnected?.();
    },
    getState: () => ({ phase: 'online' }),
    reportProbeResult: () => {},
    stop: async () => {},
  }),
}));

describe('ApiSessionClient transcript vNext transport', () => {
  it('stamps ACP assistant prose as agent', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'l1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    client.sendAgentMessage('codex' as any, { type: 'message', message: 'hello' } as any, { localId: 'acp-message-1' });

    await flushQueuedCommits(client as unknown as ClientWithQueuedCommits);

    expect(sessionSocketStub.emitWithAck).toHaveBeenCalledWith(
      'message',
      expect.objectContaining({
        localId: 'acp-message-1',
        messageRole: 'agent',
      }),
    );
  });

  it('stamps ACP tool and lifecycle records as event', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'l1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    client.sendAgentMessage('codex' as any, { type: 'thinking', text: 'working' } as any, { localId: 'thinking-1' });
    client.sendAgentMessage('codex' as any, { type: 'reasoning', message: 'because' } as any, { localId: 'reasoning-1' });
    client.sendAgentMessage('codex' as any, { type: 'tool-call', callId: 'call-1', name: 'Read', input: {}, id: 'tool-1' } as any, { localId: 'tool-call-1' });
    client.sendAgentMessage('codex' as any, { type: 'tool-result', callId: 'call-1', output: 'ok', id: 'tool-result-1' } as any, { localId: 'tool-result-1' });
    client.sendAgentMessage('codex' as any, { type: 'token_count', tokens: { total: 1 } } as any, { localId: 'usage-1' });
    client.sendAgentMessage('codex' as any, { type: 'task_complete', id: 'turn-1' } as any, { localId: 'lifecycle-1' });

    await flushQueuedCommits(client as unknown as ClientWithQueuedCommits);

    const messageCalls = sessionSocketStub.emitWithAck.mock.calls.filter((call) => call[0] === 'message');
    for (const localId of ['thinking-1', 'reasoning-1', 'tool-call-1', 'tool-result-1', 'usage-1', 'lifecycle-1']) {
      expect(messageCalls).toContainEqual([
        'message',
        expect.objectContaining({
          localId,
          messageRole: 'event',
        }),
      ]);
    }
  });

  it('stamps Codex structured events as event', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'l1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    client.sendCodexMessage({ type: 'tool-call', callId: 'call-1', name: 'Read', input: {}, id: 'tool-1' });
    client.sendCodexMessage({ type: 'tool-call-result', callId: 'call-1', output: 'ok', id: 'tool-result-1' });
    client.sendCodexMessage({ type: 'token_count', tokens: { total: 1 } });

    await flushQueuedCommits(client as unknown as ClientWithQueuedCommits);

    const roles = sessionSocketStub.emitWithAck.mock.calls
      .filter((call) => call[0] === 'message')
      .map((call) => call[1]?.messageRole);
    expect(roles).toEqual(['event', 'event', 'event']);
  });

  it('stamps Codex assistant prose as agent', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'l1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    client.sendCodexMessage({ type: 'message', message: 'hello' });

    await flushQueuedCommits(client as unknown as ClientWithQueuedCommits);

    expect(sessionSocketStub.emitWithAck).toHaveBeenCalledWith(
      'message',
      expect.objectContaining({ messageRole: 'agent' }),
    );
  });

  it('stamps session events as event', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'l1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    client.sendSessionEvent({ type: 'ready' });

    await flushQueuedCommits(client as unknown as ClientWithQueuedCommits);

    expect(sessionSocketStub.emitWithAck).toHaveBeenCalledWith(
      'message',
      expect.objectContaining({ messageRole: 'event' }),
    );
  });

  it('uses a supplied session event id as the stable transcript insertion identity', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'notice-1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');
    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    client.sendSessionEvent({ type: 'message', message: 'Activity telemetry was unavailable.' }, 'notice-1');
    await flushQueuedCommits(client as unknown as ClientWithQueuedCommits);

    expect(sessionSocketStub.emitWithAck).toHaveBeenCalledWith(
      'message',
      expect.objectContaining({ localId: 'notice-1', messageRole: 'event' }),
    );
  });

  it('forwards sidechainId as plaintext metadata on durable commits', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'l1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    await client.sendAgentMessageCommitted(
      'codex' as any,
      { type: 'message', message: 'hi', sidechainId: ' sc-1\n' } as any,
      { localId: 'l1' },
    );

    const messageCalls = sessionSocketStub.emitWithAck.mock.calls.filter((call) => call[0] === 'message');
    expect(messageCalls).toEqual([[
      'message',
      expect.objectContaining({ sidechainId: ' sc-1\n' }),
    ]]);
  });

  it('does not expose transcript-draft ephemerals (legacy partial streaming removed)', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'l1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    expect((client as any).sendTranscriptDraftDelta).toBeUndefined();
  });

  it('emits live transcript stream segments on the session socket without waiting for durable ACKs', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'segment-1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    expect(client.sendAgentMessageEphemeral).toBeTypeOf('function');
    client.sendAgentMessageEphemeral(
      'codex',
      { type: 'message', message: 'Hello', sidechainId: 'sc-1' },
      {
        localId: 'segment-1',
        createdAt: 1_000,
        meta: {
          happierStreamSegmentV1: {
            v: 1,
            segmentKind: 'assistant',
            segmentLocalId: 'segment-1',
            segmentState: 'streaming',
            startedAtMs: 1_000,
            updatedAtMs: 1_025,
          },
        },
      },
    );

    expect(sessionSocketStub.emitWithAck).not.toHaveBeenCalled();
    expect(sessionSocketStub.emit).toHaveBeenCalledWith(
      'transcript-stream-segment',
      expect.objectContaining({
        sid: 's1',
        message: expect.objectContaining({
          localId: 'segment-1',
          messageRole: 'agent',
          sidechainId: 'sc-1',
          createdAt: 1_000,
          updatedAt: 1_025,
          content: {
            t: 'plain',
            v: expect.objectContaining({
              role: 'agent',
              content: {
                type: 'acp',
                provider: 'codex',
                data: { type: 'message', message: 'Hello', sidechainId: 'sc-1' },
              },
            }),
          },
        }),
      }),
    );
  });

  it('stamps ephemeral thinking stream segments as event', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'segment-1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    client.sendAgentMessageEphemeral(
      'codex',
      { type: 'thinking', text: 'Working' },
      {
        localId: 'thinking-segment-1',
        createdAt: 1_000,
        meta: {
          happierStreamSegmentV1: {
            v: 1,
            segmentKind: 'thinking',
            segmentLocalId: 'thinking-segment-1',
            segmentState: 'streaming',
            startedAtMs: 1_000,
            updatedAtMs: 1_025,
          },
        },
      },
    );

    expect(sessionSocketStub.emitWithAck).not.toHaveBeenCalled();
    expect(sessionSocketStub.emit).toHaveBeenCalledWith(
      'transcript-stream-segment',
      expect.objectContaining({
        message: expect.objectContaining({
          localId: 'thinking-segment-1',
          messageRole: 'event',
        }),
      }),
    );
  });

  it('stamps durable thinking stream snapshots as event', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'thinking-segment-1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    await client.sendAgentMessageCommitted(
      'codex',
      { type: 'thinking', text: 'Working' },
      { localId: 'thinking-segment-1' },
    );

    expect(sessionSocketStub.emitWithAck).toHaveBeenCalledWith(
      'message',
      expect.objectContaining({
        localId: 'thinking-segment-1',
        messageRole: 'event',
      }),
    );
  });

  it('does not emit an ephemeral stream segment updatedAt earlier than createdAt', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'segment-1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(500);

    try {
      const { ApiSessionClient } = await import('./sessionClient');

      const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
      client.sendAgentMessageEphemeral(
        'codex',
        { type: 'message', message: 'Hello' },
        {
          localId: 'segment-1',
          createdAt: 1_000,
        },
      );

      expect(sessionSocketStub.emit).toHaveBeenCalledWith(
        'transcript-stream-segment',
        expect.objectContaining({
          message: expect.objectContaining({
            createdAt: 1_000,
            updatedAt: 1_000,
          }),
        }),
      );
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('includes the live-stream tick on transcript-stream-segment snapshot emissions when provided', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'segment-1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    client.sendAgentMessageEphemeral(
      'codex',
      { type: 'message', message: 'Hello' },
      { localId: 'segment-1', createdAt: 1_000, tick: 5 },
    );

    expect(sessionSocketStub.emit).toHaveBeenCalledWith(
      'transcript-stream-segment',
      expect.objectContaining({
        sid: 's1',
        message: expect.objectContaining({
          localId: 'segment-1',
          tick: 5,
        }),
      }),
    );
  });

  it('emits transcript-stream-segment-delta ticks carrying only the appended text', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'segment-1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    expect(client.sendAgentMessageEphemeralDelta).toBeTypeOf('function');
    client.sendAgentMessageEphemeralDelta(
      'codex',
      { type: 'message', message: ' world', sidechainId: 'sc-1' },
      {
        localId: 'segment-1',
        tick: 2,
        baseLength: 5,
        createdAt: 1_000,
        updatedAt: 1_040,
        meta: {
          happierStreamSegmentV1: {
            v: 1,
            segmentKind: 'assistant',
            segmentLocalId: 'segment-1',
            segmentState: 'streaming',
            startedAtMs: 1_000,
            updatedAtMs: 1_040,
          },
        },
      },
    );

    expect(sessionSocketStub.emitWithAck).not.toHaveBeenCalled();
    expect(sessionSocketStub.emit).toHaveBeenCalledWith(
      'transcript-stream-segment-delta',
      expect.objectContaining({
        sid: 's1',
        message: expect.objectContaining({
          localId: 'segment-1',
          messageRole: 'agent',
          sidechainId: 'sc-1',
          tick: 2,
          baseLength: 5,
          createdAt: 1_000,
          updatedAt: 1_040,
          content: {
            t: 'plain',
            v: expect.objectContaining({
              role: 'agent',
              content: {
                type: 'acp',
                provider: 'codex',
                data: { type: 'message', message: ' world', sidechainId: 'sc-1' },
              },
            }),
          },
        }),
      }),
    );
  });

  it('does not emit transcript-stream-segment-delta while the socket is disconnected', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: false, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: false, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    client.sendAgentMessageEphemeralDelta(
      'codex',
      { type: 'message', message: 'delta' },
      { localId: 'segment-1', tick: 2, baseLength: 5, createdAt: 1_000 },
    );

    expect(sessionSocketStub.emit).not.toHaveBeenCalledWith(
      'transcript-stream-segment-delta',
      expect.anything(),
    );
  });

  it('advances the ephemeral stream connection epoch on every socket connect', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'l1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    await Promise.resolve();
    await Promise.resolve();

    const initialEpoch = client.getEphemeralStreamConnectionEpoch();
    expect(initialEpoch).toBeGreaterThanOrEqual(1);

    // Boundary mock: the mocked connection supervisor invokes onConnected on every start().
    await (client as unknown as { sessionConnectionSupervisor: { start: () => Promise<void> } }).sessionConnectionSupervisor.start();

    expect(client.getEphemeralStreamConnectionEpoch()).toBe(initialEpoch + 1);
  });

  it('clears materialized localId state when a durable stream checkpoint arrives as message-updated', async () => {
    vi.resetModules();
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'segment-1', didWrite: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    await client.sendAgentMessageCommitted(
      'codex' as any,
      { type: 'message', message: 'Hello' } as any,
      { localId: 'segment-1' },
    );

    expect((client as any).committedLocalIdsAwaitingEcho.has('segment-1')).toBe(true);

    const updateHandler = sessionSocketStub.getHandler('update');
    expect(updateHandler).toBeTypeOf('function');

    updateHandler?.({
      id: 'u2',
      seq: 2,
      createdAt: 2_000,
      body: {
        t: 'message-updated',
        sid: 's1',
        message: {
          id: 'm1',
          seq: 1,
          localId: 'segment-1',
          createdAt: 1_000,
          updatedAt: 2_000,
          content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Hello world' }, meta: {} } },
        },
      },
    });

    expect((client as any).committedLocalIdsAwaitingEcho.has('segment-1')).toBe(false);
  });
});
