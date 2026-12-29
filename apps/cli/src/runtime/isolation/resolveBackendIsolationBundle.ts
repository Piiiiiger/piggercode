import { stripInheritedConnectedServiceEnvironment } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import type { BackendIsolationBundle, BackendIsolationRequest } from './types';

function readDefinedProcessEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') {
      env[key] = value;
    }
  }
  return env;
}

export function resolveBackendIsolationBundle(_request: BackendIsolationRequest): BackendIsolationBundle {
  const env = stripInheritedConnectedServiceEnvironment(readDefinedProcessEnv());
  // It lists what the start of this very process named; the run names nothing of it.
  delete env[PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR];
  return { env };
}
