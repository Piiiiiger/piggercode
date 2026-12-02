import { z } from 'zod';

import { AcpConfigOptionOverridesV1Schema, type AcpConfigOptionOverridesV1 } from '../sessionMetadata/metadataOverridesV1.js';

export const AUDIT_AGENT_IDS = ['claude', 'codex', 'agy'] as const;
export const AuditAgentIdSchema = z.enum(AUDIT_AGENT_IDS);
export type AuditAgentId = z.infer<typeof AuditAgentIdSchema>;

export const AUDIT_IMPORTANCE_TIERS = ['standard', 'high'] as const;
export const AuditImportanceTierSchema = z.enum(AUDIT_IMPORTANCE_TIERS);
export type AuditImportanceTier = z.infer<typeof AuditImportanceTierSchema>;

export const SESSION_AUDIT_MODES = ['off', 'on', 'standard', 'high'] as const;
export const SessionAuditModeSchema = z.enum(SESSION_AUDIT_MODES);
export type SessionAuditMode = z.infer<typeof SessionAuditModeSchema>;

export function isSessionAuditEnabled(mode: SessionAuditMode | null | undefined): boolean {
  return Boolean(mode && mode !== 'off');
}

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

export const AUDIT_SLOT_TARGET_MODES = ['auto', 'provider', 'off'] as const;
export const AuditSlotTargetModeSchema = z.enum(AUDIT_SLOT_TARGET_MODES);
export type AuditSlotTargetMode = z.infer<typeof AuditSlotTargetModeSchema>;

export const AuditSlotConfigV1Schema = z
  .object({
    targetMode: AuditSlotTargetModeSchema.default('auto'),
    agentId: AuditAgentIdSchema.optional(),
    modelMode: z.enum(['auto', 'custom']).default('auto'),
    modelId: z.string().trim().min(1).max(200).optional(),
    sessionConfigOptionOverrides: AcpConfigOptionOverridesV1Schema.optional(),
  })
  .passthrough()
  .superRefine((value, ctx) => {
    if (value.targetMode === 'provider' && !value.agentId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['agentId'],
        message: 'Provider audit slot requires agentId',
      });
    }
    if (
      value.targetMode === 'provider'
      && value.modelMode === 'custom'
      && (!value.modelId || value.modelId.trim().length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['modelId'],
        message: 'Custom audit slot model requires a non-empty modelId',
      });
    }
    if (value.agentId === 'agy' && hasNonNullReasoningEffortOverride(value.sessionConfigOptionOverrides)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['sessionConfigOptionOverrides', 'overrides', 'reasoning_effort'],
        message: 'Antigravity (agy) models embed effort in modelId and must not specify reasoning_effort overrides',
      });
    }
  });

export type AuditSlotConfigV1 = z.infer<typeof AuditSlotConfigV1Schema>;

const PrimaryAuditSlotConfigV1Schema = AuditSlotConfigV1Schema.superRefine((value, ctx) => {
  if (value.targetMode === 'off') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['targetMode'],
      message: 'Primary auditor slot cannot be off; use the session toggle to disable audit discussion',
    });
  }
});

export const DEFAULT_AUDIT_SLOT_CONFIG_V1: AuditSlotConfigV1 = {
  targetMode: 'auto',
  modelMode: 'auto',
};

export const AuditSlotsByTierV1Schema = z
  .object({
    standard: z
      .object({
        slot1: PrimaryAuditSlotConfigV1Schema.default(DEFAULT_AUDIT_SLOT_CONFIG_V1),
      })
      .passthrough()
      .default({ slot1: DEFAULT_AUDIT_SLOT_CONFIG_V1 }),
    high: z
      .object({
        slot1: PrimaryAuditSlotConfigV1Schema.default(DEFAULT_AUDIT_SLOT_CONFIG_V1),
        slot2: AuditSlotConfigV1Schema.default(DEFAULT_AUDIT_SLOT_CONFIG_V1),
      })
      .passthrough()
      .default({
        slot1: DEFAULT_AUDIT_SLOT_CONFIG_V1,
        slot2: DEFAULT_AUDIT_SLOT_CONFIG_V1,
      }),
  })
  .passthrough();

export type AuditSlotsByTierV1 = z.infer<typeof AuditSlotsByTierV1Schema>;

