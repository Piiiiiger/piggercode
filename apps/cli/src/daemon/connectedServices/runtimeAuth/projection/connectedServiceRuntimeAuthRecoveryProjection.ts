import {
  CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES,
  ConnectedServiceIdSchema,
  isConnectedServiceRuntimeAuthRecoveryCancellation,
  type ConnectedServiceUxDiagnosticV1,
  type TranscriptRawAgentEventV1,
} from '@piggercode/protocol';

import { buildConnectedServiceUxDiagnostic } from '../../diagnostics/connectedServiceUxDiagnostics';
import type { ConnectedServiceRuntimeFailureClassification } from '../types';

export type ConnectedServiceRuntimeAuthRecoveryTranscriptEventV1 = Extract<
  TranscriptRawAgentEventV1,
  { type: 'connected-service-runtime-auth-recovery' }
>;

export type ConnectedServiceRuntimeAuthRecoveryProjection = Readonly<{
  handled: boolean;
  statusCode: string | null;
  statusMessage: string | null;
  uxDiagnostic?: ConnectedServiceUxDiagnosticV1;
  transcriptEvent?: ConnectedServiceRuntimeAuthRecoveryTranscriptEventV1;
  nextRetryAtMs?: number | null;
  terminal?: boolean;
}>;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return isRecord(value) ? value : null;
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null;
}

function readPositiveNumber(value: unknown): number | null {
  const number = readNumber(value);
  return number !== null && number > 0 ? number : null;
}

function readNonNegativeNumber(value: unknown): number | null {
  const number = readNumber(value);
  return number !== null && number >= 0 ? number : null;
}

function readString(value: unknown): string | null {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return normalized.length > 0 ? normalized : null;
}

