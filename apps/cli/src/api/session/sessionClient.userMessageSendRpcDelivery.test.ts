import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createPlainSessionFixture as createPlainSessionFixtureBase,
} from '@/testkit/backends/sessionFixtures';
import {
  createApiSessionSocketStub as createApiSessionSocketStubBase,
  resolveApiSessionSocketDefaultAck,
  type ApiSessionSocketStub,
} from '@/testkit/backends/apiSessionSocketHarness';
import { waitForCondition } from '@/testkit/async/waitFor';
import { SESSION_RPC_METHODS } from '@piggercode/protocol/rpc';
import { FeaturesResponseSchema } from '@piggercode/protocol';

let sessionSocketStub: ApiSessionSocketStub | null = null;
let userSocketStub: ApiSessionSocketStub | null = null;
let materializedEnqueueCallCount = 0;

function createApiSessionSocketStub(
  options: Parameters<typeof createApiSessionSocketStubBase>[0] = {},
): ApiSessionSocketStub {
  return createApiSessionSocketStubBase({
    ...options,
    emitWithAck: async (event, payload, socket) => {
      if (options.emitWithAck) return await options.emitWithAck(event, payload, socket);
      if (event === 'ping' || event === 'session-runtime-activity-snapshot') {
        return resolveApiSessionSocketDefaultAck(event, payload);
      }
      return options.emitWithAckResult ?? resolveApiSessionSocketDefaultAck(event, payload);
    },
  });
}

function createPlainSessionFixture(
  ...args: Parameters<typeof createPlainSessionFixtureBase>
): ReturnType<typeof createPlainSessionFixtureBase> {
  const fixture = createPlainSessionFixtureBase(...args);
  return {
    ...fixture,
    metadata: { ...fixture.metadata, machineId: 'machine-1' },
  };
}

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
    stop: async () => {},
    getState: () => ({ phase: 'online' }),
  }),
}));

const {
  enqueuePendingQueueV2MessageViaHttpMock,
  materializeNextPendingQueueV2MessageMock,
  listPendingQueueV2DeliveryStatusesFromServerMock,
  listPendingQueueV2ProviderDeliveryLocalIdsFromServerMock,
  notifyDaemonConnectedServiceTurnLifecycleMock,
  blockPendingQueueV2DeliveryMock,
  resolveAcceptedPendingQueueV2DeliveryMock,
} = vi.hoisted(() => ({
  enqueuePendingQueueV2MessageViaHttpMock: vi.fn(),
  materializeNextPendingQueueV2MessageMock: vi.fn(),
  listPendingQueueV2DeliveryStatusesFromServerMock: vi.fn(),
  listPendingQueueV2ProviderDeliveryLocalIdsFromServerMock: vi.fn(),
  notifyDaemonConnectedServiceTurnLifecycleMock: vi.fn(),
  blockPendingQueueV2DeliveryMock: vi.fn(),
  resolveAcceptedPendingQueueV2DeliveryMock: vi.fn(),
}));

vi.mock('@/daemon/controlClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/daemon/controlClient')>();
  return {
    ...actual,
    notifyDaemonConnectedServiceTurnLifecycle: (...args: unknown[]) => notifyDaemonConnectedServiceTurnLifecycleMock(...args),
  };
});

vi.mock('./pendingQueueV2Transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./pendingQueueV2Transport')>();
  return {
    ...actual,
    blockPendingQueueV2Delivery: (...args: unknown[]) => blockPendingQueueV2DeliveryMock(...args),
    enqueuePendingQueueV2MessageViaHttp: (...args: unknown[]) => enqueuePendingQueueV2MessageViaHttpMock(...args),
    materializeNextPendingQueueV2Message: (...args: unknown[]) => materializeNextPendingQueueV2MessageMock(...args),
    listPendingQueueV2DeliveryStatusesFromServer: (...args: unknown[]) => listPendingQueueV2DeliveryStatusesFromServerMock(...args),
    listPendingQueueV2ProviderDeliveryLocalIdsFromServer: (...args: unknown[]) =>
      listPendingQueueV2ProviderDeliveryLocalIdsFromServerMock(...args),
    resolveAcceptedPendingQueueV2Delivery: (...args: unknown[]) => resolveAcceptedPendingQueueV2DeliveryMock(...args),
  };
});

import { ApiSessionClient } from './sessionClient';

async function waitForCurrentPendingInputContract(client: ApiSessionClient): Promise<void> {
  await client.getRuntimeActivitySnapshotPublisher().publish({ state: 'idle', activeCount: 0 });
  await waitForCondition(
    () => (client as any).sessionSyncPendingInputServerContract?.pendingInput === 'v1',
    { timeoutMs: 5_000, intervalMs: 10, label: 'current Pending-input server contract' },
  );
}

