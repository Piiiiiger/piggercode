import { describe, expect, it, vi } from 'vitest';
import fastify from 'fastify';

import { createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import {
  type ApiSessionSocketStub,
  createApiSessionSocketStub,
} from '@/testkit/backends/apiSessionSocketHarness';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';

type Ack = { ok: true; id: string; seq: number; localId: string; didWrite?: boolean };

type CommittedUserMessageSeqApi = {
  getCommittedUserMessageSeq: (localId: string) => number | null;
  waitForCommittedUserMessageSeq: (
    localId: string,
    opts?: { timeoutMs?: number },
  ) => Promise<number | null>;
};

type DelayedSocketStub = ApiSessionSocketStub & {
  state: {
    maxInFlight: number;
    inFlight: number;
    pendingResolvers: Array<(ack: Ack) => void>;
  };
  resolveNext: (ack: Ack) => void;
};

function createDelayedSocketStub(): DelayedSocketStub {
  const state = {
    maxInFlight: 0,
    inFlight: 0,
    pendingResolvers: [] as Array<(ack: Ack) => void>,
  };

  return Object.assign(
    createApiSessionSocketStub({
      connected: true,
      emitWithAck: async (event: string) => {
        if (event !== 'message') {
          return { ok: true };
        }

        state.inFlight += 1;
        state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);

        return new Promise((resolve) => {
          state.pendingResolvers.push((ack) => {
            state.inFlight -= 1;
            resolve(ack);
          });
        });
      },
    }),
    {
      state,
      resolveNext: (ack: Ack) => {
        const next = state.pendingResolvers.shift();
        if (!next) {
          throw new Error('No pending socket ack resolver');
        }
        next(ack);
      },
    },
  );
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(count = 5): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await Promise.resolve();
  }
}

function expectCommittedUserMessageSeqApi(client: unknown): asserts client is CommittedUserMessageSeqApi {
  expect(typeof (client as Partial<CommittedUserMessageSeqApi>).getCommittedUserMessageSeq).toBe('function');
  expect(typeof (client as Partial<CommittedUserMessageSeqApi>).waitForCommittedUserMessageSeq).toBe('function');
}

let sessionSocketStub: ApiSessionSocketStub | null = null;
let userSocketStub: ApiSessionSocketStub | null = null;
let supervisorStartCount = 0;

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
      supervisorStartCount += 1;
      params.createTransport();
      await params.onConnected?.();
    },
    getState: () => ({ phase: 'online' }),
    stop: async () => {},
  }),
}));

