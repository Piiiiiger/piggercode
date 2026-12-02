import * as React from 'react';
import {
  readSessionAuditDiscussionSummaryFromMetadata,
  SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY,
  SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY,
  type AuditBadgeCode,
  type SessionAuditDiscussionSummaryV1,
} from '@piggercode/protocol';

import { getStorage } from '@/sync/domains/state/storage';
import type { StorageState } from '@/sync/store/types';

function badgesEqual(a: readonly AuditBadgeCode[], b: readonly AuditBadgeCode[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

type KnownSummaryFields = {
  readonly [K in keyof SessionAuditDiscussionSummaryV1 as string extends K
    ? never
    : number extends K
      ? never
      : symbol extends K
        ? never
        : K]-?: SessionAuditDiscussionSummaryV1[K];
};

type KnownSummaryKey = [keyof KnownSummaryFields] extends [never]
  ? never
  : keyof KnownSummaryFields;

const SUMMARY_FIELD_COMPARATORS: {
  readonly [K in KnownSummaryKey]: (
    a: KnownSummaryFields[K],
    b: KnownSummaryFields[K],
  ) => boolean;
} = {
  v: Object.is,
  mode: Object.is,
  discussionId: Object.is,
  ledgerRevision: Object.is,
  status: Object.is,
  tier: Object.is,
  round: Object.is,
  maxRounds: Object.is,
  openPointsCount: Object.is,
  pendingUserDecisionCount: Object.is,
  pendingUserReason: Object.is,
  hasUnackedDirective: Object.is,
  badges: badgesEqual,
  updatedAt: Object.is,
};

const SUMMARY_KEYS = Object.keys(SUMMARY_FIELD_COMPARATORS) as ReadonlyArray<KnownSummaryKey>;

function summariesEqual(
  a: SessionAuditDiscussionSummaryV1 | null,
  b: SessionAuditDiscussionSummaryV1 | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  for (const key of SUMMARY_KEYS) {
    const equal = SUMMARY_FIELD_COMPARATORS[key] as (x: unknown, y: unknown) => boolean;
    if (!equal(a[key], b[key])) {
      return false;
    }
  }
  return true;
}

/**
 * Lightweight summary-only selector for always-mounted session chrome (toolbar pill & right action rail).
 * Never issues RPCs and stabilizes inside the Zustand selector so React's `useSyncExternalStore`
 * receives an `Object.is`-identical snapshot across repeated reads and across metadata re-decryptions
 * with unchanged audit fields.
 */
export function useSessionAuditSummary(sessionId: string): SessionAuditDiscussionSummaryV1 | null {
  const selectSummary = React.useMemo(() => {
    let initialized = false;
    let prevRawSummary: unknown = undefined;
    let prevRawMode: unknown = undefined;
    let prevSummary: SessionAuditDiscussionSummaryV1 | null = null;

    return (storeState: StorageState): SessionAuditDiscussionSummaryV1 | null => {
      const metadata = storeState.sessions[sessionId]?.metadata as Record<string, unknown> | undefined;
      const rawSummary = metadata?.[SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY];
      const rawMode = metadata?.[SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY];

      // Invariant: readSessionAuditDiscussionSummaryFromMetadata is a deterministic function of
      // (rawSummary, rawMode) alone (with mode fallback stamping updatedAt from parsedMode.data.updatedAt).
      if (initialized && Object.is(rawSummary, prevRawSummary) && Object.is(rawMode, prevRawMode)) {
        return prevSummary;
      }

      const parsed = readSessionAuditDiscussionSummaryFromMetadata(metadata);
      const nextSummary = initialized && summariesEqual(prevSummary, parsed) ? prevSummary : parsed;

      initialized = true;
      prevRawSummary = rawSummary;
      prevRawMode = rawMode;
      prevSummary = nextSummary;
      return nextSummary;
    };
  }, [sessionId]);

  return getStorage()(selectSummary);
}
