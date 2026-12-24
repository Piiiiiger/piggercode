import { getAgentModelConfig, isAgentExecutionRunsSupported, type AgentModelDescriptor } from '@piggercode/agents';
import {
  AUDIT_AGENT_IDS,
  AUDIT_RESERVE_FLOOR_PERCENT,
  buildAcpConfigOptionOverridesV1,
  coerceAuditDiscussionSettingsV1,
  hasNonNullReasoningEffortOverride,
  type AcpConfigOptionOverridesV1,
  type AuditAgentId,
  type AuditBadgeCode,
  type AuditDiscussionSettingsV1,
  type AuditImportanceTier,
  type AuditParticipantRecordV1,
  type AuditProviderPresetV1,
  type AuditSlotConfigV1,
} from '@piggercode/protocol';

import { hasAgyEffortSuffix } from '@/backends/agy/models/agyModelEffort';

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
  /** The remaining quota for one model, for a login whose models have separate limits (agy); else `lowestRemainingPercent`. */
  remainingPercentForModel?: (modelId: string | null) => number | null;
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

/** The company behind a model. Auditors of another vendor than the primary's run first; its own vendor runs last. */
export type AuditModelVendor = 'anthropic' | 'openai' | 'google';

/** The agent that runs each vendor's own models; it is the last resort when no other vendor can audit. */
const AUDIT_VENDOR_HOME_AGENT: Readonly<Record<AuditModelVendor, AuditAgentId>> = {
  anthropic: 'claude',
  openai: 'codex',
  google: 'agy',
};

/**
 * The vendor of a model run by an audit agent. agy runs Gemini and third-party models (Claude, GPT-OSS); started
 * without a model it runs its default, a Gemini model (the assumption `resolveAgyModelGroup` makes too). Null for an
 * agy model id this cannot place.
 */
export function resolveAuditModelVendor(agentId: AuditAgentId, modelId: string | null | undefined): AuditModelVendor | null {
  if (agentId === 'claude') return 'anthropic';
  if (agentId === 'codex') return 'openai';
  const id = modelId?.trim().toLowerCase() ?? '';
  if (!id || id === getAgentModelConfig('agy').defaultMode) return 'google';
  if (id.startsWith('claude')) return 'anthropic';
  if (id.startsWith('gpt')) return 'openai';
  if (id.startsWith('gemini')) return 'google';
  return null;
}

/**
 * The models agy may audit with for a primary of `excludedVendor`: concrete ids of another, known vendor, Gemini
 * first. agy's own default is left out: its vendor cannot be checked.
 */
function listAgyModelsOutsideVendor(
  models: readonly AgentModelDescriptor[],
  excludedVendor: AuditModelVendor,
): AgentModelDescriptor[] {
  const allowed = models.filter((m) => {
    if (m.id.trim() === getAgentModelConfig('agy').defaultMode) return false;
    const vendor = resolveAuditModelVendor('agy', m.id);
    return vendor !== null && vendor !== excludedVendor;
  });
  return [
    ...allowed.filter((m) => resolveAuditModelVendor('agy', m.id) === 'google'),
    ...allowed.filter((m) => resolveAuditModelVendor('agy', m.id) !== 'google'),
  ];
}

/**
 * A saved agy model may be a picker card id without its effort (e.g. `gemini-4-neon`); agy runs the listed variant
 * (`gemini-4-neon-high`). Picks the tier's effort when listed, else the variant agy lists first.
 */
