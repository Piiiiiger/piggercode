import type { SessionUsageLimitRecoveryResumePromptModeV1 } from '@piggercode/protocol';

import type { ConnectedServiceRuntimeAuthRecoveryProjection } from './projection/connectedServiceRuntimeAuthRecoveryProjection';

/** The daemon's answer to a reported sign-in failure, as the reporting runtime reads it. */
export type ConnectedServiceRuntimeAuthFailureDaemonReport = Readonly<{
  handled: boolean;
  report: unknown | null;
  statusCode: string | null;
  statusMessage: string | null;
  resumePromptMode?: SessionUsageLimitRecoveryResumePromptModeV1;
  uxDiagnostic?: ConnectedServiceRuntimeAuthRecoveryProjection['uxDiagnostic'];
  projection?: ConnectedServiceRuntimeAuthRecoveryProjection;
  recoveryReceipt?: Readonly<{
    reportId: string;
    attemptId: string;
    transition: string;
    eventLocalId: string;
  }>;
}>;

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

/**
 * Whether the daemon report explicitly committed a disposition that supersedes
 * the caller's older recovery intent. Presentation/projection `handled` state is
 * deliberately irrelevant: it describes emitted UX, not durable settlement.
 */
export function isCommittedRuntimeAuthRecoveryDisposition(
  outcome: ConnectedServiceRuntimeAuthFailureDaemonReport,
): boolean {
  const receiptTransition = outcome.recoveryReceipt?.transition;
  if (receiptTransition === 'recovered' || receiptTransition === 'terminal') return true;

  const envelope = readRecord(outcome.report);
  if (envelope?.ok !== true) return false;
  const result = readRecord(envelope.result);
  if (!result) return false;
  if (result.status === 'recovery_action_required') return true;
  if (result.status !== 'switch_attempted') return false;
  const switchResult = readRecord(result.result);
  return switchResult?.status === 'switched' || switchResult?.status === 'observed_generation';
}
