import { z } from 'zod';

import { BackendTargetRefSchema } from './backendTargets/backendTargetRef.js';
import { ConnectedServiceBindingsV1Schema } from './connect/connectedServiceBindings.js';
import { AcpConfigOptionOverridesV1Schema } from './sessionMetadata/metadataOverridesV1.js';
import { ExecutionRunRequestedConfigurationSchema } from './executionRunRequestedConfiguration.js';

/** What a run can be started for. */
export const ExecutionRunStartIntentSchema = z.enum(['review', 'plan', 'delegate']);
export type ExecutionRunStartIntent = z.infer<typeof ExecutionRunStartIntentSchema>;

/**
 * What a run that is read back can be for. Programs up to CLI 0.3.88 also started `voice_agent` and
 * `memory_hints` runs; the public states and markers they leave behind stay readable.
 */
export const ExecutionRunIntentSchema = z.enum([
  ...ExecutionRunStartIntentSchema.options,
  'voice_agent',
  'memory_hints',
]);
export type ExecutionRunIntent = z.infer<typeof ExecutionRunIntentSchema>;

export const ExecutionRunRetentionPolicySchema = z.enum(['ephemeral', 'resumable']);
export type ExecutionRunRetentionPolicy = z.infer<typeof ExecutionRunRetentionPolicySchema>;

export const ExecutionRunClassSchema = z.enum(['bounded', 'long_lived']);
export type ExecutionRunClass = z.infer<typeof ExecutionRunClassSchema>;

export const ExecutionRunIoModeSchema = z.enum(['request_response', 'streaming']);
export type ExecutionRunIoMode = z.infer<typeof ExecutionRunIoModeSchema>;

export function normalizeLegacyExecutionRunBackendTargetInput(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  const record = value as Record<string, unknown>;
  if (record.backendTarget !== undefined) {
    return value;
  }
  const legacyBackendId = typeof record.backendId === 'string' ? record.backendId.trim() : '';
  if (!legacyBackendId) {
    return value;
  }
  return {
    ...record,
    backendTarget: {
      kind: 'builtInAgent',
      agentId: legacyBackendId,
    },
  };
}

const ExecutionRunResumeHandleVendorSessionV1SchemaCore = z.object({
  kind: z.literal('vendor_session.v1'),
  backendTarget: BackendTargetRefSchema,
  vendorSessionId: z.string().min(1),
}).passthrough();
/** What a run can be started on: a session of the agent itself. */
export const ExecutionRunStartResumeHandleSchema = z.preprocess(
  normalizeLegacyExecutionRunBackendTargetInput,
  ExecutionRunResumeHandleVendorSessionV1SchemaCore,
);
export type ExecutionRunStartResumeHandle = z.infer<typeof ExecutionRunStartResumeHandleSchema>;

const ExecutionRunResumeHandleVoiceAgentSessionsV1SchemaCore = z.object({
  kind: z.literal('voice_agent_sessions.v1'),
  backendTarget: BackendTargetRefSchema,
  chatVendorSessionId: z.string().min(1),
  commitVendorSessionId: z.string().min(1),
}).passthrough();

const ExecutionRunResumeHandleSchemaCore = z.discriminatedUnion('kind', [
  ExecutionRunResumeHandleVendorSessionV1SchemaCore,
  ExecutionRunResumeHandleVoiceAgentSessionsV1SchemaCore,
]);
/** What a run that is read back can hold; the second kind only comes from an old `voice_agent` run. */
export const ExecutionRunResumeHandleSchema = z.preprocess(
  normalizeLegacyExecutionRunBackendTargetInput,
  ExecutionRunResumeHandleSchemaCore,
);
export type ExecutionRunResumeHandle = z.infer<typeof ExecutionRunResumeHandleSchema>;

