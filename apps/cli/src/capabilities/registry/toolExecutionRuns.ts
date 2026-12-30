import type { Capability } from '../service';
import { resolveCliFeatureDecision } from '@/features/featureDecisionService';
import { AGENTS } from '@/backends/catalog';
import type { CatalogAgentId } from '@/backends/types';
import { getVendorResumeSupport } from '@/backends/catalog';
import { CODEX_PROVIDER_SETTINGS_DEFAULTS, isAgentTaskRunsSupported } from '@piggercode/agents';
import { ExecutionRunStartIntentSchema } from '@piggercode/protocol';
import { resolveProviderSpawnExtrasForRuntime } from '@/settings/providerSettings';

function isCliAvailable(context: any, agentId: string): boolean {
  const entry = context?.cliSnapshot?.clis?.[agentId];
  return Boolean(entry && typeof entry === 'object' && (entry as any).available === true);
}

export const executionRunsCapability: Capability = {
  descriptor: { id: 'tool.executionRuns', kind: 'tool', title: 'Execution runs' },
  detect: async ({ context }) => {
    const gate = resolveCliFeatureDecision({ featureId: 'execution.runs', env: process.env });
    if (gate.state !== 'enabled') {
      return {
        available: false,
        intents: [],
        backends: {},
        disabledBy: gate.blockedBy ?? 'local_policy',
        disabledReason: gate.blockerCode,
      };
    }

    const intents = ExecutionRunStartIntentSchema.options;
    const catalogBackendIds = (Object.keys(AGENTS) as CatalogAgentId[]).filter(isAgentTaskRunsSupported);

    const codexDefaultVendorResumeParams = resolveProviderSpawnExtrasForRuntime({
      agentId: 'codex',
      settings: CODEX_PROVIDER_SETTINGS_DEFAULTS,
      processEnv: process.env,
    });

    const resolveSupportsVendorResume = async (backendId: CatalogAgentId): Promise<boolean> => {
      try {
        const fn = await getVendorResumeSupport(backendId);
        return backendId === 'codex' ? fn(codexDefaultVendorResumeParams) : fn({});
      } catch {
        return false;
      }
    };
    const supportEntries = await Promise.all(
      catalogBackendIds.map(async (backendId) => [
        backendId,
        await resolveSupportsVendorResume(backendId),
      ] as const),
    );
    const supportsVendorResumeByBackend = Object.fromEntries(supportEntries) as Record<string, boolean>;
    const backends = Object.fromEntries(
      catalogBackendIds.map((backendId) => {
        const available = backendId === 'claude' ? true : isCliAvailable(context, backendId);
        return [
          backendId,
          {
            available,
            intents,
            supportsVendorResume: supportsVendorResumeByBackend[backendId] === true,
          },
        ] as const;
      }),
    ) as Record<string, { available: boolean; intents: readonly string[]; supportsVendorResume: boolean }>;

    return {
      available: true,
      intents,
      // Backend catalog is best-effort and intended for UI affordances (pickers, warnings).
      // Runtime enforcement still happens at execution-run start/send time.
      backends,
    };
  },
};
