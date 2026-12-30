import { z } from 'zod';

import {
  ConnectedServiceBindingsV1Schema,
  ConnectedServiceIdSchema,
  type ConnectedServiceBindingsV1,
} from '../../connect/connectedServiceBindings.js';
import { RELEASED_CONNECTED_SERVICE_IDS } from '../../connect/connectedServiceReaderSupport.js';

const AgentIdSettingsKeySchema = z.string().trim().min(1);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

// UI 0.2.15 (88d45f33), UI 0.2.16 (22ac8263), and CLI 0.2.14
// (df8241c8) have a closed service enum here. Keep new services out
// until those readers retire.
const releasedDefaultServiceIds: ReadonlySet<string> = new Set(RELEASED_CONNECTED_SERVICE_IDS);
export const ConnectedServicesDefaultAuthByAgentIdV1Schema = z
  .object({
    v: z.literal(1).default(1),
    bindingsByAgentId: z.record(AgentIdSettingsKeySchema, ConnectedServiceBindingsV1Schema.superRefine((binding, ctx) => {
      for (const serviceId of Object.keys(binding.bindingsByServiceId)) {
        if (!releasedDefaultServiceIds.has(serviceId)) ctx.addIssue({ code: 'custom', message: 'Unsupported service in default auth carrier', path: ['bindingsByServiceId', serviceId] });
      }
    })).default({}),
  })
  .strict()
  .catch({
    v: 1,
    bindingsByAgentId: {},
  });

/** The services of a stored default that this carrier holds and this version knows; a later version may name more. */
function keepAdditionalServices(raw: unknown): unknown {
  const bindings = asRecord(raw);
  const byServiceId = asRecord(bindings?.bindingsByServiceId);
  if (!bindings || !byServiceId) return raw;
  return {
    ...bindings,
    bindingsByServiceId: Object.fromEntries(Object.entries(byServiceId).filter(([serviceId]) => (
      !releasedDefaultServiceIds.has(serviceId) && ConnectedServiceIdSchema.safeParse(serviceId).success
    ))),
  };
}

/**
 * Defaults for the services released later. CLI up to 0.3.88 and app up to 0.4.5 also know a V1 of this carrier, but
 * refuse the account's whole settings over a service there that they do not know, so it stays empty. They pass over
 * this one, and so does every later version for a service it does not know.
 */
export const ConnectedServicesAdditionalDefaultAuthByAgentIdV2Schema = z
  .object({
    v: z.literal(2).default(2),
    bindingsByAgentId: z
      .record(AgentIdSettingsKeySchema, z.preprocess(keepAdditionalServices, ConnectedServiceBindingsV1Schema))
      .default({}),
  })
  .strict();

export type ConnectedServicesAdditionalDefaultAuthByAgentIdV2 = z.infer<
  typeof ConnectedServicesAdditionalDefaultAuthByAgentIdV2Schema
>;

export const DEFAULT_CONNECTED_SERVICES_ADDITIONAL_DEFAULT_AUTH_BY_AGENT_ID_V2:
  ConnectedServicesAdditionalDefaultAuthByAgentIdV2 =
    ConnectedServicesAdditionalDefaultAuthByAgentIdV2Schema.parse({});

export type ConnectedServicesDefaultAuthByAgentIdV1 = z.infer<
  typeof ConnectedServicesDefaultAuthByAgentIdV1Schema
>;

export const DEFAULT_CONNECTED_SERVICES_DEFAULT_AUTH_BY_AGENT_ID_V1:
  ConnectedServicesDefaultAuthByAgentIdV1 =
    ConnectedServicesDefaultAuthByAgentIdV1Schema.parse({});

export type ConnectedServicesDefaultAuthSettings = Readonly<{
  connectedServicesDefaultAuthByAgentIdV1?: unknown;
  connectedServicesAdditionalDefaultAuthByAgentIdV2?: unknown;
}>;

/** One effective default owner; the persistence carriers contain disjoint services. */
export function readConnectedServicesDefaultAuthSettings(settings: ConnectedServicesDefaultAuthSettings): ConnectedServicesDefaultAuthByAgentIdV1 {
  const legacy = ConnectedServicesDefaultAuthByAgentIdV1Schema.parse(settings.connectedServicesDefaultAuthByAgentIdV1 ?? {});
  const additional = ConnectedServicesAdditionalDefaultAuthByAgentIdV2Schema.parse(settings.connectedServicesAdditionalDefaultAuthByAgentIdV2 ?? {});
  const bindingsByAgentId: Record<string, ConnectedServiceBindingsV1> = { ...legacy.bindingsByAgentId };
  for (const [agentId, binding] of Object.entries(additional.bindingsByAgentId)) {
    bindingsByAgentId[agentId] = {
      v: 1,
      bindingsByServiceId: { ...bindingsByAgentId[agentId]?.bindingsByServiceId, ...binding.bindingsByServiceId },
    };
  }
  return { v: 1, bindingsByAgentId };
}

