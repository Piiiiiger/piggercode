import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import {
  AUDIT_COMMITTED_MUTATIONS_MAX,
  AUDIT_RECENT_ARCHIVED_MAX,
  AUDIT_WAIT_MAX_TIMEOUT_SECONDS,
  AuditSessionStateFileV1Schema,
  projectSessionAuditDiscussionSummaryV1,
  type AuditAckInputV1,
  type AuditAgentId,
  type AuditCommittedMutationV1,
  type AuditDiscussionLedgerV1,
  type AuditDiscussionPointV1,
  type AuditImportanceTier,
  type AuditParticipantRecordV1,
  type AuditReplyInputV1,
  type AuditReserveAuthorizationV1,
  type AuditSessionStateFileV1,
  type AuditStartInputV1,
  type AuditStatusInputV1,
  type AuditWaitInputV1,
  type SessionAuditAbortRequestV1,
  type SessionAuditDecideRequestV1,
  type SessionAuditDiscussionSummaryV1,
  type SessionAuditMode,
} from '@piggercode/protocol';

import {
  validateAuditEvidenceRefs,
  type AuditEvidenceValidationError,
} from './auditEvidenceValidator';
import {
  buildAuditRound1Prompt,
  buildAuditRoundFollowUpPrompt,
  buildSessionAuditTurnPromptContent,
  parseAuditFollowUpModelResponse,
  parseAuditRound1ModelResponse,
  synthesizeHumanFinalDirective,
} from './auditPrompts';

export type AuditRoundSlotExecutionResult =
  | Readonly<{
      outcome: 'succeeded';
      participant: AuditParticipantRecordV1;
      rawOutput: string;
    }>
  | Readonly<{
      outcome: 'reserve_guard';
      reserveAuthorization: AuditReserveAuthorizationV1;
    }>
  | Readonly<{
      outcome: 'unavailable';
      reason: string;
      participant?: AuditParticipantRecordV1;
    }>;

export type AuditRoundExecutor = (params: Readonly<{
  sessionId: string;
  discussionId: string;
  primaryAgentId: AuditAgentId;
  tier: AuditImportanceTier;
  round: number;
  approvedReserveKeys: readonly string[];
  buildPrompt: (ctx: Readonly<{ sameProviderAdversarial: boolean }>) => string;
  signal: AbortSignal;
}>) => Promise<readonly AuditRoundSlotExecutionResult[]>;

export type AuditUserQuestionV1 = Readonly<{
  pointId: string;
  question: string;
  options: readonly string[];
}>;

export type AuditCoordinatorResponse = Readonly<{
  status: string;
  message?: string;
  discussionId?: string | null;
  revision?: number;
  round?: number;
  directiveRevision?: number | null;
  finalDirective?: string | null;
  currentRevision?: number;
  missingPointIds?: readonly string[];
  invalidEvidence?: readonly AuditEvidenceValidationError[];
  disputedPointIds?: readonly string[];
  questionsForUser?: readonly AuditUserQuestionV1[];
  ledger?: AuditDiscussionLedgerV1 | null;
  summary?: SessionAuditDiscussionSummaryV1;
  mode?: SessionAuditMode;
}>;

export type AuditDiscussionServiceDeps = Readonly<{
  sessionId: string;
  primaryAgentId: AuditAgentId;
  workspaceRoot: string;
  ledgerFilePath: string;
  promptFilePath?: string;
  initialMode?: SessionAuditMode;
  executeRound: AuditRoundExecutor;
  onSummaryChanged?: (
    summary: SessionAuditDiscussionSummaryV1,
    mode: SessionAuditMode,
  ) => void | Promise<void>;
  now?: () => number;
}>;

type RevisionWaiter = Readonly<{
  discussionId: string;
  afterRevision: number;
  resolve: (value: AuditCoordinatorResponse) => void;
  cleanup: () => void;
}>;

function writeFileAtomic(filePath: string, content: string): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
  writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, filePath);
}

function isTerminalDiscussionStatus(status: AuditDiscussionLedgerV1['status']): boolean {
  return status === 'converged' || status === 'incomplete' || status === 'aborted';
}

function collectDisputedActionablePointIds(points: readonly AuditDiscussionPointV1[]): string[] {
  return points
    .filter(
      (p) =>
        (p.severity === 'blocker' || p.severity === 'major')
        && (p.status === 'open' || p.status === 'disputed'),
    )
    .map((p) => p.pointId);
}

function collectQuestionsForUser(points: readonly AuditDiscussionPointV1[]): AuditUserQuestionV1[] {
  const questions: AuditUserQuestionV1[] = [];
  for (const point of points) {
    const lastReply = point.primaryReplies[point.primaryReplies.length - 1];
    if (
      lastReply?.action === 'ask_user'
      && typeof lastReply.question === 'string'
      && lastReply.question.trim().length > 0
      && Array.isArray(lastReply.options)
      && lastReply.options.length >= 2
    ) {
      questions.push({
        pointId: point.pointId,
        question: lastReply.question,
        options: lastReply.options,
      });
    }
  }
  return questions;
}

function appendCommittedMutation(
  ledger: AuditDiscussionLedgerV1,
  entry: AuditCommittedMutationV1,
): AuditCommittedMutationV1[] {
  const next = [...ledger.committedMutations, entry];
  if (next.length <= AUDIT_COMMITTED_MUTATIONS_MAX) return next;
  return next.slice(next.length - AUDIT_COMMITTED_MUTATIONS_MAX);
}

export class AuditDiscussionService {
  private readonly deps: AuditDiscussionServiceDeps;
  private readonly now: () => number;
  private state: AuditSessionStateFileV1;
  private activeRoundAbortController: AbortController | null = null;
  private activeRoundDiscussionId: string | null = null;
  private currentTurnDiscussionId: string | null = null;
  private latestDeltaByDiscussionId = new Map<string, string>();
  private readonly waiters = new Set<RevisionWaiter>();

