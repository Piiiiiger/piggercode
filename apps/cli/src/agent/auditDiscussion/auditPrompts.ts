import { z } from 'zod';

import {
  AuditEvidenceRefV1Schema,
  AuditPointSeveritySchema,
  isSessionAuditEnabled,
  type AuditAgentId,
  type AuditBriefV1,
  type AuditDiscussionLedgerV1,
  type SessionAuditMode,
} from '@piggercode/protocol';

export const AuditRound1ModelResponseSchema = z
  .object({
    verdict: z.enum(['no_material_issues', 'issues_found']),
    summary: z.string().trim().min(1),
    points: z
      .array(
        z
          .object({
            severity: AuditPointSeveritySchema,
            title: z.string().trim().min(1),
            claim: z.string().trim().min(1),
            evidenceRefs: z.array(AuditEvidenceRefV1Schema).default([]),
          })
          .passthrough(),
      )
      .default([]),
  })
  .passthrough();

export type AuditRound1ModelResponse = z.infer<typeof AuditRound1ModelResponseSchema>;

export const AuditFollowUpModelResponseSchema = z
  .object({
    summary: z.string().trim().min(1),
    verdicts: z
      .array(
        z
          .object({
            pointId: z.string().trim().min(1),
            verdict: z.enum(['accept', 'contest']),
            rationale: z.string().trim().min(1),
            evidenceRefs: z.array(AuditEvidenceRefV1Schema).default([]),
            deletionTestNote: z.string().optional(),
          })
          .passthrough(),
      )
      .default([]),
    newPoints: z
      .array(
        z
          .object({
            severity: AuditPointSeveritySchema,
            title: z.string().trim().min(1),
            claim: z.string().trim().min(1),
            anchoredDeltaSummary: z.string().trim().optional(),
            evidenceRefs: z.array(AuditEvidenceRefV1Schema).default([]),
          })
          .passthrough(),
      )
      .default([]),
  })
  .passthrough();

export type AuditFollowUpModelResponse = z.infer<typeof AuditFollowUpModelResponseSchema>;

function extractJsonBlock(rawText: string): unknown {
  const trimmed = rawText.trim();
  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/iu.exec(trimmed);
  const candidates: string[] = [];
  if (fencedMatch?.[1]) {
    candidates.push(fencedMatch[1].trim());
  }
  candidates.push(trimmed);

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try next candidate.
    }
  }
  throw new Error('Auditor response did not contain valid JSON');
}

export function parseAuditRound1ModelResponse(rawText: string): AuditRound1ModelResponse {
  const parsed = extractJsonBlock(rawText);
  return AuditRound1ModelResponseSchema.parse(parsed);
}

export function parseAuditFollowUpModelResponse(rawText: string): AuditFollowUpModelResponse {
  const parsed = extractJsonBlock(rawText);
  return AuditFollowUpModelResponseSchema.parse(parsed);
}

const SAME_PROVIDER_ADVERSARIAL_CHARTER = [
  '## Same-Provider Adversarial Charter (同源对抗审计契约)',
  '- You are an isolated adversarial auditor running on the same model family as the Primary implementer because cross-provider capacity is currently unavailable.',
  '- Actively counter shared blind spots: treat every assumption in the brief as unverified until you confirm it directly in workspace source files using your read-only tools.',
  '- Apply the recursive Deletion Test strictly: reject speculative abstractions, duplicate owners, split-brains, or defensive ceremony lacking a concrete requirement or reproduced failure.',
].join('\n');

