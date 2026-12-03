import type { AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import { isDefaultWriteLikeToolName } from '@/agent/permissions/writeLikeToolNameHeuristics';
import { isTrustedAlwaysAutoApproveToolName } from '@/agent/permissions/alwaysAutoApproveToolName';
import { extractShellCommand } from '@/agent/permissions/permissionToolIdentifier';

import { permissionModeForExecutionRunPolicy } from '@/agent/executionRuns/policy/permissionModeForExecutionRunPolicy';
import { createExecutionRunInteractionUnavailableError } from '@/agent/executionRuns/runtime/executionRunErrors';
import { isInSharedFolder } from '@/integrations/folderShare/sharedFolderHealth';

const EXECUTION_RUN_EXTRA_WRITE_LIKE_TOOL_NAMES = new Set([
  'external_directory',
  'doom_loop',
]);
const EXECUTION_RUN_EXACT_READ_ONLY_SHELL_COMMANDS = new Set([
  'git status',
  'git diff',
  'git log',
  'git branch --show-current',
  'git rev-parse --show-toplevel',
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
  const normalizedMode = permissionModeForExecutionRunPolicy(args.permissionMode);
  if (normalizedMode !== 'read-only' && normalizedMode !== 'plan') return false;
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

export function shouldAlwaysApproveExecutionRunTool(toolName: string): boolean {
  return isTrustedAlwaysAutoApproveToolName(toolName);
}

function isExactReadOnlyShellInspection(toolName: string, input: unknown): boolean {
  const normalizedToolName = String(toolName ?? '').trim().toLowerCase();
  if (normalizedToolName !== 'bash' && normalizedToolName !== 'shell' && normalizedToolName !== 'execute') {
    return false;
  }
  const command = extractShellCommand(input);
  return command != null && EXECUTION_RUN_EXACT_READ_ONLY_SHELL_COMMANDS.has(command.trim());
}

export function resolveExecutionRunPermissionDecision(args: Readonly<{
  permissionMode: string;
  backendId: string;
  toolName: string;
  input?: unknown;
  sharedFolderReadOnly?: boolean;
}>): 'approved_for_session' | 'denied' {
  const rawMode = String(args.permissionMode ?? '').trim().toLowerCase();
  const normalizedMode = permissionModeForExecutionRunPolicy(args.permissionMode);

  if (shouldAlwaysApproveExecutionRunTool(args.toolName)) return 'approved_for_session';

  if (rawMode === 'no_tools') {
    return 'denied';
  }

  if (normalizedMode === 'read-only' || normalizedMode === 'plan') {
    if (args.sharedFolderReadOnly) {
      const normalizedToolName = String(args.toolName ?? '').trim().toLowerCase();
      if (SHARED_FOLDER_DIRECTORY_SCAN_TOOL_NAMES.has(normalizedToolName)) {
        return 'denied';
      }
      return isExecutionRunWriteLikeToolName(args.toolName) ? 'denied' : 'approved_for_session';
    }
    if (isExactReadOnlyShellInspection(args.toolName, args.input)) return 'approved_for_session';
    return isExecutionRunWriteLikeToolName(args.toolName) ? 'denied' : 'approved_for_session';
  }

  if (normalizedMode === 'default') {
    return isExecutionRunWriteLikeToolName(args.toolName) ? 'denied' : 'approved_for_session';
  }

  // Execution runs are non-interactive. Once the user starts an autonomous run in any
  // non-read-only mode, residual ACP permission prompts must resolve deterministically
  // instead of cancelling the run.
  return 'approved_for_session';
}

export function createExecutionRunPermissionHandler(args: Readonly<{
  permissionMode: string;
  backendId: string;
  interactiveHandler?: AcpPermissionHandler;
  sharedFolderReadOnly?: boolean;
}>): AcpPermissionHandler {
  return {
    async handleToolCall(toolCallId, toolName, input) {
      if (
        permissionModeForExecutionRunPolicy(args.permissionMode) === 'default'
        && !shouldAlwaysApproveExecutionRunTool(toolName)
        && isExecutionRunWriteLikeToolName(toolName)
      ) {
        if (!args.interactiveHandler) throw createExecutionRunInteractionUnavailableError();
        return args.interactiveHandler.handleToolCall(toolCallId, toolName, input, {
          permissionMode: permissionModeForExecutionRunPolicy(args.permissionMode),
        });
      }
      return {
        decision: resolveExecutionRunPermissionDecision({
          permissionMode: args.permissionMode,
          backendId: args.backendId,
          toolName,
          input,
          sharedFolderReadOnly: args.sharedFolderReadOnly,
        }),
      };
    },
    cancelPendingRequest(requestId, reason) {
      return args.interactiveHandler?.cancelPendingRequest?.(requestId, reason) ?? false;
    },
  };
}
