import type { BackendTargetRefV1 } from '@piggercode/protocol';

import type { AgentBackend, SessionId } from '@/agent/core/AgentBackend';
import type { ExecutionRunBackendStartContext } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { createExecutionRunBackend } from '@/agent/executionRuns/runtime/createExecutionRunBackend';
import type { Credentials } from '@/persistence';
import { readCredentials } from '@/persistence';
import { bootstrapAccountSettingsContext, type AccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';

export type ExecutionRunTextPromptTargetBackend = Readonly<{
  backendId: string;
  backend: AgentBackend;
  configureSession?: (sessionId: SessionId) => Promise<void>;
}>; 

function resolveExecutionRunTextPromptAccountSettingsContext(params: Readonly<{
  backendTarget: BackendTargetRefV1;
  credentials?: Credentials | null;
  accountSettingsContext?: AccountSettingsContext | null;
}>): Promise<AccountSettingsContext | null> | AccountSettingsContext | null {
  if (params.accountSettingsContext) {
    return params.accountSettingsContext;
  }

  return (async () => {
    const credentials = params.credentials ?? await readCredentials();
    if (!credentials) return null;
    return await bootstrapAccountSettingsContext({
      credentials,
      backendTarget: params.backendTarget,
    });
  })();
}

export async function createExecutionRunTextPromptBackendForTarget(params: Readonly<{
  cwd: string;
  sessionId: string;
  backendTarget: BackendTargetRefV1;
  modelId?: string;
  permissionMode: string;
  intent: string;
  credentials?: Credentials | null;
  accountSettingsContext?: AccountSettingsContext | null;
  /** The PiggerCode account the run uses (`prepareExecutionRunConnectedServices`); its backend releases it. */
  connectedServicesEnv?: Readonly<Record<string, string>> | null;
  connectedServicesCleanup?: (() => Promise<void>) | null;
  start?: Pick<ExecutionRunBackendStartContext, 'promptCache' | 'standsAlone'>;
}>): Promise<ExecutionRunTextPromptTargetBackend> {
  const accountSettingsContext = await resolveExecutionRunTextPromptAccountSettingsContext({
    backendTarget: params.backendTarget,
    credentials: params.credentials,
    accountSettingsContext: params.accountSettingsContext,
  });

  const backendId = params.backendTarget.agentId;

  return {
    backendId,
    backend: createExecutionRunBackend({
      cwd: params.cwd,
      backendId,
      backendTarget: params.backendTarget,
      modelId: params.modelId,
      permissionMode: params.permissionMode,
      accountSettings: accountSettingsContext?.settings ?? null,
      ...(params.connectedServicesEnv ? { connectedServicesEnv: params.connectedServicesEnv } : {}),
      ...(params.connectedServicesCleanup ? { connectedServicesCleanup: params.connectedServicesCleanup } : {}),
      start: {
        ...params.start,
        intent: params.intent,
        retentionPolicy: 'ephemeral',
        leavesNoConversation: true,
      },
    }),
  };
}
