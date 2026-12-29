import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';

import { createDeferred } from '@/testkit/async/deferred';
import { createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import {
  type ApiSessionSocketStub,
  createApiSessionSocketStub,
  resolveApiSessionSocketDefaultAck,
} from '@/testkit/backends/apiSessionSocketHarness';
import { accountSettingsParse } from '@piggercode/protocol';
import {
  getActiveAccountSettingsSnapshot,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SessionMutationOutbox } from './mutations/createSessionMutationOutbox';

let sessionSocketStub: ApiSessionSocketStub | null = null;
let userSocketStub: ApiSessionSocketStub | null = null;
const accountSettingsCredentialsSecret = new Uint8Array(32).fill(7);
const readCredentialsMock = vi.hoisted(() => vi.fn());
const cacheWritingSettingsRefreshMock = vi.hoisted(() => vi.fn());

vi.mock('@/persistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/persistence')>();
  return {
    ...actual,
    readCredentials: (...args: unknown[]) => readCredentialsMock(...args),
  };
});

vi.mock('@/settings/accountSettings/refreshAccountSettingsForMinimumVersion', () => ({
  refreshAccountSettingsForMinimumVersion: (...args: unknown[]) => cacheWritingSettingsRefreshMock(...args),
}));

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

const enqueueSessionTurnMock = vi.fn(async (_mutation: unknown) => {});
const enqueueTranscriptMessageMock = vi.fn(async (_mutation: unknown) => ({ persisted: true, delivered: true }));
const flushOutboxMock = vi.fn(async (_reason: unknown) => {});
const closeOutboxMock = vi.fn(async () => {});
const setServerContractMock = vi.fn(async (_result: unknown) => {});

vi.mock('./mutations/createSessionMutationOutbox', () => ({
  createSessionMutationOutbox: (): SessionMutationOutbox => ({
    enqueueAgentStateRequestSettlement: async () => ({ persisted: true, delivered: true }),
    enqueueSessionTurn: (mutation: { action?: unknown }) => enqueueSessionTurnMock(mutation),
    enqueueTranscriptMessage: (mutation: unknown) => enqueueTranscriptMessageMock(mutation),
    enqueueRuntimeActivitySnapshot: async () => ({ persisted: true, delivered: true }),
    setSessionSyncPendingInputServerContract: (result: unknown) => setServerContractMock(result),
    readRuntimeActivitySnapshotTail: () => ({
      sequence: 1,
      custody: null,
      settlement: {
        identity: { mutationKey: 'runtime-activity-snapshot:s1', admissionOrder: 1 },
        desiredValue: { state: 'idle', activeCount: 0 },
        result: 'applied',
        committedProjection: { state: 'idle', activeCount: 0, observedAt: 1, revision: 1 },
        committedRevision: 1,
      },
    }),
    waitForRuntimeActivitySnapshotTailChange: async () => false,
    awaitReady: async () => {},
    flush: (reason: unknown) => flushOutboxMock(reason),
    close: () => closeOutboxMock(),
  }),
}));

let supervisorPhase = 'online';
let supervisorConnectedPromise: Promise<void> | null = null;
const supervisorReportProbeResultMock = vi.fn();

vi.mock('@piggercode/connection-supervisor', () => ({
  DEFAULT_MANAGED_CONNECTION_POLICY: {},
  createManagedConnectionSupervisor: (params: { createTransport: () => unknown; onConnected?: () => Promise<void> | void }) => ({
    start: async () => {
      params.createTransport();
      supervisorConnectedPromise = Promise.resolve(params.onConnected?.());
      await supervisorConnectedPromise;
    },
    stop: async () => {},
    getState: () => ({ phase: supervisorPhase }),
    reportProbeResult: supervisorReportProbeResultMock,
  }),
}));

const catchUpMock = vi.fn(async (_opts?: unknown) => {});

vi.mock('./sessionMessageCatchUp', () => ({
  catchUpSessionMessagesAfterSeq: (opts: unknown) => catchUpMock(opts),
}));

