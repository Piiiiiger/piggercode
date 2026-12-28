import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
  RPC_ERROR_CODES,
  SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY,
  SESSION_RPC_METHODS,
  projectSessionAuditDiscussionSummaryV1,
  type AuditDiscussionLedgerV1,
  type AuditDiscussionPointV1,
  type AuditParticipantRecordV1,
  type SessionAuditDiscussionSummaryV1,
} from '@piggercode/protocol';

import {
  createDeferred,
  flushHookEffects,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { buildResumeHappySessionRpcParams } from '@/sync/domains/session/resume/resumeSessionPayload';
import { buildSpawnHappySessionRpcParams } from '@/sync/domains/session/spawn/spawnSessionPayload';
import type { StorageState } from '@/sync/store/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const sessionRpcSpy = vi.hoisted(() => vi.fn());
const copyTextSpy = vi.hoisted(() => vi.fn(async () => undefined));
const stopSessionSpy = vi.hoisted(() => vi.fn(async (..._args: any[]) => ({ success: true })));
const resumeSessionSpy = vi.hoisted(() =>
  vi.fn(async (..._args: any[]) => ({ type: 'success' as const, sessionId: 'sess-legacy' })),
);
const discoverMachineModelsSpy = vi.hoisted(() =>
  vi.fn(async () => ({
    kind: 'success' as const,
    updatedAt: 1,
    staticFallback: true,
    value: { availableModels: [] },
  })),
);

const activeServerState = vi.hoisted(() => ({
  current: { serverId: 'srv-1', serverUrl: 'https://srv-1.example.test', generation: 1 },
}));

const reactiveStoreHolder = vi.hoisted(() => ({
  store: null as any,
  settings: {} as Record<string, any>,
}));

function buildSummary(
  overrides: Partial<SessionAuditDiscussionSummaryV1> = {},
): SessionAuditDiscussionSummaryV1 {
  return {
    v: 1,
    mode: 'on',
    discussionId: 'disc-1',
    ledgerRevision: 4,
    status: 'awaiting_user',
    tier: 'high',
    round: 3,
    maxRounds: 3,
    openPointsCount: 1,
    pendingUserDecisionCount: 1,
    pendingUserReason: 'disagreement',
    hasUnackedDirective: false,
    badges: ['same_provider_adversarial'],
    updatedAt: 1_000,
    ...overrides,
  };
}

function buildLedger(
  overrides: Partial<AuditDiscussionLedgerV1> = {},
): AuditDiscussionLedgerV1 {
  return {
    v: 1,
    sessionId: 'sess-2',
    primaryAgentId: 'claude',
    discussionId: 'disc-disagree',
    revision: 4,
    tier: 'high',
    round: 3,
    maxRounds: 3,
    status: 'awaiting_user',
    brief: {
      kind: 'proposal',
      goal: 'Refactor token fence',
      ownerPaths: ['apps/cli/src/start.ts'],
      summary: 'Add epoch validation.',
      risksOrAssumptions: [],
    },
    participants: [
      {
        slotId: 'auditor-1',
        requestedAgentId: 'codex',
        effectiveAgentId: 'claude',
        effectiveModelId: 'claude-opus-5-5',
        sameProviderAdversarial: true,
        badges: ['same_provider_adversarial'],
      },
    ],
    roundsHistory: [],
    points: [
      {
        pointId: 'P1',
        createdRound: 1,
        raisedBySlotId: 'auditor-1',
        raisedByAgentId: 'claude',
        severity: 'blocker',
        title: 'Epoch check ordering',
        claim: 'Check committedMutations before expectedRevision.',
        evidenceRefs: [{ path: 'apps/cli/src/start.ts', lineStart: 10, lineEnd: 20 }],
        status: 'disputed',
        primaryReplies: [
          {
            round: 2,
            action: 'defend',
            rationale: 'Already checked at top of handler.',
            evidenceRefs: [{ path: 'apps/cli/src/start.ts', lineStart: 1, lineEnd: 9 }],
            atMs: 900,
          },
        ],
        auditorVerdicts: [
          {
            round: 3,
            slotId: 'auditor-1',
            agentId: 'claude',
            verdict: 'contest',
            rationale: 'Decide path missed it.',
            evidenceRefs: [],
            atMs: 950,
          },
        ],
        userDecision: null,
      },
    ],
    pendingUserAction: {
      reason: 'disagreement',
      openPointIds: ['P1'],
    },
    approvedReserveKeys: [],
    finalDirective: null,
    directiveRevision: null,
    ackedDirectiveRevision: null,
    committedMutations: [],
    createdAtMs: 500,
    updatedAtMs: 1_000,
    ...overrides,
  };
}

function setSessionInStore(
  sessionId: string,
  summary: SessionAuditDiscussionSummaryV1 | null,
  options: Readonly<{
    active?: boolean;
    activeAt?: number;
    serverId?: string;
    clearSummaryKey?: boolean;
    extraMeta?: Record<string, unknown>;
  }> = {},
) {
  const store = reactiveStoreHolder.store;
  const prevSession = store.getState().sessions[sessionId];
  const prevMeta = { ...(prevSession?.metadata ?? {}) };
  if (options.clearSummaryKey) {
    delete prevMeta[SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY];
  }
  const nextMetadata = {
    flavor: 'agy',
    nativeTerminal: true,
    agySessionId: 'conv-123',
    path: '/repo',
    machineId: 'machine-1',
    ...prevMeta,
    ...(summary ? { [SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY]: summary } : {}),
    ...(options.extraMeta ?? {}),
  };
  store.setState((prev: StorageState) => ({
    sessions: {
      ...prev.sessions,
      [sessionId]: {
        ...(prevSession ?? {}),
        id: sessionId,
        active: options.active ?? prevSession?.active ?? true,
        activeAt: options.activeAt ?? prevSession?.activeAt ?? 1_000,
        ...(options.serverId !== undefined
          ? { serverId: options.serverId }
          : prevSession?.serverId !== undefined
            ? { serverId: prevSession.serverId }
            : {}),
        metadata: nextMetadata,
      } as any,
    },
  }));
}

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({
    translate: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  });
});

vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

vi.mock('expo-clipboard', () => ({
  setStringAsync: copyTextSpy,
}));

vi.mock('@/sync/ops/modelDiscovery', () => ({
  discoverMachineModels: discoverMachineModelsSpy,
}));

vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
  useActiveServerSnapshot: () => activeServerState.current,
}));

vi.mock('@/sync/domains/server/serverRuntime', () => ({
  getActiveServerSnapshot: () => activeServerState.current,
}));

vi.mock('@/sync/domains/state/storage', async () => {
  const {
    createReactiveStorageStoreMock,
    createStorageModuleStub,
    createStorageStoreProxy,
  } = await import('@/dev/testkit/mocks/storage');
  reactiveStoreHolder.store = createReactiveStorageStoreMock({
    sessions: {},
    machines: {},
  });
  const proxy = createStorageStoreProxy(() => reactiveStoreHolder.store);
  return createStorageModuleStub({
    getStorage: () => proxy,
    storage: proxy,
    useSessionServerId: (sessionId: string) =>
      proxy((state: StorageState) => (state.sessions[sessionId] as any)?.serverId ?? null),
    useSetting: ((key: string) => reactiveStoreHolder.settings[key]) as any,
    useSettingMutable: ((key: string) => [
      reactiveStoreHolder.settings[key],
      (next: unknown) => {
        reactiveStoreHolder.settings[key] = next;
        reactiveStoreHolder.store.setState((prev: StorageState) => ({ ...prev }));
      },
    ]) as any,
  });
});

vi.mock('@/sync/store/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/store/hooks')>();
  return {
    ...actual,
    useAllMachines: () => [{ id: 'machine-1', metadata: { host: 'mac' } }] as any,
    useLocalSetting: () => 1 as any,
    useSessionServerId: (sessionId: string) =>
      reactiveStoreHolder.store(
        (state: StorageState) => (state.sessions[sessionId] as any)?.serverId ?? null,
      ),
  };
});

vi.mock('@/sync/ops/sessionMachineTarget', () => ({
  canUseSessionRpc: (sessionId: string) =>
    reactiveStoreHolder.store?.getState().sessions[sessionId]?.active === true,
  readMachineControlTargetForSession: () => ({ machineId: 'machine-1', basePath: '/repo' }),
}));

vi.mock('@/components/sessions/sessionStopArchiveFlow', () => ({
  stopSessionAndWaitUntilEnded: async (p: any) => {
    await p.stopSession();
    return null;
  },
}));

vi.mock('@/sync/ops/sessions', () => ({
  resumeSession: (...args: any[]) => resumeSessionSpy(...args),
  sessionStopWithServerScope: (...args: any[]) => stopSessionSpy(...args),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId', () => ({
  resolvePreferredServerIdForSessionId: (sessionId: string) =>
    (reactiveStoreHolder.store?.getState().sessions[sessionId] as any)?.serverId
    ?? activeServerState.current.serverId,
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', () => ({
  sessionRpcWithServerScope: (...args: unknown[]) => sessionRpcSpy(...args),
}));

vi.mock('@/components/ui/lists/ItemGroup', () => ({
  ItemGroup: (props: any) => React.createElement('ItemGroup', props, props.children),
}));

