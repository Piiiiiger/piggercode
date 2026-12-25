import { spawnSync } from 'node:child_process';

import type { AgentId } from '@piggercode/agents';
import { resolveWindowsCommandInvocation } from '@piggercode/cli-common/process';

import { requireProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';

export function passthroughProviderCliArgs(params: Readonly<{
  agentId: AgentId;
  providerArgs: readonly string[];
}>): void {
  const launch = requireProviderCliLaunchSpec(params.agentId);
  const invocation = resolveWindowsCommandInvocation({
    command: launch.command,
    args: [...launch.args, ...params.providerArgs],
    env: process.env,
    resolveCommandOnPath: false,
  });
  const result = spawnSync(invocation.command, invocation.args, {
    env: process.env,
    stdio: 'inherit',
    windowsHide: true,
    ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  });

  if (result.error) {
    throw result.error;
  }
  if (typeof result.status === 'number' && result.status !== 0) {
    process.exit(result.status);
  }
  if (result.signal) {
    process.exit(1);
  }
}
