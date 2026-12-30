import type { ExecutionRunStartIntent } from '@piggercode/protocol';

export const DEFAULT_EXECUTION_RUN_CLASS = 'bounded';
export const DEFAULT_EXECUTION_RUN_IO_MODE = 'request_response';

export function defaultPermissionModeForExecutionRunIntent(intent: ExecutionRunStartIntent): string {
  if (intent === 'delegate') return 'workspace_write';
  return 'read_only';
}
