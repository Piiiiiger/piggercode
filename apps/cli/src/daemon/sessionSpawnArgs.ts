import type { BackendTargetRefV1 } from '@piggercode/protocol';
import { normalizeClaudeHappyCliSessionControlPermissionMode } from '@/backends/claude/utils/permissionMode';
import { readNonBlankSessionControlIdentifier } from '@/agent/runtime/sessionControlIdentifiers';

function normalizeDaemonSessionPermissionModeForBackend(opts: {
  backendTarget?: BackendTargetRefV1;
  permissionMode: string;
}): string {
  if (opts.backendTarget?.kind === 'builtInAgent' && opts.backendTarget.agentId === 'claude') {
    return normalizeClaudeHappyCliSessionControlPermissionMode(opts.permissionMode);
  }
  return opts.permissionMode;
}

export function buildHappySessionControlArgs(opts: Readonly<{
  permissionMode?: string;
  agentModeId?: string;
  modelId?: string;
  resume?: string;
  existingSessionId?: string;
  backendTarget?: BackendTargetRefV1;
}>): string[] {
  const args: string[] = [];

  const resume = typeof opts.resume === 'string' ? opts.resume.trim() : '';
  if (resume) {
    args.push('--resume', resume);
  }

  const existingSessionId = typeof opts.existingSessionId === 'string' ? opts.existingSessionId.trim() : '';
  if (existingSessionId) {
    args.push('--existing-session', existingSessionId);
  }

  // The runner starts the agent's own terminal app in this window and adds nothing to it.
  args.push('--native-terminal');

  const permissionMode = typeof opts.permissionMode === 'string' ? opts.permissionMode.trim() : '';
  if (permissionMode) {
    args.push('--permission-mode', normalizeDaemonSessionPermissionModeForBackend({
      backendTarget: opts.backendTarget,
      permissionMode,
    }));
  }

  const agentModeId = readNonBlankSessionControlIdentifier(opts.agentModeId) ?? '';
  if (agentModeId) args.push('--agent-mode', agentModeId);

  const modelId = readNonBlankSessionControlIdentifier(opts.modelId) ?? '';
  if (modelId) args.push('--model', modelId);

  return args;
}
