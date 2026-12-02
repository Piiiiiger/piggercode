import { getAgentStaticModels, isAgentExecutionRunsSupported, type AgentModelDescriptor } from '@piggercode/agents';
import {
  AUDIT_AGENT_IDS,
  AUDIT_RESERVE_FLOOR_PERCENT,
  buildAcpConfigOptionOverridesV1,
  hasNonNullReasoningEffortOverride,
  type AcpConfigOptionOverridesV1,
  type AuditAgentId,
  type AuditBadgeCode,
  type AuditDiscussionSettingsV1,
  type AuditImportanceTier,
  type AuditParticipantRecordV1,
  type AuditProviderPresetV1,
} from '@piggercode/protocol';

import type { AuditRoundExecutor, AuditRoundSlotExecutionResult } from './AuditDiscussionService';

export class AgyReasoningEffortOverrideError extends Error {
  readonly code = 'agy_reasoning_effort_unsupported' as const;

  constructor() {
    super('Antigravity (agy) models embed reasoning effort in modelId and must not specify reasoning_effort overrides');
    this.name = 'AgyReasoningEffortOverrideError';
  }
}

export type ResolvedAuditPresetSelection = Readonly<{
  modelId?: string;
  reasoningEffort: string | null;
  sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
  badges: readonly AuditBadgeCode[];
  fallbackReason: string | null;
}>;

export type AuditAccountCandidate = Readonly<{
  accountId: string;
  lowestRemainingPercent: number | null;
  availableModels?: readonly AgentModelDescriptor[];
}>;

export type AuditAcquiredAccountLease = Readonly<{
  accountId: string;
  lowestRemainingPercent: number | null;
  availableModels?: readonly AgentModelDescriptor[];
  env?: Readonly<Record<string, string>>;
  release: () => Promise<void>;
}>;

export type AuditAccountLeaseAdapter = Readonly<{
  listCandidates: (agentId: AuditAgentId) => Promise<readonly AuditAccountCandidate[]>;
  acquireLease: (params: Readonly<{
    agentId: AuditAgentId;
    preferredAccountId: string | null;
    sessionId: string;
    discussionId: string;
    round: number;
  }>) => Promise<AuditAcquiredAccountLease | null>;
}>;

export type AuditPrimaryModelInfo = Readonly<{
  modelId: string | null;
  reasoningEffort: string | null;
}>;

export type AuditRunPromptExecutionParams = Readonly<{
  sessionId: string;
  discussionId: string;
  round: number;
  slotId: string;
  agentId: AuditAgentId;
  accountId: string | null;
  modelId?: string;
  sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
  connectedServicesEnv?: Readonly<Record<string, string>>;
  prompt: string;
  signal: AbortSignal;
}>;

