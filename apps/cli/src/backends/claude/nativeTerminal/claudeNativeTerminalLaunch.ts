import { readSpawnConfigOptionOverrideValue } from '@piggercode/protocol';

import {
  claudeModelsHaveThinkingLevels,
  resolveClaudeLaunchModelId,
  type ClaudeModelNames,
} from '@/backends/claude/models/claudeLaunchModel';
import { resolveClaudeEffectiveEffortForModel, resolveClaudeUltracodeLaunchSetting } from '@/backends/claude/utils/claudeEffort';
import { resolveClaudeSdkPermissionModeFromEnhancedMode } from '@/backends/claude/utils/permissionMode';
import type { NativeTerminalControls } from '@/terminal/nativeTerminal/runNativeTerminal';

import type { ClaudeReplyChoices } from './claudeTranscriptReplyChoices';

export type ClaudeNativeTerminalLaunch = Readonly<{
  /** The Claude conversation this terminal runs; stored as the session's `claudeSessionId`. */
  claudeSessionId: string;
  /** Everything PiggerCode passes to `claude`: the renderer, the conversation, the screen's choices and the first prompt. */
  args: readonly string[];
}>;

/**
 * Claude Code's fullscreen renderer, given as a flag. A running `claude` switches renderer when `tui` changes in a
 * settings file, and a session switched out of the fullscreen renderer that way stays blank or cut off until claude
 * restarts (2026-11-11: every terminal started before `~/.claude/settings.json` got `"tui": "default"`). A flag
 * outranks the settings files, so no later edit reaches a running terminal. Fullscreen rather than default: each
 * device views a session through its own tmux client, and the window takes the size of the device in use; the
 * fullscreen renderer draws its screen anew at every size, while the default one reflows what it printed into
 * broken, repeated lines (2026-11-14, phone and computer open at once).
 * Claude reads one `--settings` flag, so Ultracode, when chosen on or off, and the account's subagent limit go in the
 * same one.
 */
export type ClaudeNativeTerminalAuditLaunchConfig = Readonly<{
  mcpConfigFilePath: string;
  promptFilePath: string;
  claudeHookCommand: string;
  httpAuditUrl: string;
}>;

/**
 * The account's limit on subagents running at once (null: Claude's own). Claude Code 2.1.217 and later reads the number
 * from this variable and ignores a 0 there, so 0 takes away what starts them: the Agent tool and workflows. Ultracode
 * chosen for the session is the choice to have many agents at work; Claude exempts it from the number, and 0 leaves it
 * alone as well.
 */
function claudeSubagentSettings(limit: number | null, ultracode: boolean | null): Record<string, unknown> {
  if (limit === null) return {};
  if (limit > 0) return { env: { CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: String(limit) } };
  return ultracode === true ? {} : { permissions: { deny: ['Agent'] }, disableWorkflows: true };
}

function claudeSettingsArgs(
  ultracode: boolean | null,
  subagentLimit: number | null,
  statusLineCommand?: string | null,
  auditHookCommand?: string | null,
): string[] {
  const hookCommand = auditHookCommand?.trim() || null;
  const settings: Record<string, unknown> = {
    tui: 'fullscreen',
    ...(ultracode !== null ? { ultracode } : {}),
    ...claudeSubagentSettings(subagentLimit, ultracode),
    ...(statusLineCommand
      ? {
          statusLine: {
            type: 'command',
            command: statusLineCommand,
            padding: 0,
            refreshInterval: 15,
          },
        }
      : {}),
    ...(hookCommand
      ? {
          hooks: {
            UserPromptSubmit: [
              {
                hooks: [
                  {
                    type: 'command',
                    command: hookCommand,
                  },
                ],
              },
            ],
          },
        }
      : {}),
  };
  return ['--settings', JSON.stringify(settings)];
}

/** The effort tiers the Anthropic Models API reported for one model (`resolveClaudeReportedEffortLevels`). */
export type ClaudeReportedEffortLevels = Readonly<{ modelId: string; levels: readonly string[] }>;

/**
 * What a 「终端」 session asks `claude` for. A conversation with a transcript is resumed; one that
 * has none yet (Claude writes it with the first message) starts again under the same id, so reopening
 * a terminal that was closed before anyone typed does not fail on "no conversation found".
 * A resumed conversation goes on with the model and thinking level it last answered with
 * (`lastReplyChoices`), unless the request chose others. A level goes only with the model it was used
 * with, and a model only to a service that knows it (`resolveClaudeLaunchModelId`): claude's own
 * `--resume` asks for the conversation's model whichever service is behind the account by then.
 */
