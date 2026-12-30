import type { AgentModelDescriptor } from '@piggercode/agents';

import { createConnectedServiceCredentialApi } from '@/api/connectedServices/connectedServiceCredentialApi';
import type { ClaudeConnectedServiceBinding } from '@/backends/claude/connectedServices/claudeConnectedServiceIds';
import { logger } from '@/ui/logger';

import { readClaudeAccountRecord, type ResolveClaudeModelProbeTargetParams } from './resolveClaudeModelProbeTarget';

/**
 * The models of a third-party account: the one or two its owner entered. Its service is not asked, as most of them
 * have no list. Null when the account cannot be read.
 */
export async function listClaudeThirdPartyModels(
  params: ResolveClaudeModelProbeTargetParams & Readonly<{ binding: ClaudeConnectedServiceBinding }>,
): Promise<readonly AgentModelDescriptor[] | null> {
  const { serviceId, selection } = params.binding;
  if (!params.credentials || selection.kind !== 'profile') return null;
  try {
    const record = await readClaudeAccountRecord({
      serviceId,
      profileId: selection.profileId,
      credentials: params.credentials,
      api: (params.createCredentialApi ?? createConnectedServiceCredentialApi)(params.credentials),
    });
    const endpoint = record?.kind === 'token' ? record.token.endpoint : undefined;
    if (!endpoint) return null;
    const { model, smallModel, contextWindowTokens } = endpoint;
    return [
      { id: model, name: model, ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }) },
      ...(smallModel && smallModel !== model ? [{ id: smallModel, name: smallModel }] : []),
    ];
  } catch (error) {
    logger.warnFile(`[claude-models] Could not read the models of a third-party account: ${error instanceof Error ? error.message : 'unknown error'}`);
    return null;
  }
}