vi.mock('@/components/ui/lists/Item', () => ({
  Item: (props: any) =>
    React.createElement('Item', props, props.rightElement ?? null, props.children ?? null),
}));

vi.mock('@/components/ui/forms/Switch', () => ({
  Switch: (props: any) => React.createElement('Switch', props),
}));

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
  DropdownMenu: (props: any) => React.createElement('DropdownMenu', props),
}));

vi.mock('@/components/ui/icons/Icon', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/ui/icons/Icon')>()),
  Icon: (props: any) => React.createElement('Icon', props),
}));

vi.mock('@/agents/registry/AgentIcon', () => ({
  AgentIcon: (props: any) => React.createElement('AgentIcon', props),
}));

vi.mock('@/components/markdown/MarkdownView', () => ({
  MarkdownView: (props: any) => React.createElement('MarkdownView', props, props.markdown),
}));

describe('Session Audit Simple Toggle, StrictMode Lifecycle, Scope Isolation & Right-Panel Settings', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    // Preload lazy settings module once so React.lazy resolves deterministically inside act(...)
    await import('@/components/settings/auditDiscussion/AuditDiscussionSettingsSection');
    sessionRpcSpy.mockReset();
    copyTextSpy.mockClear();
    stopSessionSpy.mockClear();
    resumeSessionSpy.mockClear();
    discoverMachineModelsSpy.mockClear();
    activeServerState.current = {
      serverId: 'srv-1',
      serverUrl: 'https://srv-1.example.test',
      generation: 1,
    };
    reactiveStoreHolder.settings = {
      auditDiscussionSettingsV1: structuredClone(DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1),
      recentMachinePaths: [],
    };
    if (reactiveStoreHolder.store) {
      reactiveStoreHolder.store.setState({ sessions: {}, machines: {} } as Partial<StorageState>);
    }
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    const unexpectedReactErrors = consoleErrorSpy.mock.calls.filter((args) =>
      args.some((arg) => {
        const text = String(arg);
        return (
          text.includes('not wrapped in act')
          || text.includes('getSnapshot should be cached')
          || text.includes('Maximum update depth exceeded')
        );
      }),
    );
    consoleErrorSpy.mockRestore();
    standardCleanup();
    expect(unexpectedReactErrors).toEqual([]);
  });

  it('forwards auditDiscussionMode: "on" in both spawn and resume session payloads', () => {
    const spawnParams = buildSpawnHappySessionRpcParams({
      machineId: 'm-1',
      directory: '/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'agy' },
      auditDiscussionMode: 'on',
    });
    expect(spawnParams.auditDiscussionMode).toBe('on');

    const resumeParams = buildResumeHappySessionRpcParams({
      sessionId: 'sess-1',
      directory: '/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'agy' },
      auditDiscussionMode: 'on',
    });
    expect(resumeParams.auditDiscussionMode).toBe('on');
  });

  it('toggles ON/OFF under StrictMode from the session\'s bar (even on legacy pendingUserDecisionCount > 0), clears busy state, and reconnects legacy runners on METHOD_NOT_AVAILABLE', async () => {
    setSessionInStore(
      'sess-1',
      buildSummary({
        mode: 'off',
        status: 'awaiting_user',
        pendingUserDecisionCount: 2,
        pendingUserReason: 'disagreement',
      }),
    );

    const { SessionAuditToolbarControl } = await import('./SessionAuditToolbarControl');
    const { useSessionAuditSwitch } = await import('./useSessionAuditSwitch');
    const openSpy = vi.fn();
    function BarAudit(props: Readonly<{ sessionId: string; serverId?: string }>) {
      return (
        <SessionAuditToolbarControl
          size="sm"
          glyphSize={16}
          iconOnly={false}
          audit={useSessionAuditSwitch(props)}
          onOpen={openSpy}
        />
      );
    }

    sessionRpcSpy.mockResolvedValueOnce({
      ok: true,
      mode: 'on',
      summary: buildSummary({
        discussionId: null,
        ledgerRevision: 0,
        status: null,
        tier: null,
        round: 0,
        maxRounds: 0,
        openPointsCount: 0,
        pendingUserDecisionCount: 0,
        pendingUserReason: null,
        badges: [],
        updatedAt: 2_000,
      }),
    });

    const toolbarScreen = await renderScreen(<React.StrictMode><BarAudit sessionId="sess-1" /></React.StrictMode>);

    expect(toolbarScreen.root.findAllByType('DropdownMenu' as any)).toHaveLength(0);

    const auditToggle = toolbarScreen.findByTestId('session-native-terminal-audit-toggle');
    expect(auditToggle).toBeTruthy();

    await act(async () => {
      auditToggle!.props.onPress();
      await flushHookEffects();
    });

    expect(
      toolbarScreen.findByTestId('session-native-terminal-audit-toggle')?.props.accessibilityState
        ?.busy,
    ).toBe(false);
    expect(sessionRpcSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-1',
        method: SESSION_RPC_METHODS.SESSION_AUDIT_SET_MODE,
        payload: { mode: 'on' },
      }),
    );
    expect(stopSessionSpy).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();

    setSessionInStore('sess-legacy', null);
    sessionRpcSpy.mockResolvedValueOnce({
      ok: false,
      error: 'RPC method not available',
      errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
    });

    const legacyScreen = await renderScreen(<React.StrictMode><BarAudit sessionId="sess-legacy" serverId="srv-1" /></React.StrictMode>);
    const legacyToggle = legacyScreen.findByTestId('session-native-terminal-audit-toggle');
    await act(async () => {
      legacyToggle!.props.onPress();
      await flushHookEffects();
    });

    expect(stopSessionSpy).toHaveBeenCalledTimes(1);
    expect(resumeSessionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-legacy',
        resume: 'conv-123',
        auditDiscussionMode: 'on',
      }),
    );
  });

  it('renders read-only autonomous discussion points without human-referee buttons, settles under StrictMode, suppresses duplicate reads, and keeps abort available on running/awaiting_primary/awaiting_user', async () => {
    const sampleLedger = buildLedger({ sessionId: 'sess-2', discussionId: 'disc-disagree', revision: 4 });
    setSessionInStore(
      'sess-2',
      buildSummary({ discussionId: 'disc-disagree', ledgerRevision: 4, updatedAt: 1_000 }),
    );

    let getCount = 0;
    const staleGetDeferred = createDeferred<any>();

    sessionRpcSpy.mockImplementation(async ({ method }: { method: string; payload: any }) => {
      if (method === SESSION_RPC_METHODS.SESSION_AUDIT_GET) {
        getCount += 1;
        return {
          ok: true,
          mode: 'on',
          summary: reactiveStoreHolder.store.getState().sessions['sess-2'].metadata[
            SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY
          ],
          ledger: sampleLedger,
        };
      }
      if (method === SESSION_RPC_METHODS.SESSION_AUDIT_ABORT) {
        const abortedLedger: AuditDiscussionLedgerV1 = {
          ...sampleLedger,
          revision: 5,
          status: 'aborted',
          pendingUserAction: null,
        };
        return {
          ok: true,
          status: 'aborted',
          revision: 5,
          ledger: abortedLedger,
        };
      }
      return { ok: false, error: 'unexpected' };
    });

    const { SessionAuditDiscussionSurface } = await import('./SessionAuditDiscussionSurface');

    // 1. Inactive mount issues zero RPCs and mounts zero settings dropdowns
    const screen = await renderScreen(
      <React.StrictMode>
        <SessionAuditDiscussionSurface sessionId="sess-2" isActive={false} />
      </React.StrictMode>,
    );
    expect(sessionRpcSpy).not.toHaveBeenCalled();
    expect(screen.root.findAllByType('DropdownMenu' as any)).toHaveLength(0);

    // 2. Active mount under StrictMode settles ledger cleanly with read-only point rows and ZERO human-referee buttons
    await act(async () => {
      await screen.update(
        <React.StrictMode>
          <SessionAuditDiscussionSurface sessionId="sess-2" isActive={true} />
        </React.StrictMode>,
      );
      await flushHookEffects();
    });

    expect(screen.findByTestId('audit-badge:same_provider_adversarial')).toBeTruthy();
    expect(screen.findByTestId('audit-point-row:P1')).toBeTruthy();
    expect(screen.findByTestId('audit-point-P1-accept-auditor')).toBeNull();
    expect(screen.findByTestId('audit-point-P1-accept-primary')).toBeNull();
    expect(screen.findByTestId('audit-point-P1-toggle-custom')).toBeNull();
    expect(screen.findByTestId('audit-directive-ready-banner')).toBeNull();
    // Mixed-version safety: legacy awaiting_user ledger MUST still expose Cancel/Abort button!
    const abortBtn = screen.findByTestId('audit-abort-button');
    expect(abortBtn).toBeTruthy();
    expect(discoverMachineModelsSpy).not.toHaveBeenCalled();
    const getCountAfterMount = getCount;
    expect(getCountAfterMount).toBeGreaterThanOrEqual(1);

    // 3. Clicking Cancel/Abort commits revision 5 locally; subsequent summary catch-up to revision 5 MUST issue 0 extra GETs
    await act(async () => {
      abortBtn!.props.onPress();
      await flushHookEffects();
    });
    expect(screen.findByTestId('audit-abort-button')).toBeNull();

    await act(async () => {
      setSessionInStore(
        'sess-2',
        buildSummary({
          discussionId: 'disc-disagree',
          ledgerRevision: 5,
          status: 'aborted',
          openPointsCount: 1,
          pendingUserDecisionCount: 0,
          pendingUserReason: null,
          hasUnackedDirective: false,
          updatedAt: 2_000,
        }),
      );
      await flushHookEffects();
    });
    expect(getCount).toBe(getCountAfterMount);

    // 4. Closing and reopening tab with unchanged revision preserves ledger with 0 extra GETs
    await act(async () => {
      await screen.update(
        <React.StrictMode>
          <SessionAuditDiscussionSurface sessionId="sess-2" isActive={false} />
        </React.StrictMode>,
      );
      await screen.update(
        <React.StrictMode>
          <SessionAuditDiscussionSurface sessionId="sess-2" isActive={true} />
        </React.StrictMode>,
      );
      await flushHookEffects();
    });
    expect(getCount).toBe(getCountAfterMount);

    // 5. Simulate an older rev-4 read resolving late after rev-5 abort -> rev-5 MUST win (abort button stays hidden)
    sessionRpcSpy.mockImplementationOnce(() => staleGetDeferred.promise);
    await act(async () => {
      setSessionInStore(
        'sess-2',
        buildSummary({
          discussionId: 'disc-disagree',
          ledgerRevision: 6,
          status: 'aborted',
          pendingUserDecisionCount: 0,
          pendingUserReason: null,
          updatedAt: 3_000,
        }),
      );
      await flushHookEffects();
    });

    await act(async () => {
      staleGetDeferred.resolve({
        ok: true,
        mode: 'on',
        summary: buildSummary({ discussionId: 'disc-disagree', ledgerRevision: 4 }),
        ledger: { ...sampleLedger, revision: 4, status: 'awaiting_user' },
      });
      await flushHookEffects();
    });
    expect(screen.findByTestId('audit-abort-button')).toBeNull();
  });

  it('isolates ledger across A -> B -> A session switches and serverId changes, rejecting delayed mutations from prior activations', async () => {
    const ledgerA = buildLedger({
      sessionId: 'sess-A',
      discussionId: 'disc-A',
      revision: 2,
      status: 'running',
      pendingUserAction: null,
      brief: {
        kind: 'proposal',
        goal: 'Goal for Session A',
        ownerPaths: [],
        summary: 'Summary A',
        risksOrAssumptions: [],
      },
    });
    const ledgerB = buildLedger({
      sessionId: 'sess-B',
      discussionId: 'disc-B',
      revision: 1,
      status: 'converged',
      pendingUserAction: null,
      points: [],
      brief: {
        kind: 'proposal',
        goal: 'Goal for Session B',
        ownerPaths: [],
        summary: 'Summary B',
        risksOrAssumptions: [],
      },
    });

    setSessionInStore('sess-A', buildSummary({ discussionId: 'disc-A', ledgerRevision: 2, status: 'running', pendingUserDecisionCount: 0, pendingUserReason: null }));
    setSessionInStore('sess-B', buildSummary({ discussionId: 'disc-B', ledgerRevision: 1, status: 'converged', pendingUserDecisionCount: 0, pendingUserReason: null }));

    const delayedAbortA = createDeferred<any>();
    const serverIdsSeen: Array<string | null | undefined> = [];

    sessionRpcSpy.mockImplementation(async ({ sessionId, serverId, method }: any) => {
      if (method === SESSION_RPC_METHODS.SESSION_AUDIT_GET) {
        serverIdsSeen.push(serverId);
        return {
          ok: true,
          mode: 'on',
          summary: buildSummary({ discussionId: sessionId === 'sess-A' ? 'disc-A' : 'disc-B', ledgerRevision: sessionId === 'sess-A' ? 2 : 1 }),
          ledger: sessionId === 'sess-A' ? ledgerA : ledgerB,
        };
      }
      if (method === SESSION_RPC_METHODS.SESSION_AUDIT_ABORT) {
        return delayedAbortA.promise;
      }
      return { ok: false, error: 'unexpected' };
    });

    const { SessionAuditDiscussionSurface } = await import('./SessionAuditDiscussionSurface');

    const screen = await renderScreen(
      <SessionAuditDiscussionSurface sessionId="sess-A" serverId="srv-1" isActive={true} />,
    );
    await act(async () => {
      await flushHookEffects();
    });
    expect(screen.findByTestId('audit-abort-button')).toBeTruthy();

    // Start abort on sess-A (in-flight), then switch A -> B -> A
    await act(async () => {
      screen.findByTestId('audit-abort-button')!.props.onPress();
    });

    await act(async () => {
      await screen.update(
        <SessionAuditDiscussionSurface sessionId="sess-B" serverId="srv-1" isActive={true} />,
      );
      await flushHookEffects();
    });
    // sess-A's running abort button MUST NOT leak into converged sess-B!
    expect(screen.findByTestId('audit-abort-button')).toBeNull();

    // Switch back to sess-A after sess-A moved to a brand-new running discussion disc-A2
    const ledgerA2 = buildLedger({
      sessionId: 'sess-A',
      discussionId: 'disc-A2',
      revision: 1,
      status: 'running',
      pendingUserAction: null,
      points: [],
      brief: {
        kind: 'proposal',
        goal: 'Goal for Session A2',
        ownerPaths: [],
        summary: 'Summary A2',
        risksOrAssumptions: [],
      },
    });
    sessionRpcSpy.mockImplementation(async ({ serverId, method }: any) => {
      if (method === SESSION_RPC_METHODS.SESSION_AUDIT_GET) {
        serverIdsSeen.push(serverId);
        return {
          ok: true,
          mode: 'on',
          summary: buildSummary({ discussionId: 'disc-A2', ledgerRevision: 1, status: 'running' }),
          ledger: ledgerA2,
        };
      }
      return { ok: false, error: 'unexpected' };
    });
    await act(async () => {
      setSessionInStore('sess-A', buildSummary({ discussionId: 'disc-A2', ledgerRevision: 1, status: 'running', pendingUserDecisionCount: 0, pendingUserReason: null }));
      await screen.update(
        <SessionAuditDiscussionSurface sessionId="sess-A" serverId="srv-1" isActive={true} />,
      );
      await flushHookEffects();
    });

    // Late completion of abort(disc-A) from activation #1 MUST be rejected and NOT overwrite running disc-A2!
    await act(async () => {
      delayedAbortA.resolve({
        ok: true,
        status: 'aborted',
        revision: 3,
        ledger: { ...ledgerA, revision: 3, status: 'aborted' },
      });
      await flushHookEffects();
    });
    expect(screen.findByTestId('audit-abort-button')).toBeTruthy();

    // Changing serverId on the same sessionId MUST trigger a fresh fetch against srv-2!
    await act(async () => {
      await screen.update(
        <SessionAuditDiscussionSurface sessionId="sess-A" serverId="srv-2" isActive={true} />,
      );
      await flushHookEffects();
    });
    expect(serverIdsSeen).toContain('srv-2');
  });

  it('surfaces retry UI on failed reads and re-runs discovery automatically when an inactive or upgraded runner reconnects', async () => {
    // 1. Start inactive with no summary -> 0 RPCs while inactive, then reconnects active -> fetches automatically!
    setSessionInStore('sess-rec', null, { active: false, activeAt: 1_000 });

    const recoveredLedger = buildLedger({
      sessionId: 'sess-rec',
      discussionId: 'disc-rec',
      revision: 1,
      status: 'converged',
      pendingUserAction: null,
      points: [],
      directiveRevision: 1,
      ackedDirectiveRevision: null,
    });

    let failNextRead = true;
    sessionRpcSpy.mockImplementation(async ({ method }: any) => {
      if (method === SESSION_RPC_METHODS.SESSION_AUDIT_GET) {
        if (failNextRead) {
          return { ok: false, error: 'Daemon socket timeout' };
        }
        return {
          ok: true,
          mode: 'on',
          summary: buildSummary({ discussionId: 'disc-rec', ledgerRevision: 1, status: 'converged', hasUnackedDirective: true }),
          ledger: recoveredLedger,
        };
      }
      return { ok: false, error: 'unexpected' };
    });

    const { SessionAuditDiscussionSurface } = await import('./SessionAuditDiscussionSurface');

    const screen = await renderScreen(
      <SessionAuditDiscussionSurface sessionId="sess-rec" isActive={true} />,
    );
    expect(sessionRpcSpy).not.toHaveBeenCalled();

    // Session comes online -> triggers discovery read -> fails with timeout -> renders retry button!
    await act(async () => {
      setSessionInStore('sess-rec', null, { active: true, activeAt: 2_000 });
      await flushHookEffects();
    });
    const retryBtn = screen.findByTestId('audit-load-retry-button');
    expect(retryBtn).toBeTruthy();
    expect(screen.getTextContent()).toContain('auditDiscussion.errors.loadFailed\n\nDaemon socket timeout');

    // Clicking retry succeeds and renders the recovered ledger!
    failNextRead = false;
    await act(async () => {
      retryBtn!.props.onPress();
      await flushHookEffects();
    });
    expect(screen.findByTestId('audit-load-retry-button')).toBeNull();
    expect(screen.findByTestId('audit-badge:same_provider_adversarial')).toBeTruthy();

    // Inline settings dropdowns pass explicit popoverBoundaryRef={null} so menus escape narrow drawer clipping
    const stdTargetTrigger = screen.root.findAll(
      (node) => node.props?.popoverBoundaryRef !== undefined && node.props?.itemTrigger?.itemProps?.testID === 'audit-slot-standard-slot1-target-trigger',
    )[0];
    expect(stdTargetTrigger).toBeDefined();
    expect(stdTargetTrigger!.props.popoverBoundaryRef).toBeNull();
  });

  describe('what the page tells about a review', () => {
    const AUDITOR_BRIEF = 'Everything the reviewing model has to know before it starts.';
    const auditor = (
      agentId: AuditParticipantRecordV1['effectiveAgentId'],
      conclusion?: string,
    ): AuditParticipantRecordV1 => ({
      slotId: 'auditor-1',
      requestedAgentId: agentId,
      effectiveAgentId: agentId,
      effectiveModelId: null,
      sameProviderAdversarial: false,
      badges: [],
      ...(conclusion ? { conclusion } : {}),
    });
    const roundRecord = (round: number, participants: AuditParticipantRecordV1[]) => ({
      round, startedAtMs: 1, completedAtMs: 2, deltaSummary: null, participants, noMaterialIssues: false, failureNotes: [],
    });
    const settledPoint = (overrides: Partial<AuditDiscussionPointV1>): AuditDiscussionPointV1 => ({
      ...buildLedger().points[0]!,
      raisedByAgentId: 'codex',
      status: 'resolved',
      primaryReplies: [{ round: 1, action: 'revise', deltaSummary: 'The order is changed.', atMs: 900 }],
      auditorVerdicts: [],
      ...overrides,
    });

    async function renderReview(ledger: AuditDiscussionLedgerV1) {
      const summary = projectSessionAuditDiscussionSummaryV1({ mode: 'on', ledger });
      setSessionInStore(ledger.sessionId, summary);
      sessionRpcSpy.mockResolvedValue({ ok: true, mode: 'on', summary, ledger });
      const { SessionAuditDiscussionSurface } = await import('./SessionAuditDiscussionSurface');
      const screen = await renderScreen(<SessionAuditDiscussionSurface sessionId={ledger.sessionId} isActive={true} />);
      await act(async () => {
        await flushHookEffects();
      });
      return screen;
    }

    it('shows the topic, the result and each reviewer’s own conclusion, and the texts between the models only when asked', async () => {
      const screen = await renderReview(buildLedger({
        sessionId: 'sess-read',
        status: 'converged',
        round: 2,
        pendingUserAction: null,
        brief: { kind: 'proposal', title: 'Order of the `epoch` check', goal: AUDITOR_BRIEF, ownerPaths: [], summary: 'Plan', risksOrAssumptions: [] },
        // Claude holds the reviewer's place now, but the only conclusion was Codex's.
        participants: [auditor('claude')],
        roundsHistory: [roundRecord(1, [auditor('codex', 'One check comes too late.')]), roundRecord(2, [auditor('claude')])],
        points: [settledPoint({}), settledPoint({ pointId: 'P2', severity: 'minor', title: 'Name `it` better', primaryReplies: [] })],
      }));

      const closed = screen.getTextContent();
      expect(closed).toContain('Order of the epoch check');
      expect(screen.findByTestId('audit-point-row:P2')!.props.title).toBe('Name it better');
      expect(closed).toContain('auditDiscussion.standing.agreed');
      expect(closed).toContain('One check comes too late.');
      expect(screen.findByTestId('audit-reviewer:auditor-1')!.findAllByType('AgentIcon' as any).map((icon) => icon.props.agentId)).toEqual(['codex']);
      expect(closed).not.toContain(AUDITOR_BRIEF);
      expect(closed).not.toContain('Check committedMutations before expectedRevision.');

      await screen.pressByTestIdAsync('audit-point-row:P1');
      const opened = screen.getTextContent();
      expect(opened).toContain('Check committedMutations before expectedRevision.');
      expect(opened).toContain('The order is changed.');

      await screen.pressByTestIdAsync('audit-brief-toggle');
      expect(screen.getTextContent()).toContain(AUDITOR_BRIEF);
    });

    it('names the round of a conclusion only where a later round went by without one', async () => {
      const review = (sessionId: string, lastRound: AuditParticipantRecordV1) => renderReview(buildLedger({
        sessionId,
        status: 'converged',
        round: 2,
        pendingUserAction: null,
        participants: [lastRound],
        roundsHistory: [roundRecord(1, [auditor('codex', 'One check comes too late.')]), roundRecord(2, [lastRound])],
        points: [],
      }));
      const firstRound = 'auditDiscussion.review.round:{"round":1}';

      expect((await review('sess-latest', auditor('codex', 'Nothing is left.'))).getTextContent()).not.toContain('auditDiscussion.review.round:');
      expect((await review('sess-earlier', auditor('codex'))).getTextContent()).toContain(firstRound);
    });

    it('names the kind of review where the record has no topic, and never the text written for the reviewer', async () => {
      const screen = await renderReview(buildLedger({
        sessionId: 'sess-untitled',
        status: 'converged',
        pendingUserAction: null,
        brief: { kind: 'diff', goal: AUDITOR_BRIEF, ownerPaths: [], summary: 'Diff', risksOrAssumptions: [] },
        points: [],
      }));

      expect(screen.findByTestId('audit-review-title')!.props.children).toBe('auditDiscussion.review.diff');
      expect(screen.getTextContent()).not.toContain(AUDITOR_BRIEF);
      expect(screen.getTextContent()).toContain('auditDiscussion.standingDetail.noIssues');
    });

    it('leaves a question to the user even though the models agreed on the rest', async () => {
      const screen = await renderReview(buildLedger({
        sessionId: 'sess-question',
        status: 'converged',
        pendingUserAction: null,
        points: [settledPoint({
          primaryReplies: [{ round: 1, action: 'ask_user', question: 'Keep the old order?', options: ['Yes', 'No'], atMs: 900 }],
        })],
      }));

      const text = screen.getTextContent();
      expect(text).toContain('auditDiscussion.standing.forUser');
      expect(text).not.toContain('auditDiscussion.standing.agreed');
      expect(screen.findByTestId('audit-point-row:P1')!.props.subtitle).toContain('auditDiscussion.points.outcome.question');
    });

    it('says so when a review could not be cancelled, and lets the user try again', async () => {
      const running = buildLedger({ sessionId: 'sess-cancel', status: 'running', pendingUserAction: null });
      const screen = await renderReview(running);
      sessionRpcSpy.mockResolvedValue({ ok: false, error: 'The file is locked' });

      await screen.pressByTestIdAsync('audit-abort-button');
      expect(screen.findByTestId('audit-cancel-error-banner')).toBeTruthy();
      expect(screen.getTextContent()).toContain('auditDiscussion.errors.cancelFailed');
      expect(screen.getTextContent()).toContain('auditDiscussion.standing.reviewing');

      sessionRpcSpy.mockResolvedValue({ ok: true, status: 'aborted', ledger: { ...running, revision: 5, status: 'aborted' } });
      await screen.pressByTestIdAsync('audit-cancel-retry-button');
      expect(screen.findByTestId('audit-cancel-error-banner')).toBeNull();
      expect(screen.getTextContent()).toContain('auditDiscussion.standing.cancelled');
    });

    it('keeps a late failure to cancel out of the next review', async () => {
      const screen = await renderReview(buildLedger({ sessionId: 'sess-late', discussionId: 'disc-first', status: 'running', pendingUserAction: null }));
      const lateAnswer = createDeferred<unknown>();
      sessionRpcSpy.mockReturnValue(lateAnswer.promise);
      await screen.pressByTestIdAsync('audit-abort-button');

      const next = buildLedger({ sessionId: 'sess-late', discussionId: 'disc-second', revision: 1, status: 'running', pendingUserAction: null });
      const summary = projectSessionAuditDiscussionSummaryV1({ mode: 'on', ledger: next });
      sessionRpcSpy.mockResolvedValue({ ok: true, mode: 'on', summary, ledger: next });
      await act(async () => {
        setSessionInStore('sess-late', summary);
        await flushHookEffects();
      });
      await act(async () => {
        lateAnswer.resolve({ ok: false, error: 'The file is locked' });
        await flushHookEffects();
      });

      expect(screen.findByTestId('audit-abort-button')).toBeTruthy();
      expect(screen.findByTestId('audit-cancel-error-banner')).toBeNull();
    });

    it('tells that a review is over while its session is not running, and why the rest is missing', async () => {
      setSessionInStore('sess-ended', buildSummary({ status: 'converged', pendingUserDecisionCount: 0, pendingUserReason: null }), { active: false });
      const { SessionAuditDiscussionSurface } = await import('./SessionAuditDiscussionSurface');
      const screen = await renderScreen(<SessionAuditDiscussionSurface sessionId="sess-ended" isActive={true} />);

      const text = screen.getTextContent();
      expect(text).toContain('auditDiscussion.standing.ended');
      expect(text).toContain('auditDiscussion.standingDetail.sessionNotRunning');
      expect(sessionRpcSpy).not.toHaveBeenCalled();

      await act(async () => {
        setSessionInStore('sess-ended', buildSummary({ discussionId: null, status: null, ledgerRevision: 0 }), { active: false });
        await flushHookEffects();
      });
      expect(screen.getTextContent()).toContain('auditDiscussion.empty.onTitle');
    });
  });
});
