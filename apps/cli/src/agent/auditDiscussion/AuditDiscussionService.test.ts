import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { collectAuditSlotConclusions, type AuditAgentId } from '@piggercode/protocol';

import {
  AuditDiscussionService,
  type AuditRoundExecutor,
  type AuditRoundSlotExecutionResult,
} from './AuditDiscussionService';
import { AUDIT_BRIEF_WRITING_RULES } from './auditPrompts';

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
    expect((disabledRes as { message?: string }).message).toMatch(/current task|subsequent|next/i);
    expect(readFileSync(promptFilePath, 'utf8')).toBe('');

    await service.setMode('standard');
    expect(readFileSync(promptFilePath, 'utf8')).toContain('audit_start');
    expect(readFileSync(promptFilePath, 'utf8')).toContain(AUDIT_BRIEF_WRITING_RULES);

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

  it('replays full ledger in Round 3, gives Primary a final reply at maxRounds, marks retained defenses incomplete (no fake consensus), and handles non-blocking ask_user', async () => {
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

      // Round 3 (maxRounds = 3 for high): conflicting verdicts on P1 and P3 -> must return awaiting_primary for final reconciliation!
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

    // At maxRounds=3, unresolved P1 and P3 transition to awaiting_primary (NOT awaiting_user) for final Primary reconciliation!
    expect(afterR3.status).toBe('awaiting_primary');
    expect(afterR3.ledger?.pendingUserAction).toBeNull();

    // Final Primary reply at maxRounds=3: revises P1, defends P3 -> P1 becomes resolved, P3 stays disputed -> terminal `incomplete` (never fake `converged`!)
    const finalRep = await service.reply({
      discussionId: started.discussionId!,
      replyId: 'rep-3-final',
      expectedRevision: afterR3.revision!,
      deltaSummary: 'Enforced 403 on retired childEpoch (P1); retained mutex on P3 with rationale',
      items: [
        {
          pointId: 'P1',
          action: 'revise',
          deltaSummary: 'Enforced 403 on retired childEpoch',
        },
        {
          pointId: 'P3',
          action: 'defend',
          rationale: 'Retaining mutex for multi-caller safety',
          evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 2 }],
        },
      ],
    });
    expect(capturedPrompts).toHaveLength(3); // No Round 4 spawned!
    expect(finalRep.status).toBe('incomplete');
    expect((finalRep as { disputedPointIds?: readonly string[] }).disputedPointIds).toEqual(['P3']);
    expect(finalRep.ledger?.points.find((p) => p.pointId === 'P1')?.status).toBe('resolved');
    expect(finalRep.ledger?.points.find((p) => p.pointId === 'P3')?.status).toBe('disputed');

    // Idempotent retry of final reply returns exact snapshot
    const finalRepRetry = await service.reply({
      discussionId: started.discussionId!,
      replyId: 'rep-3-final',
      expectedRevision: afterR3.revision!,
      deltaSummary: 'Enforced 403 on retired childEpoch (P1); retained mutex on P3 with rationale',
      items: [
        {
          pointId: 'P1',
          action: 'revise',
          deltaSummary: 'Enforced 403 on retired childEpoch',
        },
        {
          pointId: 'P3',
          action: 'defend',
          rationale: 'Retaining mutex for multi-caller safety',
          evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 2 }],
        },
      ],
    });
    expect(finalRepRetry).toEqual(finalRep);

    // Case B: When all contested points are revised at maxRounds AND an ask_user item was recorded, finishes `converged` with non-blocking questionsForUser
    let stdRoundCalls = 0;
    const stdService = new AuditDiscussionService({
      sessionId: 'sess-ask',
      primaryAgentId: 'claude',
      workspaceRoot,
      ledgerFilePath: join(tempDir, 'sessions', 'sess-ask', 'audit-ledger.json'),
      initialMode: 'standard',
      executeRound: async ({ round }) => {
        stdRoundCalls += 1;
        if (round === 1) {
          return [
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
                verdict: 'issues_found',
                summary: 'Product choice + technical check',
                points: [
                  {
                    severity: 'blocker',
                    title: 'Token grace window product choice',
                    claim: 'Decide immediate vs 5m grace.',
                    evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 2 }],
                  },
                  {
                    severity: 'major',
                    title: 'Check null input',
                    claim: 'Guard null.',
                    evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 2 }],
                  },
                ],
              }),
            },
          ];
        }
        return [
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
              summary: 'Still contests P2 defense',
              verdicts: [{ pointId: 'P2', verdict: 'contest', rationale: 'Null still reaches caller.' }],
              newPoints: [],
            }),
          },
        ];
      },
    });

    const stdStart = await stdService.start({
      requestId: 'std-ask-1',
      brief: {
        kind: 'proposal',
        goal: 'Test non-blocking ask_user and final revise convergence',
        ownerPaths: ['src/owner.ts'],
        summary: 'Plan',
        risksOrAssumptions: [],
      },
    });
    const stdAfterR1 = await stdService.wait({
      discussionId: stdStart.discussionId!,
      afterRevision: stdStart.revision!,
      timeoutSeconds: 10,
    });
    expect(stdAfterR1.status).toBe('awaiting_primary');

    const stdRep1 = await stdService.reply({
      discussionId: stdStart.discussionId!,
      replyId: 'std-rep-1',
      expectedRevision: stdAfterR1.revision!,
      deltaSummary: 'Deferred P1 product question to main chat and defended P2',
      items: [
        {
          pointId: 'P1',
          action: 'ask_user',
          question: '旧版 token 是否立即失效？',
          options: ['立即失效', '保留 5 分钟宽限期'],
        },
        {
          pointId: 'P2',
          action: 'defend',
          rationale: 'Caller checks null',
          evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 2 }],
        },
      ],
    });
    expect(stdRep1.status).toBe('running');

    const stdAfterR2 = await stdService.wait({
      discussionId: stdStart.discussionId!,
      afterRevision: stdRep1.revision!,
      timeoutSeconds: 10,
    });
    // Must NOT enter awaiting_user despite ask_user on P1 and contest on P2 at maxRounds=2!
    expect(stdAfterR2.status).toBe('awaiting_primary');

    const stdFinalRep = await stdService.reply({
      discussionId: stdStart.discussionId!,
      replyId: 'std-rep-2',
      expectedRevision: stdAfterR2.revision!,
      deltaSummary: 'Adopted null guard on P2',
      items: [
        {
          pointId: 'P2',
          action: 'revise',
          deltaSummary: 'Added null guard at canonical owner',
        },
      ],
    });
    expect(stdRoundCalls).toBe(2);
    expect(stdFinalRep.status).toBe('converged');
    expect((stdFinalRep as { disputedPointIds?: readonly string[] }).disputedPointIds ?? []).toEqual([]);
    expect((stdFinalRep as { questionsForUser?: unknown[] }).questionsForUser).toEqual([
      {
        pointId: 'P1',
        question: '旧版 token 是否立即失效？',
        options: ['立即失效', '保留 5 分钟宽限期'],
      },
    ]);
  });

  it('keeps what each auditor concluded with the round and the agent it came from, whoever holds the slot later', async () => {
    const answer = (slotId: string, agentId: AuditAgentId, response: unknown): AuditRoundSlotExecutionResult => ({
      outcome: 'succeeded',
      participant: {
        slotId,
        requestedAgentId: 'codex',
        effectiveAgentId: agentId,
        effectiveModelId: null,
        sameProviderAdversarial: false,
        badges: [],
      },
      rawOutput: typeof response === 'string' ? response : JSON.stringify(response),
    });
    const issue = { severity: 'major', title: 'Missing guard', claim: 'Null reaches the caller.', evidenceRefs: [] };
    const accepted = [{ pointId: 'P1', verdict: 'accept', rationale: 'The guard is there.' }];

    const discuss = async (sessionId: string, rounds: ReadonlyArray<readonly AuditRoundSlotExecutionResult[]>) => {
      const service = new AuditDiscussionService({
        sessionId,
        primaryAgentId: 'agy',
        workspaceRoot,
        ledgerFilePath: join(tempDir, 'sessions', sessionId, 'audit-ledger.json'),
        initialMode: 'on',
        executeRound: async ({ round }) => rounds[round - 1]!,
      });
      const started = await service.start({
        requestId: 'start-1',
        tier: 'high',
        brief: { kind: 'proposal', title: 'Guard the owner', goal: 'All the background …', ownerPaths: [], summary: 'Plan', risksOrAssumptions: [] },
      });
      const first = await service.wait({ discussionId: started.discussionId!, afterRevision: started.revision!, timeoutSeconds: 10 });
      const replied = await service.reply({
        discussionId: started.discussionId!,
        replyId: 'reply-1',
        expectedRevision: first.revision!,
        deltaSummary: 'Added the guard',
        items: [{ pointId: 'P1', action: 'revise', deltaSummary: 'Added the guard' }],
      });
      await service.wait({ discussionId: started.discussionId!, afterRevision: replied.revision!, timeoutSeconds: 10 });
      // Read back from the file, as after a restart
      const reopened = new AuditDiscussionService({
        sessionId,
        primaryAgentId: 'agy',
        workspaceRoot,
        ledgerFilePath: join(tempDir, 'sessions', sessionId, 'audit-ledger.json'),
        executeRound: async () => [],
      }).status({}).ledger!;
      expect(reopened.brief.title).toBe('Guard the owner');
      return collectAuditSlotConclusions(reopened).map(({ participant, round }) => [participant.slotId, participant.effectiveAgentId, participant.conclusion, round]);
    };

    const firstRound = [
      answer('auditor-1', 'codex', { verdict: 'issues_found', summary: 'One guard is missing.', points: [issue] }),
      answer('auditor-2', 'claude', 'I could not finish.'),
    ];

    // The first slot goes to another agent, which has its own say; the second one answers this time
    await expect(discuss('sess-taken-over', [
      firstRound,
      [
        answer('auditor-1', 'claude', { summary: 'The guard is right.', verdicts: accepted, newPoints: [] }),
        answer('auditor-2', 'claude', { summary: 'Nothing left.', verdicts: accepted, newPoints: [] }),
      ],
    ])).resolves.toEqual([
      ['auditor-1', 'claude', 'The guard is right.', 2],
      ['auditor-2', 'claude', 'Nothing left.', 2],
    ]);

    // The new agent's answer cannot be read: the slot still shows the first agent's words under the first agent's name
    await expect(discuss('sess-unreadable', [
      firstRound,
      [
        answer('auditor-1', 'claude', 'Sorry, no JSON.'),
        answer('auditor-2', 'claude', { summary: 'Nothing left.', verdicts: accepted, newPoints: [] }),
      ],
    ])).resolves.toEqual([
      ['auditor-1', 'codex', 'One guard is missing.', 1],
      ['auditor-2', 'claude', 'Nothing left.', 2],
    ]);
  });

  it('lists only still-defended points as disputed when the follow-up audit round cannot run (a revised point is adopted, not disputed)', async () => {
    const executeRound: AuditRoundExecutor = async ({ round }) => {
      if (round === 1) {
        return [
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
              verdict: 'issues_found',
              summary: 'Two actionable points',
              points: [
                {
                  severity: 'blocker',
                  title: 'Missing epoch check',
                  claim: 'Retired epochs must be refused.',
                  evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 2 }],
                },
                {
                  severity: 'major',
                  title: 'Unneeded cache',
                  claim: 'Drop the cache layer.',
                  evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 3 }],
                },
              ],
            }),
          },
        ];
      }
      return [{ outcome: 'unavailable', reason: 'codex quota exhausted' }];
    };

    const service = new AuditDiscussionService({
      sessionId: 'sess-1',
      primaryAgentId: 'claude',
      workspaceRoot,
      ledgerFilePath,
      promptFilePath,
      initialMode: 'on',
      executeRound,
    });

    const started = await service.start({
      requestId: 'start-unverified-follow-up',
      tier: 'standard',
      brief: {
        kind: 'proposal',
        goal: 'Fix the epoch fence',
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

    const reply = await service.reply({
      discussionId: started.discussionId!,
      replyId: 'rep-unverified',
      expectedRevision: afterR1.revision!,
      deltaSummary: 'Added the epoch check; kept the cache',
      items: [
        { pointId: 'P1', action: 'revise', deltaSummary: 'Added the epoch check' },
        {
          pointId: 'P2',
          action: 'defend',
          rationale: 'The cache is the canonical owner of this lookup',
          evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 2 }],
        },
      ],
    });
    expect(reply.status).toBe('running');

    const final = await service.wait({
      discussionId: started.discussionId!,
      afterRevision: reply.revision!,
      timeoutSeconds: 10,
    });
    expect(final.status).toBe('incomplete');
    expect(final.disputedPointIds).toEqual(['P2']);
  });

  it('hands nothing to the user from a discussion the user cancelled, while keeping its replies readable', async () => {
    const executeRound: AuditRoundExecutor = async ({ round, signal }) => {
      if (round === 1) {
        return [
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
              verdict: 'issues_found',
              summary: 'Two actionable points',
              points: [
                {
                  severity: 'blocker',
                  title: 'Token expiry',
                  claim: 'Old tokens must stop working.',
                  evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 2 }],
                },
                {
                  severity: 'major',
                  title: 'Missing epoch check',
                  claim: 'Retired epochs must be refused.',
                  evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 3 }],
                },
              ],
            }),
          },
        ];
      }
      // The follow-up round is still running when the user cancels
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      return [];
    };
    const service = new AuditDiscussionService({
      sessionId: 'sess-1',
      primaryAgentId: 'claude',
      workspaceRoot,
      ledgerFilePath,
      promptFilePath,
      initialMode: 'on',
      executeRound,
    });

    const started = await service.start({
      requestId: 'start-cancelled',
      tier: 'standard',
      brief: {
        kind: 'proposal',
        goal: 'Rotate tokens',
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
    const reply = await service.reply({
      discussionId: started.discussionId!,
      replyId: 'rep-before-cancel',
      expectedRevision: afterR1.revision!,
      deltaSummary: 'Asked about expiry; added the epoch check',
      items: [
        { pointId: 'P1', action: 'ask_user', question: 'Should old tokens stop at once?', options: ['At once', 'After 5 minutes'] },
        { pointId: 'P2', action: 'revise', deltaSummary: 'Added the epoch check' },
      ],
    });
    expect(reply.status).toBe('running');

    const cancelled = await service.abort({ discussionId: started.discussionId! });
    expect(cancelled.status).toBe('aborted');
    expect(cancelled.questionsForUser ?? []).toEqual([]);
    expect(cancelled.disputedPointIds ?? []).toEqual([]);
    const snap = service.status({ discussionId: started.discussionId! });
    expect(snap.questionsForUser ?? []).toEqual([]);
    expect(snap.ledger?.points.find((p) => p.pointId === 'P1')?.primaryReplies.at(-1)?.action).toBe('ask_user');
  });

  it('recovers crashed running ledger as incomplete on reopen and lists only answered disagreements', async () => {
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
          {
            pointId: 'P2',
            createdRound: 1,
            raisedBySlotId: 'auditor-1',
            raisedByAgentId: 'codex',
            severity: 'major',
            title: 'Revision refuted before the primary could answer',
            claim: 'The first fix is incomplete',
            evidenceRefs: [],
            status: 'open',
            primaryReplies: [{ round: 1, action: 'revise', deltaSummary: 'First fix', atMs: 700 }],
            auditorVerdicts: [
              { round: 2, slotId: 'auditor-1', agentId: 'codex', verdict: 'contest', rationale: 'Still incomplete', evidenceRefs: [], atMs: 900 },
            ],
            userDecision: null,
          },
          {
            pointId: 'P3',
            createdRound: 1,
            raisedBySlotId: 'auditor-1',
            raisedByAgentId: 'codex',
            severity: 'blocker',
            title: 'Defended design',
            claim: 'The cache must go',
            evidenceRefs: [],
            status: 'open',
            primaryReplies: [
              {
                round: 1,
                action: 'defend',
                rationale: 'The cache is the canonical owner',
                evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 2 }],
                atMs: 700,
              },
            ],
            auditorVerdicts: [],
            userDecision: null,
          },
          {
            pointId: 'P4',
            createdRound: 1,
            raisedBySlotId: 'auditor-1',
            raisedByAgentId: 'codex',
            severity: 'major',
            title: 'Defence contested again before the primary could answer',
            claim: 'The lock is not needed',
            evidenceRefs: [],
            status: 'disputed',
            primaryReplies: [
              {
                round: 1,
                action: 'defend',
                rationale: 'The lock guards the cache',
                evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 2 }],
                atMs: 700,
              },
            ],
            auditorVerdicts: [
              { round: 2, slotId: 'auditor-1', agentId: 'codex', verdict: 'contest', rationale: 'Nothing else writes it', evidenceRefs: [], atMs: 900 },
            ],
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
    // Only a point the primary last defended, with no newer rebuttal, is a disagreement for the user (P3). An unanswered
    // point (P1), a revision refuted before the primary could answer (P2) and a defence contested again before the
    // primary could answer (P4) are unfinished work, not disputes.
    expect(recoveredSnap.disputedPointIds).toEqual(['P3']);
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

    // Legacy awaiting_user / awaiting_primary ledgers self-heal on reopen so subsequent start() succeeds
    for (const staleStatus of ['awaiting_primary', 'awaiting_user'] as const) {
      const stalePath = join(tempDir, 'sessions', `sess-${staleStatus}`, 'audit-ledger.json');
      mkdirSync(join(tempDir, 'sessions', `sess-${staleStatus}`), { recursive: true });
      writeFileSync(
        stalePath,
        JSON.stringify(
          {
            ...crashedState,
            sessionId: `sess-${staleStatus}`,
            current: {
              ...crashedState.current,
              sessionId: `sess-${staleStatus}`,
              discussionId: `disc-${staleStatus}`,
              status: staleStatus,
              pendingUserAction:
                staleStatus === 'awaiting_user'
                  ? { reason: 'disagreement', openPointIds: ['P1'] }
                  : null,
            },
          },
          null,
          2,
        ),
        'utf8',
      );

      const reopened = new AuditDiscussionService({
        sessionId: `sess-${staleStatus}`,
        primaryAgentId: 'agy',
        workspaceRoot,
        ledgerFilePath: stalePath,
        executeRound: async () => [],
      });
      expect(reopened.status({}).ledger?.status).toBe('incomplete');
      expect(reopened.status({}).ledger?.pendingUserAction).toBeNull();
      const fresh = await reopened.start({
        requestId: `fresh-after-${staleStatus}`,
        brief: {
          kind: 'proposal',
          goal: 'Must not be blocked by stale ledger',
          ownerPaths: ['src/owner.ts'],
          summary: 'Proceed cleanly',
          risksOrAssumptions: [],
        },
      });
      expect(fresh.status).toBe('running');
      expect(fresh.discussionId).not.toBe(`disc-${staleStatus}`);
    }
  });

  it('delivers a decision the user made under CLI 0.3.67 until the primary confirms it with audit_ack', async () => {
    // Written by AuditDiscussionService.decide() at 1422a15cfb (CLI 0.3.67): start -> ask_user reply -> decide(custom_directive).
    const legacyLedger = readFileSync(join(__dirname, '__fixtures__', 'cli-0.3.67-decided-ledger.json'), 'utf8');
    const legacyLedgerPath = join(tempDir, 'sessions', 'sess-legacy', 'audit-ledger.json');
    mkdirSync(dirname(legacyLedgerPath), { recursive: true });
    writeFileSync(legacyLedgerPath, legacyLedger, 'utf8');
    const open = () =>
      new AuditDiscussionService({
        sessionId: 'sess-legacy',
        primaryAgentId: 'codex',
        workspaceRoot,
        ledgerFilePath: legacyLedgerPath,
        promptFilePath,
        executeRound: async () => [],
      });
    const brief = {
      kind: 'proposal' as const,
      goal: 'Next task',
      ownerPaths: ['src/owner.ts'],
      summary: 'After the legacy decision',
      risksOrAssumptions: [],
    };

    const first = open();
    const decided = first.status({}).ledger!;
    expect(decided.status).toBe('converged');
    // The question of a point the user has decided is not put again
    expect(first.status({}).questionsForUser ?? []).toEqual([]);
    // Claude and agy read it from the per-turn prompt, with how to confirm it
    expect(readFileSync(promptFilePath, 'utf8')).toContain('Keep deleted sessions for 30 days.');
    expect(readFileSync(promptFilePath, 'utf8')).toContain('audit_ack');

    // A finished turn and a reopened session prove nothing about delivery: the decision stays
    first.noteUserTurn();
    const reopened = open();
    expect(readFileSync(promptFilePath, 'utf8')).toContain('Keep deleted sessions for 30 days.');

    // Codex has no per-turn prompt: audit_start hands the decision over instead of archiving it
    const handedOver = await reopened.start({ requestId: 'start-1', brief });
    expect(handedOver).toMatchObject({
      status: 'unacked_directive_pending',
      discussionId: decided.discussionId,
      directiveRevision: 4,
    });
    expect(handedOver.finalDirective).toContain('Keep deleted sessions for 30 days.');

    const acked = await reopened.ack({ discussionId: decided.discussionId, ackId: 'ack-1', directiveRevision: 4 });
    expect(acked.status).toBe('acknowledged');
    expect(readFileSync(promptFilePath, 'utf8')).not.toContain('Keep deleted sessions for 30 days.');
    expect((await reopened.start({ requestId: 'start-2', brief })).status).toBe('running');
  });

  it('prevents same-turn duplicate start clobbering while lazily archiving interrupted prior-turn discussions after noteUserTurn()', async () => {
    const service = new AuditDiscussionService({
      sessionId: 'sess-turn',
      primaryAgentId: 'agy',
      workspaceRoot,
      ledgerFilePath,
      promptFilePath,
      initialMode: 'standard',
      executeRound: async () => [
        {
          outcome: 'succeeded',
          participant: {
            slotId: 'auditor-1',
            requestedAgentId: 'claude',
            effectiveAgentId: 'claude',
            effectiveModelId: 'claude-sonnet-5-5',
            sameProviderAdversarial: false,
            badges: [],
          },
          rawOutput: JSON.stringify({
            verdict: 'issues_found',
            summary: 'One major point',
            points: [
              {
                severity: 'major',
                title: 'Validate input',
                claim: 'Add check.',
                evidenceRefs: [{ path: 'src/owner.ts', lineStart: 1, lineEnd: 2 }],
              },
            ],
          }),
        },
      ],
    });

    const start1 = await service.start({
      requestId: 'turn1-start',
      brief: {
        kind: 'proposal',
        goal: 'Turn 1 discussion',
        ownerPaths: ['src/owner.ts'],
        summary: 'Proposal 1',
        risksOrAssumptions: [],
      },
    });
    const afterR1 = await service.wait({
      discussionId: start1.discussionId!,
      afterRevision: start1.revision!,
      timeoutSeconds: 10,
    });
    expect(afterR1.status).toBe('awaiting_primary');

    // Same-turn accidental duplicate start with a new requestId returns the existing snapshot instead of aborting
    const sameTurnDup = await service.start({
      requestId: 'turn1-accidental-second-start',
      brief: {
        kind: 'proposal',
        goal: 'Accidental duplicate start in same turn',
        ownerPaths: ['src/owner.ts'],
        summary: 'Should not self-abort',
        risksOrAssumptions: [],
      },
    });
    expect(sameTurnDup.discussionId).toBe(start1.discussionId);
    expect(sameTurnDup.status).toBe('awaiting_primary');

    // Turn 1 ends (user Ctrl-C'd or agent stopped early) -> runner notifies noteUserTurn()
    (service as unknown as { noteUserTurn: () => void }).noteUserTurn();

    // Status on old discussionId before any new start still works (e.g. if user typed "continue")
    expect(service.status({ discussionId: start1.discussionId! }).status).toBe('awaiting_primary');

    // On Turn 2, user sends a brand-new task -> start() lazily archives Turn 1's interrupted ledger as `aborted` and starts Turn 2!
    const start2 = await service.start({
      requestId: 'turn2-start',
      brief: {
        kind: 'proposal',
        goal: 'Turn 2 fresh task',
        ownerPaths: ['src/owner.ts'],
        summary: 'Proposal 2',
        risksOrAssumptions: [],
      },
    });
    expect(start2.status).toBe('running');
    expect(start2.discussionId).not.toBe(start1.discussionId);
    expect(service.status({ discussionId: start1.discussionId! }).ledger?.status).toBe('aborted');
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
