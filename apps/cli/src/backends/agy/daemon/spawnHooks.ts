import { describeAgyLaunchRefusal } from '@/backends/agy/accounts/agyLaunchRefusal';
import { planAgyModelRequest } from '@/backends/agy/models/agyModelEffort';
import type { DaemonSpawnHooks } from '@/daemon/spawnHooks';
import { validateProviderCliSpawn } from '@/runtime/managedTools/validateProviderCliSpawn';

export const agyDaemonSpawnHooks: DaemonSpawnHooks = {
  // The runner launches agy itself; refuse before any session exists when it is missing, when no login can run one (the
  // runner would end before anyone sees why), or when none offers the model: agy would start on its default model and
  // say so only in its own log.
  validateSpawn: async ({ environmentVariables, newSession }) => {
    const cli = await validateProviderCliSpawn({ agentId: 'agy', processEnv: environmentVariables ?? process.env });
    if (!cli.ok) return cli;
    const { agyMachineAccounts } = await import('@/backends/agy/accounts/agyMachineAccounts');
    const { broker } = agyMachineAccounts();
    const refusal = await broker.launchRefusal();
    if (refusal) return { ok: false, errorMessage: describeAgyLaunchRefusal(refusal) };
    const requiredModelId = newSession ? planAgyModelRequest(newSession).requiredModelId : null;
    if (!requiredModelId || await broker.modelOffer(requiredModelId) !== 'not_offered') return cli;
    return {
      ok: false,
      errorMessage: `No Gemini account on this machine offers the model "${requiredModelId}". Choose another model, or add an account whose plan includes it under Accounts & usage.`,
    };
  },
};
