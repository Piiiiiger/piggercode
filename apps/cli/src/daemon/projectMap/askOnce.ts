import { randomUUID } from 'node:crypto';

import type { ProjectMapAgentId } from '@piggercode/protocol';

import { classifyAuditExecutionError } from '@/agent/auditDiscussion/auditModelRouting';
import type { AgentMessageHandler } from '@/agent/core/AgentBackend';
import type { ExecutionRunBackendStartContext } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { ExecutionRunConnectedServicesUnavailableError } from '@/agent/executionRuns/runtime/prepareExecutionRunConnectedServices';
import { runEphemeralExecutionRunTextPromptWithRunnerConfig } from '@/agent/executionRuns/tasks/runEphemeralExecutionRunTextPromptWithRunnerConfig';
import { agyMachineAccounts } from '@/backends/agy/accounts/agyMachineAccounts';
import { PIGGERCODE_AGY_LOGIN_HOME_ENV_VAR } from '@/backends/agy/executionRuns/agyExecutionRunIsolation';

import { ProjectMapGenerationError, untilStopped } from './projectMapGenerationError';

/** Runs `use` with the environment of the login agy is to run on, chosen as for a session, and lets go of it afterwards. */
async function withAgyLogin<T>(signal: AbortSignal, use: (loginEnv: Readonly<Record<string, string>>) => Promise<T>): Promise<T> {
  const { broker } = agyMachineAccounts();
  const runnerKey = `project-map-${randomUUID()}`;
  const choosing = broker.chooseLaunchAccount({ runnerKey, modelId: null });
  try {
    const login = await untilStopped(signal, choosing);
    if (!login.ok) throw new ProjectMapGenerationError('no_account');
    return await use(login.accountHomeDir ? { [PIGGERCODE_AGY_LOGIN_HOME_ENV_VAR]: login.accountHomeDir } : {});
  } finally {
    // Also after a choice that is still being made when the run is stopped.
    void choosing.catch(() => undefined).then(() => broker.handleSession({ kind: 'ended', runnerKey })).catch(() => undefined);
  }
}

export type AskOnceParams = Readonly<{
  /** Where the AI runs. */
  cwd: string;
  agentId: ProjectMapAgentId;
  /** The agent's own choice without it. */
  modelId?: string;
  permissionMode: 'read-only' | 'no_tools';
  prompt: string;
  start: Pick<ExecutionRunBackendStartContext, 'promptCache' | 'standsAlone'>;
  signal: AbortSignal;
  /** Everything the AI reports while it works. */
  onMessage?: AgentMessageHandler;
}>;

/** Asks an AI once, without a session, and gives its answer. When there is none, the error says why in a way the app can explain. */
export async function askOnce(params: AskOnceParams): Promise<string> {
  const { agentId, signal } = params;
  const run = async (loginEnv?: Readonly<Record<string, string>>): Promise<string> => (
    await runEphemeralExecutionRunTextPromptWithRunnerConfig({
      cwd: params.cwd,
      sessionId: `project-map-${randomUUID()}`,
      runner: { backendTarget: { kind: 'builtInAgent', agentId }, modelId: params.modelId, permissionMode: params.permissionMode },
      intent: 'project_map',
      prompt: params.prompt,
      start: params.start,
      signal,
      onMessage: params.onMessage,
      ...(loginEnv ? { loginEnv } : {}),
    })
  );
  try {
    return agentId === 'agy' ? await withAgyLogin(signal, run) : await run();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ProjectMapGenerationError) throw error;
    if (error instanceof ExecutionRunConnectedServicesUnavailableError) throw new ProjectMapGenerationError('no_account', { cause: error });
    throw new ProjectMapGenerationError(classifyAuditExecutionError(error).kind === 'usage_limit' ? 'usage_limit' : 'failed', { cause: error });
  }
}