  constructor(deps: AuditDiscussionServiceDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
    this.state = this.loadAndSelfHealInitialState();
    this.syncPromptFile();
  }

  private loadAndSelfHealInitialState(): AuditSessionStateFileV1 {
    const nowMs = this.now();
    if (existsSync(this.deps.ledgerFilePath)) {
      try {
        const raw = JSON.parse(readFileSync(this.deps.ledgerFilePath, 'utf8'));
        const parsed = AuditSessionStateFileV1Schema.safeParse(raw);
        if (parsed.success) {
          let fileState = parsed.data;
          if (this.deps.initialMode !== undefined) {
            fileState = { ...fileState, mode: this.deps.initialMode };
          }
          // Self-heal any non-terminal (`running`, `awaiting_primary`, legacy `awaiting_user`) or unacked ledger on reopen
          const current = fileState.current;
          if (current) {
            const needsStatusHeal = !isTerminalDiscussionStatus(current.status);
            const needsAckHeal =
              current.directiveRevision !== null
              && current.ackedDirectiveRevision !== current.directiveRevision;
            if (needsStatusHeal || needsAckHeal) {
              const healedLedger: AuditDiscussionLedgerV1 = {
                ...current,
                status: needsStatusHeal ? 'incomplete' : current.status,
                pendingUserAction: null,
                ackedDirectiveRevision: current.directiveRevision,
                revision: current.revision + 1,
                updatedAtMs: nowMs,
                roundsHistory: needsStatusHeal
                  ? current.roundsHistory.map((r) =>
                      r.completedAtMs === null
                        ? {
                            ...r,
                            completedAtMs: nowMs,
                            failureNotes: [
                              ...r.failureNotes,
                              `Session reopened after interrupted ${current.status} discussion`,
                            ],
                          }
                        : r,
                    )
                  : current.roundsHistory,
              };
              fileState = {
                ...fileState,
                updatedAtMs: nowMs,
                current: healedLedger,
              };
              writeFileAtomic(this.deps.ledgerFilePath, JSON.stringify(fileState, null, 2));
              this.emitSummary(fileState);
            }
          }
          return fileState;
        }
      } catch {
        // Fall through to clean state if unreadable.
      }
    }

    return {
      v: 1,
      sessionId: this.deps.sessionId,
      mode: this.deps.initialMode ?? 'off',
      updatedAtMs: nowMs,
      current: null,
      recentArchived: [],
    };
  }

  private persistAndNotify(): void {
    this.state = {
      ...this.state,
      updatedAtMs: this.now(),
    };
    writeFileAtomic(this.deps.ledgerFilePath, JSON.stringify(this.state, null, 2));
    this.syncPromptFile();
    this.emitSummary(this.state);
    this.flushMatchingWaiters();
  }

  private syncPromptFile(): void {
    if (!this.deps.promptFilePath) return;
    const content = buildSessionAuditTurnPromptContent({
      mode: this.state.mode,
      ledger: this.state.current,
    });
    writeFileAtomic(this.deps.promptFilePath, content);
  }

  private emitSummary(fileState: AuditSessionStateFileV1): void {
    if (!this.deps.onSummaryChanged) return;
    const summary = projectSessionAuditDiscussionSummaryV1({
      mode: fileState.mode,
      ledger: fileState.current,
      nowMs: fileState.updatedAtMs,
    });
    void Promise.resolve(this.deps.onSummaryChanged(summary, fileState.mode)).catch(() => undefined);
  }

  private findLedgerById(discussionId: string | undefined): AuditDiscussionLedgerV1 | null {
    if (!discussionId) return this.state.current;
    if (this.state.current?.discussionId === discussionId) return this.state.current;
    return this.state.recentArchived.find((item) => item.discussionId === discussionId) ?? null;
  }

  private findCommittedMutation(
    idempotencyKey: string,
    op: AuditCommittedMutationV1['op'],
    discussionId?: string,
  ): AuditCoordinatorResponse | null {
    const candidates: AuditDiscussionLedgerV1[] = [];
    if (discussionId) {
      const target = this.findLedgerById(discussionId);
      if (target) candidates.push(target);
    } else {
      if (this.state.current) candidates.push(this.state.current);
      candidates.push(...this.state.recentArchived);
    }
    for (const ledger of candidates) {
      const hit = ledger.committedMutations.find(
        (m) => m.op === op && m.idempotencyKey === idempotencyKey,
      );
      if (hit) {
        return hit.responseSnapshot as AuditCoordinatorResponse;
      }
    }
    return null;
  }

  private flushMatchingWaiters(): void {
    for (const waiter of Array.from(this.waiters)) {
      const ledger = this.findLedgerById(waiter.discussionId);
      if (!ledger) continue;
      if (ledger.revision > waiter.afterRevision) {
        waiter.cleanup();
        this.waiters.delete(waiter);
        waiter.resolve(this.buildLedgerSnapshotResponse(ledger));
      }
    }
  }

  private buildLedgerSnapshotResponse(ledger: AuditDiscussionLedgerV1): AuditCoordinatorResponse {
    const wireLedger: AuditDiscussionLedgerV1 = {
      ...ledger,
      committedMutations: [],
    };
    const disputedPointIds = isTerminalDiscussionStatus(wireLedger.status)
      ? collectDisputedActionablePointIds(wireLedger.points)
      : undefined;
    const questionsForUser = isTerminalDiscussionStatus(wireLedger.status)
      ? collectQuestionsForUser(wireLedger.points)
      : [];
    return {
      status: wireLedger.status,
      discussionId: wireLedger.discussionId,
      revision: wireLedger.revision,
      round: wireLedger.round,
      directiveRevision: wireLedger.directiveRevision,
      finalDirective: wireLedger.finalDirective,
      ...(disputedPointIds !== undefined ? { disputedPointIds } : {}),
      ...(questionsForUser.length > 0 ? { questionsForUser } : {}),
      ledger: wireLedger,
      mode: this.state.mode,
      summary: projectSessionAuditDiscussionSummaryV1({
        mode: this.state.mode,
        ledger: wireLedger,
        nowMs: this.now(),
      }),
    };
  }

