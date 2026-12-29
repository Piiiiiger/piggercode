import { AGENTS_CORE } from '@piggercode/agents';
import { resolveCodexSessionBackendMode } from '@piggercode/agents';

import { checklists } from './cli/checklists';
import { supportsCodexVendorResume } from './resume/vendorResumeSupport';
import { codexConnectedServiceStateSharingDescriptor } from '@/backends/codex/connectedServices/codexConnectedServiceStateSharingDescriptor';
import { createCodexConnectedServiceRuntimeAuthAdapter } from '@/backends/codex/connectedServices/createCodexConnectedServiceRuntimeAuthAdapter';
import { createCodexConnectedServicesMaterializer } from '@/backends/codex/connectedServices/createCodexConnectedServicesMaterializer';
import { materializeCodexConnectedServiceRuntimeAuthSelection } from '@/backends/codex/connectedServices/materializeCodexConnectedServiceRuntimeAuthSelection';
import { resolveCodexConnectedServiceSwitchContinuity } from '@/backends/codex/connectedServices/resolveCodexConnectedServiceSwitchContinuity';
import { resolveCodexConnectedServiceCandidatePersistedSessionFile } from '@/backends/codex/connectedServices/resolveCodexConnectedServiceCandidatePersistedSessionFile';
import { openAiCodexQuotaFetcherDescriptor } from '@/backends/codex/connectedServices/quotaFetcher';
import { codexDaemonSpawnHooks } from '@/backends/codex/daemon/spawnHooks';
import { readCodexEnvironmentAuthState } from '@/backends/codex/cli/auth/readCodexEnvironmentAuthState';
import { codexAppServerCatalogControlAdapter } from '@/backends/codex/appServer/catalogControl/codexAppServerCatalogControlAdapter';
import { codexAppServerGoalControlAdapter } from '@/backends/codex/appServer/goalControl/codexAppServerGoalControlAdapter';
import { codexAppServerUsageLimitRecoveryControlAdapter } from '@/backends/codex/appServer/usageLimitRecoveryControl/codexAppServerUsageLimitRecoveryControlAdapter';
import { buildCodexRuntimeLocalHandoffMetadata } from '@/backends/codex/sessionHandoff/runtimeLocalMetadata';
import type { AgentCatalogEntry } from '../types';
import type { ConnectedServiceCredentialLifecycleDescriptor } from '@/daemon/connectedServices/credentials/lifecycleTypes';
import { codexNativeCredentialOwnership } from './connectedServices/codexNativeCredentialOwnership';
import type { ConnectedServiceBindingsV1 } from '@piggercode/protocol';

const codexConnectedServiceCredentialLifecycleDescriptor: ConnectedServiceCredentialLifecycleDescriptor = {
  providerId: 'codex',
  serviceIds: AGENTS_CORE.codex.connectedServices.supportedServiceIds,
  spawnPreflightOauthRefresh: { mode: 'expiry_window' },
  predictiveSoftSwitch: { mode: 'supported' },
  sameAccountFanoutStrategy: 'provider_account_id',
  generationApplicationScope: 'per_session_runtime',
  runtimeAuthApply: {
    directLiveHotAuth: {
      supportsInTurnApply: true,
      requiresExactRuntimeIdentity: true,
      refreshSelectionResync: 'required',
      authMode: {
        kind: 'external_token_injection',
        surface: 'codex_chatgpt_auth_tokens',
      },
    },
  },
  buildLiveGenerationCurrentTruthRequest: ({ serviceId, currentTruth }) => ({
    serviceId,
    reason: 'diagnostic',
    authGeneration: currentTruth,
  }),
  nativeCredentialOwnership: codexNativeCredentialOwnership,
};

function resolveCodexProbeConnectedServicesIdentity(
  connectedServices?: ConnectedServiceBindingsV1 | null,
): string {
  for (const serviceId of AGENTS_CORE.codex.connectedServices.supportedServiceIds) {
    const binding = connectedServices?.bindingsByServiceId[serviceId];
    if (binding?.source !== 'connected') continue;
    return binding.selection === 'group'
      ? `cs=${serviceId}:group:${binding.groupId}`
      : `cs=${serviceId}:profile:${binding.profileId}`;
  }
  return 'cs=native';
}