/** Write both subsets in one settings patch, never mirror a service binding. */
export function buildConnectedServicesDefaultAuthSettingsPatch(defaults: ConnectedServicesDefaultAuthByAgentIdV1) {
  const legacy: ConnectedServicesDefaultAuthByAgentIdV1 = { v: 1, bindingsByAgentId: {} };
  const additional: ConnectedServicesAdditionalDefaultAuthByAgentIdV2 = { v: 2, bindingsByAgentId: {} };
  for (const [agentId, binding] of Object.entries(defaults.bindingsByAgentId)) {
    const normalized = ConnectedServiceBindingsV1Schema.parse(binding);
    for (const [serviceId, selection] of Object.entries(normalized.bindingsByServiceId)) {
      const target = releasedDefaultServiceIds.has(serviceId) ? legacy : additional;
      target.bindingsByAgentId[agentId] ??= { v: 1, bindingsByServiceId: {} };
      target.bindingsByAgentId[agentId].bindingsByServiceId[serviceId] = selection;
    }
  }
  return {
    connectedServicesDefaultAuthByAgentIdV1: legacy,
    connectedServicesAdditionalDefaultAuthByAgentIdV2: additional,
  };
}

export const ConnectedServicesProviderConfigSharingModeV1Schema = z.enum([
  'linked',
  'copied',
  'isolated',
]);

export type ConnectedServicesProviderConfigSharingModeV1 = z.infer<
  typeof ConnectedServicesProviderConfigSharingModeV1Schema
>;

export const ConnectedServicesProviderStateSharingModeV1Schema = z.enum([
  'isolated',
  'shared',
]);

export type ConnectedServicesProviderStateSharingModeV1 = z.infer<
  typeof ConnectedServicesProviderStateSharingModeV1Schema
>;

export const ConnectedServicesProviderStateSharingPolicyV1Schema = z
  .object({
    configMode: ConnectedServicesProviderConfigSharingModeV1Schema.default('linked'),
    // Default to shared session state: most users connect multiple accounts for
    // usage/quota and expect their provider sessions to continue across accounts.
    // Turning this off (via `defaults.stateMode` or a per-agent `byAgentId`
    // override) is the opt-out. Providers whose descriptor reports
    // `state.supported: false` ignore `shared` and stay isolated.
    stateMode: ConnectedServicesProviderStateSharingModeV1Schema.default('shared'),
  })
  .strict();

export type ConnectedServicesProviderStateSharingPolicyV1 = z.infer<
  typeof ConnectedServicesProviderStateSharingPolicyV1Schema
>;

const ConnectedServicesProviderStateSharingOverrideV1Schema = z
  .object({
    configMode: ConnectedServicesProviderConfigSharingModeV1Schema.optional(),
    stateMode: ConnectedServicesProviderStateSharingModeV1Schema.optional(),
  })
  .strict();

const ConnectedServicesProviderStateSharingRiskAcknowledgementV1Schema = z
  .object({
    sharedStatePrivacy: z.boolean().optional(),
    symlinkUnavailable: z.boolean().optional(),
  })
  .strict();

export const ConnectedServicesProviderStateSharingSettingsV1Schema = z
  .object({
    v: z.literal(1).default(1),
    defaults: ConnectedServicesProviderStateSharingPolicyV1Schema.default({
      configMode: 'linked',
      stateMode: 'shared',
    }),
    byAgentId: z
      .record(AgentIdSettingsKeySchema, ConnectedServicesProviderStateSharingOverrideV1Schema)
      .default({}),
    acknowledgedRisksByAgentId: z
      .record(AgentIdSettingsKeySchema, ConnectedServicesProviderStateSharingRiskAcknowledgementV1Schema)
      .default({}),
  })
  .strict()
  .catch({
    v: 1,
    defaults: {
      configMode: 'linked',
      stateMode: 'shared',
    },
    byAgentId: {},
    acknowledgedRisksByAgentId: {},
  });

export type ConnectedServicesProviderStateSharingSettingsV1 = z.infer<
  typeof ConnectedServicesProviderStateSharingSettingsV1Schema
>;

export const DEFAULT_CONNECTED_SERVICES_PROVIDER_STATE_SHARING_SETTINGS_V1:
  ConnectedServicesProviderStateSharingSettingsV1 =
    ConnectedServicesProviderStateSharingSettingsV1Schema.parse({});