  public getMode(): SessionAuditMode {
    return this.state.mode;
  }

  public getSummary(): SessionAuditDiscussionSummaryV1 {
    return projectSessionAuditDiscussionSummaryV1({
      mode: this.state.mode,
      ledger: this.state.current,
      nowMs: this.state.updatedAtMs,
    });
  }

  /**
   * Returns true ONLY while an audit round is actively executing (`status === 'running'`).
   * Paused states (`awaiting_primary`, `awaiting_user`, `converged`, `incomplete`, `aborted`)
   * hold zero subprocesses or leases and never block idle shutdown or account switching (I4).
   */
  /**
   * In-process turn-boundary hook invoked by the native terminal runner when a CLI turn finishes.
   * Clears same-turn start protection so a subsequent turn's `audit_start` lazily archives any
   * interrupted prior-turn ledger without exposing a self-abort RPC/MCP tool to the agent.
   */
  public noteUserTurn(): void {
    this.currentTurnDiscussionId = null;
  }

  public isBusy(): boolean {
    return this.state.current?.status === 'running' && this.activeRoundAbortController !== null;
  }

  public async setMode(mode: SessionAuditMode): Promise<Readonly<{
    mode: SessionAuditMode;
    summary: SessionAuditDiscussionSummaryV1;
  }>> {
    this.state = {
      ...this.state,
      mode,
    };
    this.persistAndNotify();
    return {
      mode: this.state.mode,
      summary: this.getSummary(),
    };
  }

  public status(input: AuditStatusInputV1): AuditCoordinatorResponse {
    const ledger = this.findLedgerById(input.discussionId);
    if (!ledger) {
      return {
        status: this.state.mode === 'off' ? 'disabled' : 'idle',
        discussionId: null,
        revision: 0,
        mode: this.state.mode,
        ledger: null,
        summary: this.getSummary(),
      };
    }
    return this.buildLedgerSnapshotResponse(ledger);
  }

  public async start(input: AuditStartInputV1): Promise<AuditCoordinatorResponse> {
    // 1. Check committedMutations BEFORE any state/mode/revision checks (I2)
    const cached = this.findCommittedMutation(input.requestId, 'start');
    if (cached) return cached;

    // 2. If mode === 'off', reject immediately (<2ms) without starting any run
    if (this.state.mode === 'off') {
      return {
        status: 'disabled',
        mode: 'off',
        message:
          'Session audit is off for the current task only. Re-check audit_start on subsequent non-trivial user tasks in case audit mode is enabled mid-session.',
        summary: this.getSummary(),
      };
    }

    const nowMs = this.now();
    let archiveCandidate = this.state.current;

    // 3. Same-turn protection vs cross-turn lazy archival of interrupted discussions
    if (archiveCandidate && !isTerminalDiscussionStatus(archiveCandidate.status)) {
      if (this.currentTurnDiscussionId === archiveCandidate.discussionId) {
        return this.buildLedgerSnapshotResponse(archiveCandidate);
      }
      if (
        this.activeRoundAbortController
        && this.activeRoundDiscussionId === archiveCandidate.discussionId
      ) {
        this.activeRoundAbortController.abort();
        this.activeRoundAbortController = null;
        this.activeRoundDiscussionId = null;
      }
      archiveCandidate = {
        ...archiveCandidate,
        revision: archiveCandidate.revision + 1,
        status: 'aborted',
        pendingUserAction: null,
        ackedDirectiveRevision: archiveCandidate.directiveRevision,
        updatedAtMs: nowMs,
      };
    }

    // 4. Archive previous discussion and start Round 1 asynchronously
    const tier: AuditImportanceTier = input.tier ?? (this.state.mode === 'high' ? 'high' : 'standard');
    const maxRounds = tier === 'high' ? 3 : 2;
    const discussionId = `audit_${randomUUID()}`;
    this.currentTurnDiscussionId = discussionId;

    const recentArchived = archiveCandidate
      ? [archiveCandidate, ...this.state.recentArchived].slice(0, AUDIT_RECENT_ARCHIVED_MAX)
      : this.state.recentArchived;

    const initialResponse: AuditCoordinatorResponse = {
      status: 'running',
      discussionId,
      revision: 1,
      round: 1,
      mode: this.state.mode,
    };

    const nextLedger: AuditDiscussionLedgerV1 = {
      v: 1,
      sessionId: this.deps.sessionId,
      primaryAgentId: this.deps.primaryAgentId,
      discussionId,
      revision: 1,
      tier,
      round: 1,
      maxRounds,
      status: 'running',
      brief: input.brief,
      participants: [],
      roundsHistory: [
        {
          round: 1,
          startedAtMs: nowMs,
          completedAtMs: null,
          deltaSummary: null,
          participants: [],
          noMaterialIssues: false,
          failureNotes: [],
        },
      ],
      points: [],
      pendingUserAction: null,
      approvedReserveKeys: [],
      finalDirective: null,
      directiveRevision: null,
      ackedDirectiveRevision: null,
      committedMutations: [
        {
          idempotencyKey: input.requestId,
          op: 'start',
          resultingRevision: 1,
          responseSnapshot: initialResponse as Record<string, unknown>,
          atMs: nowMs,
        },
      ],
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    };

    this.state = {
      ...this.state,
      current: nextLedger,
      recentArchived,
    };
    this.persistAndNotify();

    this.launchRoundInBackground(discussionId, 1, null);
    return initialResponse;
  }