export function buildAuditRound1Prompt(params: Readonly<{
  brief: AuditBriefV1;
  primaryAgentId: AuditAgentId;
  sameProviderAdversarial: boolean;
}>): string {
  const sections: string[] = [
    '# Adversarial Audit Discussion — Round 1 (Blind Read-Only Audit)',
    'You are a read-only Auditor reviewing a root-cause diagnosis, architectural plan, or implementation proposal/diff with the Primary coding agent.',
    '- Use your read-only repository tools to inspect the cited files and neighboring callers/owners directly. Never modify files.',
    '- Focus on material correctness, canonical ownership, split-brain prevention, security/lifecycle invariants, and scope-preserving simplicity.',
    '- Do NOT invent hypothetical edge cases or demand speculative architecture. If there are no material issues, return `"verdict": "no_material_issues"` with `"points": []`.',
    '- **Language Rule**: Write all human-readable JSON string fields (`summary`, `title`, `claim`) in the **same language** as the Primary Brief `Goal` (for example, Simplified Chinese when `Goal` is in Chinese), keeping file paths and code identifiers exact.',
  ];

  if (params.sameProviderAdversarial) {
    sections.push(SAME_PROVIDER_ADVERSARIAL_CHARTER);
  }

  sections.push(
    [
      '## Primary Brief',
      `- Primary Agent: ${params.primaryAgentId}`,
      `- Kind: ${params.brief.kind}`,
      `- Goal: ${params.brief.goal}`,
      `- Owner Paths: ${params.brief.ownerPaths.join(', ') || '(none listed)'}`,
      `- Summary:\n${params.brief.summary}`,
      params.brief.risksOrAssumptions.length > 0
        ? `- Declared Risks / Assumptions:\n${params.brief.risksOrAssumptions.map((r) => `  - ${r}`).join('\n')}`
        : '- Declared Risks / Assumptions: (none)',
    ].join('\n'),
  );

  sections.push(
    [
      '## Required Output Format (Strict JSON Only)',
      'Respond with ONLY a single JSON object matching this exact schema:',
      '```json',
      '{',
      '  "verdict": "no_material_issues" | "issues_found",',
      '  "summary": "Concise overall technical verdict",',
      '  "points": [',
      '    {',
      '      "severity": "blocker" | "major" | "minor",',
      '      "title": "Short issue title",',
      '      "claim": "Evidence-backed defect or design flaw and minimal canonical correction",',
      '      "evidenceRefs": [{ "path": "relative/path/in/repo.ts", "lineStart": 1, "lineEnd": 20 }]',
      '    }',
      '  ]',
      '}',
      '```',
    ].join('\n'),
  );

  return sections.join('\n\n');
}