export function planClaudeNativeTerminalLaunch(params: Readonly<{
  resumeClaudeSessionId: string | null;
  /** Typed in the new-session screen; after `--` so text that starts with a dash stays text. */
  firstPrompt: string | null;
  controls: NativeTerminalControls;
  transcriptExists: (claudeSessionId: string) => boolean;
  /** The model and thinking level the conversation to resume last answered with, when known. */
  lastReplyChoices?: ClaudeReplyChoices | null;
  /** The names for models the service behind the account knows; Anthropic's when left out. */
  modelNames?: ClaudeModelNames;
  /** The names of the service the session began on, which `controls` were chosen for; the same when left out. */
  startModelNames?: ClaudeModelNames;
  /**
   * The tiers reported for the model this launch runs, the only evidence of what a model PiggerCode
   * does not list supports; tiers reported for another model are ignored.
   */
  reportedEffortLevels?: ClaudeReportedEffortLevels | null;
  newClaudeSessionId: () => string;
  /** The most subagents the account lets run at once; null (or nothing) leaves that to Claude, 0 turns them off. */
  subagentLimit?: number | null;
  statusLineCommand?: string | null;
  appendSystemPrompt?: string | null;
  audit?: ClaudeNativeTerminalAuditLaunchConfig | null;
}>): ClaudeNativeTerminalLaunch {
  const resume = params.resumeClaudeSessionId?.trim() ?? '';
  const resuming = resume !== '' && params.transcriptExists(resume);
  const lastReply = resuming ? params.lastReplyChoices ?? null : null;
  const modelNames = params.modelNames ?? { of: 'anthropic' };
  const modelId = resolveClaudeLaunchModelId({
    names: modelNames,
    chosen: params.controls.modelId,
    chosenFor: params.startModelNames,
    lastReply: lastReply?.modelId ?? null,
  });
  const chosenOptions = claudeModelsHaveThinkingLevels(modelNames) ? params.controls.configOptionOverrides : null;
  const lastEffort = claudeModelsHaveThinkingLevels(modelNames) && lastReply?.modelId === modelId ? lastReply?.effort : null;
  const effort = readSpawnConfigOptionOverrideValue(chosenOptions, 'reasoning_effort') ?? lastEffort ?? null;
  const supportedLevels = params.reportedEffortLevels && params.reportedEffortLevels.modelId === modelId
    ? params.reportedEffortLevels.levels
    : undefined;
  const ultracode = resolveClaudeUltracodeLaunchSetting({
    modelId,
    ultracode: readSpawnConfigOptionOverrideValue(chosenOptions, 'ultracode'),
    supportedLevels,
  });
  const settings = claudeSettingsArgs(
    ultracode,
    params.subagentLimit ?? null,
    params.statusLineCommand,
    params.audit?.claudeHookCommand ?? null,
  );
  const mcpArgs = params.audit?.mcpConfigFilePath ? ['--mcp-config', params.audit.mcpConfigFilePath] : [];
  const choices = claudeControlArgs({ controls: params.controls, modelId, effort, supportedLevels });
  const appendedPrompt = params.appendSystemPrompt?.trim()
    ? ['--append-system-prompt', params.appendSystemPrompt.trim()]
    : [];
  const prompt = params.firstPrompt ? ['--', params.firstPrompt] : [];
  if (resuming) {
    return {
      claudeSessionId: resume,
      args: [...settings, ...mcpArgs, '--resume', resume, ...choices, ...appendedPrompt, ...prompt],
    };
  }
  const claudeSessionId = resume || params.newClaudeSessionId();
  return {
    claudeSessionId,
    args: [...settings, ...mcpArgs, '--session-id', claudeSessionId, ...choices, ...appendedPrompt, ...prompt],
  };
}

/**
 * The model and thinking level to run (the new-session screen's, or the resumed conversation's own) and the chosen
 * permissions; plan mode is one of Claude's permission modes. A thinking level goes as a flag even when it is the
 * model's usual one: claude would otherwise use the level in its own settings files, which the screen does not show.
 * Ultracode leaves the level as it is (Claude Code 2.1.336), so the level goes with it too.
 */
function claudeControlArgs(params: Readonly<{
  controls: NativeTerminalControls;
  modelId: string | null;
  effort: unknown;
  supportedLevels: readonly string[] | undefined;
}>): string[] {
  const { controls, modelId } = params;
  const args = modelId ? ['--model', modelId] : [];
  const effort = resolveClaudeEffectiveEffortForModel({ modelId, effort: params.effort, supportedLevels: params.supportedLevels });
  if (effort) args.push('--effort', effort);
  const permissionMode = resolveClaudeSdkPermissionModeFromEnhancedMode({
    permissionMode: controls.permissionMode ?? 'default',
    agentModeId: controls.agentModeId,
  });
  if (permissionMode !== 'default') args.push('--permission-mode', permissionMode);
  return args;
}