  public async reply(input: AuditReplyInputV1): Promise<AuditCoordinatorResponse> {
    // 1. Check committedMutations BEFORE expectedRevision (I2)
    const cached = this.findCommittedMutation(input.replyId, 'reply', input.discussionId);
    if (cached) return cached;

    const current = this.state.current;
    if (!current || current.discussionId !== input.discussionId) {
      return {
        status: 'not_found',
        discussionId: input.discussionId,
      };
    }

    if (current.revision !== input.expectedRevision) {
      return {
        status: 'conflict_stale_revision',
        discussionId: current.discussionId,
        currentRevision: current.revision,
        ledger: current,
      };
    }

    if (current.status !== 'awaiting_primary') {
      return {
        status: 'invalid_state',
        discussionId: current.discussionId,
        revision: current.revision,
        ledger: current,
      };
    }

    const requiredPoints = current.points.filter(
      (p) => (p.severity === 'blocker' || p.severity === 'major') && (p.status === 'open' || p.status === 'disputed'),
    );
    const replyByPointId = new Map(input.items.map((item) => [item.pointId, item]));
    const missingPointIds = requiredPoints
      .filter((p) => !replyByPointId.has(p.pointId))
      .map((p) => p.pointId);

    if (missingPointIds.length > 0) {
      return {
        status: 'invalid_reply',
        discussionId: current.discussionId,
        revision: current.revision,
        missingPointIds,
        invalidEvidence: [],
      };
    }

    const invalidEvidence: AuditEvidenceValidationError[] = [];
    for (const item of input.items) {
      if (item.action === 'defend') {
        const check = validateAuditEvidenceRefs({
          workspaceRoot: this.deps.workspaceRoot,
          evidenceRefs: item.evidenceRefs ?? [],
        });
        if (!check.valid) {
          invalidEvidence.push(...check.errors);
        }
      }
    }

    if (invalidEvidence.length > 0) {
      return {
        status: 'invalid_reply',
        discussionId: current.discussionId,
        revision: current.revision,
        missingPointIds: [],
        invalidEvidence,
      };
    }

    const nowMs = this.now();
    const isFinalReconciliation = current.round >= current.maxRounds;
    const hasVerifyTargets =
      !isFinalReconciliation
      && requiredPoints.some((point) => {
        const item = replyByPointId.get(point.pointId);
        return item && (item.action === 'revise' || item.action === 'defend');
      });

    const updatedPoints: AuditDiscussionPointV1[] = current.points.map((point) => {
      const replyItem = replyByPointId.get(point.pointId);
      if (!replyItem) return point;
      const entry = {
        round: current.round,
        action: replyItem.action,
        ...(replyItem.deltaSummary ? { deltaSummary: replyItem.deltaSummary } : {}),
        ...(replyItem.rationale ? { rationale: replyItem.rationale } : {}),
        ...(replyItem.evidenceRefs ? { evidenceRefs: replyItem.evidenceRefs } : {}),
        ...(replyItem.question ? { question: replyItem.question } : {}),
        ...(replyItem.options ? { options: replyItem.options } : {}),
        atMs: nowMs,
      };
      let nextPointStatus = point.status;
      if (replyItem.action === 'ask_user') {
        // Non-blocking: recorded for main-chat user question without freezing the audit state machine
        nextPointStatus = 'resolved';
      } else if (!hasVerifyTargets) {
        // Final reconciliation at maxRounds: `revise` resolves the point; unverified `defend` remains `disputed` (no fake consensus)
        nextPointStatus = replyItem.action === 'revise' ? 'resolved' : 'disputed';
      }
      return {
        ...point,
        status: nextPointStatus,
        primaryReplies: [...point.primaryReplies, entry],
      };
    });

    const nextRevision = current.revision + 1;

    // Final reconciliation (round >= maxRounds or only non-blocking ask_user items): settle autonomously without blocking in awaiting_user
    if (!hasVerifyTargets) {
      const disputedPointIds = collectDisputedActionablePointIds(updatedPoints);
      const questionsForUser = collectQuestionsForUser(updatedPoints);
      const finalStatus: AuditDiscussionLedgerV1['status'] =
        disputedPointIds.length === 0 ? 'converged' : 'incomplete';

      const nextLedger: AuditDiscussionLedgerV1 = {
        ...current,
        revision: nextRevision,
        status: finalStatus,
        points: updatedPoints,
        pendingUserAction: null,
        roundsHistory:
          disputedPointIds.length > 0
            ? current.roundsHistory.map((r, idx) =>
                idx === current.roundsHistory.length - 1
                  ? {
                      ...r,
                      failureNotes: [
                        ...r.failureNotes,
                        `Retained disputed points after round ${current.round}: ${disputedPointIds.join(', ')}`,
                      ],
                    }
                  : r,
              )
            : current.roundsHistory,
        updatedAtMs: nowMs,
      };

      const response = this.buildLedgerSnapshotResponse(nextLedger);
      nextLedger.committedMutations = appendCommittedMutation(nextLedger, {
        idempotencyKey: input.replyId,
        op: 'reply',
        resultingRevision: nextRevision,
        responseSnapshot: response as Record<string, unknown>,
        atMs: nowMs,
      });

      this.state = { ...this.state, current: nextLedger };
      this.persistAndNotify();
      return response;
    }

    const nextRound = current.round + 1;
    const response: AuditCoordinatorResponse = {
      status: 'running',
      discussionId: current.discussionId,
      revision: nextRevision,
      round: nextRound,
    };

    const nextLedger: AuditDiscussionLedgerV1 = {
      ...current,
      revision: nextRevision,
      round: nextRound,
      status: 'running',
      points: updatedPoints,
      pendingUserAction: null,
      roundsHistory: [
        ...current.roundsHistory,
        {
          round: nextRound,
          startedAtMs: nowMs,
          completedAtMs: null,
          deltaSummary: input.deltaSummary,
          participants: [],
          noMaterialIssues: false,
          failureNotes: [],
        },
      ],
      updatedAtMs: nowMs,
    };
    nextLedger.committedMutations = appendCommittedMutation(nextLedger, {
      idempotencyKey: input.replyId,
      op: 'reply',
      resultingRevision: nextRevision,
      responseSnapshot: response as Record<string, unknown>,
      atMs: nowMs,
    });

    this.latestDeltaByDiscussionId.set(current.discussionId, input.deltaSummary);
    this.state = { ...this.state, current: nextLedger };
    this.persistAndNotify();

    this.launchRoundInBackground(current.discussionId, nextRound, input.deltaSummary);
    return response;
  }

