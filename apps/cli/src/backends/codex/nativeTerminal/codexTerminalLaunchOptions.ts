import {
  buildAcpConfigOptionOverridesV1FromConfigOptions,
  readSpawnConfigOptionOverrideValue,
  type AcpConfigOptionOverridesV1,
} from '@piggercode/protocol';

import { resolveCodexCliPermissionArgs } from '@/backends/codex/utils/permissionModePolicy';
import type { NativeTerminalControls } from '@/terminal/nativeTerminal/runNativeTerminal';
import { chosenConfigOptions, type TerminalLaunchOptionCheck } from '@/terminal/nativeTerminal/terminalLaunchOptions';

/** A new session's choices as Codex' own flags. */
export function codexTerminalControlArgs(controls: NativeTerminalControls): string[] {
  return [
    ...(controls.modelId ? ['--model', controls.modelId] : []),
    ...resolveCodexCliPermissionArgs(controls.permissionMode ?? 'default'),
    ...configOptionArgs(controls.configOptionOverrides),
  ];
}

function configOptionArgs(overrides: AcpConfigOptionOverridesV1 | null): string[] {
  const args: string[] = [];
  const reasoningEffort = readSpawnConfigOptionOverrideValue(overrides, 'reasoning_effort');
  if (typeof reasoningEffort === 'string' && reasoningEffort.trim()) {
    args.push('-c', `model_reasoning_effort=${JSON.stringify(reasoningEffort.trim())}`);
  }
  if (readSpawnConfigOptionOverrideValue(overrides, 'service_tier') === 'fast') {
    args.push('-c', 'service_tier="fast"');
  }
  return args;
}

/** What `codexTerminalControlArgs` would leave out of these choices: an agent mode, and an option that gives no flag. */
export const checkCodexTerminalLaunchOptions: TerminalLaunchOptionCheck = (options) => [
  ...(options.agentModeId ? [`Codex has no agent mode, so none called "${options.agentModeId}".`] : []),
  ...chosenConfigOptions(options.configOptionOverrides).flatMap(({ id, value }) => {
    const flags = configOptionArgs(buildAcpConfigOptionOverridesV1FromConfigOptions({ configOptions: { [id]: value } }));
    if (flags.length > 0) return [];
    if (id === 'service_tier') return [`Codex takes only the speed (service_tier) "fast", not "${String(value)}".`];
    if (id === 'reasoning_effort') return [`Codex has no thinking level "${String(value)}".`];
    return [`Codex has no option "${id}".`];
  }),
];
