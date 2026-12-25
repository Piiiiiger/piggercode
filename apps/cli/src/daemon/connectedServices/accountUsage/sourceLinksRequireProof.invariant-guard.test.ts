import {
  buildProviderAccountUsageRecordId,
  type ConnectedServiceUsageSourceV1,
  type ProviderAccountUsageRecordKeyV1,
  type ProviderAccountUsageSnapshotV1,
} from '@piggercode/protocol';
import { describe, expect, it, vi } from 'vitest';

import { recordProviderAccountUsageSnapshotForSession } from './record';

function createSnapshot(accountSubjectId = 'acct_live'): ProviderAccountUsageSnapshotV1 {
  const recordKey: ProviderAccountUsageRecordKeyV1 = {
    providerId: 'codex',
    accountSubjectId,
    subjectKind: 'account',
    quotaScope: 'account',
  };
  return {
    v: 1,
    recordId: buildProviderAccountUsageRecordId(recordKey),
    recordKey,
    providerId: 'codex',
    accountSubject: { kind: 'providerSubject', id: accountSubjectId },
    observedAtMs: 1_000,
    fetchedAtMs: 1_000,
    staleAfterMs: 300_000,
    source: 'runtimeSignal',
    confidence: 'confirmed',
    state: 'loaded_data',
    meters: [],
  };
}

describe('provider account usage source-link proof invariant guard', () => {
  it('records usage but strips source links when source provider-account identity is unproven', async () => {
    const source: ConnectedServiceUsageSourceV1 = {
      serviceId: 'openai-codex',
      profileId: 'active',
      bindingKind: 'group_member',
      groupId: 'team',
      groupGeneration: 7,
    };
    const snapshot = createSnapshot('acct_live');
    let latestObservation: Readonly<{ sources?: readonly ConnectedServiceUsageSourceV1[] }> | undefined;
    const store = {
      recordSnapshot: vi.fn((recorded: ProviderAccountUsageSnapshotV1, observation?: typeof latestObservation) => {
        latestObservation = observation;
        return {
          status: 'snapshot_advanced' as const,
          recordId: recorded.recordId,
          snapshotAdvanced: true,
          sourceLinked: false,
        };
      }),
      resolveRecordId: vi.fn(() => snapshot),
    };
    const recordInBandSnapshot = vi.fn(async () => ({ status: 'persisted' as const }));
    // Boundary fixture cast: 'persisted' is a valid ProviderAccountUsagePersistenceResult consumed
    // by record.ts at this seam, but the scheduler method's declared union is narrower.
    const persistence = { recordInBandSnapshot } as unknown as Parameters<
      typeof recordProviderAccountUsageSnapshotForSession
    >[0]['persistence'];

    await expect(recordProviderAccountUsageSnapshotForSession({
      getChildren: () => [{ happySessionId: 'sess_source_link_guard' }],
      store,
      persistence,
      sourceProviderAccountId: null,
      observation: { sources: [source] },
      sessionId: 'sess_source_link_guard',
      snapshot,
    })).resolves.toEqual({
      status: 'snapshot_advanced',
      recordId: snapshot.recordId,
      persisted: true,
    });

    expect(latestObservation).toBeUndefined();
    expect(recordInBandSnapshot).toHaveBeenCalledWith(expect.objectContaining({
      recordId: snapshot.recordId,
    }), expect.not.objectContaining({ sources: expect.anything() }));
  });
});
