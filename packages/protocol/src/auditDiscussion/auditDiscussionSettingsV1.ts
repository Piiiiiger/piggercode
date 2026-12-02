import { z } from 'zod';

import { AcpConfigOptionOverridesV1Schema, type AcpConfigOptionOverridesV1 } from '../sessionMetadata/metadataOverridesV1.js';

export const AUDIT_AGENT_IDS = ['claude', 'codex', 'agy'] as const;
export const AuditAgentIdSchema = z.enum(AUDIT_AGENT_IDS);
export type AuditAgentId = z.infer<typeof AuditAgentIdSchema>;

export const AUDIT_IMPORTANCE_TIERS = ['standard', 'high'] as const;
export const AuditImportanceTierSchema = z.enum(AUDIT_IMPORTANCE_TIERS);
export type AuditImportanceTier = z.infer<typeof AuditImportanceTierSchema>;

export const SESSION_AUDIT_MODES = ['off', 'standard', 'high'] as const;
export const SessionAuditModeSchema = z.enum(SESSION_AUDIT_MODES);
export type SessionAuditMode = z.infer<typeof SessionAuditModeSchema>;

export const AUDIT_RESERVE_FLOOR_PERCENT = 15 as const;

export const AuditProviderPresetV1Schema = z
  .object({
    mode: z.enum(['auto', 'custom']),
    modelId: z.string().trim().min(1).max(200).optional(),
    sessionConfigOptionOverrides: AcpConfigOptionOverridesV1Schema.optional(),
  })
  .passthrough()
  .superRefine((value, ctx) => {
    if (value.mode === 'custom' && (!value.modelId || value.modelId.trim().length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['modelId'],
        message: 'Custom audit preset requires a non-empty modelId',
      });
    }
  });

export type AuditProviderPresetV1 = z.infer<typeof AuditProviderPresetV1Schema>;

export function hasNonNullReasoningEffortOverride(
  overrides: AcpConfigOptionOverridesV1 | null | undefined,
): boolean {
  const entry = overrides?.overrides?.reasoning_effort;
  if (!entry) return false;
  return entry.value !== null && entry.value !== undefined && String(entry.value).trim().length > 0;
}

export const AuditTierProviderPresetsV1Schema = z
  .object({
    claude: AuditProviderPresetV1Schema.default({ mode: 'auto' }),
    codex: AuditProviderPresetV1Schema.default({ mode: 'auto' }),
    agy: AuditProviderPresetV1Schema.default({ mode: 'auto' }),
  })
  .passthrough()
  .superRefine((value, ctx) => {
    if (hasNonNullReasoningEffortOverride(value.agy.sessionConfigOptionOverrides)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['agy', 'sessionConfigOptionOverrides', 'overrides', 'reasoning_effort'],
        message: 'Antigravity (agy) models embed effort in modelId and must not specify reasoning_effort overrides',
      });
    }
  });

export type AuditTierProviderPresetsV1 = z.infer<typeof AuditTierProviderPresetsV1Schema>;

export const DEFAULT_AUDIT_TIER_PROVIDER_PRESETS_V1: AuditTierProviderPresetsV1 = {
  claude: { mode: 'auto' },
  codex: { mode: 'auto' },
  agy: { mode: 'auto' },
};

export const AuditDiscussionSettingsV1Schema = z
  .object({
    v: z.literal(1),
    presetsByTier: z.object({
      standard: AuditTierProviderPresetsV1Schema.default(DEFAULT_AUDIT_TIER_PROVIDER_PRESETS_V1),
      high: AuditTierProviderPresetsV1Schema.default(DEFAULT_AUDIT_TIER_PROVIDER_PRESETS_V1),
    }),
  })
  .passthrough();

export type AuditDiscussionSettingsV1 = z.infer<typeof AuditDiscussionSettingsV1Schema>;

export const DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1: AuditDiscussionSettingsV1 = {
  v: 1,
  presetsByTier: {
    standard: {
      claude: { mode: 'auto' },
      codex: { mode: 'auto' },
      agy: { mode: 'auto' },
    },
    high: {
      claude: { mode: 'auto' },
      codex: { mode: 'auto' },
      agy: { mode: 'auto' },
    },
  },
};

function sanitizeSingleProviderPreset(
  agentId: AuditAgentId,
  raw: unknown,
): AuditProviderPresetV1 {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { mode: 'auto' };
  }
  const record = raw as Record<string, unknown>;
  const mode = record.mode === 'custom' ? 'custom' : 'auto';
  const modelId = typeof record.modelId === 'string' && record.modelId.trim().length > 0
    ? record.modelId.trim()
    : undefined;
  if (mode === 'custom' && !modelId) {
    return { mode: 'auto' };
  }

  let overrides: AcpConfigOptionOverridesV1 | undefined;
  if (record.sessionConfigOptionOverrides !== undefined) {
    const parsedOverrides = AcpConfigOptionOverridesV1Schema.safeParse(record.sessionConfigOptionOverrides);
    if (parsedOverrides.success) {
      if (agentId === 'agy') {
        const nextMap = { ...parsedOverrides.data.overrides };
        delete nextMap.reasoning_effort;
        overrides = Object.keys(nextMap).length > 0
          ? { ...parsedOverrides.data, overrides: nextMap }
          : undefined;
      } else {
        overrides = parsedOverrides.data;
      }
    }
  }

  return {
    mode,
    ...(modelId ? { modelId } : {}),
    ...(overrides ? { sessionConfigOptionOverrides: overrides } : {}),
  };
}

function sanitizeTierPresets(raw: unknown): AuditTierProviderPresetsV1 {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  return {
    claude: sanitizeSingleProviderPreset('claude', record.claude),
    codex: sanitizeSingleProviderPreset('codex', record.codex),
    agy: sanitizeSingleProviderPreset('agy', record.agy),
  };
}

export function coerceAuditDiscussionSettingsV1(raw: unknown): AuditDiscussionSettingsV1 {
  const direct = AuditDiscussionSettingsV1Schema.safeParse(raw);
  if (direct.success) return direct.data;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1;
  }
  const record = raw as Record<string, unknown>;
  const presetsByTier =
    record.presetsByTier && typeof record.presetsByTier === 'object' && !Array.isArray(record.presetsByTier)
      ? (record.presetsByTier as Record<string, unknown>)
      : {};
  return {
    v: 1,
    presetsByTier: {
      standard: sanitizeTierPresets(presetsByTier.standard),
      high: sanitizeTierPresets(presetsByTier.high),
    },
  };
}