export function buildAuditRoundFollowUpPrompt(params: Readonly<{
  ledger: AuditDiscussionLedgerV1;
  latestDeltaSummary: string;
  sameProviderAdversarial: boolean;
}>): string {
  const { ledger } = params;
  const openPoints = ledger.points.filter(
    (p) => (p.severity === 'blocker' || p.severity === 'major') && (p.status === 'open' || p.status === 'disputed'),
  );

  const ledgerSummary = ledger.points.map((point) => ({
    pointId: point.pointId,
    createdRound: point.createdRound,
    raisedByAgentId: point.raisedByAgentId,
    severity: point.severity,
    status: point.status,
    title: point.title,
    claim: point.claim,
    anchoredDeltaSummary: point.anchoredDeltaSummary ?? null,
    evidenceRefs: point.evidenceRefs,
    primaryReplies: point.primaryReplies,
    auditorVerdicts: point.auditorVerdicts,
  }));

  const sections: string[] = [
    `# Adversarial Audit Discussion — Round ${ledger.round} of ${ledger.maxRounds} (Ledger Verification & Deletion Test)`,
    'You are verifying the Primary agent’s rebuttals and revisions in an ongoing multi-round dialectical audit.',
    ledger.brief.kind === 'proposal'
      ? '- **Pre-Edit Proposal Semantics (`kind = "proposal"`)**: Repository source files have NOT been modified yet — Audit Discussion runs before the Primary agent edits files. Inspect current workspace owners directly to verify `defend` citations and evaluate whether each `revise` delta describes a sound, minimal design against those owners. NEVER `contest` a `revise` item merely because the proposed changes are not written to disk yet.'
      : '- **Applied Diff Semantics (`kind = "diff"`)**: Inspect workspace files directly with read-only tools to verify `defend` citations and applied `revise` edits.',
    '- Do NOT rubber-stamp concessions: perform a **Deletion Test** on every `revise` item. If the Primary agent added unnecessary machinery, locks, caches, or split-brain paths to appease an earlier point, contest it or raise a delta-anchored point.',
    '- If the Primary agent’s `defend` rationale and cited code prove the concern is already handled or unreachable, return `"verdict": "accept"` — good engineering debate converges on truth, not stubbornness.',
    '- **Strict Delta-Anchoring Rule**: Any entry in `newPoints` MUST set a non-empty `anchoredDeltaSummary` naming the specific change in the Latest Primary Delta that introduced the new flaw.',
    '- **Language Rule**: Write all human-readable JSON string fields (`summary`, `rationale`, `deletionTestNote`, `title`, `claim`) in the **same language** as the Original Brief `Goal` (for example, Simplified Chinese when `Goal` is in Chinese), keeping file paths and code identifiers exact.',
  ];

  if (params.sameProviderAdversarial) {
    sections.push(SAME_PROVIDER_ADVERSARIAL_CHARTER);
  }

  sections.push(
    [
      '## Original Brief',
      `- Kind: ${ledger.brief.kind}`,
      `- Goal: ${ledger.brief.goal}`,
      `- Owner Paths: ${ledger.brief.ownerPaths.join(', ') || '(none)'}`,
      `- Summary:\n${ledger.brief.summary}`,
    ].join('\n'),
  );

  sections.push(`## Latest Primary Delta (Round ${ledger.round - 1} -> ${ledger.round})\n${params.latestDeltaSummary}`);

  sections.push(
    `## Full Current Audit Ledger Points (Evaluate open/disputed IDs: ${openPoints.map((p) => p.pointId).join(', ') || 'none'})\n\`\`\`json\n${JSON.stringify(ledgerSummary, null, 2)}\n\`\`\``,
  );

  sections.push(
    [
      '## Required Output Format (Strict JSON Only)',
      'Respond with ONLY a single JSON object matching this exact schema:',
      '```json',
      '{',
      '  "summary": "Concise round verification summary",',
      '  "verdicts": [',
      '    {',
      '      "pointId": "P1",',
      '      "verdict": "accept" | "contest",',
      '      "rationale": "Why the revise/defend closes or fails to close the issue",',
      '      "evidenceRefs": [{ "path": "relative/path.ts", "lineStart": 1, "lineEnd": 10 }],',
      '      "deletionTestNote": "Optional deletion-test verification on concessions"',
      '    }',
      '  ],',
      '  "newPoints": [',
      '    {',
      '      "severity": "blocker" | "major" | "minor",',
      '      "title": "New defect introduced by the latest delta",',
      '      "claim": "Specific flaw and minimal fix",',
      '      "anchoredDeltaSummary": "Exact part of Latest Primary Delta that introduced this",',
      '      "evidenceRefs": [{ "path": "relative/path.ts", "lineStart": 1, "lineEnd": 10 }]',
      '    }',
      '  ]',
      '}',
      '```',
    ].join('\n'),
  );

  return sections.join('\n\n');
}

/**
 * How the primary fills in the brief of `audit_start`. One text for every agent: the per-turn prompt (Claude, agy) and
 * Codex's developer instructions both use it.
 */
export const AUDIT_BRIEF_WRITING_RULES =
  '`brief.title` is the topic the user reads in the app: say only what is changed or checked, in the user’s language, within about 20 Chinese characters or 8 English words, without background, instructions, or paths. `brief.goal` and `brief.summary` are for the auditors; write them in the user’s language too.';

/**
 * What the primary does once a discussion settles. The auditors and the primary settle what they can between them;
 * only a disagreement still defended after the last round, or a question the primary put to the user, reaches the user.
 * One text for every agent: the per-turn prompt (Claude, agy) and Codex's developer instructions both use it.
 */
export const AUDIT_SETTLED_DISCUSSION_RULES = [
  'When the discussion settles, act on its `status`, `questionsForUser` and `disputedPointIds`:',
  '- `"converged"` and both lists empty: carry out the agreed plan or fix.',
  '- `"incomplete"` and both lists empty: the auditors could not finish. Tell the user in plain words that the audit did not finish and which concerns remain unverified, then continue the task.',
  '- `questionsForUser` or `disputedPointIds` not empty: those choices are the user’s. Explain each in the user’s language and in plain words, without point ids or audit terms: the options, why each side holds its view, what each option changes, and which you recommend. Then end your turn and wait for the answer; do not act on those choices before it.',
  '- After the user answers: continue the original task as decided, without another audit for that answer unless it adds new work or widens the scope.',
  '- `"aborted"`: the user cancelled the discussion. Continue the task without it and without asking about it.',
  '- If `audit_start` hands back a discussion that belongs to an earlier task, ask the user to cancel it in the app (Review → Model review; 审阅 → 模型审阅), then call `audit_start` again.',
].join('\n');

