import { getProviderCliInstallGuideUrl, getProviderCliRuntimeSpec, type AgentId } from '@piggercode/agents';

import type { AgentCoreConfig } from '@/agents/registry/registryCore';

export function buildCatalogProviderCliUiConfig(
  agentId: AgentId,
): AgentCoreConfig['cli'] {
  const runtimeSpec = getProviderCliRuntimeSpec(agentId);

  return {
    detectKey: runtimeSpec.binaryName,
    installGuideUrl: getProviderCliInstallGuideUrl(agentId) ?? runtimeSpec.docsUrl ?? undefined,
    spawnAgent: agentId,
  };
}
