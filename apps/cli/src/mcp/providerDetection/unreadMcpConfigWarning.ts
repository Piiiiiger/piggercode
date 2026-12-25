import type { DaemonMcpServersDetectWarningV1, McpDetectedProviderV1 } from '@piggercode/protocol';

import { failedFileOperation } from '@/rpc/handlers/fileSystem/fileOperationFailure';

/** A provider's configuration file that is there but could not be read, and why. */
export function unreadMcpConfigWarning(provider: McpDetectedProviderV1, path: string, error: unknown): DaemonMcpServersDetectWarningV1 {
  const { error: detail, failureReason } = failedFileOperation(error, 'Could not read the file');
  return { provider, code: 'read_failed', path, detail, ...(failureReason ? { failureReason } : {}) };
}
