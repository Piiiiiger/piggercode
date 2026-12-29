import type { AgentState } from '@/api/types';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { logger } from '@/ui/logger';

export type AgentStateWriteOptions = Readonly<{
  /** Journal failed automatic permission history through the Session's canonical completion owner. */
  retainPermissionCompletionsOnFailure?: boolean;
}>;

function logBestEffortWriteFailure(message: string, error: unknown): void {
  logger.debug(message, serializeAxiosErrorForLog(error));
}

export function updateAgentStateBestEffort(
  session: Readonly<{ updateAgentState: (updater: (state: AgentState) => AgentState, options?: AgentStateWriteOptions) => Promise<void> | void }>,
  updater: (state: AgentState) => AgentState,
  logPrefix: string,
  reason: string,
  options?: AgentStateWriteOptions,
): Promise<void> {
  try {
    const result = options ? session.updateAgentState(updater, options) : session.updateAgentState(updater);
    return Promise.resolve(result).catch((error) => {
      logBestEffortWriteFailure(`${logPrefix} Failed to update agent state (${reason}) (non-fatal)`, error);
    });
  } catch (error) {
    logBestEffortWriteFailure(`${logPrefix} Failed to update agent state (${reason}) (non-fatal)`, error);
    return Promise.resolve();
  }
}
