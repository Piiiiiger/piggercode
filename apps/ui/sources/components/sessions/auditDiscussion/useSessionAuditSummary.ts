import * as React from 'react';
import {
  readSessionAuditDiscussionSummaryFromMetadata,
  type SessionAuditDiscussionSummaryV1,
} from '@piggercode/protocol';

import { getStorage } from '@/sync/domains/state/storage';

function summariesEqual(
  a: SessionAuditDiscussionSummaryV1 | null,
  b: SessionAuditDiscussionSummaryV1 | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.mode !== b.mode
    || a.discussionId !== b.discussionId
    || a.ledgerRevision !== b.ledgerRevision
    || a.status !== b.status
    || a.tier !== b.tier
    || a.round !== b.round
    || a.maxRounds !== b.maxRounds
    || a.openPointsCount !== b.openPointsCount
    || a.pendingUserDecisionCount !== b.pendingUserDecisionCount
    || a.pendingUserReason !== b.pendingUserReason
    || a.hasUnackedDirective !== b.hasUnackedDirective
    || a.badges.length !== b.badges.length
  ) {
    return false;
  }
  for (let i = 0; i < a.badges.length; i += 1) {
    if (a.badges[i] !== b.badges[i]) return false;
  }
  return true;
}

/**
 * Lightweight summary-only selector for always-mounted session chrome (toolbar pill & right action rail).
 * Never issues RPCs and preserves referential identity across unrelated session metadata updates (I6).
 */
export function useSessionAuditSummary(sessionId: string): SessionAuditDiscussionSummaryV1 | null {
  const prevRef = React.useRef<SessionAuditDiscussionSummaryV1 | null>(null);

  const rawSummary = getStorage()((storeState) => {
    const metadata = storeState.sessions[sessionId]?.metadata as Record<string, unknown> | undefined;
    return readSessionAuditDiscussionSummaryFromMetadata(metadata);
  });

  if (summariesEqual(prevRef.current, rawSummary)) {
    return prevRef.current;
  }
  prevRef.current = rawSummary;
  return rawSummary;
}