function normalizeTranscriptServiceId(
  value: string,
): ConnectedServiceRuntimeAuthRecoveryTranscriptEventV1['serviceId'] | null {
  const parsed = ConnectedServiceIdSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function buildRuntimeAuthRecoveryScheduledUxDiagnostic(input: Readonly<{
  classification: ConnectedServiceRuntimeFailureClassification;
  nextRetryAtMs?: number | null;
  reason?: string | null;
}>): ConnectedServiceUxDiagnosticV1 {
  return buildConnectedServiceUxDiagnostic({
    code: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.recoveryRetryScheduled,
    failurePhase: 'runtime_auth_recovery',
    source: 'runtime_auth_recovery',
    serviceId: input.classification.serviceId,
    profileId: input.classification.profileId,
    groupId: input.classification.groupId,
    retryable: true,
    diagnostics: {
      runtimeFailureKind: input.classification.kind,
      classificationSource: input.classification.source,
      ...(input.reason ? { reason: input.reason } : {}),
      ...(typeof input.nextRetryAtMs === 'number' && Number.isFinite(input.nextRetryAtMs)
        ? { nextRetryAtMs: Math.max(0, Math.trunc(input.nextRetryAtMs)) }
        : {}),
    },
  });
}

export function buildRuntimeAuthRecoveryTranscriptEvent(input: Readonly<{
  status: ConnectedServiceRuntimeAuthRecoveryTranscriptEventV1['status'];
  classification: ConnectedServiceRuntimeFailureClassification;
  uxDiagnostic?: ConnectedServiceUxDiagnosticV1;
  attempt?: number | null;
  nextRetryAtMs?: number | null;
  terminal?: boolean;
  reason?: string | null;
}>): ConnectedServiceRuntimeAuthRecoveryTranscriptEventV1 | null {
  const serviceId = normalizeTranscriptServiceId(input.classification.serviceId);
  if (!serviceId) return null;
  return {
    type: 'connected-service-runtime-auth-recovery',
    status: input.status,
    serviceId,
    ...(input.classification.profileId ? { profileId: input.classification.profileId } : {}),
    ...(input.classification.groupId ? { groupId: input.classification.groupId } : {}),
    ...(input.attempt ? { attempt: input.attempt } : {}),
    ...(input.nextRetryAtMs === undefined ? {} : { nextRetryAtMs: input.nextRetryAtMs }),
    ...(input.terminal === undefined ? {} : { terminal: input.terminal }),
    ...(input.uxDiagnostic ? { diagnostic: input.uxDiagnostic } : {}),
    ...(input.reason ? { reason: input.reason } : {}),
  };
}

export function buildRuntimeAuthRecoveryScheduledResult(input: Readonly<{
  classification: ConnectedServiceRuntimeFailureClassification;
  recovery: unknown;
  originalResult?: unknown;
}>): Readonly<{
  status: 'recovery_retry_scheduled';
  recovery: unknown;
  originalResult?: unknown;
  uxDiagnostic: ConnectedServiceUxDiagnosticV1;
  transcriptEvent?: ConnectedServiceRuntimeAuthRecoveryTranscriptEventV1;
}> {
  const recovery = readRecord(input.recovery);
  const nextRetryAtMs = readNonNegativeNumber(recovery?.nextRetryAtMs);
  const attempt = readPositiveNumber(recovery?.attemptCount);
  const uxDiagnostic = buildRuntimeAuthRecoveryScheduledUxDiagnostic({
    classification: input.classification,
    nextRetryAtMs,
  });
  const transcriptEvent = buildRuntimeAuthRecoveryTranscriptEvent({
    status: 'retry_scheduled',
    classification: input.classification,
    uxDiagnostic,
    attempt,
    nextRetryAtMs,
    terminal: false,
  });
  return {
    status: 'recovery_retry_scheduled',
    recovery: input.recovery,
    ...(input.originalResult === undefined ? {} : { originalResult: input.originalResult }),
    uxDiagnostic,
    ...(transcriptEvent ? { transcriptEvent } : {}),
  };
}

function readRecoveryTerminalResultStatus(recovery: Readonly<Record<string, unknown>> | null):
  | 'recovery_dead_lettered'
  | 'recovery_cancelled'
  | 'recovery_terminal' {
  if (recovery?.status === 'exhausted') return 'recovery_dead_lettered';
  if (recovery?.status === 'cancelled' && isConnectedServiceRuntimeAuthRecoveryCancellation(readString(recovery.terminalReason))) {
    return 'recovery_cancelled';
  }
  return 'recovery_terminal';
}

export function buildRuntimeAuthRecoveryTerminalResult(input: Readonly<{
  classification: ConnectedServiceRuntimeFailureClassification;
  recovery: unknown;
  originalResult?: unknown;
}>): Readonly<{
  status: 'recovery_dead_lettered' | 'recovery_cancelled' | 'recovery_terminal';
  recovery: unknown;
  originalResult?: unknown;
  uxDiagnostic?: ConnectedServiceUxDiagnosticV1;
  terminal: true;
}> {
  const recovery = readRecord(input.recovery);
  const resultStatus = readRecoveryTerminalResultStatus(recovery);
  const reason = readString(recovery?.lastError) ?? readString(recovery?.status);
  const attempt = readPositiveNumber(recovery?.attemptCount);
  const uxDiagnostic = resultStatus === 'recovery_dead_lettered'
    ? buildConnectedServiceUxDiagnostic({
      code: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.recoveryDeadLettered,
      failurePhase: 'runtime_auth_recovery',
      source: 'runtime_auth_recovery',
      serviceId: input.classification.serviceId,
      profileId: input.classification.profileId,
      groupId: input.classification.groupId,
      retryable: true,
      diagnostics: {
        runtimeFailureKind: input.classification.kind,
        classificationSource: input.classification.source,
        ...(reason ? { reason } : {}),
        ...(attempt ? { attemptCount: attempt } : {}),
      },
    })
    : undefined;
  return {
    status: resultStatus,
    recovery: input.recovery,
    ...(input.originalResult === undefined ? {} : { originalResult: input.originalResult }),
    ...(uxDiagnostic ? { uxDiagnostic } : {}),
    terminal: true,
  };
}