export const agent = {
  id: AGENTS_CORE.codex.id,
  cliSubcommand: AGENTS_CORE.codex.cliSubcommand,
  getCliCommandHandler: async () => (await import('@/backends/codex/cli/command')).handleCodexCliCommand,
  getCliCapabilityOverride: async () => (await import('@/backends/codex/cli/capability')).cliCapability,
  getCapabilities: async () => (await import('@/backends/codex/cli/extraCapabilities')).capabilities,
  getCliDetect: async () => (await import('@/backends/codex/cli/detect')).cliDetect,
  getCliAuthSpec: async () => (await import('@/backends/codex/cli/auth/codexCliAuthSpec')).codexCliAuthSpec,
  getCloudConnectTarget: async () => (await import('@/backends/codex/cloud/connect')).codexCloudConnect,
  getDaemonSpawnHooks: async () => codexDaemonSpawnHooks,
  getTerminalLaunchOptionCheck: async () =>
    (await import('@/backends/codex/nativeTerminal/codexTerminalLaunchOptions')).checkCodexTerminalLaunchOptions,
  getConnectedServiceMaterializer: async () => createCodexConnectedServicesMaterializer(),
  getConnectedServiceStateSharingDescriptor: async () => codexConnectedServiceStateSharingDescriptor,
  connectedServiceQuotaFetcherDescriptor: openAiCodexQuotaFetcherDescriptor,
  getConnectedServiceRuntimeAuthAdapter: async () => createCodexConnectedServiceRuntimeAuthAdapter(),
  materializeConnectedServiceRuntimeAuthSelection: materializeCodexConnectedServiceRuntimeAuthSelection,
  getConnectedServiceCredentialLifecycleDescriptor: async () => codexConnectedServiceCredentialLifecycleDescriptor,
  resolveConnectedServiceSwitchContinuity: async (params) => await resolveCodexConnectedServiceSwitchContinuity(params),
  verifyResumeReachable: async (input) =>
    await (await import('@/backends/codex/connectedServices/verifyResumeReachableCodex')).verifyResumeReachableCodex(input),
  resolveConnectedServiceCandidatePersistedSessionFile: ({ metadata }) =>
    resolveCodexConnectedServiceCandidatePersistedSessionFile({ metadata }),
  getDirectSessionProviderOps: async () => (await import('@/backends/codex/directSessions/providerOps')).codexDirectSessionProviderOps,
  getProviderAttachOps: async () => (await import('@/backends/codex/attach/providerAttachOps')).codexProviderAttachOps,
  getSessionGoalControlAdapter: async () => codexAppServerGoalControlAdapter,
  getSessionCatalogControlAdapter: async () => codexAppServerCatalogControlAdapter,
  getSessionUsageLimitRecoveryControlAdapter: async () => codexAppServerUsageLimitRecoveryControlAdapter,
  vendorResumeSupport: AGENTS_CORE.codex.resume.vendorResume,
  buildRuntimeLocalHandoffMetadata: buildCodexRuntimeLocalHandoffMetadata,
  resolveExistingSessionHandoffState: async (params) =>
    await (await import('./sessionHandoff/resolveExistingSessionHandoffState')).resolveExistingCodexSessionHandoffState(params),
  getVendorResumeSupport: async () => supportsCodexVendorResume,
  getAcpBackendFactory: async () => {
    const { createCodexAcpBackend } = await import('@/backends/codex/acp/backend');
    return (opts) => createCodexAcpBackend(opts as any);
  },
  getAcpForkContinuationHandler: async () => (await import('@/backends/codex/acp/forkContinuationHandler')).codexAcpForkContinuationHandler,
  getProviderNativeForkHandler: async () => (await import('@/backends/codex/appServer/providerNativeForkHandler')).codexAppServerProviderNativeForkHandler,
  needsAccountSettingsForProbes: true,
  resolveModelsProbeVariant: ({ accountSettings, connectedServices, processEnv }) => {
    // Keep dynamic model probes cache-partitioned by runtime flavor (appServer vs ACP vs MCP).
    const backendMode =
      resolveCodexSessionBackendMode({ metadata: null, accountSettings: accountSettings ?? null }) ?? 'appServer';
    // Speed eligibility is auth-dependent; include auth method to avoid stale modelOptions.
    const authMethod = readCodexEnvironmentAuthState(processEnv).method ?? 'unknown';
    return `codex:${backendMode}:${authMethod}:${resolveCodexProbeConnectedServicesIdentity(connectedServices)}`;
  },
  getPreflightSessionControlsProbeAdapter: async () =>
    (await import('@/backends/codex/preflight/codexPreflightSessionControlsProbeAdapter')).codexPreflightSessionControlsProbeAdapter,
  checklists,
} satisfies AgentCatalogEntry;