describe('ApiSessionClient message commit queue', () => {
  it('persists turn_failed as failed session turn runtime state', async () => {
    vi.resetModules();
    const runtimeStateUpdates: unknown[] = [];
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emitWithAck: async (event: string, payload: any) => {
        if (event === 'session-turn-mutation') {
          runtimeStateUpdates.push(payload);
          return { ok: true };
        }
        return { ok: true, id: 'm1', seq: 1, localId: payload?.localId ?? 'l1' };
      },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));

    client.sendAgentMessage('codex' as any, { type: 'task_started', id: 'turn-1' } as any);
    client.sendAgentMessage('codex' as any, {
      type: 'turn_failed',
      id: 'turn-1',
      issue: {
        v: 1,
        scope: 'primary_session',
        status: 'failed',
        code: 'codex_idle_without_terminal_assistant',
        source: 'stream_error',
        occurredAt: 123,
        provider: 'codex',
        providerTurnId: 'turn-1',
        sanitizedPreview: 'Codex became idle without producing a completed assistant message.',
      },
    } as any);

    await expect.poll(() => runtimeStateUpdates).toEqual([
      expect.objectContaining({
        provider: 'codex',
        providerTurnId: 'turn-1',
        action: 'begin',
        turnId: expect.any(String),
      }),
      expect.objectContaining({
        provider: 'codex',
        providerTurnId: 'turn-1',
        action: 'fail',
        turnId: expect.any(String),
        issue: expect.objectContaining({
          status: 'failed',
          code: 'codex_idle_without_terminal_assistant',
          providerTurnId: 'turn-1',
        }),
      }),
    ]);
    expect((runtimeStateUpdates[0] as { turnId?: unknown }).turnId).not.toBe('turn-1');
    expect((runtimeStateUpdates[1] as { turnId?: unknown }).turnId).toBe((runtimeStateUpdates[0] as { turnId?: unknown }).turnId);
    await client.close();
  });

  it('leaves reconnect timing with an already-active supervisor when message commits queue while disconnected', async () => {
    vi.resetModules();
    supervisorStartCount = 0;
    sessionSocketStub = createApiSessionSocketStub({
      connected: false,
      emitWithAck: async () => {
        throw new Error('socket emit should not be reached while disconnected');
      },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));

    await expect.poll(() => supervisorStartCount).toBeGreaterThan(0);
    await flushMicrotasks();
    supervisorStartCount = 0;

    client.sendAgentMessage('claude' as any, { type: 'message', message: 'FAKE_CLAUDE_OK_2' } as any);

    await flushMicrotasks();
    expect(supervisorStartCount).toBe(0);
  });

  it('redacts socket commit errors before logging', async () => {
    vi.resetModules();
    supervisorStartCount = 0;
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emitWithAck: async () => {
        throw new Error(
          'ack failed for https://alice:SUPER_SECRET_PASSWORD@api.example.test/v1/messages?token=secret Authorization: Bearer SOCKET_SECRET',
        );
      },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { logger: runtimeLogger } = await import('@/ui/logger');
    const debugSpy = vi.spyOn(runtimeLogger, 'debug').mockImplementation(() => {});

    try {
      const { ApiSessionClient } = await import('./sessionClient');
      const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));

      client.sendAgentMessage('claude' as any, { type: 'message', message: 'hello' } as any, { localId: 'log-redaction-1' });

      await expect.poll(() => debugSpy.mock.calls.some(([message]) =>
        message === '[SOCKET] Persisted transcript commit ack failed'
      )).toBe(true);
      const [, logged] = debugSpy.mock.calls.find(([message]) =>
        message === '[SOCKET] Persisted transcript commit ack failed'
      ) ?? [];
      expect(logged).toEqual(expect.objectContaining({
        error: expect.objectContaining({
          name: 'Error',
          message: 'ack failed for https://api.example.test/v1/messages Authorization: <redacted>',
        }),
      }));
      expect(JSON.stringify(logged)).not.toContain('SUPER_SECRET_PASSWORD');
      expect(JSON.stringify(logged)).not.toContain('token=secret');
      expect(JSON.stringify(logged)).not.toContain('SOCKET_SECRET');
      expect(JSON.stringify(logged)).not.toContain('stack');
      await client.close();
    } finally {
      debugSpy.mockRestore();
    }
  });

  it('redacts usage report errors before logging', async () => {
    vi.resetModules();
    supervisorStartCount = 0;
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emit: (event: string) => {
        if (event === 'usage-report') {
          throw new Error(
            'usage failed for https://alice:SUPER_SECRET_PASSWORD@api.example.test/v1/usage?token=secret Authorization: Bearer USAGE_SECRET',
          );
        }
      },
      emitWithAck: async (_event: string, payload: any) => {
        return { ok: true, id: 'm1', seq: 1, localId: payload?.localId ?? 'l1' };
      },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { logger: runtimeLogger } = await import('@/ui/logger');
    const debugSpy = vi.spyOn(runtimeLogger, 'debug').mockImplementation(() => {});

    try {
      const { ApiSessionClient } = await import('./sessionClient');
      const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));

      client.sendAgentMessage('codex' as any, { type: 'token_count', tokens: { total: 1 } } as any, { localId: 'usage-redaction-1' });

      await expect.poll(() => debugSpy.mock.calls.some(([message]) =>
        message === '[SOCKET] Failed to send token_count usage report (non-fatal)'
      )).toBe(true);
      const [, logged] = debugSpy.mock.calls.find(([message]) =>
        message === '[SOCKET] Failed to send token_count usage report (non-fatal)'
      ) ?? [];
      expect(logged).toEqual(expect.objectContaining({
        name: 'Error',
        message: 'usage failed for https://api.example.test/v1/usage Authorization: <redacted>',
      }));
      expect(JSON.stringify(logged)).not.toContain('SUPER_SECRET_PASSWORD');
      expect(JSON.stringify(logged)).not.toContain('token=secret');
      expect(JSON.stringify(logged)).not.toContain('USAGE_SECRET');
      expect(JSON.stringify(logged)).not.toContain('stack');
      await client.close();
    } finally {
      debugSpy.mockRestore();
    }
  });

  it('preserves computed event roles for queued reconnect commits', async () => {
    vi.resetModules();
    supervisorStartCount = 0;
    sessionSocketStub = createApiSessionSocketStub({
      connected: false,
      emit: (event: string, args: unknown[]) => {
        if (event === 'ping') {
          const callback = args[0];
          if (typeof callback === 'function') callback();
        }
      },
      emitWithAck: async (_event: string, payload: any) => {
        return { ok: true, id: 'm1', seq: 1, localId: payload?.localId ?? 'l1' };
      },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    client.sendAgentMessage('codex' as any, { type: 'turn_failed', id: 'turn-1' } as any, { localId: 'queued-event-1' });

    await expect.poll(() => (client as any).queuedDisconnectedSessionMessages.get('queued-event-1')?.messageRole).toBe('event');

    sessionSocketStub.connected = true;
    await (client as any).flushQueuedSessionMessagesOnReconnect();
    await client.flush();

    expect(sessionSocketStub.emitWithAck).toHaveBeenCalledWith(
      'message',
      expect.objectContaining({
        localId: 'queued-event-1',
        messageRole: 'event',
      }),
    );
    await client.close();
  });

  it('keeps best-effort commits paced while required commits bypass their ack backlog', async () => {
    vi.resetModules();
    supervisorStartCount = 0;
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    const firstBestEffort = createDeferred<void>();
    const secondBestEffort = createDeferred<void>();
    const required = createDeferred<void>();
    const dispatched: string[] = [];
    const enqueue = (client as unknown as {
      enqueueMessageCommit: (
        delivery: 'best-effort' | 'required',
        context: { operation: string; details: { requireCommit: boolean } },
        fn: () => Promise<void>,
      ) => Promise<void>;
    }).enqueueMessageCommit.bind(client) as (
      delivery: 'best-effort' | 'required',
      context: { operation: string; details: { requireCommit: boolean } },
      fn: () => Promise<void>,
    ) => Promise<void>;

    const firstBestEffortCommit = enqueue('best-effort', {
      operation: 'best-effort-1',
      details: { requireCommit: false },
    }, async () => {
      dispatched.push('best-effort-1');
      await firstBestEffort.promise;
    });
    const secondBestEffortCommit = enqueue('best-effort', {
      operation: 'best-effort-2',
      details: { requireCommit: false },
    }, async () => {
      dispatched.push('best-effort-2');
      await secondBestEffort.promise;
    });
    const requiredCommit = enqueue('required', {
      operation: 'required',
      details: { requireCommit: true },
    }, async () => {
      dispatched.push('required');
      await required.promise;
    });

    await vi.waitFor(() => {
      expect(dispatched).toEqual(['best-effort-1', 'required']);
    });

    firstBestEffort.resolve();
    await expect(firstBestEffortCommit).resolves.toBeUndefined();
    await vi.waitFor(() => {
      expect(dispatched).toEqual(['best-effort-1', 'required', 'best-effort-2']);
    });

    required.resolve();
    secondBestEffort.resolve();
    await expect(requiredCommit).resolves.toBeUndefined();
    await expect(secondBestEffortCommit).resolves.toBeUndefined();
  }, 60_000);

  it('serializes cumulative same-localId required snapshots without dropping the terminal update', async () => {
    vi.resetModules();
    supervisorStartCount = 0;
    const delayedSocket = createDelayedSocketStub();
    sessionSocketStub = delayedSocket;
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');
    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    const localId = 'cumulative-segment-1';
    const streamingCommit = client.sendAgentMessageCommitted(
      'codex',
      { type: 'message', message: 'partial' },
      {
        localId,
        meta: { happierStreamSegmentV1: { segmentState: 'streaming' } },
      },
    );

    await vi.waitFor(() => {
      expect(delayedSocket.state.pendingResolvers).toHaveLength(1);
    });
    const terminalCommit = client.sendAgentMessageCommitted(
      'codex',
      { type: 'message', message: 'partial plus final' },
      {
        localId,
        meta: { happierStreamSegmentV1: { segmentState: 'complete' } },
      },
    );
    await flushMicrotasks();
    expect(delayedSocket.emitWithAck.mock.calls.filter(([event]) => event === 'message')).toHaveLength(1);

    delayedSocket.resolveNext({ ok: true, id: 'm1', seq: 1, localId });
    await vi.waitFor(() => {
      expect(delayedSocket.emitWithAck.mock.calls.filter(([event]) => event === 'message')).toHaveLength(2);
    });
    const messageCalls = delayedSocket.emitWithAck.mock.calls.filter(([event]) => event === 'message');
    expect(messageCalls[1]?.[1]).toMatchObject({
      localId,
      message: {
        t: 'plain',
        v: {
          content: {
            type: 'acp',
            provider: 'codex',
            data: { type: 'message', message: 'partial plus final' },
          },
          meta: {
            happierStreamSegmentV1: { segmentState: 'complete' },
          },
        },
      },
    });

    delayedSocket.resolveNext({ ok: true, id: 'm1', seq: 1, localId });
    await expect(streamingCommit).resolves.toBeUndefined();
    await expect(terminalCommit).resolves.toBeUndefined();
    expect(delayedSocket.state.maxInFlight).toBe(1);
  }, 60_000);

  it('records committed user message seqs from commit acks', async () => {
    vi.resetModules();
    supervisorStartCount = 0;
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emitWithAckResult: { ok: true, id: 'm1', seq: 42, localId: 'prompt-1' },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');
    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    expectCommittedUserMessageSeqApi(client);

    const waiter = client.waitForCommittedUserMessageSeq('prompt-1', { timeoutMs: 1_000 });
    await client.sendUserTextMessageCommitted('hello', { localId: 'prompt-1' });

    await expect(waiter).resolves.toBe(42);
    expect(client.getCommittedUserMessageSeq('prompt-1')).toBe(42);
  });

  it('awaits caller-identified Codex transcript custody and reports an idempotent duplicate', async () => {
    vi.resetModules();
    supervisorStartCount = 0;
    const firstAck = createDeferred<Ack>();
    const messagePayloads: any[] = [];
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emitWithAck: async (event: string, payload: any) => {
        if (event !== 'message') return { ok: true };
        messagePayloads.push(payload);
        if (messagePayloads.length === 1) return await firstAck.promise;
        return { ok: true, id: 'message-1', seq: 41, localId: payload.localId, didWrite: false };
      },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');
    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    const exactClient = client;
    expect(typeof exactClient.sendCodexMessageCommitted).toBe('function');

    let firstResolved = false;
    const firstCommit = Promise.resolve().then(() => exactClient.sendCodexMessageCommitted(
      { type: 'tool-call', callId: 'call-1', name: 'Bash', input: { cmd: 'pwd' } },
      { localId: 'rollout-effect-1' },
    )).then((result) => {
      firstResolved = true;
      return result;
    });
    await flushMicrotasks();

    expect(firstResolved).toBe(false);
    expect(messagePayloads[0]).toEqual(expect.objectContaining({ localId: 'rollout-effect-1' }));

    firstAck.resolve({ ok: true, id: 'message-1', seq: 41, localId: 'rollout-effect-1', didWrite: true });
    await expect(firstCommit).resolves.toEqual({
      localId: 'rollout-effect-1',
      messageId: 'message-1',
      seq: 41,
      didWrite: true,
    });

    await expect(exactClient.sendCodexMessageCommitted(
      { type: 'tool-call', callId: 'call-1', name: 'Bash', input: { cmd: 'pwd' } },
      { localId: 'rollout-effect-1' },
    )).resolves.toEqual({
      localId: 'rollout-effect-1',
      messageId: 'message-1',
      seq: 41,
      didWrite: false,
    });
    expect(messagePayloads.map((payload) => payload.localId)).toEqual([
      'rollout-effect-1',
      'rollout-effect-1',
    ]);
  });

  it('queues a retry and throws an explicit unsupported confirmation error when persisted ACK-timeout recovery hits an older server', async () => {
    vi.resetModules();
    supervisorStartCount = 0;
    vi.stubEnv('PIGGERCODE_SERVER_URL', 'http://adapter.test');
    vi.stubEnv('PIGGERCODE_SESSION_SOCKET_ACK_TIMEOUT_MS', '5');

    const app = fastify({ logger: false });
    app.get('/v2/sessions/:sid/messages/by-local-id/:localId', async (req: any, reply) => (
      reply.code(404).send({
        error: 'Not found',
        path: `/v2/sessions/${req.params.sid}/messages/by-local-id/${req.params.localId}`,
      })
    ));
    await app.ready();
    const restoreAdapter = installAxiosFastifyAdapter({ app, origin: 'http://adapter.test' });

    let messageAttempts = 0;
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emitWithAck: async (event: string, payload: unknown) => {
        if (event !== 'message') {
          return { ok: true };
        }
        messageAttempts += 1;
        if (messageAttempts === 1) {
          throw Object.assign(new Error('message ack timed out after 5ms'), {
            code: 'socket_ack_timeout',
            event,
            retryable: true,
            timeoutMs: 5,
          });
        }
        return {
          ok: true,
          id: `m-${messageAttempts}`,
          seq: messageAttempts,
          localId: (payload as { localId?: string }).localId ?? 'l1',
        };
      },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    try {
      const { ApiSessionClient } = await import('./sessionClient');
      const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));

      const commitPromise = client.sendUserTextMessageCommitted('hello', { localId: 'persisted-unsupported-1' });

      await expect(commitPromise).rejects.toThrow(
        'Message commit confirmation unsupported by server (ACK timed out and transcript lookup route is unavailable)',
      );

      expect((client as any).pendingMaterializedLocalIds.has('persisted-unsupported-1')).toBe(true);

      await new Promise((resolve) => setTimeout(resolve, 1_100));
      await expect.poll(() => messageAttempts).toBe(2);
      expect((client as any).committedLocalIdsAwaitingEcho.has('persisted-unsupported-1')).toBe(true);
      await client.close();
    } finally {
      restoreAdapter();
      await app.close().catch(() => {});
    }
  });

  it('records committed user message seqs from user transcript echoes', async () => {
    vi.resetModules();
    supervisorStartCount = 0;
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'ack-1' },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');
    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    expectCommittedUserMessageSeqApi(client);

    const waiter = client.waitForCommittedUserMessageSeq('steer-1', { timeoutMs: 1_000 });
    userSocketStub.trigger('update', {
      id: 'u1',
      seq: 7,
      createdAt: Date.now(),
      body: {
        t: 'new-message',
        sid: 's1',
        message: {
          id: 'm7',
          seq: 7,
          content: {
            t: 'plain',
            v: {
              role: 'user',
              content: { type: 'text', text: 'steer' },
              localId: 'steer-1',
              meta: { source: 'ui', sentFrom: 'web' },
            },
          },
          localId: 'steer-1',
          messageRole: 'user',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      },
    });

    await expect(waiter).resolves.toBe(7);
    expect(client.getCommittedUserMessageSeq('steer-1')).toBe(7);
  });

  it('returns null when a committed user message seq is not observed before timeout', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    supervisorStartCount = 0;
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emitWithAckResult: { ok: true, id: 'm1', seq: 1, localId: 'ack-1' },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    try {
      const { ApiSessionClient } = await import('./sessionClient');
      const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
      expectCommittedUserMessageSeqApi(client);

      const waiter = client.waitForCommittedUserMessageSeq('missing-1', { timeoutMs: 25 });
      await vi.advanceTimersByTimeAsync(25);

      await expect(waiter).resolves.toBeNull();
      expect(client.getCommittedUserMessageSeq('missing-1')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('flush waits for queued best-effort transcript commits', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    supervisorStartCount = 0;

    const messageAck = createDeferred<Ack>();
    let messageCommitStarted = false;
    let messagePayload: any = null;
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emit: (event: string, args: unknown[]) => {
        if (event === 'ping') {
          const callback = args[0];
          if (typeof callback === 'function') callback();
        }
      },
      emitWithAck: async (event: string, payload: any) => {
        if (event === 'message') {
          messageCommitStarted = true;
          messagePayload = payload;
          return await messageAck.promise;
        }
        return { ok: true, id: 'm1', seq: 1, localId: payload?.localId ?? 'l1' };
      },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    try {
      const { ApiSessionClient } = await import('./sessionClient');
      const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));

      client.sendSessionEvent({ type: 'ready' });

      for (let i = 0; i < 20 && !messageCommitStarted; i += 1) {
        await Promise.resolve();
      }
      expect(messageCommitStarted).toBe(true);
      expect(messagePayload).toEqual(expect.objectContaining({
        messageRole: 'event',
        sessionEventType: 'ready',
      }));

      let didFlush = false;
      const flushPromise = client.flush().then(() => {
        didFlush = true;
      });

      await flushMicrotasks();
      expect(didFlush).toBe(false);

      messageAck.resolve({ ok: true, id: 'm1', seq: 1, localId: 'ready-1' });
      await flushPromise;
      expect(didFlush).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('flush waits for queued session turn runtime state updates', async () => {
    vi.resetModules();
    supervisorStartCount = 0;

    const projectionAck = createDeferred<{ ok: true }>();
    let runtimeStatePayload: unknown = null;
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emit: (event: string, args: unknown[]) => {
        if (event === 'ping') {
          const callback = args[0];
          if (typeof callback === 'function') callback();
        }
      },
      emitWithAck: async (event: string, payload: any) => {
        if (event === 'session-turn-mutation') {
          runtimeStatePayload = payload;
          return await projectionAck.promise;
        }
        return { ok: true, id: 'm1', seq: 1, localId: payload?.localId ?? 'l1' };
      },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const { ApiSessionClient } = await import('./sessionClient');
    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));

    client.sendAgentMessage('codex' as any, { type: 'task_started', id: 'turn-1' } as any);
    client.sendAgentMessage('codex' as any, { type: 'task_complete', id: 'turn-1' } as any);

    await expect.poll(() => runtimeStatePayload).toEqual(expect.objectContaining({
      provider: 'codex',
      providerTurnId: 'turn-1',
      action: 'begin',
      turnId: expect.any(String),
    }));

    let didFlush = false;
    const flushPromise = client.flush().then(() => {
      didFlush = true;
    });

    await flushMicrotasks();
    expect(didFlush).toBe(false);

    projectionAck.resolve({ ok: true });
    await flushPromise;
    expect(didFlush).toBe(true);
    await client.close();
  });

  it('does not reset a message commit retry budget across reconnect flushes', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    let emitted = 0;
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emitWithAck: async (event: string) => {
        if (event === 'message') {
          emitted += 1;
          return null;
        }
        return { ok: true };
      },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    try {
      const { ApiSessionClient } = await import('./sessionClient');
      const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
      const commitQueueAccess = client as unknown as {
        commitSessionMessage(params: {
          message: { t: 'plain'; v: unknown };
          localId: string;
          sidechainId: string | null;
          messageRole: 'agent';
          requireCommit: false;
        }): Promise<unknown>;
        flushQueuedSessionMessagesOnReconnect(): Promise<void>;
      };

      await commitQueueAccess.commitSessionMessage({
        message: { t: 'plain', v: { revision: 1 } },
        localId: 'bounded-reconnect-local-id',
        sidechainId: null,
        messageRole: 'agent',
        requireCommit: false,
      });

      for (let reconnect = 0; reconnect < 6; reconnect += 1) {
        sessionSocketStub.connected = false;
        await vi.runOnlyPendingTimersAsync();
        sessionSocketStub.connected = true;
        await commitQueueAccess.flushQueuedSessionMessagesOnReconnect();
      }

      expect(emitted).toBe(4);
      await client.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
