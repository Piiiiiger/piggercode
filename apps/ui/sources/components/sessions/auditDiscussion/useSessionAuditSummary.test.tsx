import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY,
  SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY,
  type SessionAuditDiscussionSummaryV1,
} from '@piggercode/protocol';

import { createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';

import { useSessionAuditSummary } from './useSessionAuditSummary';

const StrictModeWrapper: React.FC<React.PropsWithChildren> = ({ children }) => (
  <React.StrictMode>{children}</React.StrictMode>
);

function buildSummaryFixture(
  overrides: Partial<SessionAuditDiscussionSummaryV1> = {},
): SessionAuditDiscussionSummaryV1 {
  return {
    v: 1,
    mode: 'high',
    discussionId: 'disc-1',
    ledgerRevision: 2,
    status: 'awaiting_user',
    tier: 'high',
    round: 2,
    maxRounds: 3,
    openPointsCount: 1,
    pendingUserDecisionCount: 1,
    pendingUserReason: 'disagreement',
    hasUnackedDirective: false,
    badges: ['same_provider_adversarial'],
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function writeSessionMetadata(sessionId: string, metadata: Record<string, unknown> | null) {
  const baseSession = createSessionFixture({ id: sessionId, active: true });
  storage.setState((prev) => ({
    sessions: {
      ...prev.sessions,
      [sessionId]: {
        ...baseSession,
        metadata: metadata
          ? ({
              ...baseSession.metadata,
              ...metadata,
            } as typeof baseSession.metadata)
          : null,
      },
    },
  }));
}

describe('useSessionAuditSummary (real Zustand store + React 19 useSyncExternalStore)', () => {
  beforeEach(() => {
    storage.setState(storage.getInitialState(), true);
  });

  afterEach(() => {
    standardCleanup();
    storage.setState(storage.getInitialState(), true);
    vi.restoreAllMocks();
  });

  it('settles cleanly under StrictMode when auditDiscussionSummaryV1 is present without triggering React #185', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const expected = buildSummaryFixture();
    writeSessionMetadata('sess-summary', {
      [SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY]: expected,
    });

    const hook = await renderHook(() => useSessionAuditSummary('sess-summary'), {
      wrapper: StrictModeWrapper,
    });

    expect(hook.getCurrent()).toEqual(expected);
    expect(
      consoleErrorSpy.mock.calls.some((args) =>
        args.some((arg) => String(arg).includes('getSnapshot should be cached')),
      ),
    ).toBe(false);
  });

  it('settles cleanly on mode-only metadata fallback and when invalid summary falls back to valid mode', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    writeSessionMetadata('sess-mode', {
      [SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY]: { invalid: true },
      [SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY]: {
        v: 1,
        mode: 'standard',
        updatedAt: 42_000,
      },
    });

    const hook = await renderHook(() => useSessionAuditSummary('sess-mode'), {
      wrapper: StrictModeWrapper,
    });

    const current = hook.getCurrent();
    expect(current).toEqual({
      v: 1,
      mode: 'standard',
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
      updatedAt: 42_000,
    });
    expect(
      consoleErrorSpy.mock.calls.some((args) =>
        args.some((arg) => String(arg).includes('getSnapshot should be cached')),
      ),
    ).toBe(false);
  });

  it('preserves exact reference and suppresses consumer re-renders across unrelated store updates and full metadata re-decodes', async () => {
    const initialSummary = buildSummaryFixture();
    writeSessionMetadata('sess-stable', {
      [SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY]: initialSummary,
    });

    let renderCount = 0;
    const hook = await renderHook(
      () => {
        renderCount += 1;
        return useSessionAuditSummary('sess-stable');
      },
      { wrapper: StrictModeWrapper },
    );

    const firstRef = hook.getCurrent();
    const baselineRenders = renderCount;

    // 1. Unrelated session added to store -> 0 extra renders, identical reference
    await act(async () => {
      writeSessionMetadata('sess-other', { customTitle: 'Other session' });
    });
    expect(hook.getCurrent()).toBe(firstRef);
    expect(renderCount - baselineRenders).toBe(0);

    // 2. Full metadata re-decryption (JSON.parse clone of identical summary + unrelated metadata field update)
    const redecodedSummary = JSON.parse(JSON.stringify(initialSummary)) as SessionAuditDiscussionSummaryV1;
    expect(redecodedSummary).not.toBe(initialSummary);

    await act(async () => {
      writeSessionMetadata('sess-stable', {
        [SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY]: redecodedSummary,
        readStateV1: { v: 1, sessionSeq: 9, pendingActivityAt: 0, updatedAt: 9_000 },
        customTitle: 'Renamed without changing audit summary',
      });
    });

    expect(hook.getCurrent()).toBe(firstRef);
    expect(renderCount - baselineRenders).toBe(0);
  });

  it('publishes an updated summary when updatedAt or badges change, switches sessionId cleanly, and clears to null', async () => {
    const sess1Summary = buildSummaryFixture({ updatedAt: 1_000 });
    const sess2Summary = buildSummaryFixture({
      discussionId: 'disc-2',
      pendingUserDecisionCount: 2,
      badges: ['cross_provider_fallback'],
      updatedAt: 2_000,
    });
    writeSessionMetadata('sess-1', {
      [SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY]: sess1Summary,
    });
    writeSessionMetadata('sess-2', {
      [SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY]: sess2Summary,
    });

    const hook = await renderHook((sessionId: string) => useSessionAuditSummary(sessionId), {
      initialProps: 'sess-1',
      wrapper: StrictModeWrapper,
    });

    const firstRef = hook.getCurrent();
    expect(firstRef?.updatedAt).toBe(1_000);

    // Timestamp-only update MUST publish the fresh updatedAt rather than returning stale cached data
    await act(async () => {
      writeSessionMetadata('sess-1', {
        [SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY]: buildSummaryFixture({ updatedAt: 1_500 }),
      });
    });
    expect(hook.getCurrent()).not.toBe(firstRef);
    expect(hook.getCurrent()?.updatedAt).toBe(1_500);

    // Switching sessionId on the same mounted hook instance reads the new session's summary
    const switched = await hook.rerender('sess-2');
    expect(switched).toEqual(sess2Summary);

    // Clearing audit metadata transitions cleanly back to null
    await act(async () => {
      writeSessionMetadata('sess-2', {});
    });
    expect(hook.getCurrent()).toBeNull();
  });
});
