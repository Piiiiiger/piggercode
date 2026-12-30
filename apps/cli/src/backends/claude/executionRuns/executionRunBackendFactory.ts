import { readSpawnConfigOptionOverrideValue } from '@piggercode/protocol';
import {
  isNoToolsExecutionRun,
  permissionModeForExecutionRunPolicy,
} from '@/agent/executionRuns/policy/permissionModeForExecutionRunPolicy';
import {
  claudeModelsHaveThinkingLevels,
  readClaudeModelNames,
  resolveClaudeLaunchModelId,
} from '@/backends/claude/models/claudeLaunchModel';
import { ClaudeSdkAgentBackend } from '@/backends/claude/sdkAgentBackend/ClaudeSdkAgentBackend';
import { buildClaudeEffortCliArgs } from '@/backends/claude/utils/claudeEffort';
import type {
  ExecutionRunBackendFactory,
  ExecutionRunBackendFactoryOptions,
  ExecutionRunBackendStartContext,
} from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { stripNestedSessionDetectionEnv } from '@/utils/processEnv/stripNestedSessionDetectionEnv';
import { loopbackPastProxy } from '@/utils/proxy/loopbackPastProxy';

import { resolveClaudeSessionEnvOverlay } from '../spawn/resolveClaudeSessionEnvOverlay';

/** Claude Code's own switches for what a run asks of it. */
function startEnv(start: ExecutionRunBackendStartContext | null | undefined): Record<string, string> {
  return {
    // Without CLAUDE.md files, skills, plugins, hooks and MCP servers.
    ...(start?.standsAlone ? { CLAUDE_CODE_SAFE_MODE: '1' } : {}),
    ...(start?.promptCache === 'none' ? { DISABLE_PROMPT_CACHING: '1' } : {}),
    ...(start?.promptCache === '5m' ? { FORCE_PROMPT_CACHING_5M: '1' } : {}),
  };
}

/** The tools of a run that only looks. In a shared folder those that go through whole folders would take minutes. */
const READ_ONLY_TOOLS = 'Read,Grep,Glob,Bash,Skill,ToolSearch,WebFetch,WebSearch';
const SHARED_FOLDER_READ_ONLY_TOOLS = 'Read,Skill,ToolSearch,WebFetch,WebSearch';

/**
 * Under these rules Claude Code asks PiggerCode about every command of a run that only looks, also about one that the
 * user's own settings always allow or run in a sandbox. It has no tools of MCP servers, or it asks about those as well.
 */
function readOnlyRules(hasSearch: boolean): string {
  return JSON.stringify({
    permissions: hasSearch ? { ask: ['Bash', 'mcp__*'] } : { ask: ['Bash'], deny: ['mcp__*'] },
    sandbox: { autoAllowBashIfSandboxed: false },
  });
}

function permissionArgs(opts: ExecutionRunBackendFactoryOptions): string[] {
  const readOnly = permissionModeForExecutionRunPolicy(opts.permissionMode) === 'read-only';
  const withoutTools = opts.start?.standsAlone === true || isNoToolsExecutionRun(opts.permissionMode);
  const readOnlyTools = opts.sharedFolderReadOnly ? SHARED_FOLDER_READ_ONLY_TOOLS : READ_ONLY_TOOLS;
  const rules = readOnlyRules(opts.sharedFolderSearch !== undefined);
  return [
    ...(withoutTools || readOnly ? ['--tools', withoutTools ? '' : readOnlyTools] : []),
    // Given once more as an administrator's rules: no plugin of the user's can answer a question that comes from those.
    ...(readOnly ? ['--settings', rules, '--managed-settings', rules] : []),
  ];
}

export const executionRunBackendFactory: ExecutionRunBackendFactory = (opts) => {
  const inheritedEnv = opts.isolation?.env ?? process.env;
  const modelNames = readClaudeModelNames(inheritedEnv);
  const chosenModelId = opts.modelId?.trim() ?? '';
  const modelId = resolveClaudeLaunchModelId({
    names: modelNames,
    chosen: chosenModelId === 'default' ? null : chosenModelId || null,
    lastReply: null,
  }) ?? 'default';
  const effortArgs = claudeModelsHaveThinkingLevels(modelNames)
    ? buildClaudeEffortCliArgs({
      modelId,
      effort: readSpawnConfigOptionOverrideValue(opts.sessionConfigOptionOverrides, 'reasoning_effort'),
    })
    : [];
  const historyArgs = opts.start?.leavesNoConversation ? ['--no-session-persistence'] : [];
  const extraArgs = [...effortArgs, ...permissionArgs(opts), ...historyArgs];

  return new ClaudeSdkAgentBackend({
    cwd: opts.cwd,
    modelId,
    permissionHandler: opts.permissionHandler,
    ...(extraArgs.length > 0 ? { extraArgs } : {}),
    ...(opts.sharedFolderSearch ? { sharedFolderSearch: opts.sharedFolderSearch } : {}),
    env: {
      ...stripNestedSessionDetectionEnv(inheritedEnv),
      ...resolveClaudeSessionEnvOverlay({
        claudeCodeIncludeInNativeHistory: opts.accountSettings?.claudeCodeIncludeInNativeHistory === true,
        cwd: opts.cwd,
        baseEnv: inheritedEnv,
      }),
      ...startEnv(opts.start),
      ...(opts.sharedFolderSearch ? loopbackPastProxy(inheritedEnv) : {}),
    },
  });
};