function readReasoningEffortValue(overrides: AcpConfigOptionOverridesV1 | undefined): string | null {
  const raw = overrides?.overrides?.reasoning_effort?.value;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function buildReasoningEffortOverride(effort: string | null): AcpConfigOptionOverridesV1 | undefined {
  if (!effort) return undefined;
  return buildAcpConfigOptionOverridesV1({
    updatedAt: 1,
    overrides: {
      reasoning_effort: {
        updatedAt: 1,
        value: effort,
      },
    },
  });
}

function pickPreferredAutoModelId(params: Readonly<{
  agentId: AuditAgentId;
  tier: AuditImportanceTier;
  availableModels: readonly AgentModelDescriptor[];
}>): string | undefined {
  const { agentId, tier, availableModels } = params;
  if (availableModels.length === 0) {
    return undefined;
  }

  if (agentId === 'claude') {
    const preferredPatterns =
      tier === 'high'
        ? [/opus-5-5/i, /fable-5-1/i, /opus/i, /sonnet-5-5/i, /sonnet/i]
        : [/sonnet-5-5/i, /sonnet-4-6/i, /sonnet/i, /opus/i];
    for (const pattern of preferredPatterns) {
      const hit = availableModels.find((m) => pattern.test(m.id));
      if (hit) return hit.id;
    }
    return availableModels[0]?.id;
  }

  if (agentId === 'agy') {
    const preferredPatterns =
      tier === 'high'
        ? [/-high$/i, /carbon-high/i, /pro/i]
        : [/-low$/i, /-medium$/i, /flash/i];
    for (const pattern of preferredPatterns) {
      const hit = availableModels.find((m) => pattern.test(m.id));
      if (hit) return hit.id;
    }
    return availableModels[0]?.id;
  }

  // codex
  const preferredCodex =
    tier === 'high'
      ? [/sol/i, /gpt-6/i, /gpt-5/i]
      : [/gpt-6/i, /gpt-5/i];
  for (const pattern of preferredCodex) {
    const hit = availableModels.find((m) => pattern.test(m.id));
    if (hit) return hit.id;
  }
  return availableModels[0]?.id;
}

function resolveAutoPresetForAccount(params: Readonly<{
  agentId: AuditAgentId;
  tier: AuditImportanceTier;
  availableModels: readonly AgentModelDescriptor[];
}>): ResolvedAuditPresetSelection {
  const { agentId, tier, availableModels } = params;
  const modelId = pickPreferredAutoModelId({ agentId, tier, availableModels });

  if (agentId === 'agy') {
    return {
      ...(modelId ? { modelId } : {}),
      reasoningEffort: null,
      badges: [],
      fallbackReason: null,
    };
  }

  const desiredEffort = tier === 'high' ? 'high' : 'medium';
  const modelDescriptor = modelId ? availableModels.find((m) => m.id === modelId) : undefined;
  const effortOpt = modelDescriptor?.modelOptions?.find((o) => o.id === 'reasoning_effort');
  const supportedEfforts = effortOpt?.options?.map((o) => o.value) ?? null;
  const effectiveEffort =
    supportedEfforts && supportedEfforts.length > 0 && !supportedEfforts.includes(desiredEffort)
      ? (effortOpt?.currentValue ?? supportedEfforts[0] ?? null)
      : desiredEffort;

  const overrides = buildReasoningEffortOverride(effectiveEffort);
  return {
    ...(modelId ? { modelId } : {}),
    reasoningEffort: effectiveEffort,
    ...(overrides ? { sessionConfigOptionOverrides: overrides } : {}),
    badges: [],
    fallbackReason: null,
  };
}

export function resolveAuditPresetForAccount(params: Readonly<{
  agentId: AuditAgentId;
  tier: AuditImportanceTier;
  preset: AuditProviderPresetV1;
  availableModels?: readonly AgentModelDescriptor[];
}>): ResolvedAuditPresetSelection {
  const { agentId, tier, preset } = params;
  const availableModels = params.availableModels ?? [];

  if (agentId === 'agy' && hasNonNullReasoningEffortOverride(preset.sessionConfigOptionOverrides)) {
    throw new AgyReasoningEffortOverrideError();
  }

  if (preset.mode === 'auto' || !preset.modelId) {
    return resolveAutoPresetForAccount({ agentId, tier, availableModels });
  }

  const requestedModelId = preset.modelId.trim();
  const requestedEffort = readReasoningEffortValue(preset.sessionConfigOptionOverrides);

  if (availableModels.length > 0) {
    const matchedModel = availableModels.find((m) => m.id === requestedModelId);
    if (!matchedModel) {
      const autoFallback = resolveAutoPresetForAccount({ agentId, tier, availableModels });
      return {
        ...autoFallback,
        badges: ['preset_fallback_to_auto'],
        fallbackReason: `Custom model "${requestedModelId}" is unavailable on the selected ${agentId} account; fell back to ${tier} Auto`,
      };
    }

    if (requestedEffort && agentId !== 'agy') {
      const effortOption = matchedModel.modelOptions?.find((o) => o.id === 'reasoning_effort');
      const allowedValues = effortOption?.options?.map((o) => o.value) ?? [];
      if (allowedValues.length > 0 && !allowedValues.includes(requestedEffort)) {
        const autoFallback = resolveAutoPresetForAccount({ agentId, tier, availableModels });
        return {
          ...autoFallback,
          badges: ['preset_fallback_to_auto'],
          fallbackReason: `Reasoning effort "${requestedEffort}" is unsupported by "${requestedModelId}"; fell back to ${tier} Auto`,
        };
      }
    }
  }

  return {
    modelId: requestedModelId,
    reasoningEffort: agentId === 'agy' ? null : requestedEffort,
    ...(agentId !== 'agy' && preset.sessionConfigOptionOverrides
      ? { sessionConfigOptionOverrides: preset.sessionConfigOptionOverrides }
      : {}),
    badges: [],
    fallbackReason: null,
  };
}

export function resolveSameProviderAdversarialConfig(params: Readonly<{
  agentId: AuditAgentId;
  tier: AuditImportanceTier;
  primaryModelInfo: AuditPrimaryModelInfo;
  availableModels?: readonly AgentModelDescriptor[];
}>): ResolvedAuditPresetSelection {
  const catalogModels = params.availableModels && params.availableModels.length > 0
    ? params.availableModels
    : getAgentStaticModels(params.agentId);

  const primaryModelId = params.primaryModelInfo.modelId?.trim() || null;
  const primaryEffort = params.primaryModelInfo.reasoningEffort?.trim() || null;

  // 1. Prefer a genuinely distinct model from the Primary model when available
  const distinctModels = primaryModelId
    ? catalogModels.filter((m) => m.id !== primaryModelId)
    : catalogModels;

  if (distinctModels.length > 0) {
    const autoOnDistinct = resolveAutoPresetForAccount({
      agentId: params.agentId,
      tier: params.tier,
      availableModels: distinctModels,
    });
    return {
      ...autoOnDistinct,
      badges: ['same_provider_adversarial'],
      fallbackReason: 'Cross-provider capacity unavailable; isolated same-provider adversarial model selected',
    };
  }

  // 2. Otherwise keep model and shift reasoning effort for orthogonal exploration (claude/codex)
  if (params.agentId === 'agy') {
    return {
      ...(primaryModelId ? { modelId: primaryModelId } : {}),
      reasoningEffort: null,
      badges: ['same_provider_adversarial'],
      fallbackReason: 'Cross-provider capacity unavailable; isolated same-provider adversarial charter active',
    };
  }

  const alternateEffort = primaryEffort === 'high' ? 'medium' : 'high';
  const overrides = buildReasoningEffortOverride(alternateEffort);
  return {
    ...(primaryModelId ? { modelId: primaryModelId } : {}),
    reasoningEffort: alternateEffort,
    ...(overrides ? { sessionConfigOptionOverrides: overrides } : {}),
    badges: ['same_provider_adversarial'],
    fallbackReason: 'Cross-provider capacity unavailable; isolated same-provider adversarial effort + charter active',
  };
}

export type AuditErrorClassification = Readonly<{
  kind: 'rate_limit_429' | 'usage_limit' | 'unavailable';
  retryAfterMs: number;
  message: string;
}>;

export function classifyAuditExecutionError(err: unknown): AuditErrorClassification {
  const message = err instanceof Error ? err.message : String(err);

  // Hard quota exhaustion / usage limit -> never retry on same account, cascade immediately
  if (
    /usage[_\s-]?limit|RESOURCE_EXHAUSTED|Individual quota reached|insufficient_quota|quota exceeded|hit your limit|out of credits|billing/iu.test(
      message,
    )
  ) {
    return { kind: 'usage_limit', retryAfterMs: 0, message };
  }

  // Transient 429 rate limit -> bounded 1x retry
  if (/\b429\b|too many requests|rate[_\s-]?limit/iu.test(message)) {
    const retryMatch = /retry-after[:\s=]+(\d+)/iu.exec(message);
    const parsedSec = retryMatch?.[1] ? Number.parseInt(retryMatch[1], 10) : 1;
    const retryAfterMs = Math.min(5_000, Math.max(250, (Number.isFinite(parsedSec) ? parsedSec : 1) * 1_000));
    return { kind: 'rate_limit_429', retryAfterMs, message };
  }

  return { kind: 'unavailable', retryAfterMs: 0, message };
}

export function sortAuditAccountCandidates(
  candidates: readonly AuditAccountCandidate[],
): AuditAccountCandidate[] {
  return [...candidates]
    .filter((c) => c.lowestRemainingPercent === null || c.lowestRemainingPercent > 0)
    .sort((a, b) => {
      const rank = (pct: number | null): number => {
        if (pct !== null && pct >= AUDIT_RESERVE_FLOOR_PERCENT) return 0;
        if (pct === null) return 1;
        return 2;
      };
      const ra = rank(a.lowestRemainingPercent);
      const rb = rank(b.lowestRemainingPercent);
      if (ra !== rb) return ra - rb;
      if (a.lowestRemainingPercent !== null && b.lowestRemainingPercent !== null) {
        return b.lowestRemainingPercent - a.lowestRemainingPercent;
      }
      return a.accountId.localeCompare(b.accountId);
    });
}

export function createAuditRoundExecutor(deps: Readonly<{
  getSettings: () => AuditDiscussionSettingsV1 | Promise<AuditDiscussionSettingsV1>;
  getPrimaryModelInfo: () => AuditPrimaryModelInfo | Promise<AuditPrimaryModelInfo>;
  leaseAdapter: AuditAccountLeaseAdapter;
  runPrompt: (params: AuditRunPromptExecutionParams) => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
}>): AuditRoundExecutor {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  const trySingleProviderAttempt = async (params: Readonly<{
    slotId: string;
    requestedAgentId: AuditAgentId;
    candidateAgentId: AuditAgentId;
    sameProviderAdversarial: boolean;
    crossFallbackUsed: boolean;
    tier: AuditImportanceTier;
    round: number;
    sessionId: string;
    discussionId: string;
    approvedReserveKeys: readonly string[];
    settings: AuditDiscussionSettingsV1;
    primaryModelInfo: AuditPrimaryModelInfo;
    buildPrompt: (ctx: Readonly<{ sameProviderAdversarial: boolean }>) => string;
    signal: AbortSignal;
  }>): Promise<AuditRoundSlotExecutionResult> => {
    if (!isAgentExecutionRunsSupported(params.candidateAgentId)) {
      return {
        outcome: 'unavailable',
        reason: `${params.candidateAgentId} does not support execution runs`,
      };
    }

    const rawCandidates = await deps.leaseAdapter.listCandidates(params.candidateAgentId);
    const orderedCandidates = sortAuditAccountCandidates(rawCandidates);
    const accountPool = orderedCandidates.length > 0 ? orderedCandidates : [{ accountId: 'default', lowestRemainingPercent: null }];

    let lastFailureReason = `${params.candidateAgentId} had no usable account`;

    for (const candidateAccount of accountPool) {
      if (params.signal.aborted) {
        return { outcome: 'unavailable', reason: 'Aborted' };
      }

      let lease: AuditAcquiredAccountLease | null = null;
      try {
        lease = await deps.leaseAdapter.acquireLease({
          agentId: params.candidateAgentId,
          preferredAccountId: candidateAccount.accountId === 'default' ? null : candidateAccount.accountId,
          sessionId: params.sessionId,
          discussionId: params.discussionId,
          round: params.round,
        });
      } catch (err) {
        lastFailureReason = err instanceof Error ? err.message : String(err);
        continue;
      }

      if (!lease) {
        continue;
      }

      try {
        // Per-round single-leased-account <15% reserve guard check BEFORE spawning any subprocess (R5 / I4)
        const extraBadges: AuditBadgeCode[] = [];
        if (params.crossFallbackUsed && !params.sameProviderAdversarial) {
          extraBadges.push('cross_provider_fallback');
        }

        if (params.sameProviderAdversarial) {
          if (lease.lowestRemainingPercent === null) {
            extraBadges.push('quota_unknown');
          } else if (lease.lowestRemainingPercent < AUDIT_RESERVE_FLOOR_PERCENT) {
            const reserveKey = `${params.round}:${lease.accountId}`;
            if (!params.approvedReserveKeys.includes(reserveKey)) {
              // Returning from inside `try` runs `finally { await lease.release() }` BEFORE returning!
              return {
                outcome: 'reserve_guard',
                reserveAuthorization: {
                  round: params.round,
                  accountId: lease.accountId,
                  agentId: params.candidateAgentId,
                  lowestRemainingPercent: lease.lowestRemainingPercent,
                },
              };
            }
          }
        }

        const selection = params.sameProviderAdversarial
          ? resolveSameProviderAdversarialConfig({
              agentId: params.candidateAgentId,
              tier: params.tier,
              primaryModelInfo: params.primaryModelInfo,
              availableModels: lease.availableModels ?? candidateAccount.availableModels,
            })
          : resolveAuditPresetForAccount({
              agentId: params.candidateAgentId,
              tier: params.tier,
              preset: params.settings.presetsByTier[params.tier][params.candidateAgentId],
              availableModels: lease.availableModels ?? candidateAccount.availableModels,
            });

        const badges = Array.from(new Set<AuditBadgeCode>([...selection.badges, ...extraBadges]));
        const prompt = params.buildPrompt({ sameProviderAdversarial: params.sameProviderAdversarial });

        let attempt = 0;
        while (attempt < 2) {
          attempt += 1;
          try {
            const rawOutput = await deps.runPrompt({
              sessionId: params.sessionId,
              discussionId: params.discussionId,
              round: params.round,
              slotId: params.slotId,
              agentId: params.candidateAgentId,
              accountId: lease.accountId,
              ...(selection.modelId ? { modelId: selection.modelId } : {}),
              ...(selection.sessionConfigOptionOverrides
                ? { sessionConfigOptionOverrides: selection.sessionConfigOptionOverrides }
                : {}),
              ...(lease.env ? { connectedServicesEnv: lease.env } : {}),
              prompt,
              signal: params.signal,
            });

            const participant: AuditParticipantRecordV1 = {
              slotId: params.slotId,
              requestedAgentId: params.requestedAgentId,
              effectiveAgentId: params.candidateAgentId,
              effectiveModelId: selection.modelId ?? null,
              effectiveReasoningEffort: selection.reasoningEffort,
              accountId: lease.accountId,
              sameProviderAdversarial: params.sameProviderAdversarial,
              badges,
              fallbackReason: selection.fallbackReason,
            };

            return {
              outcome: 'succeeded',
              participant,
              rawOutput,
            };
          } catch (err) {
            const classified = classifyAuditExecutionError(err);
            lastFailureReason = `${params.candidateAgentId} (${lease.accountId}): ${classified.message}`;
            if (classified.kind === 'rate_limit_429' && attempt === 1 && !params.signal.aborted) {
              await sleep(classified.retryAfterMs);
              continue;
            }
            break;
          }
        }
      } finally {
        await lease.release().catch(() => undefined);
      }
    }

    return {
      outcome: 'unavailable',
      reason: lastFailureReason,
    };
  };

  return async (params) => {
    const [settings, primaryModelInfo] = await Promise.all([
      Promise.resolve(deps.getSettings()),
      Promise.resolve(deps.getPrimaryModelInfo()),
    ]);

    const crossProviders = AUDIT_AGENT_IDS.filter((id) => id !== params.primaryAgentId);

    if (params.tier === 'standard') {
      const firstCross = crossProviders[0]!;
      const secondCross = crossProviders[1]!;

      const res1 = await trySingleProviderAttempt({
        slotId: 'auditor-1',
        requestedAgentId: firstCross,
        candidateAgentId: firstCross,
        sameProviderAdversarial: false,
        crossFallbackUsed: false,
        tier: params.tier,
        round: params.round,
        sessionId: params.sessionId,
        discussionId: params.discussionId,
        approvedReserveKeys: params.approvedReserveKeys,
        settings,
        primaryModelInfo,
        buildPrompt: params.buildPrompt,
        signal: params.signal,
      });
      if (res1.outcome !== 'unavailable') return [res1];

      const res2 = await trySingleProviderAttempt({
        slotId: 'auditor-1',
        requestedAgentId: firstCross,
        candidateAgentId: secondCross,
        sameProviderAdversarial: false,
        crossFallbackUsed: true,
        tier: params.tier,
        round: params.round,
        sessionId: params.sessionId,
        discussionId: params.discussionId,
        approvedReserveKeys: params.approvedReserveKeys,
        settings,
        primaryModelInfo,
        buildPrompt: params.buildPrompt,
        signal: params.signal,
      });
      if (res2.outcome !== 'unavailable') return [res2];

      const sameRes = await trySingleProviderAttempt({
        slotId: 'auditor-1',
        requestedAgentId: firstCross,
        candidateAgentId: params.primaryAgentId,
        sameProviderAdversarial: true,
        crossFallbackUsed: true,
        tier: params.tier,
        round: params.round,
        sessionId: params.sessionId,
        discussionId: params.discussionId,
        approvedReserveKeys: params.approvedReserveKeys,
        settings,
        primaryModelInfo,
        buildPrompt: params.buildPrompt,
        signal: params.signal,
      });
      return [sameRes];
    }

    // `high` tier: launch both cross-providers in parallel first
    const [crossA, crossB] = await Promise.all([
      trySingleProviderAttempt({
        slotId: 'auditor-1',
        requestedAgentId: crossProviders[0]!,
        candidateAgentId: crossProviders[0]!,
        sameProviderAdversarial: false,
        crossFallbackUsed: false,
        tier: params.tier,
        round: params.round,
        sessionId: params.sessionId,
        discussionId: params.discussionId,
        approvedReserveKeys: params.approvedReserveKeys,
        settings,
        primaryModelInfo,
        buildPrompt: params.buildPrompt,
        signal: params.signal,
      }),
      trySingleProviderAttempt({
        slotId: 'auditor-2',
        requestedAgentId: crossProviders[1]!,
        candidateAgentId: crossProviders[1]!,
        sameProviderAdversarial: false,
        crossFallbackUsed: false,
        tier: params.tier,
        round: params.round,
        sessionId: params.sessionId,
        discussionId: params.discussionId,
        approvedReserveKeys: params.approvedReserveKeys,
        settings,
        primaryModelInfo,
        buildPrompt: params.buildPrompt,
        signal: params.signal,
      }),
    ]);

    if (crossA.outcome === 'succeeded' && crossB.outcome === 'succeeded') {
      return [crossA, crossB];
    }

    // If one or both cross-providers failed, spawn at most ONE isolated same-provider adversarial auditor
    const failedSlotId = crossA.outcome !== 'succeeded' ? 'auditor-1' : 'auditor-2';
    const failedRequestedId =
      crossA.outcome !== 'succeeded' ? crossProviders[0]! : crossProviders[1]!;

    const sameFallback = await trySingleProviderAttempt({
      slotId: failedSlotId,
      requestedAgentId: failedRequestedId,
      candidateAgentId: params.primaryAgentId,
      sameProviderAdversarial: true,
      crossFallbackUsed: true,
      tier: params.tier,
      round: params.round,
      sessionId: params.sessionId,
      discussionId: params.discussionId,
      approvedReserveKeys: params.approvedReserveKeys,
      settings,
      primaryModelInfo,
      buildPrompt: params.buildPrompt,
      signal: params.signal,
    });

    const outputs: AuditRoundSlotExecutionResult[] = [];
    if (crossA.outcome === 'succeeded') outputs.push(crossA);
    if (crossB.outcome === 'succeeded') outputs.push(crossB);
    outputs.push(sameFallback);
    return outputs;
  };
}