const fetchSnapshotMock = vi.fn();
const materializeNextMock = vi.fn();
const resolveAcceptedPendingDeliveryMock = vi.fn();
const blockPendingDeliveryMock = vi.fn();
const listProviderDeliveryLocalIdsMock = vi.fn();
const listDeliveryStatusesMock = vi.fn();
let sessionClientModulePromise: Promise<typeof import('./sessionClient')> | null = null;

vi.mock('./pendingQueueV2Transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./pendingQueueV2Transport')>();
  return {
    ...actual,
    materializeNextPendingQueueV2Message: (...args: unknown[]) => materializeNextMock(...args),
    resolveAcceptedPendingQueueV2Delivery: (...args: unknown[]) => resolveAcceptedPendingDeliveryMock(...args),
    blockPendingQueueV2Delivery: (...args: unknown[]) => blockPendingDeliveryMock(...args),
    listPendingQueueV2ProviderDeliveryLocalIdsFromServer: (...args: unknown[]) => listProviderDeliveryLocalIdsMock(...args),
    listPendingQueueV2DeliveryStatusesFromServer: (...args: unknown[]) => listDeliveryStatusesMock(...args),
  };
});

vi.mock('./snapshotSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./snapshotSync')>();
  return {
    ...actual,
    fetchSessionSnapshotUpdateFromServer: (...args: unknown[]) => fetchSnapshotMock(...args),
  };
});

async function createClient(
  sessionOverrides: Record<string, unknown>,
  options: Readonly<{
    sessionSocketEmitWithAck?: NonNullable<Parameters<typeof createApiSessionSocketStub>[0]>['emitWithAck'];
    serverContractMode?: 'current' | 'released';
  }> = {},
) {
  const customEmitWithAck = options.sessionSocketEmitWithAck;
  sessionSocketStub = createApiSessionSocketStub({
    id: 'session-socket',
    connected: true,
    emitWithAck: (event, payload, socket) => {
      if (event === 'ping') {
        if (options.serverContractMode === 'released') return {};
        return { v: 1 };
      }
      const customAck = customEmitWithAck?.(event, payload, socket);
      if (customAck !== undefined) return customAck;
      return resolveApiSessionSocketDefaultAck(event, payload);
    },
  });
  userSocketStub = createApiSessionSocketStub({ id: 'user-socket', connected: false });
  sessionClientModulePromise ??= import('./sessionClient');
  const { ApiSessionClient } = await sessionClientModulePromise;
  const fixture = createPlainSessionFixture({ id: 's1' });
  const client = new ApiSessionClient('tok', {
    ...fixture,
    ...sessionOverrides,
    metadata: {
      ...fixture.metadata,
      machineId: 'machine-1',
      ...(sessionOverrides.metadata && typeof sessionOverrides.metadata === 'object'
        ? sessionOverrides.metadata
        : {}),
    },
  } as any);
  (client as unknown as { accountIdPromise: Promise<string> }).accountIdPromise = Promise.resolve('account-1');
  await supervisorConnectedPromise;
  return client;
}

