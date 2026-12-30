export type TokenCounts = Readonly<{
  inputTokens?: number;
  outputTokens?: number;
  cacheWrite5mTokens?: number;
  cacheWrite1hTokens?: number;
  cacheReadTokens?: number;
  fastMode?: boolean;
}>;

export type ModelPricingRate = Readonly<{
  inputPerMillion: number;
  outputPerMillion: number;
  cacheWrite5mPerMillion: number;
  cacheWrite1hPerMillion: number;
  cacheReadPerMillion: number;
  fastMultiplier?: number;
  longPromptThreshold?: number;
  longPromptRate?: Readonly<{
    inputPerMillion: number;
    outputPerMillion: number;
    cacheWrite5mPerMillion: number;
    cacheWrite1hPerMillion: number;
    cacheReadPerMillion: number;
  }>;
}>;

export type EstimatedTokenCost = Readonly<{
  baseUsd: number;
  cacheReadUsd: number;
  totalUsd: number;
}>;

// USD per million tokens across Claude, OpenAI/Codex, and Gemini/Antigravity model families.
// Subscription-only internal codenames (e.g. Gemini 4 Carbon / Argon, gpt-6.2-sol) map to
// their corresponding flagship / flash API reference tiers for consistent spend tracking.
const MODEL_PRICING_TABLE: Readonly<Record<string, ModelPricingRate>> = {
  // Anthropic Claude
  'claude-fable-5-2': { inputPerMillion: 8, outputPerMillion: 40, cacheWrite5mPerMillion: 10, cacheWrite1hPerMillion: 16, cacheReadPerMillion: 0.2, fastMultiplier: 2 },
  'claude-mythos-5-2': { inputPerMillion: 8, outputPerMillion: 40, cacheWrite5mPerMillion: 10, cacheWrite1hPerMillion: 16, cacheReadPerMillion: 0.2, fastMultiplier: 2 },
  'claude-fable-5-1': { inputPerMillion: 10, outputPerMillion: 50, cacheWrite5mPerMillion: 12.5, cacheWrite1hPerMillion: 20, cacheReadPerMillion: 0.25 },
  'claude-mythos-5-1': { inputPerMillion: 10, outputPerMillion: 50, cacheWrite5mPerMillion: 12.5, cacheWrite1hPerMillion: 20, cacheReadPerMillion: 0.25 },
  'claude-fable-5': { inputPerMillion: 10, outputPerMillion: 50, cacheWrite5mPerMillion: 12.5, cacheWrite1hPerMillion: 20, cacheReadPerMillion: 1 },
  'claude-mythos-5': { inputPerMillion: 10, outputPerMillion: 50, cacheWrite5mPerMillion: 12.5, cacheWrite1hPerMillion: 20, cacheReadPerMillion: 1 },
  'claude-opus-5-6': { inputPerMillion: 4, outputPerMillion: 20, cacheWrite5mPerMillion: 5, cacheWrite1hPerMillion: 8, cacheReadPerMillion: 0.2, fastMultiplier: 2 },
  'claude-opus-5-5': { inputPerMillion: 4, outputPerMillion: 20, cacheWrite5mPerMillion: 5, cacheWrite1hPerMillion: 8, cacheReadPerMillion: 0.2, fastMultiplier: 2 },
  'claude-opus-5': { inputPerMillion: 5, outputPerMillion: 25, cacheWrite5mPerMillion: 6.25, cacheWrite1hPerMillion: 10, cacheReadPerMillion: 0.5, fastMultiplier: 2 },
  'claude-opus-4': { inputPerMillion: 5, outputPerMillion: 25, cacheWrite5mPerMillion: 6.25, cacheWrite1hPerMillion: 10, cacheReadPerMillion: 0.5 },
  'claude-sonnet-5-6': { inputPerMillion: 2, outputPerMillion: 10, cacheWrite5mPerMillion: 2.5, cacheWrite1hPerMillion: 4, cacheReadPerMillion: 0.1 },
  'claude-sonnet-5-5': { inputPerMillion: 2, outputPerMillion: 10, cacheWrite5mPerMillion: 2.5, cacheWrite1hPerMillion: 4, cacheReadPerMillion: 0.1 },
  'claude-sonnet-5': { inputPerMillion: 2, outputPerMillion: 10, cacheWrite5mPerMillion: 2.5, cacheWrite1hPerMillion: 4, cacheReadPerMillion: 0.2 },
  'claude-sonnet-4': { inputPerMillion: 3, outputPerMillion: 15, cacheWrite5mPerMillion: 3.75, cacheWrite1hPerMillion: 6, cacheReadPerMillion: 0.3 },
  'claude-haiku-5-5': {
    inputPerMillion: 0.1,
    outputPerMillion: 0.5,
    cacheWrite5mPerMillion: 0.125,
    cacheWrite1hPerMillion: 0.2,
    cacheReadPerMillion: 0.01,
    longPromptThreshold: 100_000,
    longPromptRate: { inputPerMillion: 0.5, outputPerMillion: 2.5, cacheWrite5mPerMillion: 0.625, cacheWrite1hPerMillion: 1, cacheReadPerMillion: 0.05 },
  },
  'claude-haiku-4': { inputPerMillion: 1, outputPerMillion: 5, cacheWrite5mPerMillion: 1.25, cacheWrite1hPerMillion: 2, cacheReadPerMillion: 0.1 },

  // OpenAI / Codex
  'gpt-6-2': { inputPerMillion: 2.5, outputPerMillion: 15, cacheWrite5mPerMillion: 2.5, cacheWrite1hPerMillion: 2.5, cacheReadPerMillion: 0.25, fastMultiplier: 2 },
  'gpt-6-1': { inputPerMillion: 2, outputPerMillion: 10, cacheWrite5mPerMillion: 2, cacheWrite1hPerMillion: 2, cacheReadPerMillion: 0.2, fastMultiplier: 2 },
  'gpt-6': { inputPerMillion: 2.5, outputPerMillion: 15, cacheWrite5mPerMillion: 2.5, cacheWrite1hPerMillion: 2.5, cacheReadPerMillion: 0.25, fastMultiplier: 2 },
  'gpt-5-mini': { inputPerMillion: 0.4, outputPerMillion: 1.6, cacheWrite5mPerMillion: 0.4, cacheWrite1hPerMillion: 0.4, cacheReadPerMillion: 0.04 },
  'gpt-5': { inputPerMillion: 2, outputPerMillion: 10, cacheWrite5mPerMillion: 2, cacheWrite1hPerMillion: 2, cacheReadPerMillion: 0.2, fastMultiplier: 2 },
  'codex-mini': { inputPerMillion: 1.5, outputPerMillion: 6, cacheWrite5mPerMillion: 1.5, cacheWrite1hPerMillion: 1.5, cacheReadPerMillion: 0.375 },
  'o3': { inputPerMillion: 2, outputPerMillion: 8, cacheWrite5mPerMillion: 2, cacheWrite1hPerMillion: 2, cacheReadPerMillion: 0.5 },
  'o4-mini': { inputPerMillion: 1.1, outputPerMillion: 4.4, cacheWrite5mPerMillion: 1.1, cacheWrite1hPerMillion: 1.1, cacheReadPerMillion: 0.275 },

  // Google Gemini / Antigravity
  'gemini-4-carbon': { inputPerMillion: 2, outputPerMillion: 12, cacheWrite5mPerMillion: 2, cacheWrite1hPerMillion: 2, cacheReadPerMillion: 0.2 },
  'gemini-4-neon': { inputPerMillion: 2, outputPerMillion: 12, cacheWrite5mPerMillion: 2, cacheWrite1hPerMillion: 2, cacheReadPerMillion: 0.2 },
  'gemini-4-argon': { inputPerMillion: 0.5, outputPerMillion: 3, cacheWrite5mPerMillion: 0.5, cacheWrite1hPerMillion: 0.5, cacheReadPerMillion: 0.05 },
  'gemini-3': { inputPerMillion: 1.5, outputPerMillion: 10, cacheWrite5mPerMillion: 1.5, cacheWrite1hPerMillion: 1.5, cacheReadPerMillion: 0.15 },
  'gemini-2-5-pro': { inputPerMillion: 1.25, outputPerMillion: 10, cacheWrite5mPerMillion: 1.25, cacheWrite1hPerMillion: 1.25, cacheReadPerMillion: 0.125 },
  'gemini-2-5-flash': { inputPerMillion: 0.3, outputPerMillion: 2.5, cacheWrite5mPerMillion: 0.3, cacheWrite1hPerMillion: 0.3, cacheReadPerMillion: 0.03 },
};