  public async decide(input: SessionAuditDecideRequestV1): Promise<AuditCoordinatorResponse> {
    // 1. Check committedMutations BEFORE expectedRevision (I2)
    const cached = this.findCommittedMutation(input.decisionId, 'decide', input.discussionId);
    if (cached) return cached;

    const current = this.state.current;
    if (!current || current.discussionId !== input.discussionId) {
      return {
        status: 'not_found',
        discussionId: input.discussionId,
      };
    }

    if (current.revision !== input.expectedRevision) {
      return {
        status: 'conflict_stale_revision',
        discussionId: current.discussionId,
        currentRevision: current.revision,
        ledger: current,
      };
    }

    if (current.status !== 'awaiting_user' || !current.pendingUserAction) {
      return {
        status: 'invalid_state',
        discussionId: current.discussionId,
        revision: current.revision,
        ledger: current,
      };
    }

    const nowMs = this.now();
    const nextRevision = current.revision + 1;

    // Handle 15% quota reserve guard authorization
    if (current.pendingUserAction.reason === 'reserve_guard') {
      const reserveAuth = current.pendingUserAction.reserveAuthorization;
      if (!reserveAuth || !input.reserveDecision) {
        return {
          status: 'invalid_decision',
          discussionId: current.discussionId,
          revision: current.revision,
        };
      }

      if (input.reserveDecision === 'decline') {
        const nextLedger: AuditDiscussionLedgerV1 = {
          ...current,
          revision: nextRevision,
          status: 'incomplete',
          pendingUserAction: null,
          updatedAtMs: nowMs,
        };
        const response = this.buildLedgerSnapshotResponse(nextLedger);
        nextLedger.committedMutations = appendCommittedMutation(nextLedger, {
          idempotencyKey: input.decisionId,
          op: 'decide',
          resultingRevision: nextRevision,
          responseSnapshot: response as Record<string, unknown>,
          atMs: nowMs,
        });
        this.state = { ...this.state, current: nextLedger };
        this.persistAndNotify();
        return response;
      }

      const reserveKey = `${reserveAuth.round}:${reserveAuth.accountId}`;
      const approvedReserveKeys = current.approvedReserveKeys.includes(reserveKey)
        ? current.approvedReserveKeys
        : [...current.approvedReserveKeys, reserveKey];

      const nextLedger: AuditDiscussionLedgerV1 = {
        ...current,
        revision: nextRevision,
        status: 'running',
        pendingUserAction: null,
        approvedReserveKeys,
        updatedAtMs: nowMs,
      };
      const response = this.buildLedgerSnapshotResponse(nextLedger);
      nextLedger.committedMutations = appendCommittedMutation(nextLedger, {
        idempotencyKey: input.decisionId,
        op: 'decide',
        resultingRevision: nextRevision,
        responseSnapshot: response as Record<string, unknown>,
        atMs: nowMs,
      });
      this.state = { ...this.state, current: nextLedger };
      this.persistAndNotify();

      const delta = this.latestDeltaByDiscussionId.get(current.discussionId)
        ?? current.roundsHistory.find((r) => r.round === current.round)?.deltaSummary
        ?? null;
      this.launchRoundInBackground(current.discussionId, current.round, delta);
      return response;
    }

    // Handle human disagreement / ask_user point decisions (supports partial or batch!)
    const decisionByPointId = new Map((input.decisions ?? []).map((d) => [d.pointId, d]));
    const updatedPoints: AuditDiscussionPointV1[] = current.points.map((point) => {
      const dec = decisionByPointId.get(point.pointId);
      if (!dec) return point;
      return {
        ...point,
        status: 'user_decided',
        userDecision: {
          pointId: point.pointId,
          decision: dec.decision,
          ...(dec.customDirective ? { customDirective: dec.customDirective } : {}),
          decidedAtMs: nowMs,
        },
      };
    });

    const remainingOpenIds = updatedPoints
      .filter((p) => (p.severity === 'blocker' || p.severity === 'major') && (p.status === 'open' || p.status === 'disputed'))
      .map((p) => p.pointId);

    let nextLedger: AuditDiscussionLedgerV1;
    if (remainingOpenIds.length > 0) {
      nextLedger = {
        ...current,
        revision: nextRevision,
        status: 'awaiting_user',
        points: updatedPoints,
        pendingUserAction: {
          reason: 'disagreement',
          openPointIds: remainingOpenIds,
        },
        updatedAtMs: nowMs,
      };
    } else {
      const baseConverged: AuditDiscussionLedgerV1 = {
        ...current,
        revision: nextRevision,
        status: 'converged',
        points: updatedPoints,
        pendingUserAction: null,
        directiveRevision: nextRevision,
        ackedDirectiveRevision: null,
        updatedAtMs: nowMs,
      };
      nextLedger = {
        ...baseConverged,
        finalDirective: synthesizeHumanFinalDirective(baseConverged),
      };
    }

    const response = this.buildLedgerSnapshotResponse(nextLedger);
    nextLedger.committedMutations = appendCommittedMutation(nextLedger, {
      idempotencyKey: input.decisionId,
      op: 'decide',
      resultingRevision: nextRevision,
      responseSnapshot: response as Record<string, unknown>,
      atMs: nowMs,
    });

    this.state = { ...this.state, current: nextLedger };
    this.persistAndNotify();
    return response;
  }

