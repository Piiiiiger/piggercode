import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1,
  RPC_ERROR_CODES,
  SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY,
  SESSION_RPC_METHODS,
  type AuditDiscussionLedgerV1,
  type SessionAuditDiscussionSummaryV1,
} from '@piggercode/protocol';

import { renderHook, renderScreen } from '@/dev/testkit';
import { buildResumeHappySessionRpcParams } from '@/sync/domains/session/resume/resumeSessionPayload';
import { buildSpawnHappySessionRpcParams } from '@/sync/domains/session/spawn/spawnSessionPayload';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const sessionRpcSpy = vi.hoisted(() => vi.fn());
const copyTextSpy = vi.hoisted(() => vi.fn(async () => undefined));
const stopSessionSpy = vi.hoisted(() => vi.fn(async (..._args: any[]) => ({ success: true })));
const resumeSessionSpy = vi.hoisted(() => vi.fn(async (..._args: any[]) => ({ type: 'success' as const, sessionId: 'sess-legacy' })));
const discoverMachineModelsSpy = vi.hoisted(() => vi.fn(async () => ({ kind: 'success' as const, updatedAt: 1, staticFallback: true, value: { availableModels: [] } })));

const storeState = vi.hoisted(() => ({
  sessions: {} as Record<string, any>,
  settings: {} as Record<string, any>,
  listeners: new Set<() => void>(),
}));

function setSessionSummary(sessionId: string, summary: SessionAuditDiscussionSummaryV1 | null, extraMeta?: Record<string, unknown>) {
  storeState.sessions[sessionId] = {
    id: sessionId,
    active: true,
    metadata: {
      flavor: 'agy',
      nativeTerminal: true,
      agySessionId: 'conv-123',
      path: '/repo',
      machineId: 'machine-1',
      ...(storeState.sessions[sessionId]?.metadata ?? {}),
      ...(summary ? { [SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY]: summary } : {}),
      ...(extraMeta ?? {}),
    },
  };
  for (const listener of storeState.listeners) listener();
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

vi.mock('@/sync/store/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/store/hooks')>();
  return {
    ...actual,
    useAllMachines: () => [{ id: 'machine-1', metadata: { host: 'mac' } }],
    useLocalSetting: () => 1,
  };
});

vi.mock('@/sync/domains/server/serverRuntime', () => ({
  getActiveServerSnapshot: () => ({ serverId: 'srv-1' }),
}));

vi.mock('@/sync/domains/state/storage', async () => {
  const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
  const selectorHook = (selector: (s: any) => any) => {
    const [, force] = React.useReducer((c) => c + 1, 0);
    React.useEffect(() => {
      storeState.listeners.add(force);
      return () => {
        storeState.listeners.delete(force);
      };
    }, []);
    return selector(storeState);
  };
  (selectorHook as any).getState = () => storeState;
  return createStorageModuleStub({
    getStorage: () => selectorHook as any,
    storage: selectorHook as any,
    useSetting: ((key: string) => storeState.settings[key]) as any,
    useSettingMutable: ((key: string) => [
      storeState.settings[key],
      (next: unknown) => {
        storeState.settings[key] = next;
        for (const l of storeState.listeners) l();
      },
    ]) as any,
  });
});

vi.mock('@/sync/ops/sessionMachineTarget', () => ({
  canUseSessionRpc: () => true,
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
  resolvePreferredServerIdForSessionId: () => 'srv-1',
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', () => ({
  sessionRpcWithServerScope: (...args: unknown[]) => sessionRpcSpy(...args),
}));

vi.mock('@/components/ui/lists/ItemGroup', () => ({
  ItemGroup: (props: any) => React.createElement('ItemGroup', props, props.children),
}));

vi.mock('@/components/ui/lists/Item', () => ({
  Item: (props: any) => React.createElement('Item', props, props.rightElement ?? null, props.children ?? null),
}));

vi.mock('@/components/ui/forms/Switch', () => ({
  Switch: (props: any) => React.createElement('Switch', props),
}));

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
  DropdownMenu: (props: any) => React.createElement('DropdownMenu', props),
}));

vi.mock('@/components/ui/icons/Icon', () => ({
  Icon: (props: any) => React.createElement('Icon', props),
}));

