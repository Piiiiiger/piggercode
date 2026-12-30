import type { AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import { isDefaultWriteLikeToolName } from '@/agent/permissions/writeLikeToolNameHeuristics';
import { isTrustedAlwaysAutoApproveToolName } from '@/agent/permissions/alwaysAutoApproveToolName';
import type { PermissionResult } from '@/agent/permissions/permissionResult';
import { extractShellCommand } from '@/agent/permissions/permissionToolIdentifier';

import {
  isNoToolsExecutionRun,
  permissionModeForExecutionRunPolicy,
} from '@/agent/executionRuns/policy/permissionModeForExecutionRunPolicy';
import { toReadOnlyGitCommand } from '@/agent/executionRuns/policy/readOnlyGitCommand';
import { createExecutionRunInteractionUnavailableError } from '@/agent/executionRuns/runtime/executionRunErrors';
import { SEARCH_SERVER_NAME, SEARCH_TOOL_NAMES } from '@/agent/executionRuns/sharedFolderSearch/searchToolNames';
import { isInSharedFolder } from '@/integrations/folderShare/sharedFolderHealth';

const EXECUTION_RUN_EXTRA_WRITE_LIKE_TOOL_NAMES = new Set([
  'external_directory',
  'doom_loop',
]);
const SHARED_FOLDER_DIRECTORY_SCAN_TOOL_NAMES = new Set([
  'grep',
  'grep_search',
  'search',
  'glob',
  'find_by_name',
  'codebase_search',
]);

export function isSharedFolderReadOnlyExecutionRun(args: Readonly<{
  cwd: string;
  permissionMode: string;
  inSharedFolder?: (path: string) => boolean;
}>): boolean {
  if (permissionModeForExecutionRunPolicy(args.permissionMode) !== 'read-only') return false;
  const cwd = typeof args.cwd === 'string' ? args.cwd.trim() : '';
  if (!cwd) return false;
  return (args.inSharedFolder ?? isInSharedFolder)(cwd);
}

export function isExecutionRunWriteLikeToolName(toolName: string): boolean {
  const lower = String(toolName ?? '').trim().toLowerCase();
  if (!lower) return true;
  if (EXECUTION_RUN_EXTRA_WRITE_LIKE_TOOL_NAMES.has(lower)) return true;
  return isDefaultWriteLikeToolName(lower);
}

/** How Claude Code names the tool of an MCP server when it asks about it. */
const MCP_TOOL_PREFIX = 'mcp__';
const SEARCH_TOOLS = new Set(SEARCH_TOOL_NAMES.map((tool) => `${MCP_TOOL_PREFIX}${SEARCH_SERVER_NAME}__${tool}`));

/** Claude Code's shell tool, the only one that runs the command a permission answer gives back. */
const CLAUDE_SHELL_TOOL_NAME = 'Bash';

function decideForReadOnlyRun(toolName: string, input: unknown, sharedFolderReadOnly: boolean): PermissionResult {
  if (sharedFolderReadOnly && SHARED_FOLDER_DIRECTORY_SCAN_TOOL_NAMES.has(toolName.trim().toLowerCase())) {
    return { decision: 'denied' };
  }
  if (toolName === CLAUDE_SHELL_TOOL_NAME && !sharedFolderReadOnly) {
    const command = toReadOnlyGitCommand(extractShellCommand(input) ?? '');
    return command
      ? { decision: 'approved', updatedInput: { ...(input as Record<string, unknown>), command } }
      : {
          decision: 'denied',
          reason: 'This run is read-only. Its only shell commands are single git status, diff, log, show, blame and merge-base commands, without quotes, pipes or redirections. Read files with Read; find files and text with Glob and Grep.',
        };
  }
  return { decision: isExecutionRunWriteLikeToolName(toolName) ? 'denied' : 'approved_for_session' };
}

/** The one rule for what a background run may do, asked by the agents before a tool is used. */
export function createExecutionRunPermissionHandler(args: Readonly<{
  permissionMode: string;
  interactiveHandler?: AcpPermissionHandler;
  sharedFolderReadOnly?: boolean;
  /** PiggerCode offers this run its search in a shared folder: the only MCP tools a run that only looks may use. */
  sharedFolderSearch?: boolean;
}>): AcpPermissionHandler {
  const permissionMode = permissionModeForExecutionRunPolicy(args.permissionMode);
  const withoutTools = isNoToolsExecutionRun(args.permissionMode);
  return {
    async handleToolCall(toolCallId, toolName, input) {
      if (withoutTools) return { decision: 'denied' };
      if (permissionMode === 'read-only' && toolName.startsWith(MCP_TOOL_PREFIX)) {
        return { decision: args.sharedFolderSearch === true && SEARCH_TOOLS.has(toolName) ? 'approved_for_session' : 'denied' };
      }
      if (isTrustedAlwaysAutoApproveToolName(toolName)) return { decision: 'approved_for_session' };
      if (permissionMode === 'read-only') {
        return decideForReadOnlyRun(toolName, input, args.sharedFolderReadOnly === true);
      }
      if (permissionMode === 'default' && isExecutionRunWriteLikeToolName(toolName)) {
        if (!args.interactiveHandler) throw createExecutionRunInteractionUnavailableError();
        return args.interactiveHandler.handleToolCall(toolCallId, toolName, input, { permissionMode });
      }
      // Execution runs are non-interactive. Once the user starts an autonomous run in any
      // non-read-only mode, residual ACP permission prompts must resolve deterministically
      // instead of cancelling the run.
      return { decision: 'approved_for_session' };
    },
    cancelPendingRequest(requestId, reason) {
      return args.interactiveHandler?.cancelPendingRequest?.(requestId, reason) ?? false;
    },
  };
}