export function resolveConnectedServicesProviderStateSharingPolicyV1(
  settingsLike: unknown,
  agentId: string,
): ConnectedServicesProviderStateSharingPolicyV1 {
  const settings = ConnectedServicesProviderStateSharingSettingsV1Schema.parse(settingsLike);
  const override = settings.byAgentId[agentId];
  return {
    configMode: override?.configMode ?? settings.defaults.configMode,
    stateMode: override?.stateMode ?? settings.defaults.stateMode,
  };
}


/**
 * Which machine acts on subscription logins: refreshes their tokens, reads their usage and launches
 * sessions with them. v1 allows exactly one managing machine per account, because two machines
 * rotating the same refresh token invalidate each other's login. No machine means nothing is managed.
 */
export const ConnectedServicesManagementV1Schema = z
  .object({
    v: z.literal(1).default(1),
    managingMachineId: z.string().trim().min(1).nullable().default(null),
    /** Account-wide stop for launches with subscription logins (e.g. while a machine is downgraded). */
    poolsPaused: z.boolean().default(false),
  })
  .strict();

export type ConnectedServicesManagementV1 = z.infer<typeof ConnectedServicesManagementV1Schema>;

/**
 * The first CLI that honors `ConnectedServicesManagementV1`. A known machine on an older CLI would still
 * refresh subscription logins and read their usage, so nothing launches with them while one exists.
 */
export const CONNECTED_SERVICES_MANAGEMENT_MIN_CLI_VERSION = '0.3.42';

export const DEFAULT_CONNECTED_SERVICES_MANAGEMENT_V1: ConnectedServicesManagementV1 =
  ConnectedServicesManagementV1Schema.parse({});

export type ConnectedServicesDefaultAuthBindingByAgentIdV1 = Record<string, ConnectedServiceBindingsV1>;

/** Integer priority for a connected-service profile: 0 is the default, larger integers are chosen first. */
export const ConnectedServiceProfilePrioritySchema = z
  .number()
  .int()
  .safe()
  .transform((value) => (value === 0 ? 0 : value));

export type ConnectedServiceProfilePriority = z.infer<typeof ConnectedServiceProfilePrioritySchema>;

/** Sparse map of non-zero profile priorities keyed by `encodeURIComponent(serviceId)/encodeURIComponent(profileId)`. */
export const ConnectedServicesProfilePriorityByKeySchema = z
  .unknown()
  .transform((raw): Record<string, number> => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      const parsed = ConnectedServiceProfilePrioritySchema.safeParse(value);
      if (parsed.success && parsed.data !== 0) {
        out[key] = parsed.data;
      }
    }
    return out;
  });

export type ConnectedServicesProfilePriorityByKey = Record<string, number>;

export function connectedServiceProfileSettingsKey(params: Readonly<{ serviceId: string; profileId: string }>): string {
  const serviceId = encodeURIComponent(String(params.serviceId).trim());
  const profileId = encodeURIComponent(String(params.profileId).trim());
  return `${serviceId}/${profileId}`;
}

function connectedServiceProfileLegacySettingsKey(params: Readonly<{ serviceId: string; profileId: string }>): string {
  return `${String(params.serviceId).trim()}/${String(params.profileId).trim()}`;
}

export function resolveConnectedServiceProfilePriority(params: Readonly<{
  prioritiesByKey: Readonly<Record<string, number | undefined>> | null | undefined;
  serviceId: string;
  profileId: string;
}>): number {
  if (!params.prioritiesByKey) return 0;
  const encodedKey = connectedServiceProfileSettingsKey(params);
  const raw = params.prioritiesByKey[encodedKey]
    ?? params.prioritiesByKey[connectedServiceProfileLegacySettingsKey(params)];
  const parsed = ConnectedServiceProfilePrioritySchema.safeParse(raw);
  return parsed.success ? parsed.data : 0;
}

export function setConnectedServiceProfilePriorityInRecord(params: Readonly<{
  prioritiesByKey: Readonly<Record<string, number | undefined>> | null | undefined;
  serviceId: string;
  profileId: string;
  priority: number;
}>): Record<string, number> {
  const next = ConnectedServicesProfilePriorityByKeySchema.parse(params.prioritiesByKey ?? {});
  const encodedKey = connectedServiceProfileSettingsKey(params);
  const legacyKey = connectedServiceProfileLegacySettingsKey(params);
  delete next[encodedKey];
  delete next[legacyKey];
  const normalized = ConnectedServiceProfilePrioritySchema.parse(params.priority);
  if (normalized !== 0) {
    next[encodedKey] = normalized;
  }
  return next;
}
