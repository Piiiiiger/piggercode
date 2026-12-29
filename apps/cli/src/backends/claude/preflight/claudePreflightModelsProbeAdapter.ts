import type { AgentModelDescriptor } from '@piggercode/agents';

import type { PreflightSessionControlsProbeAdapter } from '@/capabilities/probes/preflightSessionControlsProbeAdapterTypes';
import {
  CLAUDE_AUTH_ENV_KEYS,
  CLAUDE_ROUTING_COMPANION_ENV_KEYS,
  CLAUDE_ROUTING_ENV_KEYS,
} from '@/backends/claude/auth/claudeAuthEnvKeys';
import { resolveClaudeModelCatalogResolution } from '@/backends/claude/models/resolveClaudeModelCatalog';
import { claudeEnvironmentSelectsAuth } from '@/backends/claude/models/resolveClaudeModelProbeTarget';
import { probeClaudeCatalogs } from './probeClaudeCatalogs';
import {
  isClaudeModelOptionSupportedByInstalledRuntime,
  probeClaudeInstalledRuntimeCapabilities,
} from '@/backends/claude/sessionControls/probeClaudeInstalledRuntimeCapabilities';

function toProbeRawModel(
  model: AgentModelDescriptor,
  installedCapabilities: Awaited<ReturnType<typeof probeClaudeInstalledRuntimeCapabilities>>,
): Record<string, unknown> {
  const modelOptions = model.modelOptions?.filter((option) =>
    isClaudeModelOptionSupportedByInstalledRuntime(option.id, installedCapabilities));
  return {
    id: model.id,
    name: model.name,
    ...(typeof model.description === 'string' ? { description: model.description } : {}),
    ...(typeof model.contextWindowTokens === 'number' ? { contextWindowTokens: model.contextWindowTokens } : {}),
    ...(typeof model.extendedContextModelId === 'string' ? { extendedContextModelId: model.extendedContextModelId } : {}),
    ...(modelOptions && modelOptions.length > 0 ? { modelOptions } : {}),
  };
}

/**
 * New-session model probe for Claude.
 *
 * The catalog itself is owned by `resolveClaudeModelCatalog`, which the start of a terminal also
 * asks for the thinking levels of its model, so the list and the terminal agree on them.
 */
export const claudePreflightModelsProbeAdapter: PreflightSessionControlsProbeAdapter = {
  connectedServiceAuth: {
    probeModels: 'provider-owned',
    probeModes: 'not-required',
    probeConfigOptions: 'not-required',
    probeCatalogs: 'materialized-env',
  },
  loginEnvKeys: [...CLAUDE_AUTH_ENV_KEYS, ...CLAUDE_ROUTING_ENV_KEYS, ...CLAUDE_ROUTING_COMPANION_ENV_KEYS],
  environmentSelectsAuth: claudeEnvironmentSelectsAuth,
  probeCatalogsRaw: probeClaudeCatalogs,
  modelProbeCachePolicy: 'provider-owned',
  failureCacheStrategy: 'cooldown',
  probeModelsRaw: async ({ cwd, timeoutMs, connectedServices, credentials, accountSettings, processEnv, bypassCache }) => {
    const resolution = await resolveClaudeModelCatalogResolution({
      timeoutMs,
      bypassCache,
      connectedServices,
      credentials,
      accountSettings,
      processEnv,
    });
    if (resolution.source === 'static') {
      return { availableModels: resolution.models, source: 'static', refreshError: resolution.refreshError };
    }
    const installedCapabilities = await probeClaudeInstalledRuntimeCapabilities({ cwd, timeoutMs, processEnv });
    return {
      availableModels: resolution.models.map((model) => toProbeRawModel(model, installedCapabilities)),
      source: resolution.source,
      observedAt: resolution.observedAt,
      ...(resolution.refreshError ? { refreshError: true } : {}),
    };
  },
};
