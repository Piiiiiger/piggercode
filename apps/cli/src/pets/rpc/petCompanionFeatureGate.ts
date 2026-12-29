import { configuration } from '@/configuration';
import { resolveCliFeatureDecisionForServer } from '@/features/featureDecisionService';
import type { FeatureId } from '@piggercode/protocol';

const PET_COMPANION_FEATURE_GATE_TIMEOUT_MS = 5_000;
const PET_COMPANION_FEATURE_GATE_CACHE_TTL_MS = 5_000;

export type PetServerFeatureGateStatus = 'enabled' | 'disabled' | 'probe_failed';

type PetCompanionFeatureGateCache = Readonly<{
  resolvedAtMs: number;
  status: Exclude<PetServerFeatureGateStatus, 'probe_failed'>;
}>;

type PetServerFeatureId = Extract<FeatureId, 'pets.companion' | 'pets.sync'>;

async function resolvePetServerFeatureGateStatus(
  featureId: PetServerFeatureId,
  params: Readonly<{
    env?: NodeJS.ProcessEnv;
    serverUrl?: string;
    timeoutMs?: number;
  }> = {},
): Promise<PetServerFeatureGateStatus> {
  const resolved = await resolveCliFeatureDecisionForServer({
    featureId,
    env: params.env ?? process.env,
    serverUrl: params.serverUrl ?? configuration.apiServerUrl,
    timeoutMs: params.timeoutMs ?? PET_COMPANION_FEATURE_GATE_TIMEOUT_MS,
  });
  if (resolved.decision.state === 'enabled') return 'enabled';
  if (resolved.decision.state === 'unknown') return 'probe_failed';
  return 'disabled';
}

function createPetServerFeatureGateStatusResolver(
  featureId: PetServerFeatureId,
  params: Readonly<{
    env?: NodeJS.ProcessEnv;
    serverUrl?: string;
    timeoutMs?: number;
    cacheTtlMs?: number;
    nowMs?: () => number;
  }> = {},
): () => Promise<PetServerFeatureGateStatus> {
  let cache: PetCompanionFeatureGateCache | null = null;
  const cacheTtlMs = params.cacheTtlMs ?? PET_COMPANION_FEATURE_GATE_CACHE_TTL_MS;
  const nowMs = params.nowMs ?? Date.now;

  return async () => {
    const now = nowMs();
    if (cache && now - cache.resolvedAtMs < cacheTtlMs) {
      return cache.status;
    }

    const status = await resolvePetServerFeatureGateStatus(featureId, {
      env: params.env,
      serverUrl: params.serverUrl,
      timeoutMs: params.timeoutMs,
    });
    if (status !== 'probe_failed') {
      cache = { resolvedAtMs: now, status };
    }
    return status;
  };
}

export function createPetCompanionFeatureGateStatusResolver(params: Readonly<{
  env?: NodeJS.ProcessEnv;
  serverUrl?: string;
  timeoutMs?: number;
  cacheTtlMs?: number;
  nowMs?: () => number;
}> = {}): () => Promise<PetServerFeatureGateStatus> {
  return createPetServerFeatureGateStatusResolver('pets.companion', params);
}

export function createPetSyncFeatureGateStatusResolver(params: Readonly<{
  env?: NodeJS.ProcessEnv;
  serverUrl?: string;
  timeoutMs?: number;
  cacheTtlMs?: number;
  nowMs?: () => number;
}> = {}): () => Promise<PetServerFeatureGateStatus> {
  return createPetServerFeatureGateStatusResolver('pets.sync', params);
}