export function buildSessionAuditTurnPromptContent(params: Readonly<{
  mode: SessionAuditMode;
  ledger: AuditDiscussionLedgerV1 | null;
}>): string {
  const { mode, ledger } = params;
  const blocks: string[] = [];

  // A decision the user made in the audit panel of CLI <= 0.3.67, not yet confirmed (AuditDiscussionService's
  // `hasUnacknowledgedDirective`): delivered every turn until `audit_ack` confirms it. Nothing writes one any more.
  const hasUnackedDirective =
    ledger !== null
    && ledger.directiveRevision !== null
    && ledger.ackedDirectiveRevision !== ledger.directiveRevision
    && typeof ledger.finalDirective === 'string'
    && ledger.finalDirective.length > 0;

  if (hasUnackedDirective && ledger) {
    blocks.push(
      [
        `[PIGGERCODE_AUDIT_DIRECTIVE revision=${ledger.directiveRevision} discussionId=${ledger.discussionId}]`,
        'The user has resolved the pending audit discussion disagreement(s). Before proceeding or starting any new audit discussion:',
        `1. Confirm it with \`audit_ack\` (MCP tool, or \`session audit ack\` in the \`piggercode-audit\` skill) and \`{ "discussionId": "${ledger.discussionId}", "ackId": "<unique-id>", "directiveRevision": ${ledger.directiveRevision} }\`.`,
        '2. Implement strictly according to the binding Final Directive below:',
        ledger.finalDirective ?? '',
      ].join('\n'),
    );
  }

  if (isSessionAuditEnabled(mode)) {
    const fixedTierHint =
      mode === 'high' || mode === 'standard'
        ? ` (default tier="${mode}" unless task scope warrants upgrading to "high")`
        : '';
    blocks.push(
      [
        `[PIGGERCODE_AUDIT_MODE=${mode}]`,
        `Adversarial Audit Discussion is ENABLED for this session${fixedTierHint}.`,
        'Automatically classify each user request before modifying repository source files or delivering a non-trivial root-cause diagnosis / plan:',
        '- Direct execution (DO NOT start audit): casual chat, simple concept/usage Q&A, quick status/version checks, or trivial 1-line copy/typo tweaks.',
        '- `"tier": "standard"` (normal task): routine feature additions, localized bug fixes, root-cause diagnosis of a specific bug/error, implementation planning, single-module refactors, or UI adjustments.',
        '- `"tier": "high"` (high-importance task): multi-package or architectural changes/plans, complex cross-subsystem incident diagnosis, protocol/schema/persistence/migration changes, auth/security/process-lifecycle logic, or high-blast-radius refactors.',
        'Workflow for `"standard"` and `"high"` tasks (invoke via `mcp__piggercode__audit_*` MCP tools or the `piggercode-audit` CLI skill):',
        '1. Inspect the relevant canonical owners first, then call `audit_start` with `{ "requestId": "<unique-id>", "tier": "standard" | "high", "brief": { "kind": "proposal" | "diff", "title": "...", "goal": "...", "ownerPaths": [...], "summary": "...", "risksOrAssumptions": [...] } }`. ' + AUDIT_BRIEF_WRITING_RULES,
        '2. Poll `audit_wait({ discussionId, afterRevision, timeoutSeconds: 45 })` until status leaves `"running"`.',
        '3. While status is `"awaiting_primary"` (including the final reconciliation reply after `maxRounds`), evaluate every open/disputed blocker/major point critically: apply the Deletion Test, `revise` genuine flaws, `defend` sound designs with workspace `path` + `lineStart..lineEnd` evidence, or `ask_user` only for a genuine product choice that the user alone can make, via `audit_reply`; then `audit_wait` if status returns `"running"`.',
        '4. ' + AUDIT_SETTLED_DISCUSSION_RULES,
      ].join('\n'),
    );
  }

  return blocks.join('\n\n');
}
