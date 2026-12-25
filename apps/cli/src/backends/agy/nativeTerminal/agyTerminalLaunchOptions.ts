import type { SpawnConfigOptionValue } from '@piggercode/protocol';

import {
  AGY_EFFORT_ORDER,
  hasAgyEffortSuffix,
  normalizeAgyReasoningEffort,
  planAgyModelRequest,
} from '@/backends/agy/models/agyModelEffort';
import {
  chosenConfigOptions,
  type TerminalLaunchOptionCheck,
  type TerminalLaunchOptions,
} from '@/terminal/nativeTerminal/terminalLaunchOptions';

/** What `planAgyNativeTerminalLaunch` would leave out of these choices. */
export const checkAgyTerminalLaunchOptions: TerminalLaunchOptionCheck = (options) => [
  ...(options.agentModeId ? [`Antigravity has no agent mode, so none called "${options.agentModeId}".`] : []),
  ...(options.launchProfile
    ? [`Antigravity runs on the Google logins added in PiggerCode and takes no launch profile, so not "${options.launchProfile}".`]
    : []),
  ...chosenConfigOptions(options.configOptionOverrides).flatMap(({ id, value }) => (
    id === 'reasoning_effort' ? effortReasons(options, value) : [`Antigravity has no option "${id}".`]
  )),
];

function effortReasons(options: TerminalLaunchOptions, value: SpawnConfigOptionValue): string[] {
  const { args } = planAgyModelRequest(options);
  if (args.some((arg) => arg.startsWith('--effort='))) return [];
  const level = `The thinking level "${String(value)}"`;
  if (!normalizeAgyReasoningEffort(value)) {
    return [`${level} is none that Antigravity has: ${AGY_EFFORT_ORDER.join(', ')}.`];
  }
  return options.modelId && hasAgyEffortSuffix(options.modelId)
    ? [`${level} does not go with the model "${options.modelId}", which names its level already.`]
    : [`${level} needs a model: name one with --model, or set the level inside Antigravity.`];
}
