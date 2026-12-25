import type { AgentMessageHandler } from '@/agent/core/AgentBackend';
import { readCredentials } from '@/persistence';

import type { ExecutionRunBackendStartContext } from '../registry/executionRunBackendTypes';
import { prepareExecutionRunConnectedServices } from '../runtime/prepareExecutionRunConnectedServices';
import { runEphemeralExecutionRunTextPrompt, type EphemeralExecutionRunTextPromptBackendFactory } from '../runtime/runEphemeralExecutionRunTextPrompt';
import { createExecutionRunTextPromptBackendForTarget } from './createExecutionRunTextPromptBackendForTarget';

function normalizeNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function runEphemeralExecutionRunTextPromptWithRunnerConfig(params: Readonly<{
  cwd: string;
  sessionId: string;
  runner: Readonly<{
    backendTarget: {
      kind: 'builtInAgent';
      agentId: string;
    };
    modelId?: string;
    permissionMode?: string;
  }>;
  intent: string;
  prompt: string;
  createBackend?: EphemeralExecutionRunTextPromptBackendFactory;
  timeoutMs?: number | null;
  signal?: AbortSignal;
  /** Everything the AI reports while it works. */
  onMessage?: AgentMessageHandler;
  /** For an agent without PiggerCode accounts: the login of its own the caller chose (`PIGGERCODE_AGY_LOGIN_HOME`). */
  loginEnv?: Readonly<Record<string, string>>;
  start?: Pick<ExecutionRunBackendStartContext, 'promptCache' | 'standsAlone'>;
}>): Promise<string> {
  const backendTarget = params.runner?.backendTarget;
  if (!backendTarget) return '';
  const modelId = normalizeNonEmptyString(params.runner?.modelId) ?? undefined;
  const permissionMode = normalizeNonEmptyString(params.runner?.permissionMode) ?? 'no_tools';
  const credentials = (await readCredentials().catch(() => null)) ?? null;
  // Like any execution run, a Codex or Claude task runs on a PiggerCode account (the account's default for the
  // agent, else the one the daemon chooses), never on the machine's own CLI login; with no account it fails.
  const connectedServices = await prepareExecutionRunConnectedServices({
    backendTarget,
    credentials,
    cwd: params.cwd,
    sessionId: params.sessionId,
  });
  const connectedServicesEnv = connectedServices?.env ?? params.loginEnv ?? null;
  const connectedServicesCleanup = connectedServices?.cleanup ?? null;
  try {
    const resolved = params.createBackend
      ? {
          backendId: backendTarget.agentId,
          backend: params.createBackend({
            cwd: params.cwd,
            runId: `${params.intent}_${Date.now()}`,
            backendId: backendTarget.agentId,
            backendTarget,
            modelId,
            permissionMode,
            ...(connectedServicesEnv ? { connectedServicesEnv } : {}),
            ...(connectedServicesCleanup ? { connectedServicesCleanup } : {}),
            start: {
              sessionId: params.sessionId,
              intent: params.intent,
              retentionPolicy: 'ephemeral' as const,
            },
          }),
        }
      : await createExecutionRunTextPromptBackendForTarget({
          cwd: params.cwd,
          sessionId: params.sessionId,
          backendTarget,
          modelId,
          permissionMode,
          intent: params.intent,
          credentials,
          connectedServicesEnv,
          connectedServicesCleanup,
          start: params.start,
        });

    return await runEphemeralExecutionRunTextPrompt({
      cwd: params.cwd,
      sessionId: params.sessionId,
      backendId: resolved.backendId,
      backendTarget,
      modelId,
      permissionMode,
      intent: params.intent,
      prompt: params.prompt,
      createBackend: () => resolved.backend,
      configureSession: resolved.configureSession,
      timeoutMs: params.timeoutMs,
      signal: params.signal,
      onMessage: params.onMessage,
    });
  } finally {
    // The run's backend releases the account when it is disposed; one that never got that far is released here
    // (releasing twice is a no-op).
    await connectedServicesCleanup?.();
  }
}
