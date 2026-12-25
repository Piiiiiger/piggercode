import type { DaemonSpawnHooks } from '@/daemon/spawnHooks';
import { validateProviderCliSpawn } from '@/runtime/managedTools/validateProviderCliSpawn';
import { resolveClaudeConfigDirEnvOverlay } from '@/backends/claude/utils/resolveClaudeConfigDirEnvOverlay';
import { resolveClaudeExternalSandboxEnv } from '@/backends/claude/spawn/resolveClaudeExternalSandboxEnv';

export const claudeDaemonSpawnHooks: DaemonSpawnHooks = {
  validateSpawn: async ({ environmentVariables }) => validateProviderCliSpawn({ agentId: 'claude', processEnv: environmentVariables }),
  buildExtraEnvForChild: () => {
    return {
      ...resolveClaudeConfigDirEnvOverlay(process.env),
      ...resolveClaudeExternalSandboxEnv(process.env),
    };
  },
};
