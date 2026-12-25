import type { SpawnConfigOptionValue } from '@piggercode/protocol';

import {
  CLAUDE_EFFORT_LEVELS,
  isCuratedClaudeModelId,
  resolveClaudeEffectiveEffortForModel,
  resolveClaudeEffortLevelsForModel,
  resolveClaudeUltracodeLaunchSetting,
} from '@/backends/claude/utils/claudeEffort';
import { resolveClaudeSdkPermissionModeFromEnhancedMode } from '@/backends/claude/utils/permissionMode';
import {
  chosenConfigOptions,
  type TerminalLaunchOptionCheck,
  type TerminalLaunchOptions,
} from '@/terminal/nativeTerminal/terminalLaunchOptions';

/** What `planClaudeNativeTerminalLaunch` would leave out of these choices. */
export const checkClaudeTerminalLaunchOptions: TerminalLaunchOptionCheck = (options) => [
  ...agentModeReasons(options),
  ...chosenConfigOptions(options.configOptionOverrides).flatMap(({ id, value }) => {
    if (id === 'reasoning_effort') return effortReasons(options.modelId, value);
    if (id === 'ultracode') return ultracodeReasons(options.modelId, value);
    return [`Claude has no option "${id}".`];
  }),
];

function agentModeReasons({ agentModeId, typedPermissionMode }: TerminalLaunchOptions): string[] {
  if (!agentModeId) return [];
  if (agentModeId !== 'plan') return [`Claude has no agent mode "${agentModeId}", only "plan".`];
  if (!typedPermissionMode) return [];
  const planned = resolveClaudeSdkPermissionModeFromEnhancedMode({ permissionMode: typedPermissionMode, agentModeId });
  return planned === resolveClaudeSdkPermissionModeFromEnhancedMode({ permissionMode: typedPermissionMode })
    ? []
    : [`The agent mode "plan" would replace the permission mode "${typedPermissionMode}": choose one of the two.`];
}

function effortReasons(modelId: string | null, value: SpawnConfigOptionValue): string[] {
  if (resolveClaudeEffectiveEffortForModel({ modelId, effort: value }) === String(value).trim().toLowerCase()) return [];
  const level = `The thinking level "${String(value)}"`;
  const model = readChosenModel(modelId);
  if (!model) return [`${level} needs a model: name one with --model, or set the level inside Claude.`];
  if (!CLAUDE_EFFORT_LEVELS.some((known) => known === String(value).trim().toLowerCase())) {
    return [`${level} is none that Claude has: ${CLAUDE_EFFORT_LEVELS.join(', ')}.`];
  }
  if (!isCuratedClaudeModelId(model)) return [unlistedModelReason(model, 'thinking levels')];
  const levels = resolveClaudeEffortLevelsForModel(model, undefined);
  return levels.length === 0
    ? [`The model "${model}" has no thinking levels.`]
    : [`${level} is none that the model "${model}" has: ${levels.join(', ')}.`];
}

function ultracodeReasons(modelId: string | null, value: SpawnConfigOptionValue): string[] {
  if (resolveClaudeUltracodeLaunchSetting({ modelId, ultracode: value }) !== null) return [];
  if (!['true', 'false'].includes(String(value).trim().toLowerCase())) {
    return [`Ultracode is either on or off (true or false), not "${String(value)}".`];
  }
  const model = readChosenModel(modelId);
  if (!model) return ['Ultracode needs a model: name one with --model, or switch it on inside Claude.'];
  return isCuratedClaudeModelId(model)
    ? [`The model "${model}" has no Ultracode.`]
    : [unlistedModelReason(model, 'Ultracode')];
}

function readChosenModel(modelId: string | null): string | null {
  const model = modelId?.trim() ?? '';
  return model && model.toLowerCase() !== 'default' ? model : null;
}

/** Only the session itself can ask what such a model has, with the account it runs on. */
function unlistedModelReason(model: string, what: string): string {
  return `PiggerCode does not know whether the model "${model}" has ${what}: start without, and choose inside Claude.`;
}