const DEFAULT_RATE: ModelPricingRate = {
  inputPerMillion: 2.5,
  outputPerMillion: 12,
  cacheWrite5mPerMillion: 3,
  cacheWrite1hPerMillion: 5,
  cacheReadPerMillion: 0.25,
};

export const PRICING_SCHEMA_VERSION = 4;

export function normalizePricingModelSlug(rawModel: string): string {
  return rawModel
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Whether a model that Claude Code names is Claude's, so that Anthropic's prices and quota say something about it. A
 * third-party service answers under names and at prices of its own; a cloud or gateway keeps `claude` in the name.
 */
export function isClaudeModelName(rawModel: string): boolean {
  return normalizePricingModelSlug(rawModel).includes('claude');
}

export function resolveModelFamily(rawModel: string): string {
  const slug = normalizePricingModelSlug(rawModel);
  if (slug.includes('fable') || slug.includes('mythos')) return 'fable';
  if (slug.includes('opus')) return 'opus';
  if (slug.includes('sonnet')) return 'sonnet';
  if (slug.includes('haiku')) return 'haiku';
  if (slug.includes('carbon') || slug.includes('neon') || slug.includes('pro')) return 'gemini-pro';
  if (slug.includes('argon') || slug.includes('flash')) return 'gemini-flash';
  if (slug.startsWith('gpt-') || slug.includes('codex') || slug.startsWith('o3') || slug.startsWith('o4')) return 'codex';
  return slug || 'default';
}

function findMatchingPricingRate(rawModel: string): ModelPricingRate {
  const slug = normalizePricingModelSlug(rawModel);
  if (!slug) return DEFAULT_RATE;
  if (MODEL_PRICING_TABLE[slug]) return MODEL_PRICING_TABLE[slug]!;

  let bestKey: string | null = null;
  for (const key of Object.keys(MODEL_PRICING_TABLE)) {
    if ((slug === key || slug.startsWith(`${key}-`)) && key.length > (bestKey?.length ?? 0)) {
      bestKey = key;
    }
  }
  if (bestKey) return MODEL_PRICING_TABLE[bestKey]!;

  if (slug.includes('fable') || slug.includes('mythos')) return MODEL_PRICING_TABLE['claude-fable-5-2']!;
  if (slug.includes('opus')) return MODEL_PRICING_TABLE['claude-opus-5-6']!;
  if (slug.includes('sonnet')) return MODEL_PRICING_TABLE['claude-sonnet-5-6']!;
  if (slug.includes('haiku')) return MODEL_PRICING_TABLE['claude-haiku-5-5']!;
  if (slug.includes('flash') || slug.includes('argon') || slug.includes('lite')) return MODEL_PRICING_TABLE['gemini-4-argon']!;
  if (slug.includes('gemini') || slug.includes('carbon')) return MODEL_PRICING_TABLE['gemini-4-carbon']!;
  if (slug.includes('mini')) return MODEL_PRICING_TABLE['gpt-5-mini']!;
  if (slug.includes('gpt') || slug.includes('codex')) return MODEL_PRICING_TABLE['gpt-6-2']!;
  return DEFAULT_RATE;
}

export function estimateTokenCost(rawModel: string, counts: TokenCounts): EstimatedTokenCost {
  const matched = findMatchingPricingRate(rawModel);
  const inputTokens = Math.max(0, counts.inputTokens ?? 0);
  const outputTokens = Math.max(0, counts.outputTokens ?? 0);
  const cacheWrite5mTokens = Math.max(0, counts.cacheWrite5mTokens ?? 0);
  const cacheWrite1hTokens = Math.max(0, counts.cacheWrite1hTokens ?? 0);
  const cacheReadTokens = Math.max(0, counts.cacheReadTokens ?? 0);

  const totalPromptTokens = inputTokens + cacheWrite5mTokens + cacheWrite1hTokens + cacheReadTokens;
  const active =
    matched.longPromptThreshold && matched.longPromptRate && totalPromptTokens > matched.longPromptThreshold
      ? matched.longPromptRate
      : matched;
  const mult = counts.fastMode && matched.fastMultiplier ? matched.fastMultiplier : 1;

  const inputUsd = (inputTokens * active.inputPerMillion * mult) / 1e6;
  const outputUsd = (outputTokens * active.outputPerMillion * mult) / 1e6;
  const cacheWriteUsd =
    ((cacheWrite5mTokens * active.cacheWrite5mPerMillion + cacheWrite1hTokens * active.cacheWrite1hPerMillion) * mult) / 1e6;
  const cacheReadUsd = (cacheReadTokens * active.cacheReadPerMillion * mult) / 1e6;
  const baseUsd = inputUsd + outputUsd + cacheWriteUsd;

  return {
    baseUsd,
    cacheReadUsd,
    totalUsd: baseUsd + cacheReadUsd,
  };
}

export function formatUsd(amount: number): string {
  const safe = Number.isFinite(amount) && amount > 0 ? amount : 0;
  if (safe >= 1_000_000) return `$${(safe / 1e6).toFixed(1)}M`;
  if (safe >= 1_000) return `$${(safe / 1e3).toFixed(1)}k`;
  if (safe >= 100) return `$${safe.toFixed(0)}`;
  if (safe >= 10) return `$${safe.toFixed(1)}`;
  return `$${safe.toFixed(2)}`;
}
