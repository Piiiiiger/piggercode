import type {
  ConnectedServiceRuntimeFailureClassification,
} from '../types';
import type {
  SessionUsageLimitRecoveryResumePromptModeV1,
} from '@piggercode/protocol';

export type RuntimeAuthFailureReportOutboxAction = Readonly<{
  kind: 'open_url';
  url: string;
}>;

export type RuntimeAuthFailureReportOutboxRecoveryAction =
  | Readonly<{ kind: 'provider_state_sharing_required' }>
  | Readonly<{ kind: 'quota_recovery_required' }>;

export type RuntimeAuthFailureReportOutboxClassification = Readonly<
  Omit<ConnectedServiceRuntimeFailureClassification, 'rateLimits'> & { rateLimits: null }
>;

export type RuntimeAuthFailureReportOutboxItem = Readonly<{
  schemaVersion: 1;
  fileId: string;
  reportKey: string;
  reportId: string;
  sessionId: string;
  switchesThisTurn: number;
  resumePromptMode?: SessionUsageLimitRecoveryResumePromptModeV1;
  classification: RuntimeAuthFailureReportOutboxClassification;
  attemptCount: number;
  createdAtMs: number;
  updatedAtMs: number;
}>;