async function waitUntil(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('Timed out waiting for predicate');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('ApiSessionClient pending-queue turn-end drain', () => {
  beforeAll(async () => {
    sessionClientModulePromise ??= import('./sessionClient');
    await sessionClientModulePromise;
  }, 120_000);

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      features: {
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
    }), { status: 200 })));
    supervisorConnectedPromise = null;
    supervisorReportProbeResultMock.mockReset();
    catchUpMock.mockReset();
    catchUpMock.mockResolvedValue(undefined);
    fetchSnapshotMock.mockReset();
    fetchSnapshotMock.mockResolvedValue({});
    materializeNextMock.mockReset();
    materializeNextMock.mockRejectedValue(new Error('not stubbed'));
    resolveAcceptedPendingDeliveryMock.mockReset();
    resolveAcceptedPendingDeliveryMock.mockResolvedValue({
      didResolve: true,
      pendingQueueState: { known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 2 },
    });
    blockPendingDeliveryMock.mockReset();
    blockPendingDeliveryMock.mockResolvedValue({});
    listProviderDeliveryLocalIdsMock.mockReset();
    listProviderDeliveryLocalIdsMock.mockResolvedValue([]);
    listDeliveryStatusesMock.mockReset();
    listDeliveryStatusesMock.mockResolvedValue([]);
    enqueueSessionTurnMock.mockClear();
    enqueueTranscriptMessageMock.mockClear();
    flushOutboxMock.mockClear();
    closeOutboxMock.mockClear();
    setServerContractMock.mockClear();
    readCredentialsMock.mockReset();
    readCredentialsMock.mockResolvedValue({
      token: 'tok',
      encryption: { type: 'legacy', secret: accountSettingsCredentialsSecret },
    });
    cacheWritingSettingsRefreshMock.mockReset();
    cacheWritingSettingsRefreshMock.mockResolvedValue({
      source: 'network',
      settings: accountSettingsParse({}),
      settingsVersion: 0,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      whenRefreshed: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('still publishes an explicit materialization wake when forced reconciliation fails', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 0,
      pendingVersion: 0,
    });
    fetchSnapshotMock.mockClear();
    fetchSnapshotMock.mockRejectedValueOnce(new Error('snapshot unavailable'));
    const onWake = vi.fn();
    client.on('pending-eligibility-updated', onWake);

    client.wakePendingMaterialization();

    await vi.waitFor(() => expect(fetchSnapshotMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(onWake).toHaveBeenCalled());
  });

  it('uses a strict request-only settings refresh for reconnect convergence without the cache-writing bootstrap owner', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      const client = await createClient({
        latestTurnStatus: 'completed',
        pendingCount: 0,
        pendingVersion: 0,
      });
      const get = vi.spyOn(axios, 'get').mockResolvedValueOnce({
        status: 200,
        data: {
          content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } },
          version: 5,
        },
      } as never);

      await (client as unknown as {
        refreshAccountSettingsFromChangesHint: (version: number | null) => Promise<void>;
      }).refreshAccountSettingsFromChangesHint(5);

      expect(cacheWritingSettingsRefreshMock).not.toHaveBeenCalled();
      expect(get).toHaveBeenCalledWith(
        expect.stringMatching(/\/v2\/account\/settings$/),
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Bearer tok' }),
        }),
      );
      expect(getActiveAccountSettingsSnapshot()).toMatchObject({ settingsVersion: 5 });
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it.each([
    {
      name: 'credential token differs from the session token',
      prepare: () => readCredentialsMock.mockResolvedValueOnce({
        token: 'different-token',
        encryption: { type: 'legacy', secret: accountSettingsCredentialsSecret },
      }),
      accountId: 'account-1',
    },
    {
      name: 'payload account differs from the authenticated account',
      prepare: () => {},
      accountId: 'different-account',
    },
  ])('fails closed when live settings binding is invalid: $name', async ({ prepare, accountId }) => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({ latestTurnStatus: 'completed', pendingCount: 0, pendingVersion: 0 });
      (client as unknown as { accountIdPromise: Promise<string> }).accountIdPromise = Promise.resolve('account-1');
      if (!userSocketStub) throw new Error('missing user socket stub');
      userSocketStub.connect();
      prepare();

      userSocketStub.trigger('update', {
        id: `binding-${accountId}`,
        seq: 1,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: accountId,
          settingsV2: {
            content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } },
            version: 1,
          },
        },
      });

      await waitUntil(() => (client as unknown as { accountSettingsSyncBarrier: Promise<boolean> | null })
        .accountSettingsSyncBarrier !== null);
      await (client as unknown as { accountSettingsSyncBarrier: Promise<boolean> }).accountSettingsSyncBarrier;
      expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(0);
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('invalidates an older in-flight live apply when a malformed successor arrives', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({ latestTurnStatus: 'completed', pendingCount: 0, pendingVersion: 0 });
      (client as unknown as { accountIdPromise: Promise<string> }).accountIdPromise = Promise.resolve('account-1');
      if (!userSocketStub) throw new Error('missing user socket stub');
      userSocketStub.connect();
      const credentials = createDeferred<{
        token: string;
        encryption: { type: 'legacy'; secret: Uint8Array };
      }>();
      readCredentialsMock.mockImplementationOnce(() => credentials.promise);

      userSocketStub.trigger('update', {
        id: 'settings-valid-v1',
        seq: 1,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: {
            content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } },
            version: 1,
          },
        },
      });
      await waitUntil(() => readCredentialsMock.mock.calls.length > 0);
      userSocketStub.trigger('update', {
        id: 'settings-malformed-v2',
        seq: 2,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: { content: { t: 'encrypted', c: '' }, version: 2 },
        },
      });
      credentials.resolve({
        token: 'tok',
        encryption: { type: 'legacy', secret: accountSettingsCredentialsSecret },
      });

      await Promise.resolve();
      await waitUntil(() => readCredentialsMock.mock.results[0]?.type === 'return');
      await new Promise((resolve) => setImmediate(resolve));
      expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(0);
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('does not let an older live settings version invalidate a newer in-flight apply', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      await createClient({ latestTurnStatus: 'completed', pendingCount: 0, pendingVersion: 0 });
      if (!userSocketStub) throw new Error('missing user socket stub');
      userSocketStub.connect();
      const newerCredentials = createDeferred<{
        token: string;
        encryption: { type: 'legacy'; secret: Uint8Array };
      }>();
      readCredentialsMock.mockImplementationOnce(() => newerCredentials.promise);

      userSocketStub.trigger('update', {
        id: 'settings-newer-v5',
        seq: 1,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: {
            content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } },
            version: 5,
          },
        },
      });
      await waitUntil(() => readCredentialsMock.mock.calls.length > 0);
      userSocketStub.trigger('update', {
        id: 'settings-older-v4',
        seq: 2,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: {
            content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_foreground_ready' } },
            version: 4,
          },
        },
      });
      newerCredentials.resolve({
        token: 'tok',
        encryption: { type: 'legacy', secret: accountSettingsCredentialsSecret },
      });

      await waitUntil(() => getActiveAccountSettingsSnapshot()?.settingsVersion === 5);
      expect(getActiveAccountSettingsSnapshot()).toMatchObject({
        settingsVersion: 5,
        settings: expect.objectContaining({ sessionPendingQueueDeliveryTiming: 'after_runtime_idle' }),
      });
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('says that the account settings are current once every change it was told of is applied or has failed', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionSubagentLimit: 4 }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({ latestTurnStatus: 'completed', pendingCount: 0, pendingVersion: 0 });
      if (!userSocketStub) throw new Error('missing user socket stub');
      userSocketStub.connect();
      const limit = () => getActiveAccountSettingsSnapshot()?.settings.sessionSubagentLimit;
      type Answer = Readonly<{ status: number; data: unknown }>;
      const [first, second, third] = [createDeferred<Answer>(), createDeferred<Answer>(), createDeferred<Answer>()];
      const get = vi.spyOn(axios, 'get');
      for (const answer of [first, second, third]) get.mockImplementationOnce(() => answer.promise as never);
      const answerWith = (sessionSubagentLimit: number, version: number): Answer => ({
        status: 200,
        data: { content: { t: 'plain', v: { sessionSubagentLimit } }, version },
      });
      const tellOfVersion = (settingsVersion: number) => userSocketStub!.trigger('update', {
        id: `settings-${settingsVersion}`,
        seq: settingsVersion,
        createdAt: Date.now(),
        body: { t: 'account-settings-changed', settingsVersion },
      });
      await client.whenAccountSettingsSynced();

      tellOfVersion(1);
      await waitUntil(() => get.mock.calls.length === 1);
      let limitThen: number | null | undefined;
      const synced = client.whenAccountSettingsSynced().then(() => { limitThen = limit(); });
      // A second change arrives while the first one is still being fetched.
      tellOfVersion(2);
      await waitUntil(() => get.mock.calls.length === 2);
      first.resolve(answerWith(3, 1));
      await new Promise((resolve) => setImmediate(resolve));
      expect(limitThen).toBeUndefined();
      second.resolve(answerWith(2, 2));
      await synced;
      expect(limitThen).toBe(2);

      // A change that cannot be fetched holds nobody up: the last known settings stay.
      tellOfVersion(3);
      await waitUntil(() => get.mock.calls.length === 3);
      const afterFailure = client.whenAccountSettingsSynced();
      third.reject(new Error('relay unreachable'));
      await afterFailure;
      expect(limit()).toBe(2);
      await client.whenAccountSettingsSynced();
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('requires the real user socket to remain connected before a live settings commit', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    try {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' }),
        settingsVersion: 0,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const client = await createClient({ latestTurnStatus: 'completed', pendingCount: 0, pendingVersion: 0 });
      (client as unknown as { accountIdPromise: Promise<string> }).accountIdPromise = Promise.resolve('account-1');
      if (!userSocketStub) throw new Error('missing user socket stub');
      userSocketStub.connect();
      const credentials = createDeferred<{
        token: string;
        encryption: { type: 'legacy'; secret: Uint8Array };
      }>();
      readCredentialsMock.mockImplementationOnce(() => credentials.promise);

      userSocketStub.trigger('update', {
        id: 'settings-before-disconnect',
        seq: 1,
        createdAt: Date.now(),
        body: {
          t: 'update-account',
          id: 'account-1',
          settingsV2: {
            content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } },
            version: 1,
          },
        },
      });
      await waitUntil(() => readCredentialsMock.mock.calls.length > 0);
      userSocketStub.disconnect();
      credentials.resolve({
        token: 'tok',
        encryption: { type: 'legacy', secret: accountSettingsCredentialsSecret },
      });

      await new Promise((resolve) => setImmediate(resolve));
      expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(0);
    } finally {
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });

  it('wakes pending consumers on turn completion (metadata-updated)', async () => {
    const client = await createClient({
      latestTurnStatus: 'in_progress',
      pendingCount: 1,
      pendingVersion: 1,
    });

    await client.sessionTurnLifecycle.beginTurn({ provider: 'claude' });

    let woke = 0;
    client.on('metadata-updated', () => {
      woke += 1;
    });
    await client.sessionTurnLifecycle.completeTurn({ provider: 'claude' });
    expect(woke).toBeGreaterThanOrEqual(1);
  });

  it('reconciles a stale-empty pending count on turn completion (lost-nudge recovery)', async () => {
    const client = await createClient({
      latestTurnStatus: 'in_progress',
      pendingCount: 0,
      pendingVersion: 0,
    });

    await client.sessionTurnLifecycle.beginTurn({ provider: 'claude' });
    fetchSnapshotMock.mockClear();
    await client.sessionTurnLifecycle.completeTurn({ provider: 'claude' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchSnapshotMock).toHaveBeenCalled();
  });

  it('reports pending queue reconciliation changes when only the blocked count changes', async () => {
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 2,
      pendingBlockedCount: 0,
      pendingVersion: 7,
    });
    fetchSnapshotMock.mockResolvedValueOnce({
      pendingQueueState: {
        known: true,
        pendingCount: 2,
        pendingBlockedCount: 1,
        pendingVersion: 7,
      },
    });

    await expect(client.reconcilePendingQueueState({ force: true })).resolves.toBe(true);
  });

  it('blocks unresolved provider-custody rows discovered from durable state during close', async () => {
    const { logger } = await import('@/ui/logger');
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    const client = await createClient({
      latestTurnStatus: 'completed',
      pendingCount: 1,
      pendingBlockedCount: 0,
      pendingVersion: 1,
      metadata: { deliveredUserMessageSeqV1: 0 },
    });
    listProviderDeliveryLocalIdsMock.mockResolvedValueOnce(['close-durable-provider-local']);
    blockPendingDeliveryMock.mockResolvedValueOnce({
      pendingQueueState: {
        known: true,
        pendingCount: 1,
        pendingBlockedCount: 1,
        pendingVersion: 2,
      },
    });

    try {
      await client.close();

      expect(listProviderDeliveryLocalIdsMock).toHaveBeenCalledWith({
        token: 'tok',
        sessionId: 's1',
      });
      expect(blockPendingDeliveryMock).toHaveBeenCalledWith({
        token: 'tok',
        sessionId: 's1',
        localId: 'close-durable-provider-local',
        reason: 'runtime_disposed_before_delivery',
      });
      expect(debugSpy.mock.calls.some(([message, payload]) =>
        String(message) === '[pendingQueue] provider delivery block succeeded'
        && (payload as any)?.sessionId === 's1'
        && (payload as any)?.localId === 'close-durable-provider-local'
        && (payload as any)?.reason === 'runtime_disposed_before_delivery'
      )).toBe(true);
    } finally {
      debugSpy.mockRestore();
    }
  });

});
