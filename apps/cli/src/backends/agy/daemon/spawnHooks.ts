import { planAgyModelRequest } from '@/backends/agy/models/agyModelEffort';
import type { DaemonSpawnHooks } from '@/daemon/spawnHooks';
import { validateProviderCliSpawn } from '@/runtime/managedTools/validateProviderCliSpawn';

export const agyDaemonSpawnHooks: DaemonSpawnHooks = {
  nativeTerminalPresentation: { kind: 'runner', startingMode: 'local' },
  // The runner launches agy itself; refuse before any session exists when it is missing, or when no login offers the
  // model: agy would start on its default model and say so only in its own log.
  validateSpawn: async ({ environmentVariables, newSession }) => {
    const cli = await validateProviderCliSpawn({ agentId: 'agy', processEnv: environmentVariables ?? process.env });
    const requiredModelId = newSession ? planAgyModelRequest(newSession).requiredModelId : null;
    if (!cli.ok || !requiredModelId) return cli;
    const { agyMachineAccounts } = await import('@/backends/agy/accounts/agyMachineAccounts');
    if (await agyMachineAccounts().broker.modelOffer(requiredModelId) !== 'not_offered') return cli;
    return {
      ok: false,
      errorMessage: `No Gemini account on this machine offers the model "${requiredModelId}". Choose another model, or add an account whose plan includes it under Accounts & usage.`,
    };
  },
};
