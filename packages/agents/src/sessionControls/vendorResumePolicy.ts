import {
  buildBackendTargetKey,
  type BackendTargetRefV1,
} from '@piggercode/protocol';
import { AGENT_IDS, type AgentCore, type AgentId } from '../types.js';
import { AGENTS_CORE } from '../manifest.js';
import { isCodexVendorResumeBackendEnabled } from '../providerSettings/definitions/codex.js';
import { resolveCodexSessionBackendMode } from './providerSessionBackends.js';
import { readSessionMetadataRuntimeDescriptor } from './agentRuntimeDescriptor.js';
import { resolveAgentIdFromSessionMetadata } from '../resolveAgentIdFromSessionMetadata.js';

export type VendorResumeEligibilityReasonCode =
  | 'agent_unsupported'
  | 'vendor_resume_id_missing'
  | 'experimental_disabled'
  | 'backend_disabled_by_account_settings';

export type VendorResumeEligibility =
  | Readonly<{ eligible: true; vendorResumeId: string }>
  | Readonly<{ eligible: false; reasonCode: VendorResumeEligibilityReasonCode }>;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isBackendDisabledByAccountSettings(agentId: AgentId, accountSettings: Record<string, unknown> | null): boolean {
  const backendEnabledByTargetKey = accountSettings?.backendEnabledByTargetKey;
  const backendEnabledByTargetKeyRecord = asRecord(backendEnabledByTargetKey);
  if (!backendEnabledByTargetKeyRecord) return false;
  return backendEnabledByTargetKeyRecord[buildBackendTargetKey({ kind: 'builtInAgent', agentId })] === false;
}

export function resolveVendorResumeIdFromSessionMetadata(agentId: AgentId, metadata: unknown): string | null {
  const record = asRecord(metadata);
  if (!record) return null;

  if (agentId === 'codex') {
    const runtimeDescriptor = readSessionMetadataRuntimeDescriptor(record, 'codex');
    if (runtimeDescriptor?.vendorSessionId) return runtimeDescriptor.vendorSessionId;
  }

  const resume = AGENTS_CORE[agentId]?.resume;
  const field = resume && 'vendorResumeIdField' in resume ? resume.vendorResumeIdField ?? null : null;
  if (!field) return null;

  const raw = record[field];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed;
}

/**
 * Resolves the provider-owned session identifier for an exact backend target.
 *
 * Rejects metadata that resolves to another Agent, preventing a stale flat
 * identifier from crossing runtimes.
 */
export function resolveProviderSessionIdForBackendTarget(
  target: BackendTargetRefV1,
  metadata: unknown,
): string | null {
  const record = asRecord(metadata);
  if (!record) return null;

  const resolvedAgentId = resolveAgentIdFromSessionMetadata(record);
  if (resolvedAgentId && resolvedAgentId !== target.agentId) return null;
  if (!(AGENT_IDS as readonly string[]).includes(target.agentId)) return null;
  return resolveVendorResumeIdFromSessionMetadata(target.agentId as AgentId, record);
}

export function evaluateVendorResumeEligibility(input: Readonly<{
  agentId: AgentId;
  metadata: unknown;
  accountSettings?: Record<string, unknown> | null;
}>): VendorResumeEligibility {
  const accountSettings = asRecord(input.accountSettings) ?? null;

  if (isBackendDisabledByAccountSettings(input.agentId, accountSettings)) {
    return { eligible: false, reasonCode: 'backend_disabled_by_account_settings' };
  }

  const resumeConfig: AgentCore['resume'] | undefined = AGENTS_CORE[input.agentId]?.resume;
  if (!resumeConfig || resumeConfig.vendorResume === 'unsupported') {
    return { eligible: false, reasonCode: 'agent_unsupported' };
  }

  if (resumeConfig.vendorResume === 'experimental') {
    const experimentalResumePolicy = 'experimentalResumePolicy' in resumeConfig
      ? resumeConfig.experimentalResumePolicy
      : undefined;

    if (experimentalResumePolicy === 'runtime_checked') {
      const vendorResumeId = resolveVendorResumeIdFromSessionMetadata(input.agentId, input.metadata);
      if (!vendorResumeId) {
        return { eligible: false, reasonCode: 'vendor_resume_id_missing' };
      }
      return { eligible: true, vendorResumeId };
    }

    // Codex vendor-resume is currently available through the supported richer backend modes.
    if (input.agentId === 'codex') {
      const codexBackendMode = resolveCodexSessionBackendMode({
        metadata: input.metadata,
        accountSettings,
      });
      if (!isCodexVendorResumeBackendEnabled(codexBackendMode ? { codexBackendMode } : {})) {
        return { eligible: false, reasonCode: 'experimental_disabled' };
      }
    } else {
      return { eligible: false, reasonCode: 'experimental_disabled' };
    }
  }

  const vendorResumeId = resolveVendorResumeIdFromSessionMetadata(input.agentId, input.metadata);
  if (!vendorResumeId) {
    return { eligible: false, reasonCode: 'vendor_resume_id_missing' };
  }

  return { eligible: true, vendorResumeId };
}