export const ExecutionRunDisplaySchema = z.object({
  /**
   * Optional user-facing label/title for the run (used for future group chat + participant labeling).
   */
  title: z.string().min(1).max(200).optional(),
  /**
   * Optional short participant label (e.g. "Reviewer A") for merged/group views.
   */
  participantLabel: z.string().min(1).max(80).optional(),
  /**
   * Optional group ID used to render multiple runs as a logical "group chat" in UI.
   */
  groupId: z.string().min(1).max(120).optional(),
}).passthrough();
export type ExecutionRunDisplay = z.infer<typeof ExecutionRunDisplaySchema>;

export const ExecutionRunLaunchOriginSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('session'),
    sessionId: z.string().min(1),
  }).strict(),
  z.object({
    kind: z.literal('external'),
    source: z.enum(['cli', 'mcp', 'action']).optional(),
  }).strict(),
]);
export type ExecutionRunLaunchOrigin = z.infer<typeof ExecutionRunLaunchOriginSchema>;

export const ExecutionRunStartRequestSchema = z.object({
  /**
   * Stable caller-owned identity for one retryable start attempt. Hosts use it only for exact
   * reconciliation/idempotency; it is not launch provenance and is never shown as user-facing state.
   */
  startRequestId: z.string().trim().min(1).max(1000).optional(),
  intent: ExecutionRunStartIntentSchema,
  backendTarget: BackendTargetRefSchema,
  instructions: z.string().optional(),
  display: ExecutionRunDisplaySchema.optional(),
  launchOrigin: ExecutionRunLaunchOriginSchema.optional(),
  permissionMode: z.string().min(1),
  retentionPolicy: ExecutionRunRetentionPolicySchema,
  runClass: ExecutionRunClassSchema,
  ioMode: ExecutionRunIoModeSchema,
  /**
   * Optional model selection for the run's backend, using the SAME canonical shape as session
   * spawn (`session.spawn_new`'s `modelId`). Threaded to the spawned backend exactly like a
   * session spawn's model. Omit to use the backend's default model.
   */
  modelId: z.string().min(1).optional(),
  /**
   * Optional per-run config-option overrides using the SAME canonical vocabulary as session spawn
   * (`sessionConfigOptionOverrides`). Reasoning effort is the `reasoning_effort` option here. The
   * agent-friendly `configOptions` shorthand is normalized/merged into this canonical shape at the
   * action boundary. Omit to keep the backend's configured defaults.
   */
  sessionConfigOptionOverrides: AcpConfigOptionOverridesV1Schema.optional(),
  resumeHandle: ExecutionRunStartResumeHandleSchema.nullable().optional(),
  /**
   * Optional per-target connected-services selection for the run (profile|group per serviceId).
   * Absent means the run defaults exactly like session spawn defaulting (account defaults). Null is
   * the explicit all-services native opt-out produced by the agent-friendly `"native"` shorthand.
   */
  connectedServices: ConnectedServiceBindingsV1Schema.nullable().optional(),
  /**
   * Bare per-service default tokens (RO-F5): serviceIds asking for their STORED account default. Set by
   * the action boundary alongside `connectedServices` so the run-start owner resolves each named
   * service's stored default and merges it UNDER explicit pins. Mixed bare+explicit thus resolves
   * instead of failing closed. Missing stored default fails closed at the run-start owner.
   */
  connectedServicesDefaultServiceIds: z.array(z.string()).optional(),
  /** Explicit per-run override for the account completion-notification default. */
  notifyParentOnCompletion: z.boolean().optional(),
}).passthrough();
export type ExecutionRunStartRequest = z.infer<typeof ExecutionRunStartRequestSchema>;

export const ExecutionRunStartResponseSchema = z.object({
  runId: z.string().min(1),
  callId: z.string().min(1),
  sidechainId: z.string().min(1),
  requestedConfiguration: ExecutionRunRequestedConfigurationSchema.optional(),
}).passthrough();
export type ExecutionRunStartResponse = z.infer<typeof ExecutionRunStartResponseSchema>;