  public async ack(input: AuditAckInputV1): Promise<AuditCoordinatorResponse> {
    // 1. Check committedMutations BEFORE directiveRevision validation (I2)
    const cached = this.findCommittedMutation(input.ackId, 'ack', input.discussionId);
    if (cached) return cached;

    const target = this.findLedgerById(input.discussionId);
    if (!target) {
      return {
        status: 'not_found',
        discussionId: input.discussionId,
      };
    }

    if (target.directiveRevision === null || target.directiveRevision !== input.directiveRevision) {
      return {
        status: 'directive_revision_mismatch',
        discussionId: target.discussionId,
        directiveRevision: target.directiveRevision,
        ledger: target,
      };
    }

    const nowMs = this.now();
    const nextRevision = target.revision + 1;
    const updated: AuditDiscussionLedgerV1 = {
      ...target,
      revision: nextRevision,
      ackedDirectiveRevision: target.directiveRevision,
      updatedAtMs: nowMs,
    };

    const response: AuditCoordinatorResponse = {
      status: 'acknowledged',
      discussionId: updated.discussionId,
      revision: updated.revision,
      directiveRevision: updated.directiveRevision,
      finalDirective: updated.finalDirective,
    };
    updated.committedMutations = appendCommittedMutation(updated, {
      idempotencyKey: input.ackId,
      op: 'ack',
      resultingRevision: nextRevision,
      responseSnapshot: response as Record<string, unknown>,
      atMs: nowMs,
    });

    if (this.state.current?.discussionId === updated.discussionId) {
      this.state = { ...this.state, current: updated };
    } else {
      this.state = {
        ...this.state,
        recentArchived: this.state.recentArchived.map((item) =>
          item.discussionId === updated.discussionId ? updated : item,
        ),
      };
    }
    this.persistAndNotify();
    return response;
  }

  public async abort(input: SessionAuditAbortRequestV1 = {}): Promise<AuditCoordinatorResponse> {
    const current = this.state.current;
    if (!current || (input.discussionId && current.discussionId !== input.discussionId)) {
      return {
        status: 'idle',
        discussionId: input.discussionId ?? null,
        mode: this.state.mode,
        summary: this.getSummary(),
      };
    }

    if (isTerminalDiscussionStatus(current.status)) {
      return this.buildLedgerSnapshotResponse(current);
    }

    if (this.activeRoundAbortController && this.activeRoundDiscussionId === current.discussionId) {
      this.activeRoundAbortController.abort();
      this.activeRoundAbortController = null;
      this.activeRoundDiscussionId = null;
    }
    if (this.currentTurnDiscussionId === current.discussionId) {
      this.currentTurnDiscussionId = null;
    }

    const nowMs = this.now();
    const nextLedger: AuditDiscussionLedgerV1 = {
      ...current,
      revision: current.revision + 1,
      status: 'aborted',
      pendingUserAction: null,
      updatedAtMs: nowMs,
    };
    this.state = { ...this.state, current: nextLedger };
    this.persistAndNotify();
    return this.buildLedgerSnapshotResponse(nextLedger);
  }

