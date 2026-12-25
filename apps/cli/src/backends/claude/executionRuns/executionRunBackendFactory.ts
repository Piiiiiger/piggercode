import { readSpawnConfigOptionOverrideValue } from '@piggercode/protocol';
import { ClaudeSdkAgentBackend } from '@/backends/claude/sdkAgentBackend/ClaudeSdkAgentBackend';
import { buildClaudeEffortCliArgs } from '@/backends/claude/utils/claudeEffort';
import type {
  ExecutionRunBackendFactory,
  ExecutionRunBackendStartContext,
} from '@/agent/executionRuns/registry/executionRunBackendTypes';
import type { BackendIsolationBundle, BackendIsolationRequest } from '@/runtime/isolation/types';
import { configuration } from '@/configuration';
import { mkdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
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

export const executionRunBackendFactory: ExecutionRunBackendFactory = (opts) => {
  const modelId = opts.modelId ?? 'default';
  const reasoningEffort = readSpawnConfigOptionOverrideValue(
    opts.sessionConfigOptionOverrides,
    'reasoning_effort',
  );
  const effortArgs = buildClaudeEffortCliArgs({
    modelId,
    effort: reasoningEffort,
  });
  const sharedFolderArgs = opts.sharedFolderReadOnly
    ? ['--disallowedTools', 'Bash,Grep,Glob']
    : [];
  const historyArgs = opts.start?.leavesNoConversation ? ['--no-session-persistence'] : [];
  const toolArgs = opts.start?.standsAlone ? ['--tools', ''] : [];
  const extraArgs = [...effortArgs, ...sharedFolderArgs, ...historyArgs, ...toolArgs];

  return new ClaudeSdkAgentBackend({
    cwd: opts.cwd,
    modelId,
    permissionHandler: opts.permissionHandler,
    settingsPath: opts.isolation?.settingsPath,
    ...(extraArgs.length > 0 ? { extraArgs } : {}),
    env: {
      ...opts.isolation?.env,
      ...resolveClaudeSessionEnvOverlay({
        claudeCodeIncludeInNativeHistory: opts.accountSettings?.claudeCodeIncludeInNativeHistory === true,
        cwd: opts.cwd,
        baseEnv: { ...process.env, ...opts.isolation?.env },
      }),
      ...startEnv(opts.start),
    },
  });
};

export function resolveIsolation(request: BackendIsolationRequest, baseBundle: BackendIsolationBundle): BackendIsolationBundle {
  const root = join(configuration.activeServerDir, 'isolation', request.backendId, request.scope, request.isolationId);
  const settingsDir = join(root, 'claude');
  const settingsPath = join(settingsDir, 'settings.json');
  try {
    mkdirSync(settingsDir, { recursive: true });
    writeFileSync(settingsPath, '{}', { encoding: 'utf8', flag: 'wx' });
  } catch {
    // Best-effort: isolation should not fail backend creation.
  }

  return {
    ...baseBundle,
    settingsPath,
    cleanup: async () => {
      try {
        await rm(root, { recursive: true, force: true });
      } finally {
        await baseBundle.cleanup?.();
      }
    },
  };
}
