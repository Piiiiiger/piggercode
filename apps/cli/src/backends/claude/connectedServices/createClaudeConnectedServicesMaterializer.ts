import { join } from 'node:path';
import type { ConnectedServicesProviderMaterializer } from '@/daemon/connectedServices/materialize/providerMaterializerTypes';
import { findByClaudeConnectedServiceId } from './claudeConnectedServiceIds';
import { materializeClaudeConnectedServiceSelection } from './materializeClaudeConnectedServiceSelection';

export function createClaudeConnectedServicesMaterializer(): ConnectedServicesProviderMaterializer {
  return async (params) => {
    const account = findByClaudeConnectedServiceId((serviceId) => {
      const record = params.recordsByServiceId.get(serviceId);
      return record ? { serviceId, record } : null;
    });
    if (!account) return null;
    const materialized = await materializeClaudeConnectedServiceSelection({
      activeServerDir: params.activeServerDir,
      probeConfigDir: params.materializationPurpose === 'probe' ? join(params.rootDir, 'claude-config') : undefined,
      serviceId: account.serviceId,
      record: account.record,
      fallbackProfileId: account.record.profileId,
      selection: params.selectionsByServiceId?.get(account.serviceId),
      processEnv: params.processEnv ?? process.env,
      accountSettings: params.accountSettings ?? null,
      sessionDirectory: params.sessionDirectory ?? null,
      vendorResumeId: params.vendorResumeId ?? null,
      candidatePersistedSessionFile: params.candidatePersistedSessionFile ?? null,
      sessionStateMode: params.sessionStateMode,
      validateGroupMutationCurrentness: params.validateGroupMutationCurrentness,
    });
    if (!materialized) return null;
    return {
      env: materialized.env,
      targetMaterializedRoot: materialized.targetMaterializedRoot,
      cleanupOnFailure: null,
      cleanupOnExit: null,
      diagnostics: materialized.diagnostics,
    };
  };
}
