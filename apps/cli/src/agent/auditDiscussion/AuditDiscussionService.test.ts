import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  AuditDiscussionService,
  type AuditRoundExecutor,
} from './AuditDiscussionService';

describe('AuditDiscussionService (U1a)', () => {
  let tempDir: string;
  let workspaceRoot: string;
  let ledgerFilePath: string;
  let promptFilePath: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'piggercode-audit-u1a-'));
    workspaceRoot = join(tempDir, 'workspace');
    rmSync(workspaceRoot, { recursive: true, force: true });
    mkdtempSync(join(tempDir, 'ws-init-'));
    writeFileSync(join(tempDir, 'README.txt'), 'init');
    // Create workspace files for evidence line validation
    const { mkdirSync } = require('node:fs') as typeof import('node:fs');
    mkdirSync(join(workspaceRoot, 'src'), { recursive: true });
    writeFileSync(
      join(workspaceRoot, 'src', 'owner.ts'),
      ['export function canonicalOwner() {', '  return 42;', '}', ''].join('\n'),
      'utf8',
    );
    ledgerFilePath = join(tempDir, 'sessions', 'sess-1', 'audit-ledger.json');
    promptFilePath = join(tempDir, 'session-hooks', 'audit-prompt.txt');
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('returns disabled when mode is off and handles idempotent retries before expectedRevision checks', async () => {
    let activeRuns = 0;
    let releaseRound1: (() => void) | null = null;
    const round1Gate = new Promise<void>((resolve) => {
      releaseRound1 = resolve;
    });

    const executeRound: AuditRoundExecutor = async () => {
      activeRuns += 1;
      try {
        await round1Gate;
        return [
          {
            outcome: 'succeeded',
            participant: {
              slotId: 'auditor-1',
              requestedAgentId: 'claude',
              effectiveAgentId: 'claude',
              effectiveModelId: 'claude-sonnet-4-6',
              sameProviderAdversarial: false,
              badges: [],
            },
            rawOutput: JSON.stringify({
              verdict: 'issues_found',
              summary: 'Found one major ownership issue.',
              points: [
                {
                  severity: 'major',
                  title: 'Missing validation at canonical owner',
                  claim: 'Input bypasses canonical owner.',
                  evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 3 }],
                },
              ],
            }),
          },
        ];
      } finally {
        activeRuns -= 1;
      }
    };

    const service = new AuditDiscussionService({
      sessionId: 'sess-1',
      primaryAgentId: 'agy',
      workspaceRoot,
      ledgerFilePath,
      promptFilePath,
      initialMode: 'off',
      executeRound,
    });

    const disabledRes = await service.start({
      requestId: 'start-off-1',
      brief: {
        kind: 'proposal',
        goal: 'Test disabled mode',
        ownerPaths: ['src/owner.ts'],
        summary: 'Should return disabled immediately.',
        risksOrAssumptions: [],
      },
    });
    expect(disabledRes.status).toBe('disabled');
    expect(readFileSync(promptFilePath, 'utf8')).toBe('');

    await service.setMode('standard');
    expect(readFileSync(promptFilePath, 'utf8')).toContain('audit_start');

    const start1 = await service.start({
      requestId: 'start-1',
      brief: {
        kind: 'proposal',
        goal: 'Add audit service',
        ownerPaths: ['src/owner.ts'],
        summary: 'Introduce coordinator.',
        risksOrAssumptions: [],
      },
    });
    expect(start1.status).toBe('running');
    expect(activeRuns).toBe(1);
    expect(service.isBusy()).toBe(true);

    // Lost-response retry with same requestId hits committedMutations and does NOT spawn a second round
    const start1Retry = await service.start({
      requestId: 'start-1',
      brief: {
        kind: 'proposal',
        goal: 'Add audit service',
        ownerPaths: ['src/owner.ts'],
        summary: 'Introduce coordinator.',
        risksOrAssumptions: [],
      },
    });
    expect(start1Retry).toEqual(start1);
    expect(activeRuns).toBe(1);

    // Wait concurrently while releasing round 1
    const waitPromise = service.wait({
      discussionId: start1.discussionId!,
      afterRevision: start1.revision!,
      timeoutSeconds: 10,
    });
    releaseRound1!();
    const waited = await waitPromise;
    expect(waited.status).toBe('awaiting_primary');
    expect(activeRuns).toBe(0);
    expect(service.isBusy()).toBe(false);

    // Validate missing point coverage & invalid defend evidence before mutating
    const badEvidenceReply = await service.reply({
      discussionId: start1.discussionId!,
      replyId: 'rep-bad-evidence',
      expectedRevision: waited.revision!,
      deltaSummary: 'Defending with out-of-bounds lines',
      items: [
        {
          pointId: 'P1',
          action: 'defend',
          rationale: 'Lines 1..999 do not exist',
          evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 999 }],
        },
      ],
    });
    expect(badEvidenceReply.status).toBe('invalid_reply');

    const traversalReply = await service.reply({
      discussionId: start1.discussionId!,
      replyId: 'rep-traversal',
      expectedRevision: waited.revision!,
      deltaSummary: 'Attempting path traversal',
      items: [
        {
          pointId: 'P1',
          action: 'defend',
          rationale: 'Escaping workspace',
          evidenceRefs: [{ path: '../README.txt', lineStart: 1, lineEnd: 1 }],
        },
      ],
    });
    expect(traversalReply.status).toBe('invalid_reply');
  });

  it('replays full ledger in Round 3, resolves partial user decisions, locks directiveRevision until audit_ack, and blocks clobbering audit_start', async () => {
    const capturedPrompts: string[] = [];

    const executeRound: AuditRoundExecutor = async ({ round, buildPrompt }) => {
      const prompt = buildPrompt({ sameProviderAdversarial: false });
      capturedPrompts.push(prompt);

      if (round === 1) {
        return [
          {
            outcome: 'succeeded',
            participant: {
              slotId: 'auditor-1',
              requestedAgentId: 'claude',
              effectiveAgentId: 'claude',
              effectiveModelId: 'claude-opus-5-5',
              sameProviderAdversarial: false,
              badges: [],
            },
            rawOutput: JSON.stringify({
              verdict: 'issues_found',
              summary: 'Blocker P1 raised by Claude',
              points: [
                {
                  severity: 'blocker',
                  title: 'Race in token fence',
                  claim: 'Retired childEpoch must return 403.',
                  evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 2 }],
                },
              ],
            }),
          },
          {
            outcome: 'succeeded',
            participant: {
              slotId: 'auditor-2',
              requestedAgentId: 'codex',
              effectiveAgentId: 'codex',
              effectiveModelId: 'gpt-6.2-sol',
              sameProviderAdversarial: false,
              badges: [],
            },
            rawOutput: JSON.stringify({
              verdict: 'issues_found',
              summary: 'Major P2 raised by Codex',
              points: [
                {
                  severity: 'major',
                  title: 'Overly broad cache',
                  claim: 'Avoid unnecessary cache layer.',
                  evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 3 }],
                },
              ],
            }),
          },
        ];
      }

      if (round === 2) {
        return [
          {
            outcome: 'succeeded',
            participant: {
              slotId: 'auditor-1',
              requestedAgentId: 'claude',
              effectiveAgentId: 'claude',
              effectiveModelId: 'claude-opus-5-5',
              sameProviderAdversarial: false,
              badges: [],
            },
            rawOutput: JSON.stringify({
              summary: 'Claude contests P1 defense and accepts P2',
              verdicts: [
                { pointId: 'P1', verdict: 'contest', rationale: 'Epoch check still missing on retry.' },
                { pointId: 'P2', verdict: 'accept', rationale: 'Cache removed cleanly.', deletionTestNote: 'Passed deletion test.' },
              ],
              newPoints: [],
            }),
          },
          {
            outcome: 'succeeded',
            participant: {
              slotId: 'auditor-2',
              requestedAgentId: 'codex',
              effectiveAgentId: 'codex',
              effectiveModelId: 'gpt-6.2-sol',
              sameProviderAdversarial: false,
              badges: [],
            },
            rawOutput: JSON.stringify({
              summary: 'Codex accepts P1 and P2, but raises delta-anchored P3 via deletion test',
              verdicts: [
                { pointId: 'P1', verdict: 'accept', rationale: 'Looks ok to me.' },
                { pointId: 'P2', verdict: 'accept', rationale: 'Agreed.' },
              ],
              newPoints: [
                {
                  severity: 'major',
                  title: 'Redundant mutex introduced in R1 delta',
                  claim: 'Single-process event loop does not need custom mutex.',
                  anchoredDeltaSummary: 'Added custom async mutex in Rebuttal 1',
                  evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 2 }],
                },
              ],
            }),
          },
        ];
      }

      // Round 3 (maxRounds = 3 for high): conflicting verdicts on P1 and P3 -> must enter awaiting_user!
      return [
        {
          outcome: 'succeeded',
          participant: {
            slotId: 'auditor-1',
            requestedAgentId: 'claude',
            effectiveAgentId: 'claude',
            effectiveModelId: 'claude-opus-5-5',
            sameProviderAdversarial: false,
            badges: [],
          },
          rawOutput: JSON.stringify({
            summary: 'Claude still contests P1, accepts P3',
            verdicts: [
              { pointId: 'P1', verdict: 'contest', rationale: 'Still unresolved.' },
              { pointId: 'P3', verdict: 'accept', rationale: 'Mutex kept intentionally?' },
            ],
            newPoints: [],
          }),
        },
        {
          outcome: 'succeeded',
          participant: {
            slotId: 'auditor-2',
            requestedAgentId: 'codex',
            effectiveAgentId: 'codex',
            effectiveModelId: 'gpt-6.2-sol',
            sameProviderAdversarial: false,
            badges: [],
          },
          rawOutput: JSON.stringify({
            summary: 'Codex accepts P1, still contests P3',
            verdicts: [
              { pointId: 'P1', verdict: 'accept', rationale: 'Fine.' },
              { pointId: 'P3', verdict: 'contest', rationale: 'Delete the redundant mutex.' },
            ],
            newPoints: [],
          }),
        },
      ];
    };

    const service = new AuditDiscussionService({
      sessionId: 'sess-1',
      primaryAgentId: 'agy',
      workspaceRoot,
      ledgerFilePath,
      promptFilePath,
      initialMode: 'high',
      executeRound,
    });

    const started = await service.start({
      requestId: 'start-high-1',
      brief: {
        kind: 'proposal',
        goal: 'High-importance architecture audit',
        ownerPaths: ['src/owner.ts'],
        summary: 'Initial design',
        risksOrAssumptions: [],
      },
    });
    const afterR1 = await service.wait({
      discussionId: started.discussionId!,
      afterRevision: started.revision!,
      timeoutSeconds: 10,
    });
    expect(afterR1.status).toBe('awaiting_primary');
    expect(afterR1.ledger?.points.map((p) => p.pointId)).toEqual(['P1', 'P2']);

    // Rebuttal 1 -> launches Round 2
    const rep1 = await service.reply({
      discussionId: started.discussionId!,
      replyId: 'rep-1',
      expectedRevision: afterR1.revision!,
      deltaSummary: 'Added custom async mutex in Rebuttal 1 and removed cache',
      items: [
        {
          pointId: 'P1',
          action: 'defend',
          rationale: 'Owner already checks epoch',
          evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 3 }],
        },
        {
          pointId: 'P2',
          action: 'revise',
          deltaSummary: 'Deleted cache layer completely',
        },
      ],
    });
    expect(rep1.status).toBe('running');

    // Retry rep-1 AFTER revision advanced -> must return committed rep1 snapshot, NOT conflict_stale_revision!
    const rep1Retry = await service.reply({
      discussionId: started.discussionId!,
      replyId: 'rep-1',
      expectedRevision: afterR1.revision!,
      deltaSummary: 'Added custom async mutex in Rebuttal 1 and removed cache',
      items: [
        {
          pointId: 'P1',
          action: 'defend',
          rationale: 'Owner already checks epoch',
          evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 3 }],
        },
        {
          pointId: 'P2',
          action: 'revise',
          deltaSummary: 'Deleted cache layer completely',
        },
      ],
    });
    expect(rep1Retry).toEqual(rep1);

    const afterR2 = await service.wait({
      discussionId: started.discussionId!,
      afterRevision: rep1.revision!,
      timeoutSeconds: 10,
    });
    expect(afterR2.status).toBe('awaiting_primary');
    // P2 was accepted by both; P1 was contested by Claude; P3 was added anchored to delta
    expect(afterR2.ledger?.points.find((p) => p.pointId === 'P2')?.status).toBe('resolved');
    expect(afterR2.ledger?.points.find((p) => p.pointId === 'P1')?.status).toBe('disputed');
    expect(afterR2.ledger?.points.find((p) => p.pointId === 'P3')?.status).toBe('open');

    // Genuine stale revision with a new replyId must fail with conflict_stale_revision
    const staleRep = await service.reply({
      discussionId: started.discussionId!,
      replyId: 'rep-stale',
      expectedRevision: afterR1.revision!,
      deltaSummary: 'Stale write',
      items: [{ pointId: 'P1', action: 'revise', deltaSummary: 'x' }],
    });
    expect(staleRep.status).toBe('conflict_stale_revision');

    // Rebuttal 2 -> launches Round 3
    const rep2 = await service.reply({
      discussionId: started.discussionId!,
      replyId: 'rep-2',
      expectedRevision: afterR2.revision!,
      deltaSummary: 'Rebuttal 2 delta details',
      items: [
        {
          pointId: 'P1',
          action: 'defend',
          rationale: 'Still defending P1',
          evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 2 }],
        },
        {
          pointId: 'P3',
          action: 'defend',
          rationale: 'Defending mutex',
          evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 2 }],
        },
      ],
    });
    const afterR3 = await service.wait({
      discussionId: started.discussionId!,
      afterRevision: rep2.revision!,
      timeoutSeconds: 10,
    });

    // Verify Round 3 prompt replayed full current ledger + latest Rebuttal 2 delta
    expect(capturedPrompts[2]).toContain('Race in token fence');
    expect(capturedPrompts[2]).toContain('Redundant mutex introduced in R1 delta');
    expect(capturedPrompts[2]).toContain('Rebuttal 2 delta details');

    // At maxRounds=3, unresolved P1 and P3 transition to awaiting_user
    expect(afterR3.status).toBe('awaiting_user');
    expect(afterR3.ledger?.pendingUserAction?.reason).toBe('disagreement');
    expect(afterR3.ledger?.pendingUserAction?.openPointIds).toEqual(['P1', 'P3']);

    // Partial user decision on P1 only -> stays awaiting_user with P3 remaining!
    const partialDecide = await service.decide({
      discussionId: started.discussionId!,
      decisionId: 'dec-1',
      expectedRevision: afterR3.revision!,
      decisions: [{ pointId: 'P1', decision: 'accept_auditor' }],
    });
    expect(partialDecide.status).toBe('awaiting_user');
    expect(partialDecide.ledger?.pendingUserAction?.openPointIds).toEqual(['P3']);

    // Idempotent retry of dec-1 returns exact snapshot
    const partialDecideRetry = await service.decide({
      discussionId: started.discussionId!,
      decisionId: 'dec-1',
      expectedRevision: afterR3.revision!,
      decisions: [{ pointId: 'P1', decision: 'accept_auditor' }],
    });
    expect(partialDecideRetry).toEqual(partialDecide);

    // Final user decision on P3 -> locks immutable directiveRevision & finalDirective!
    const finalDecide = await service.decide({
      discussionId: started.discussionId!,
      decisionId: 'dec-2',
      expectedRevision: partialDecide.revision!,
      decisions: [
        {
          pointId: 'P3',
          decision: 'custom_directive',
          customDirective: 'Delete the custom mutex and enforce 403 on retired childEpoch.',
        },
      ],
    });
    expect(finalDecide.status).toBe('converged');
    expect(finalDecide.ledger?.directiveRevision).toBe(finalDecide.revision);
    expect(finalDecide.ledger?.finalDirective).toContain('Delete the custom mutex');
    expect(readFileSync(promptFilePath, 'utf8')).toContain('Delete the custom mutex');

    // audit_status is strictly read-only and does NOT clear finalDirective
    const statusRead1 = service.status({ discussionId: started.discussionId! });
    const statusRead2 = service.status({ discussionId: started.discussionId! });
    expect(statusRead1.ledger?.ackedDirectiveRevision).toBeNull();
    expect(statusRead2.ledger?.finalDirective).toBe(finalDecide.ledger?.finalDirective);

    // New audit_start BEFORE audit_ack is blocked with unacked_directive_pending!
    const blockedStart = await service.start({
      requestId: 'start-clobber-attempt',
      brief: {
        kind: 'proposal',
        goal: 'Attempt to start new discussion before ack',
        ownerPaths: [],
        summary: 'Must be blocked',
        risksOrAssumptions: [],
      },
    });
    expect(blockedStart.status).toBe('unacked_directive_pending');
    expect(blockedStart.directiveRevision).toBe(finalDecide.ledger?.directiveRevision);

    // Mismatched directiveRevision on audit_ack is rejected
    const wrongAck = await service.ack({
      discussionId: started.discussionId!,
      ackId: 'ack-wrong',
      directiveRevision: 9999,
    });
    expect(wrongAck.status).toBe('directive_revision_mismatch');

    // Matching audit_ack marks directive acknowledged and clears pending ruling from prompt file
    const goodAck = await service.ack({
      discussionId: started.discussionId!,
      ackId: 'ack-1',
      directiveRevision: finalDecide.ledger!.directiveRevision!,
    });
    expect(goodAck.status).toBe('acknowledged');
    expect(readFileSync(promptFilePath, 'utf8')).not.toContain('Delete the custom mutex');

    // Retry of ack-1 is idempotent
    const goodAckRetry = await service.ack({
      discussionId: started.discussionId!,
      ackId: 'ack-1',
      directiveRevision: finalDecide.ledger!.directiveRevision!,
    });
    expect(goodAckRetry).toEqual(goodAck);
  });

  it('recovers crashed running ledger as incomplete on reopen and preserves unacked directives across reopen', async () => {
    const crashedState = {
      v: 1,
      sessionId: 'sess-1',
      mode: 'standard',
      updatedAtMs: 1_000,
      current: {
        v: 1,
        sessionId: 'sess-1',
        primaryAgentId: 'claude',
        discussionId: 'disc-crashed',
        revision: 4,
        tier: 'standard',
        round: 2,
        maxRounds: 2,
        status: 'running',
        brief: {
          kind: 'proposal',
          goal: 'Crashed round',
          ownerPaths: ['src/owner.ts'],
          summary: 'Runner died mid-round',
          risksOrAssumptions: [],
        },
        participants: [],
        roundsHistory: [],
        points: [
          {
            pointId: 'P1',
            createdRound: 1,
            raisedBySlotId: 'auditor-1',
            raisedByAgentId: 'codex',
            severity: 'major',
            title: 'Preserved finding',
            claim: 'Must survive crash recovery',
            evidenceRefs: [],
            status: 'open',
            primaryReplies: [],
            auditorVerdicts: [],
            userDecision: null,
          },
        ],
        pendingUserAction: null,
        approvedReserveKeys: [],
        finalDirective: null,
        directiveRevision: null,
        ackedDirectiveRevision: null,
        committedMutations: [],
        createdAtMs: 500,
        updatedAtMs: 1_000,
      },
      recentArchived: [],
    };

    const { mkdirSync } = require('node:fs') as typeof import('node:fs');
    mkdirSync(join(tempDir, 'sessions', 'sess-1'), { recursive: true });
    writeFileSync(ledgerFilePath, JSON.stringify(crashedState, null, 2), 'utf8');

    const summaries: Array<{ status: string | null }> = [];
    const recovered = new AuditDiscussionService({
      sessionId: 'sess-1',
      primaryAgentId: 'claude',
      workspaceRoot,
      ledgerFilePath,
      promptFilePath,
      onSummaryChanged: (summary) => {
        summaries.push({ status: summary.status });
      },
      executeRound: async () => [
        {
          outcome: 'succeeded',
          participant: {
            slotId: 'auditor-1',
            requestedAgentId: 'codex',
            effectiveAgentId: 'codex',
            effectiveModelId: 'gpt-6.2-sol',
            sameProviderAdversarial: false,
            badges: [],
          },
          rawOutput: JSON.stringify({
            verdict: 'no_material_issues',
            summary: 'Clean proposal.',
            points: [],
          }),
        },
      ],
    });

    const recoveredSnap = recovered.status({});
    expect(recoveredSnap.ledger?.discussionId).toBe('disc-crashed');
    expect(recoveredSnap.ledger?.status).toBe('incomplete');
    expect(recoveredSnap.ledger?.points[0]?.title).toBe('Preserved finding');
    expect(summaries.some((s) => s.status === 'incomplete')).toBe(true);

    // Starting a new discussion archives the incomplete one and fast-paths 1-round no_material_issues -> converged
    const nextStart = await recovered.start({
      requestId: 'start-after-crash',
      brief: {
        kind: 'proposal',
        goal: 'Fresh discussion after crash',
        ownerPaths: ['src/owner.ts'],
        summary: 'Clean design',
        risksOrAssumptions: [],
      },
    });
    const nextFinal = await recovered.wait({
      discussionId: nextStart.discussionId!,
      afterRevision: 0,
      timeoutSeconds: 10,
    });
    // Wait until round 1 finishes if it was still running at revision 1
    const settled =
      nextFinal.status === 'running'
        ? await recovered.wait({
            discussionId: nextStart.discussionId!,
            afterRevision: nextFinal.revision!,
            timeoutSeconds: 10,
          })
        : nextFinal;
    expect(settled.status).toBe('converged');
    // Old discussion remains inspectable by explicit discussionId
    expect(recovered.status({ discussionId: 'disc-crashed' }).ledger?.status).toBe('incomplete');
  });

  it('supports simple ON mode where the primary agent classifies task importance per start(tier)', async () => {
    const observedTiers: string[] = [];
    const service = new AuditDiscussionService({
      sessionId: 'sess-on',
      primaryAgentId: 'agy',
      workspaceRoot,
      ledgerFilePath,
      promptFilePath,
      initialMode: 'on' as any,
      executeRound: async (params) => {
        observedTiers.push(params.tier);
        return [
          {
            outcome: 'succeeded',
            participant: {
              slotId: 'auditor-1',
              requestedAgentId: 'codex',
              effectiveAgentId: 'codex',
              effectiveModelId: 'gpt-5.4',
              sameProviderAdversarial: false,
              badges: [],
            },
            rawOutput: JSON.stringify({
              verdict: 'no_material_issues',
              summary: 'Approved.',
              points: [],
            }),
          },
        ];
      },
    });

    const promptText = readFileSync(promptFilePath, 'utf8');
    expect(promptText).toContain('PIGGERCODE_AUDIT_MODE=on');
    expect(promptText).toContain('"tier": "standard" | "high"');

    const startedHigh = await service.start({
      requestId: 'req-auto-high',
      tier: 'high',
      brief: {
        kind: 'proposal',
        goal: 'Cross-package protocol change',
        ownerPaths: ['src/owner.ts'],
        summary: 'High-impact change',
        risksOrAssumptions: [],
      },
    } as any);
    expect(startedHigh.status).toBe('running');

    const firstWait = await service.wait({
      discussionId: startedHigh.discussionId!,
      afterRevision: 0,
      timeoutSeconds: 10,
    });
    const finalSnap =
      firstWait.status === 'running'
        ? await service.wait({
            discussionId: startedHigh.discussionId!,
            afterRevision: firstWait.revision!,
            timeoutSeconds: 10,
          })
        : firstWait;

    expect(finalSnap.status).toBe('converged');
    expect(finalSnap.ledger?.tier).toBe('high');
    expect(finalSnap.ledger?.maxRounds).toBe(3);
    expect(observedTiers).toEqual(['high']);
  });
});
