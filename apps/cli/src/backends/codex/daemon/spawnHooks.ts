import { validateCodexAcpSpawnAvailability } from '@/backends/codex/acp/spawnAvailability';
import { resolveCodexAcpSpawn } from '@/backends/codex/acp/resolveCommand';
import type { DaemonSpawnHooks } from '@/daemon/spawnHooks';
import { validateProviderCliSpawn } from '@/runtime/managedTools/validateProviderCliSpawn';

export const codexDaemonSpawnHooks: DaemonSpawnHooks = {
  validateSpawn: async (runtimeSelection) => {
    // The runner launches the Codex CLI itself; refuse before any session exists when it is missing.
    if (runtimeSelection.experimentalCodexAcp !== true) {
      return await validateProviderCliSpawn({ agentId: 'codex', processEnv: runtimeSelection.environmentVariables ?? process.env });
    }

    let resolved: { command: string; args: string[] };
    try {
      resolved = resolveCodexAcpSpawn({ env: runtimeSelection.environmentVariables });
    } catch (error) {
      return {
        ok: false,
        reasonCode: 'codex_acp_unavailable',
        errorMessage: error instanceof Error
          ? error.message
          : 'Codex ACP is enabled, but the command could not be resolved.',
      };
    }

    const availability = validateCodexAcpSpawnAvailability(resolved, { env: runtimeSelection.environmentVariables });
    if (availability.ok) return { ok: true };

    if (resolved.command === 'codex-acp') {
      return {
        ok: false,
        reasonCode: 'codex_acp_unavailable',
        errorMessage:
          'Codex ACP is enabled, but codex-acp could not be resolved. Install codex-acp from the PiggerCode app (Machine details → Installables), add codex-acp to PATH, or disable the experiment.',
      };
    }

    return {
      ok: false,
      reasonCode: 'codex_acp_unavailable',
      errorMessage: `Codex ACP is enabled, but ${availability.errorMessage.toLowerCase()}`,
    };
  },
};