function resolveAgyListedVariant(
  modelId: string,
  tier: AuditImportanceTier,
  availableModels: readonly AgentModelDescriptor[],
): string {
  if (hasAgyEffortSuffix(modelId) || availableModels.some((m) => m.id === modelId)) return modelId;
  const variants = availableModels.filter((m) => m.id.startsWith(`${modelId}-`) && hasAgyEffortSuffix(m.id));
  const tierEffort = tier === 'high' ? 'high' : 'medium';
  return (variants.find((m) => m.id === `${modelId}-${tierEffort}`) ?? variants[0])?.id ?? modelId;
}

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
        ? [/opus-5-6/i, /opus-5-5/i, /fable-5-1/i, /opus/i, /sonnet-5-6/i, /sonnet-5-5/i, /sonnet/i]
        : [/sonnet-5-6/i, /sonnet-5-5/i, /sonnet-4-6/i, /sonnet/i, /opus/i];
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
        : [/-medium$/i, /-low$/i, /flash/i];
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
  requestedEffort?: string | null;
}>): ResolvedAuditPresetSelection {
  const { agentId, tier, availableModels } = params;
  const catalogModels =
    availableModels.length > 0
      ? availableModels
      : (getAgentModelConfig(agentId).staticModels ?? []);
  const modelId = pickPreferredAutoModelId({ agentId, tier, availableModels: catalogModels });

  if (agentId === 'agy') {
    return {
      ...(modelId ? { modelId } : {}),
      reasoningEffort: null,
      badges: [],
      fallbackReason: null,
    };
  }

  const tierDefaultEffort = tier === 'high' ? 'high' : 'medium';
  const candidateEffort = params.requestedEffort?.trim() || tierDefaultEffort;
  const modelDescriptor = modelId ? catalogModels.find((m) => m.id === modelId) : undefined;
  const effortOpt = modelDescriptor?.modelOptions?.find((o) => o.id === 'reasoning_effort');
  const supportedEfforts = effortOpt?.options?.map((o) => o.value) ?? null;
  const effectiveEffort =
    supportedEfforts && supportedEfforts.length > 0 && !supportedEfforts.includes(candidateEffort)
      ? supportedEfforts.includes(tierDefaultEffort)
        ? tierDefaultEffort
        : (effortOpt?.currentValue ?? supportedEfforts[0] ?? null)
      : candidateEffort;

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

  const requestedEffort = readReasoningEffortValue(preset.sessionConfigOptionOverrides);

  if (preset.mode === 'auto' || !preset.modelId) {
    return resolveAutoPresetForAccount({
      agentId,
      tier,
      availableModels,
      requestedEffort,
    });
  }

  const requestedModelId =
    agentId === 'agy'
      ? resolveAgyListedVariant(preset.modelId.trim(), tier, availableModels)
      : preset.modelId.trim();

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
  requestedEffort?: string | null;
}>): ResolvedAuditPresetSelection {
  const catalogModels = params.availableModels && params.availableModels.length > 0
    ? params.availableModels
    : (getAgentModelConfig(params.agentId).staticModels ?? []);

  const rawPrimaryModelId = params.primaryModelInfo.modelId?.trim() || null;
  const primaryModelId =
    rawPrimaryModelId && rawPrimaryModelId !== getAgentModelConfig(params.agentId).defaultMode
      ? rawPrimaryModelId
      : null;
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
      requestedEffort: params.requestedEffort,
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
    explicitPreset?: AuditProviderPresetV1 | null;
    sameProviderAdversarial: boolean;
    crossFallbackUsed: boolean;
    tier: AuditImportanceTier;
    round: number;
    sessionId: string;
    discussionId: string;
    settings: AuditDiscussionSettingsV1;
    primaryModelInfo: AuditPrimaryModelInfo;
    primaryVendor: AuditModelVendor;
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
        const extraBadges: AuditBadgeCode[] = [];
        if (params.crossFallbackUsed && !params.sameProviderAdversarial) {
          extraBadges.push('cross_provider_fallback');
        }
        if (params.sameProviderAdversarial) {
          extraBadges.push('same_provider_adversarial');
        }
        const effectivePreset =
          params.explicitPreset ?? params.settings.presetsByTier[params.tier][params.candidateAgentId];
        const leaseModels = lease.availableModels ?? candidateAccount.availableModels;
        // agy also runs other vendors' models: as another vendor's auditor it runs only a listed model that is not
        // the primary's vendor, never its unchecked default.
        const vendorChecked = params.candidateAgentId === 'agy' && !params.sameProviderAdversarial;
        const auditableModels = vendorChecked
          ? listAgyModelsOutsideVendor(leaseModels ?? [], params.primaryVendor)
          : leaseModels;
        if (vendorChecked && auditableModels?.length === 0) {
          lastFailureReason = `agy (${lease.accountId}) lists no model outside ${params.primaryVendor}, the primary's vendor`;
          continue;
        }
        const selection =
          params.sameProviderAdversarial && effectivePreset.mode !== 'custom'
            ? resolveSameProviderAdversarialConfig({
                agentId: params.candidateAgentId,
                tier: params.tier,
                primaryModelInfo: params.primaryModelInfo,
                availableModels: leaseModels,
                requestedEffort: readReasoningEffortValue(effectivePreset.sessionConfigOptionOverrides),
              })
            : resolveAuditPresetForAccount({
                agentId: params.candidateAgentId,
                tier: params.tier,
                preset: effectivePreset,
                availableModels: auditableModels,
              });
        if (vendorChecked && !auditableModels?.some((m) => m.id === selection.modelId)) {
          lastFailureReason = `agy (${lease.accountId}): model "${selection.modelId ?? 'default'}" is not a listed model outside ${params.primaryVendor}`;
          continue;
        }

        // Quota guard BEFORE spawning any subprocess (R5 / I4), on the limits of the model this run would use: a
        // spent limit skips the login; the own-vendor stand-in also keeps the <15% reserve.
        const remainingPercent = lease.remainingPercentForModel
          ? lease.remainingPercentForModel(selection.modelId ?? null)
          : lease.lowestRemainingPercent;
        if (remainingPercent !== null && remainingPercent <= 0) {
          lastFailureReason = `${params.candidateAgentId} (${lease.accountId}) skipped: no quota left for ${selection.modelId ?? 'its default model'} (0%)`;
          continue;
        }
        if (params.sameProviderAdversarial) {
          if (remainingPercent === null) {
            extraBadges.push('quota_unknown');
          } else if (remainingPercent < AUDIT_RESERVE_FLOOR_PERCENT) {
            lastFailureReason = `${params.candidateAgentId} (${lease.accountId}) skipped: remaining quota ${Math.round(remainingPercent)}% is below ${AUDIT_RESERVE_FLOOR_PERCENT}% reserve floor`;
            continue;
          }
        }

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

  const slotToExplicitPreset = (slot: AuditSlotConfigV1): AuditProviderPresetV1 | null => {
    if (slot.targetMode !== 'provider') return null;
    if (slot.modelMode === 'custom' && slot.modelId) {
      return {
        mode: 'custom',
        modelId: slot.modelId,
        ...(slot.sessionConfigOptionOverrides
          ? { sessionConfigOptionOverrides: slot.sessionConfigOptionOverrides }
          : {}),
      };
    }
    return {
      mode: 'auto',
      ...(slot.sessionConfigOptionOverrides
        ? { sessionConfigOptionOverrides: slot.sessionConfigOptionOverrides }
        : {}),
    };
  };

  const runSingleSlotWithCascade = async (params: Readonly<{
    slotId: string;
    slotConfig: AuditSlotConfigV1;
    crossProviders: readonly AuditAgentId[];
    ownAgentId: AuditAgentId;
    tier: AuditImportanceTier;
    round: number;
    sessionId: string;
    discussionId: string;
    settings: AuditDiscussionSettingsV1;
    primaryModelInfo: AuditPrimaryModelInfo;
    primaryVendor: AuditModelVendor;
    buildPrompt: (ctx: Readonly<{ sameProviderAdversarial: boolean }>) => string;
    signal: AbortSignal;
  }>): Promise<AuditRoundSlotExecutionResult[]> => {
    // A slot set to another vendor's agent runs it first. A slot set to the primary's own vendor waits like an Auto
    // slot: the other vendors audit first.
    const chosen =
      params.slotConfig.targetMode === 'provider' && params.slotConfig.agentId && params.slotConfig.agentId !== params.ownAgentId
        ? params.slotConfig.agentId
        : null;
    const order = chosen
      ? [chosen, ...params.crossProviders.filter((id) => id !== chosen)]
      : [...params.crossProviders];
    const requestedAgentId = order[0]!;
    const common = {
      slotId: params.slotId,
      requestedAgentId,
      tier: params.tier,
      round: params.round,
      sessionId: params.sessionId,
      discussionId: params.discussionId,
      settings: params.settings,
      primaryModelInfo: params.primaryModelInfo,
      primaryVendor: params.primaryVendor,
      buildPrompt: params.buildPrompt,
      signal: params.signal,
    };

    // Every skipped auditor's result is kept: the round's failure notes say why the next one ran.
    const skipped: AuditRoundSlotExecutionResult[] = [];
    for (const [index, candidateAgentId] of order.entries()) {
      const res = await trySingleProviderAttempt({
        ...common,
        candidateAgentId,
        ...(index === 0 && chosen ? { explicitPreset: slotToExplicitPreset(params.slotConfig) } : {}),
        sameProviderAdversarial: false,
        crossFallbackUsed: index > 0,
      });
      if (res.outcome !== 'unavailable') return [...skipped, res];
      skipped.push(res);
    }

    // No other vendor could audit: the primary's own vendor is the last resort.
    const own = await trySingleProviderAttempt({
      ...common,
      candidateAgentId: params.ownAgentId,
      sameProviderAdversarial: true,
      crossFallbackUsed: true,
    });
    return [...skipped, own];
  };

  return async (params) => {
    const [rawSettings, primaryModelInfo] = await Promise.all([
      Promise.resolve(deps.getSettings()),
      Promise.resolve(deps.getPrimaryModelInfo()),
    ]);
    const settings = coerceAuditDiscussionSettingsV1(rawSettings);
    // An agy primary on an unknown model id counts as Gemini, agy's own vendor.
    const primaryVendor = resolveAuditModelVendor(params.primaryAgentId, primaryModelInfo.modelId) ?? 'google';
    const ownAgentId = AUDIT_VENDOR_HOME_AGENT[primaryVendor];
    // agy also runs other vendors' models, so for a Gemini primary it is a third other-vendor auditor, on one of those.
    const crossProviders = [
      ...AUDIT_AGENT_IDS.filter((id) => id !== ownAgentId),
      ...(ownAgentId === 'agy' ? (['agy'] as const) : []),
    ];
    const common = {
      tier: params.tier,
      round: params.round,
      sessionId: params.sessionId,
      discussionId: params.discussionId,
      settings,
      primaryModelInfo,
      primaryVendor,
      buildPrompt: params.buildPrompt,
      signal: params.signal,
    };

    if (params.tier === 'standard') {
      return runSingleSlotWithCascade({
        ...common,
        slotId: 'auditor-1',
        slotConfig: settings.slotsByTier.standard.slot1,
        crossProviders,
        ownAgentId,
      });
    }

    const highSlot1 = settings.slotsByTier.high.slot1;
    const highSlot2 = settings.slotsByTier.high.slot2;

    if (highSlot2.targetMode === 'off') {
      return runSingleSlotWithCascade({
        ...common,
        slotId: 'auditor-1',
        slotConfig: highSlot1,
        crossProviders,
        ownAgentId,
      });
    }

    // The two high-tier auditors are the two other vendors' agents. A slot keeps its own agent and preset when it
    // names another vendor that the other slot has not already taken.
    const explicitAgent = (slot: AuditSlotConfigV1): AuditAgentId | null =>
      slot.targetMode === 'provider' && slot.agentId && slot.agentId !== ownAgentId ? slot.agentId : null;
    const explicit1 = explicitAgent(highSlot1);
    const explicit2Raw = explicitAgent(highSlot2);
    const explicit2 = explicit2Raw !== explicit1 ? explicit2Raw : null;
    const target1 = explicit1 ?? crossProviders.find((id) => id !== explicit2)!;
    const target2 = explicit2 ?? crossProviders.find((id) => id !== target1)!;

    const [slotA, slotB] = await Promise.all([
      trySingleProviderAttempt({
        ...common,
        slotId: 'auditor-1',
        requestedAgentId: target1,
        candidateAgentId: target1,
        explicitPreset: explicit1 ? slotToExplicitPreset(highSlot1) : null,
        sameProviderAdversarial: false,
        crossFallbackUsed: false,
      }),
      trySingleProviderAttempt({
        ...common,
        slotId: 'auditor-2',
        requestedAgentId: target2,
        candidateAgentId: target2,
        explicitPreset: explicit2 ? slotToExplicitPreset(highSlot2) : null,
        sameProviderAdversarial: false,
        crossFallbackUsed: false,
      }),
    ]);

    // One auditor answered: it audits this round alone. No own-vendor model stands in for the other one; its
    // reason goes into the round's failure notes, and the next round tries it again.
    if (slotA.outcome === 'succeeded' || slotB.outcome === 'succeeded') {
      return [slotA, slotB];
    }

    // Neither answered: a third other-vendor auditor (agy on another vendor's model, for a Gemini primary) goes next.
    const spare = crossProviders.find((id) => id !== target1 && id !== target2);
    const spareRes = spare
      ? await trySingleProviderAttempt({
          ...common,
          slotId: 'auditor-1',
          requestedAgentId: target1,
          candidateAgentId: spare,
          sameProviderAdversarial: false,
          crossFallbackUsed: true,
        })
      : null;
    if (spareRes?.outcome === 'succeeded') return [slotA, slotB, spareRes];

    // No other vendor could audit: one isolated model of the primary's own vendor is the last resort.
    const sameFallback = await trySingleProviderAttempt({
      ...common,
      slotId: 'auditor-1',
      requestedAgentId: target1,
      candidateAgentId: ownAgentId,
      sameProviderAdversarial: true,
      crossFallbackUsed: true,
    });

    // The unavailable results stay in the list so the round's failure notes say why the stand-in ran.
    return [slotA, slotB, ...(spareRes ? [spareRes] : []), sameFallback];
  };
}
