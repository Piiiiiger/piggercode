import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY,
  SESSION_RPC_METHODS,
  type AuditDiscussionLedgerV1,
  type SessionAuditDiscussionSummaryV1,
} from '@piggercode/protocol';

import { renderHook, renderScreen } from '@/dev/testkit';
import { buildSpawnHappySessionRpcParams } from '@/sync/domains/session/spawn/spawnSessionPayload';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const sessionRpcSpy = vi.hoisted(() => vi.fn());
const copyTextSpy = vi.hoisted(() => vi.fn(async () => undefined));

const storeState = vi.hoisted(() => ({
  sessions: {} as Record<string, any>,
  listeners: new Set<() => void>(),
}));

function setSessionSummary(sessionId: string, summary: SessionAuditDiscussionSummaryV1 | null, extraMeta?: Record<string, unknown>) {
  storeState.sessions[sessionId] = {
    id: sessionId,
    active: true,
    metadata: {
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
  });
});

vi.mock('@/sync/ops/sessionMachineTarget', () => ({
  canUseSessionRpc: () => true,
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId', () => ({
  resolvePreferredServerIdForSessionId: () => 'srv-1',
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', () => ({
  sessionRpcWithServerScope: (...args: unknown[]) => sessionRpcSpy(...args),
}));

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
  DropdownMenu: (props: any) => React.createElement('DropdownMenu', props),
}));

vi.mock('@/components/ui/icons/Icon', () => ({
  Icon: (props: any) => React.createElement('Icon', props),
}));

describe('U5: Session Audit Toggle, Closed-Panel Locality & Right-Panel Disagreement Surface', () => {
  beforeEach(() => {
    sessionRpcSpy.mockReset();
    copyTextSpy.mockClear();
    storeState.sessions = {};
    storeState.listeners.clear();
  });

  it('forwards auditDiscussionMode in buildSpawnHappySessionRpcParams for New Session launches', () => {
    const rpcParams = buildSpawnHappySessionRpcParams({
      machineId: 'm-1',
      directory: '/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'agy' },
      auditDiscussionMode: 'high',
    });
    expect(rpcParams.auditDiscussionMode).toBe('high');
  });

  it('preserves summary referential stability on unrelated session updates, issues zero detail RPCs while closed, and toggles mode via toolbar control', async () => {
    setSessionSummary('sess-1', {
      v: 1,
      mode: 'standard',
      discussionId: 'disc-1',
      ledgerRevision: 2,
      status: 'awaiting_user',
      tier: 'standard',
      round: 2,
      maxRounds: 2,
      openPointsCount: 1,
      pendingUserDecisionCount: 1,
      pendingUserReason: 'disagreement',
      hasUnackedDirective: false,
      badges: ['same_provider_adversarial'],
      updatedAt: 1000,
    });

    const { useSessionAuditSummary } = await import('./useSessionAuditSummary');
    const { SessionAuditToolbarControl } = await import('./SessionAuditToolbarControl');

    const hook = await renderHook(() => useSessionAuditSummary('sess-1'));
    const firstSnap = hook.getCurrent();
    expect(firstSnap?.pendingUserDecisionCount).toBe(1);
    expect(sessionRpcSpy).not.toHaveBeenCalled();

    // Unrelated metadata update (e.g. title update) MUST preserve the exact summary reference!
    await act(async () => {
      setSessionSummary('sess-1', null, { customTitle: 'Renamed title' });
    });
    expect(hook.getCurrent()).toBe(firstSnap);
    expect(sessionRpcSpy).not.toHaveBeenCalled();

    sessionRpcSpy.mockResolvedValueOnce({
      ok: true,
      mode: 'high',
      summary: { ...firstSnap!, mode: 'high', updatedAt: 2000 },
    });

    const toolbarScreen = await renderScreen(
      React.createElement(SessionAuditToolbarControl, {
        sessionId: 'sess-1',
        onOpenAuditPanel: vi.fn(),
      }),
    );
    expect(sessionRpcSpy).not.toHaveBeenCalled();

    const menu = toolbarScreen.root.findByType('DropdownMenu' as any);
    await act(async () => {
      menu.props.onSelect('high');
    });

    expect(sessionRpcSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-1',
        method: SESSION_RPC_METHODS.SESSION_AUDIT_SET_MODE,
        payload: { mode: 'high' },
      }),
    );
  });

  it('loads ledger when panel is active, submits idempotent disagreement decisions, and renders safe continuation banner without terminal sendKeys', async () => {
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
      mode: 'high',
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
          mode: 'high',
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
          mode: 'high',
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

    // Inactive mount MUST NOT issue session.audit.get!
    const screen = await renderScreen(
      React.createElement(SessionAuditDiscussionSurface, {
        sessionId: 'sess-2',
        isActive: false,
      }),
    );
    expect(sessionRpcSpy).not.toHaveBeenCalled();

    // Activating the tab fetches ledger details once
    await screen.update(
      React.createElement(SessionAuditDiscussionSurface, {
        sessionId: 'sess-2',
        isActive: true,
      }),
    );
    expect(sessionRpcSpy).toHaveBeenCalledTimes(1);
    expect(screen.findByTestId('audit-badge:same_provider_adversarial')).toBeTruthy();

    const acceptAuditorBtn = screen.findByTestId('audit-point-P1-accept-auditor');
    expect(acceptAuditorBtn).toBeTruthy();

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
    expect(typeof decideCall![0].payload.decisionId).toBe('string');

    // Safe continuation banner is displayed with copy-prompt button (zero sendKeys!)
    const copyBtn = screen.findByTestId('audit-copy-continue-prompt');
    expect(copyBtn).toBeTruthy();
    await act(async () => {
      copyBtn!.props.onPress();
    });
    expect(copyTextSpy).toHaveBeenCalledTimes(1);
  });
});
