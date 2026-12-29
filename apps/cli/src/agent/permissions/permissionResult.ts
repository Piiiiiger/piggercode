import type { StructuredQuestionAnswersV1 } from '@piggercode/protocol';

/**
 * Provider-neutral result returned by the canonical permission coordinator.
 *
 * Keep structured user answers and execution-policy amendments on this shared
 * boundary: both are produced by BasePermissionHandler and consumed by ACP
 * adapters without provider-specific recovery casts.
 */
export interface PermissionResult {
  decision: 'approved' | 'approved_for_session' | 'approved_execpolicy_amendment' | 'denied' | 'abort';
  execPolicyAmendment?: Readonly<{
    command: string[];
  }>;
  answers?: StructuredQuestionAnswersV1;
  /** With an approval: the input the tool is to run with in place of the one it was asked about. */
  updatedInput?: Readonly<Record<string, unknown>>;
  /** With a refusal: what the agent is told, where there is more to say than that it was refused. */
  reason?: string;
}
