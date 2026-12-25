export type ProviderPromptSubmissionRejectedBeforeEffectReason =
  | 'runtime_disposed_before_delivery'
  | 'provider_rejected_before_acceptance'
  | 'provider_unavailable_before_acceptance';

export class ProviderPromptSubmissionRejectedBeforeEffectError extends Error {
  readonly reason: ProviderPromptSubmissionRejectedBeforeEffectReason;
  override readonly cause: unknown;

  constructor(
    reason: ProviderPromptSubmissionRejectedBeforeEffectReason,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'ProviderPromptSubmissionRejectedBeforeEffectError';
    this.reason = reason;
    this.cause = cause;
  }
}