describe('ApiSessionClient session.userMessage.send delivery', () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({
      features: {
        sessions: { enabled: true, usageLimitRecovery: { enabled: true } },
        sharing: {
          pendingQueueV2: { enabled: true },
          pendingDeliveryState: { enabled: true },
        },
      },
      capabilities: {
        session: {
          runtimeActivity: { protocolVersion: 2 },
          pendingInput: { protocolVersion: 1 },
        },
      },
    })), { status: 200 })));
    enqueuePendingQueueV2MessageViaHttpMock.mockReset();
    enqueuePendingQueueV2MessageViaHttpMock.mockResolvedValue(undefined);
    materializeNextPendingQueueV2MessageMock.mockReset();
    listPendingQueueV2DeliveryStatusesFromServerMock.mockReset();
    listPendingQueueV2DeliveryStatusesFromServerMock.mockResolvedValue([]);
    listPendingQueueV2ProviderDeliveryLocalIdsFromServerMock.mockReset();
    listPendingQueueV2ProviderDeliveryLocalIdsFromServerMock.mockResolvedValue([]);
    blockPendingQueueV2DeliveryMock.mockReset();
    blockPendingQueueV2DeliveryMock.mockResolvedValue({
      pendingQueueState: { known: true, pendingCount: 1, pendingBlockedCount: 1, pendingVersion: 3 },
    });
    resolveAcceptedPendingQueueV2DeliveryMock.mockReset();
    resolveAcceptedPendingQueueV2DeliveryMock.mockImplementation(async ({ localId }: { localId: string }) => ({
      didResolve: true,
      message: { localId, seq: 41 },
      pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 3 },
    }));
    materializedEnqueueCallCount = 0;
    materializeNextPendingQueueV2MessageMock.mockImplementation(async () => {
      const enqueueCall = enqueuePendingQueueV2MessageViaHttpMock.mock.calls[materializedEnqueueCallCount];
      if (!enqueueCall) {
        return {
          didMaterialize: false,
          localId: null,
          didWrite: false,
          pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 1 },
        };
      }
      materializedEnqueueCallCount += 1;
      // HTTP Queue transport is the genuine boundary under test; mirror the committed
      // materialization response produced for the exact row that was enqueued.
      const request = enqueueCall[0] as Readonly<{
        body: Readonly<{
          localId: string;
          messageRole: 'user';
          content?: unknown;
          ciphertext?: string;
          requestedAction?: { v: 1; kind: 'enqueue' | 'steer_if_active' | 'steer_now' | 'send_now' };
        }>;
      }>;
      return {
        didMaterialize: true,
        localId: request.body.localId,
        didWrite: true,
        pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 2 },
        message: {
          id: `m-${request.body.localId}`,
          seq: materializedEnqueueCallCount,
          localId: request.body.localId,
          messageRole: request.body.messageRole,
          content: request.body.content ?? request.body.ciphertext,
          requestedAction: request.body.requestedAction,
          deliveryState: { mode: 'provider', unresolved: true },
          createdAt: 1_000,
          updatedAt: 1_000,
        },
      };
    });
    notifyDaemonConnectedServiceTurnLifecycleMock.mockReset();
    notifyDaemonConnectedServiceTurnLifecycleMock.mockResolvedValue({
      status: 'continue',
      turnCustody: {
        status: 'ignored_missing_exact_turn',
        activeTurnId: null,
      },
    });
  });

  it('serializes exact daemon turn lifecycle notifications in mutation order', async () => {
    // Boundary fixture: private transport sequencing is the observable contract under test.
    const client = Object.create(ApiSessionClient.prototype) as any;
    client.sessionId = 's1';
    client.startedByDaemonProcess = true;
    client.daemonTurnLifecycleNotifyTail = Promise.resolve();
    let releaseBegin: (() => void) | null = null;
    notifyDaemonConnectedServiceTurnLifecycleMock
      .mockImplementationOnce(async () => await new Promise<void>((resolve) => {
        releaseBegin = resolve;
      }))
      .mockResolvedValueOnce({});

    const begin = client.notifyDaemonConnectedServiceTurnLifecycle(
      'prompt_or_steer',
      undefined,
      'session-turn:exact-1',
    );
    const terminal = client.notifyDaemonConnectedServiceTurnLifecycle(
      'assistant_message_end',
      'completed',
      'session-turn:exact-1',
    );

    await Promise.resolve();
    expect(notifyDaemonConnectedServiceTurnLifecycleMock).toHaveBeenCalledTimes(1);
    expect(notifyDaemonConnectedServiceTurnLifecycleMock).toHaveBeenNthCalledWith(1, {
      sessionId: 's1',
      event: 'prompt_or_steer',
      turnId: 'session-turn:exact-1',
    });

    const release = ((value: unknown): (() => void) => {
      if (typeof value !== 'function') throw new Error('Expected the begin notification to be pending');
      return value as () => void;
    })(releaseBegin);
    release();
    await Promise.all([begin, terminal]);
    expect(notifyDaemonConnectedServiceTurnLifecycleMock).toHaveBeenNthCalledWith(2, {
      sessionId: 's1',
      event: 'assistant_message_end',
      terminalStatus: 'completed',
      turnId: 'session-turn:exact-1',
    });
  });

  it('wakes canonical pending reconciliation when durable enqueue races transport contract readiness', async () => {
    sessionSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    await waitForCurrentPendingInputContract(client);
    const wakePendingMaterialization = vi.spyOn(client, 'wakePendingMaterialization').mockImplementation(() => {});

    // Simulate the startup/reconnect window: durable enqueue is available, but the negotiated
    // materialization contract has not yet become current for this session generation.
    (client as any).sessionSyncPendingInputServerContract = null;
    await (client as any).enqueueSessionUserMessage({
      text: 'deliver after transport readiness',
      localId: 'transport-race-local',
      meta: { source: 'ui' },
    });

    expect(enqueuePendingQueueV2MessageViaHttpMock).toHaveBeenCalledTimes(1);
    expect(wakePendingMaterialization).toHaveBeenCalledTimes(1);
  });

  it('durably enqueues generated session input without treating it as an explicit recovery prompt', async () => {
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emitWithAckResult: { ok: true, id: 'm-generated', seq: 1, localId: 'generated-run-completion' },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });
    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's1' }));
    const checkUsageLimitRecoveryNow = vi.fn(async () => ({ ok: true, status: 'waiting' }));
    (client as any).sessionRuntimeControls.checkUsageLimitRecoveryNow = checkUsageLimitRecoveryNow;

    await expect((client as any).enqueueSessionUserMessage({
      text: 'execution run finished',
      localId: 'generated-run-completion',
      meta: { source: 'execution_run' },
      inputOrigin: 'session_generated',
    })).resolves.toBeUndefined();

    expect(checkUsageLimitRecoveryNow).not.toHaveBeenCalled();
    expect(enqueuePendingQueueV2MessageViaHttpMock).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 's1',
      body: expect.objectContaining({ localId: 'generated-run-completion', messageRole: 'user' }),
    }));
  });

  it('reports provider-acceptance pending custody in the session user-message RPC ACK', async () => {
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emitWithAckResult: { ok: true },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const client = new ApiSessionClient('tok', createPlainSessionFixture({
      id: 's1',
      pendingCount: 0,
      pendingBlockedCount: 0,
      pendingVersion: 1,
    }));
    await waitForCurrentPendingInputContract(client);

    const result = await client.rpcHandlerManager.invokeLocal(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND, {
      text: 'send now with durable custody',
      localId: 'rpc-provider-acceptance-local',
      meta: { source: 'ui', sentFrom: 'web' },
    });

    expect(result).toEqual({ ok: true, providerAcceptancePending: true });
    expect(enqueuePendingQueueV2MessageViaHttpMock).toHaveBeenCalledTimes(1);
    expect(enqueuePendingQueueV2MessageViaHttpMock.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      token: 'tok',
      sessionId: 's1',
      body: expect.objectContaining({
        localId: 'rpc-provider-acceptance-local',
        messageRole: 'user',
      }),
    }));
  });

  it('does not materialize a provider-acceptance RPC prompt while an earlier canonical delivery is unresolved', async () => {
    sessionSocketStub = createApiSessionSocketStub({
      connected: true,
      emitWithAckResult: { ok: true },
    });
    userSocketStub = createApiSessionSocketStub({ connected: true, emitWithAckResult: { ok: true } });

    const client = new ApiSessionClient('tok', createPlainSessionFixture({
      id: 's1',
      pendingCount: 0,
      pendingBlockedCount: 0,
      pendingVersion: 1,
    }));
    await waitForCurrentPendingInputContract(client);

    listPendingQueueV2DeliveryStatusesFromServerMock.mockResolvedValueOnce([
      { localId: 'earlier-local', status: 'delivering' },
    ]);
    (client as any).canonicalPendingDeliveryByLocalId.set('earlier-local', {
      mode: 'provider',
      unresolved: true,
    });

    await (client as any).enqueueSessionUserMessage({
      text: 'later send now',
      localId: 'later-local',
      meta: { source: 'ui', sentFrom: 'web' },
    });

    expect(enqueuePendingQueueV2MessageViaHttpMock).toHaveBeenCalledTimes(1);
    expect(materializeNextPendingQueueV2MessageMock).not.toHaveBeenCalled();
  });

});