  public async wait(
    input: AuditWaitInputV1,
    opts?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AuditCoordinatorResponse> {
    const ledger = this.findLedgerById(input.discussionId);
    if (!ledger) {
      return {
        status: 'not_found',
        discussionId: input.discussionId,
      };
    }

    // Atomic revision check BEFORE registering waiter (I2)
    if (ledger.revision > input.afterRevision) {
      return this.buildLedgerSnapshotResponse(ledger);
    }

    const clampedSeconds = Math.min(
      AUDIT_WAIT_MAX_TIMEOUT_SECONDS,
      Math.max(1, input.timeoutSeconds ?? AUDIT_WAIT_MAX_TIMEOUT_SECONDS),
    );

    return new Promise<AuditCoordinatorResponse>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;

      const onAbort = () => {
        waiter.cleanup();
        this.waiters.delete(waiter);
        const latest = this.findLedgerById(input.discussionId) ?? ledger;
        resolve(this.buildLedgerSnapshotResponse(latest));
      };

      const waiter: RevisionWaiter = {
        discussionId: input.discussionId,
        afterRevision: input.afterRevision,
        resolve,
        cleanup: () => {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          opts?.signal?.removeEventListener('abort', onAbort);
        },
      };

      timer = setTimeout(() => {
        waiter.cleanup();
        this.waiters.delete(waiter);
        const latest = this.findLedgerById(input.discussionId) ?? ledger;
        resolve(this.buildLedgerSnapshotResponse(latest));
      }, clampedSeconds * 1_000);

      if (opts?.signal) {
        if (opts.signal.aborted) {
          onAbort();
          return;
        }
        opts.signal.addEventListener('abort', onAbort, { once: true });
      }

      this.waiters.add(waiter);
    });
  }

  public async dispose(): Promise<void> {
    if (this.activeRoundAbortController) {
      this.activeRoundAbortController.abort();
      this.activeRoundAbortController = null;
      this.activeRoundDiscussionId = null;
    }
    for (const waiter of Array.from(this.waiters)) {
      waiter.cleanup();
      this.waiters.delete(waiter);
      const latest = this.findLedgerById(waiter.discussionId);
      waiter.resolve(
        latest
          ? this.buildLedgerSnapshotResponse(latest)
          : { status: 'aborted', discussionId: waiter.discussionId },
      );
    }
  }

  private launchRoundInBackground(
    discussionId: string,
    round: number,
    latestDeltaSummary: string | null,
  ): void {
    const controller = new AbortController();
    this.activeRoundAbortController = controller;
    this.activeRoundDiscussionId = discussionId;

    void this.runRoundInternal(discussionId, round, latestDeltaSummary, controller)
      .catch((err) => {
        const current = this.state.current;
        if (!current || current.discussionId !== discussionId || current.status !== 'running') return;
        const nowMs = this.now();
        const message = err instanceof Error ? err.message : String(err);
        this.state = {
          ...this.state,
          current: {
            ...current,
            revision: current.revision + 1,
            status: 'incomplete',
            roundsHistory: current.roundsHistory.map((r) =>
              r.round === round
                ? { ...r, completedAtMs: nowMs, failureNotes: [...r.failureNotes, message] }
                : r,
            ),
            updatedAtMs: nowMs,
          },
        };
        this.persistAndNotify();
      })
      .finally(() => {
        if (this.activeRoundAbortController === controller) {
          this.activeRoundAbortController = null;
          this.activeRoundDiscussionId = null;
        }
      });
  }

  private async runRoundInternal(
    discussionId: string,
    round: number,
    latestDeltaSummary: string | null,
    controller: AbortController,
  ): Promise<void> {
    const startingLedger = this.state.current;
    if (!startingLedger || startingLedger.discussionId !== discussionId) return;

    const results = await this.deps.executeRound({
      sessionId: this.deps.sessionId,
      discussionId,
      primaryAgentId: this.deps.primaryAgentId,
      tier: startingLedger.tier,
      round,
      approvedReserveKeys: startingLedger.approvedReserveKeys,
      signal: controller.signal,
      buildPrompt: ({ sameProviderAdversarial }) => {
        const snap = this.state.current ?? startingLedger;
        if (round === 1) {
          return buildAuditRound1Prompt({
            brief: snap.brief,
            primaryAgentId: this.deps.primaryAgentId,
            sameProviderAdversarial,
          });
        }
        return buildAuditRoundFollowUpPrompt({
          ledger: snap,
          latestDeltaSummary: latestDeltaSummary ?? '',
          sameProviderAdversarial,
        });
      },
    });

    if (controller.signal.aborted) return;

    const current = this.state.current;
    if (!current || current.discussionId !== discussionId || current.status !== 'running') return;

    const nowMs = this.now();

    // 1. Check if any slot hit the <15% same-provider reserve guard
    const reserveHit = results.find(
      (r): r is Extract<AuditRoundSlotExecutionResult, { outcome: 'reserve_guard' }> =>
        r.outcome === 'reserve_guard',
    );
    if (reserveHit) {
      const nextLedger: AuditDiscussionLedgerV1 = {
        ...current,
        revision: current.revision + 1,
        status: 'awaiting_user',
        pendingUserAction: {
          reason: 'reserve_guard',
          openPointIds: [],
          reserveAuthorization: reserveHit.reserveAuthorization,
        },
        updatedAtMs: nowMs,
      };
      this.state = { ...this.state, current: nextLedger };
      this.persistAndNotify();
      return;
    }

    const succeeded = results.filter(
      (r): r is Extract<AuditRoundSlotExecutionResult, { outcome: 'succeeded' }> =>
        r.outcome === 'succeeded',
    );
    const unavailableNotes = results
      .filter(
        (r): r is Extract<AuditRoundSlotExecutionResult, { outcome: 'unavailable' }> =>
          r.outcome === 'unavailable',
      )
      .map((r) => r.reason);

    if (succeeded.length === 0) {
      const nextLedger: AuditDiscussionLedgerV1 = {
        ...current,
        revision: current.revision + 1,
        status: 'incomplete',
        roundsHistory: current.roundsHistory.map((r) =>
          r.round === round
            ? {
                ...r,
                completedAtMs: nowMs,
                failureNotes: [...r.failureNotes, ...unavailableNotes],
              }
            : r,
        ),
        updatedAtMs: nowMs,
      };
      this.state = { ...this.state, current: nextLedger };
      this.persistAndNotify();
      return;
    }

    if (round === 1) {
      this.applyRound1Results(current, succeeded, unavailableNotes, nowMs);
    } else {
      this.applyFollowUpRoundResults(current, round, succeeded, unavailableNotes, nowMs);
    }
  }

  private applyRound1Results(
    current: AuditDiscussionLedgerV1,
    succeeded: readonly Extract<AuditRoundSlotExecutionResult, { outcome: 'succeeded' }>[],
    unavailableNotes: readonly string[],
    nowMs: number,
  ): void {
    const newPoints: AuditDiscussionPointV1[] = [];
    const parseErrors: string[] = [...unavailableNotes];
    const participants: AuditParticipantRecordV1[] = [];
    let validAuditorCount = 0;

    let nextPointIndex = current.points.length + 1;
    for (const slot of succeeded) {
      participants.push(slot.participant);
      try {
        const parsed = parseAuditRound1ModelResponse(slot.rawOutput);
        validAuditorCount += 1;
        if (parsed.verdict === 'issues_found') {
          for (const rawPoint of parsed.points) {
            const pointId = `P${nextPointIndex++}`;
            const actionable = rawPoint.severity === 'blocker' || rawPoint.severity === 'major';
            newPoints.push({
              pointId,
              createdRound: 1,
              raisedBySlotId: slot.participant.slotId,
              raisedByAgentId: slot.participant.effectiveAgentId,
              severity: rawPoint.severity,
              title: rawPoint.title,
              claim: rawPoint.claim,
              evidenceRefs: rawPoint.evidenceRefs,
              anchoredDeltaSummary: null,
              status: actionable ? 'open' : 'resolved',
              primaryReplies: [],
              auditorVerdicts: [],
              userDecision: null,
            });
          }
        }
      } catch (err) {
        parseErrors.push(
          `${slot.participant.effectiveAgentId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (validAuditorCount === 0) {
      const nextLedger: AuditDiscussionLedgerV1 = {
        ...current,
        revision: current.revision + 1,
        status: 'incomplete',
        participants,
        roundsHistory: current.roundsHistory.map((r) =>
          r.round === 1 ? { ...r, completedAtMs: nowMs, participants, failureNotes: parseErrors } : r,
        ),
        updatedAtMs: nowMs,
      };
      this.state = { ...this.state, current: nextLedger };
      this.persistAndNotify();
      return;
    }

    const actionableOpen = newPoints.filter((p) => p.status === 'open');
    const noMaterialIssues = actionableOpen.length === 0;

    const nextLedger: AuditDiscussionLedgerV1 = {
      ...current,
      revision: current.revision + 1,
      status: noMaterialIssues ? 'converged' : 'awaiting_primary',
      participants,
      points: [...current.points, ...newPoints],
      roundsHistory: current.roundsHistory.map((r) =>
        r.round === 1
          ? {
              ...r,
              completedAtMs: nowMs,
              participants,
              noMaterialIssues,
              failureNotes: parseErrors,
            }
          : r,
      ),
      updatedAtMs: nowMs,
    };

    this.state = { ...this.state, current: nextLedger };
    this.persistAndNotify();
  }

  private applyFollowUpRoundResults(
    current: AuditDiscussionLedgerV1,
    round: number,
    succeeded: readonly Extract<AuditRoundSlotExecutionResult, { outcome: 'succeeded' }>[],
    unavailableNotes: readonly string[],
    nowMs: number,
  ): void {
    const parseErrors: string[] = [...unavailableNotes];
    const participants: AuditParticipantRecordV1[] = [];
    const verdictsByPointId = new Map<string, AuditDiscussionPointV1['auditorVerdicts']>();
    const newlyAddedPoints: AuditDiscussionPointV1[] = [];
    let nextPointIndex = current.points.length + 1;
    let validAuditorCount = 0;

    for (const slot of succeeded) {
      participants.push(slot.participant);
      try {
        const parsed = parseAuditFollowUpModelResponse(slot.rawOutput);
        validAuditorCount += 1;

        for (const v of parsed.verdicts) {
          const list = verdictsByPointId.get(v.pointId) ?? [];
          list.push({
            round,
            slotId: slot.participant.slotId,
            agentId: slot.participant.effectiveAgentId,
            verdict: v.verdict,
            rationale: v.rationale,
            evidenceRefs: v.evidenceRefs,
            ...(v.deletionTestNote ? { deletionTestNote: v.deletionTestNote } : {}),
            atMs: nowMs,
          });
          verdictsByPointId.set(v.pointId, list);
        }

        for (const np of parsed.newPoints) {
          // Enforce Round 2+ delta-anchoring rule (R2): unanchored new points cannot reopen blocker/major loops
          const hasDeltaAnchor =
            typeof np.anchoredDeltaSummary === 'string' && np.anchoredDeltaSummary.trim().length > 0;
          const effectiveSeverity =
            !hasDeltaAnchor && (np.severity === 'blocker' || np.severity === 'major')
              ? 'minor'
              : np.severity;
          const actionable = effectiveSeverity === 'blocker' || effectiveSeverity === 'major';

          newlyAddedPoints.push({
            pointId: `P${nextPointIndex++}`,
            createdRound: round,
            raisedBySlotId: slot.participant.slotId,
            raisedByAgentId: slot.participant.effectiveAgentId,
            severity: effectiveSeverity,
            title: np.title,
            claim: np.claim,
            evidenceRefs: np.evidenceRefs,
            anchoredDeltaSummary: hasDeltaAnchor ? np.anchoredDeltaSummary!.trim() : null,
            status: actionable ? 'open' : 'resolved',
            primaryReplies: [],
            auditorVerdicts: [],
            userDecision: null,
          });
        }
      } catch (err) {
        parseErrors.push(
          `${slot.participant.effectiveAgentId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (validAuditorCount === 0) {
      const nextLedger: AuditDiscussionLedgerV1 = {
        ...current,
        revision: current.revision + 1,
        status: 'incomplete',
        roundsHistory: current.roundsHistory.map((r) =>
          r.round === round
            ? { ...r, completedAtMs: nowMs, participants, failureNotes: parseErrors }
            : r,
        ),
        updatedAtMs: nowMs,
      };
      this.state = { ...this.state, current: nextLedger };
      this.persistAndNotify();
      return;
    }

    const updatedExistingPoints: AuditDiscussionPointV1[] = current.points.map((point) => {
      if (point.status !== 'open' && point.status !== 'disputed') return point;
      const lastReply = point.primaryReplies[point.primaryReplies.length - 1];
      // Points marked `ask_user` stay `disputed` for human decision
      if (lastReply?.action === 'ask_user') {
        return point;
      }

      const roundVerdicts = verdictsByPointId.get(point.pointId) ?? [];
      if (roundVerdicts.length === 0) {
        return point;
      }

      const anyContest = roundVerdicts.some((v) => v.verdict === 'contest');
      return {
        ...point,
        status: anyContest ? 'disputed' : 'resolved',
        auditorVerdicts: [...point.auditorVerdicts, ...roundVerdicts],
      };
    });

    const allPoints = [...updatedExistingPoints, ...newlyAddedPoints];
    const unresolvedActionable = allPoints.filter(
      (p) => (p.severity === 'blocker' || p.severity === 'major') && (p.status === 'open' || p.status === 'disputed'),
    );

    // At round >= maxRounds with remaining contested/new points, give Primary one final reconciliation `audit_reply`
    // (`revise` -> `converged`, retained `defend` -> `incomplete` with `disputedPointIds`) rather than freezing for human arbitration.
    const nextStatus: AuditDiscussionLedgerV1['status'] =
      unresolvedActionable.length === 0 ? 'converged' : 'awaiting_primary';
    const pendingUserAction: AuditDiscussionLedgerV1['pendingUserAction'] = null;

    // Merge unique participant snapshots across rounds
    const participantMap = new Map<string, AuditParticipantRecordV1>();
    for (const p of current.participants) participantMap.set(p.slotId, p);
    for (const p of participants) participantMap.set(p.slotId, p);

    const nextLedger: AuditDiscussionLedgerV1 = {
      ...current,
      revision: current.revision + 1,
      status: nextStatus,
      participants: Array.from(participantMap.values()),
      points: allPoints,
      pendingUserAction,
      roundsHistory: current.roundsHistory.map((r) =>
        r.round === round
          ? {
              ...r,
              completedAtMs: nowMs,
              participants,
              noMaterialIssues: unresolvedActionable.length === 0,
              failureNotes: parseErrors,
            }
          : r,
      ),
      updatedAtMs: nowMs,
    };

    this.state = { ...this.state, current: nextLedger };
    this.persistAndNotify();
  }
}
