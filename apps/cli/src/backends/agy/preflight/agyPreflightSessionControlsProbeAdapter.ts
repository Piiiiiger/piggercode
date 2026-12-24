import { AGY_LOGIN_MODELS_MAX_AGE_MS } from '@/backends/agy/accounts/agyLoginModels';
import { agyMachineAccounts } from '@/backends/agy/accounts/agyMachineAccounts';
import { groupAgyProbedModels } from '@/backends/agy/models/agyModelEffort';
import type { PreflightSessionControlsProbeAdapter } from '@/capabilities/probes/preflightSessionControlsProbeAdapterTypes';

/** What the work comes to, or null once the caller waits no longer; the work itself goes on. */
async function waitFor<T>(work: Promise<T>, limit: Readonly<{ timeoutMs: number; signal?: AbortSignal }>): Promise<T | null> {
  const end = AbortSignal.any([AbortSignal.timeout(limit.timeoutMs), ...(limit.signal ? [limit.signal] : [])]);
  return await new Promise((resolve, reject) => {
    const stop = () => resolve(null);
    if (end.aborted) stop();
    else end.addEventListener('abort', stop, { once: true });
    void work.then(resolve, reject).finally(() => end.removeEventListener('abort', stop));
  });
}

/**
 * New-session model list for Antigravity (`agy`): what the logins of this machine offer together, since a session runs
 * on a login that offers the model it asks for. `agy models` prints `<model-id>\t<Display Name>` without starting a
 * session. Effort-suffixed variants (e.g. `gemini-4-neon-{low,medium,high,xhigh}`) are grouped into a single model card
 * with a `Thinking` (`reasoning_effort`) selector to match Claude and Codex.
 */
export const agyPreflightSessionControlsProbeAdapter: PreflightSessionControlsProbeAdapter = {
  connectedServiceAuth: {
    probeModels: 'not-required',
    probeModes: 'not-required',
    probeConfigOptions: 'not-required',
  },
  // The lists are kept per login (`accounts/agyLoginModels.ts`), where the choice of logins reads them too.
  modelProbeCachePolicy: 'provider-owned',
  probeModelsRaw: async ({ bypassCache, timeoutMs, signal }) => {
    const { broker } = agyMachineAccounts();
    const listed = await waitFor(
      broker.listModels(bypassCache ? { renew: true } : { maxAgeMs: AGY_LOGIN_MODELS_MAX_AGE_MS }),
      { timeoutMs, signal },
    );
    return listed && {
      availableModels: groupAgyProbedModels(listed.models),
      source: 'dynamic',
      observedAt: listed.observedAtMs,
      refreshError: !listed.complete,
    };
  },
};