export const DEFAULT_AUDIT_SLOTS_BY_TIER_V1: AuditSlotsByTierV1 = {
  standard: {
    slot1: { targetMode: 'auto', modelMode: 'auto' },
  },
  high: {
    slot1: { targetMode: 'auto', modelMode: 'auto' },
    slot2: { targetMode: 'auto', modelMode: 'auto' },
  },
};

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
    defaultEnabled: z.boolean().default(false),
    slotsByTier: AuditSlotsByTierV1Schema.default(DEFAULT_AUDIT_SLOTS_BY_TIER_V1),
    presetsByTier: z
      .object({
        standard: AuditTierProviderPresetsV1Schema.default(DEFAULT_AUDIT_TIER_PROVIDER_PRESETS_V1),
        high: AuditTierProviderPresetsV1Schema.default(DEFAULT_AUDIT_TIER_PROVIDER_PRESETS_V1),
      })
      .default({
        standard: DEFAULT_AUDIT_TIER_PROVIDER_PRESETS_V1,
        high: DEFAULT_AUDIT_TIER_PROVIDER_PRESETS_V1,
      }),
  })
  .passthrough();

export type AuditDiscussionSettingsV1 = z.infer<typeof AuditDiscussionSettingsV1Schema>;

export const DEFAULT_AUDIT_DISCUSSION_SETTINGS_V1: AuditDiscussionSettingsV1 = {
  v: 1,
  defaultEnabled: false,
  slotsByTier: {
    standard: {
      slot1: { targetMode: 'auto', modelMode: 'auto' },
    },
    high: {
      slot1: { targetMode: 'auto', modelMode: 'auto' },
      slot2: { targetMode: 'auto', modelMode: 'auto' },
    },
  },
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

function sanitizeOverridesForAgent(
  agentId: AuditAgentId | undefined,
  rawOverrides: unknown,
): AcpConfigOptionOverridesV1 | undefined {
  if (rawOverrides === undefined) return undefined;
  const parsedOverrides = AcpConfigOptionOverridesV1Schema.safeParse(rawOverrides);
  if (!parsedOverrides.success) return undefined;
  if (agentId === 'agy') {
    const nextMap = { ...parsedOverrides.data.overrides };
    delete nextMap.reasoning_effort;
    return Object.keys(nextMap).length > 0
      ? { ...parsedOverrides.data, overrides: nextMap }
      : undefined;
  }
  return parsedOverrides.data;
}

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
  const overrides = sanitizeOverridesForAgent(agentId, record.sessionConfigOptionOverrides);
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

function sanitizeSlotConfig(raw: unknown, allowOff: boolean): AuditSlotConfigV1 {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { targetMode: 'auto', modelMode: 'auto' };
  }
  const record = raw as Record<string, unknown>;
  if (record.targetMode === 'off') {
    return allowOff
      ? { targetMode: 'off', modelMode: 'auto' }
      : { targetMode: 'auto', modelMode: 'auto' };
  }
  if (record.targetMode !== 'provider') {
    return { targetMode: 'auto', modelMode: 'auto' };
  }
  const parsedAgent = AuditAgentIdSchema.safeParse(record.agentId);
  if (!parsedAgent.success) {
    return { targetMode: 'auto', modelMode: 'auto' };
  }
  const agentId = parsedAgent.data;
  const rawModelId =
    typeof record.modelId === 'string' && record.modelId.trim().length > 0
      ? record.modelId.trim()
      : undefined;
  const modelMode = record.modelMode === 'custom' && rawModelId ? 'custom' : 'auto';
  const overrides =
    modelMode === 'custom'
      ? sanitizeOverridesForAgent(agentId, record.sessionConfigOptionOverrides)
      : undefined;

  return {
    targetMode: 'provider',
    agentId,
    modelMode,
    ...(modelMode === 'custom' && rawModelId ? { modelId: rawModelId } : {}),
    ...(overrides ? { sessionConfigOptionOverrides: overrides } : {}),
  };
}

function sanitizeSlotsByTier(raw: unknown): AuditSlotsByTierV1 {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const stdRecord =
    record.standard && typeof record.standard === 'object' && !Array.isArray(record.standard)
      ? (record.standard as Record<string, unknown>)
      : {};
  const highRecord =
    record.high && typeof record.high === 'object' && !Array.isArray(record.high)
      ? (record.high as Record<string, unknown>)
      : {};
  return {
    standard: {
      slot1: sanitizeSlotConfig(stdRecord.slot1, false),
    },
    high: {
      slot1: sanitizeSlotConfig(highRecord.slot1, false),
      slot2: sanitizeSlotConfig(highRecord.slot2, true),
    },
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
    defaultEnabled: record.defaultEnabled === true,
    slotsByTier: sanitizeSlotsByTier(record.slotsByTier),
    presetsByTier: {
      standard: sanitizeTierPresets(presetsByTier.standard),
      high: sanitizeTierPresets(presetsByTier.high),
    },
  };
}