describe('Session Audit Simple Toggle, Legacy Reconnect & Right-Panel Inline Settings', () => {
  beforeEach(() => {
    sessionRpcSpy.mockReset();
    copyTextSpy.mockClear();
    stopSessionSpy.mockClear();
    resumeSessionSpy.mockClear();
    discoverMachineModelsSpy.mockClear();
    storeState.sessions = {};
    storeState.settings = {
      auditDiscussionSettingsV1: structuredClone(DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1),
      recentMachinePaths: [],
    };
    storeState.listeners.clear();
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

  it('toggles ON/OFF with 1 click via toolbar pill and seamlessly reconnects legacy pre-upgrade runners on METHOD_NOT_AVAILABLE', async () => {
    setSessionSummary('sess-1', null);

    const { SessionAuditToolbarControl } = await import('./SessionAuditToolbarControl');

    sessionRpcSpy.mockResolvedValueOnce({
      ok: true,
      mode: 'on',
      summary: {
        v: 1,
        mode: 'on',
        discussionId: null,
        ledgerRevision: 0,
        status: null,
        tier: null,
        round: 0,
        maxRounds: 0,
        openPointsCount: 0,
        pendingUserDecisionCount: 0,
        pendingUserReason: null,
        hasUnackedDirective: false,
        badges: [],
        updatedAt: 2000,
      },
    });

    const openPanelSpy = vi.fn();
    const toolbarScreen = await renderScreen(
      React.createElement(SessionAuditToolbarControl, {
        sessionId: 'sess-1',
        onOpenAuditPanel: openPanelSpy,
      }),
    );

    // No dropdown menu in the toolbar! Direct 1-click toggle pill + panel settings icon button
    expect(toolbarScreen.root.findAllByType('DropdownMenu' as any)).toHaveLength(0);

    const togglePill = toolbarScreen.findByTestId('session-native-terminal-audit-toggle');
    expect(togglePill).toBeTruthy();

    await act(async () => {
      togglePill!.props.onPress();
    });

    expect(sessionRpcSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-1',
        method: SESSION_RPC_METHODS.SESSION_AUDIT_SET_MODE,
        payload: { mode: 'on' },
      }),
    );
    expect(stopSessionSpy).not.toHaveBeenCalled();

    // Legacy pre-upgrade session: setMode returns METHOD_NOT_AVAILABLE -> stops old runner and reopens same conversation with auditDiscussionMode: 'on'!
    setSessionSummary('sess-legacy', null);
    sessionRpcSpy.mockResolvedValueOnce({
      ok: false,
      error: 'RPC method not available',
      errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
    });

    const legacyScreen = await renderScreen(
      React.createElement(SessionAuditToolbarControl, {
        sessionId: 'sess-legacy',
        serverId: 'srv-1',
      }),
    );
    const legacyToggle = legacyScreen.findByTestId('session-native-terminal-audit-toggle');
    await act(async () => {
      legacyToggle!.props.onPress();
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

  it('mounts zero RPCs/settings while closed, embeds tier settings directly when open, and submits disagreement decisions', async () => {
    const sampleLedger: AuditDiscussionLedgerV1 = {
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
      updatedAtMs: 1000,
    };

    setSessionSummary('sess-2', {
      v: 1,
      mode: 'on',
      discussionId: 'disc-disagree',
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
      updatedAt: 1000,
    });

    sessionRpcSpy.mockImplementation(async ({ method, payload }: { method: string; payload: any }) => {
      if (method === SESSION_RPC_METHODS.SESSION_AUDIT_GET) {
        return {
          ok: true,
          mode: 'on',
          summary: storeState.sessions['sess-2'].metadata[SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY],
          ledger: sampleLedger,
        };
      }
      if (method === SESSION_RPC_METHODS.SESSION_AUDIT_DECIDE) {
        const convergedLedger: AuditDiscussionLedgerV1 = {
          ...sampleLedger,
          revision: 5,
          status: 'converged',
          pendingUserAction: null,
          directiveRevision: 5,
          ackedDirectiveRevision: null,
          finalDirective: 'USER ACCEPTED AUDITOR on P1',
          points: sampleLedger.points.map((p) =>
            p.pointId === payload.decisions[0].pointId
              ? {
                  ...p,
                  status: 'user_decided',
                  userDecision: {
                    pointId: p.pointId,
                    decision: payload.decisions[0].decision,
                    decidedAtMs: 2000,
                  },
                }
              : p,
          ),
        };
        setSessionSummary('sess-2', {
          v: 1,
          mode: 'on',
          discussionId: 'disc-disagree',
          ledgerRevision: 5,
          status: 'converged',
          tier: 'high',
          round: 3,
          maxRounds: 3,
          openPointsCount: 0,
          pendingUserDecisionCount: 0,
          pendingUserReason: null,
          hasUnackedDirective: true,
          badges: ['same_provider_adversarial'],
          updatedAt: 2000,
        });
        return {
          ok: true,
          status: 'converged',
          revision: 5,
          ledger: convergedLedger,
        };
      }
      return { ok: false, error: 'unexpected' };
    });

    const { SessionAuditDiscussionSurface } = await import('./SessionAuditDiscussionSurface');

    // Inactive mount MUST NOT issue session.audit.get OR mount settings dropdowns!
    const screen = await renderScreen(
      React.createElement(SessionAuditDiscussionSurface, {
        sessionId: 'sess-2',
        isActive: false,
      }),
    );
    expect(sessionRpcSpy).not.toHaveBeenCalled();
    expect(screen.root.findAllByType('DropdownMenu' as any)).toHaveLength(0);

    // Activating the right panel fetches ledger AND mounts inline Claude/GPT/AGY tier settings!
    await screen.update(
      React.createElement(SessionAuditDiscussionSurface, {
        sessionId: 'sess-2',
        isActive: true,
      }),
    );
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(
        screen.root
          .findAllByType('DropdownMenu' as any)
          .some((n) => n.props.itemTrigger?.itemProps?.testID === 'audit-slot-standard-slot1-target-trigger'),
      ).toBe(true);
    });
    expect(sessionRpcSpy).toHaveBeenCalledTimes(1);
    expect(discoverMachineModelsSpy).not.toHaveBeenCalled();
    expect(screen.findByTestId('audit-badge:same_provider_adversarial')).toBeTruthy();

    const acceptAuditorBtn = screen.findByTestId('audit-point-P1-accept-auditor');
    await act(async () => {
      acceptAuditorBtn!.props.onPress();
    });

    const decideCall = sessionRpcSpy.mock.calls.find(
      (c) => c[0]?.method === SESSION_RPC_METHODS.SESSION_AUDIT_DECIDE,
    );
    expect(decideCall).toBeDefined();
    expect(decideCall![0].payload).toMatchObject({
      discussionId: 'disc-disagree',
      expectedRevision: 4,
      decisions: [{ pointId: 'P1', decision: 'accept_auditor' }],
    });

    const copyBtn = screen.findByTestId('audit-copy-continue-prompt');
    await act(async () => {
      copyBtn!.props.onPress();
    });
    expect(copyTextSpy).toHaveBeenCalledTimes(1);
  });
});
