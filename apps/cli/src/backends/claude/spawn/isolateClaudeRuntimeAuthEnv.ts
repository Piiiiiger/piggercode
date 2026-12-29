import {
  PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY,
  PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
  findConnectedServiceChildSelection,
  readConnectedServiceMaterializedEnvKeysFromEnv,
  type ConnectedServiceChildSelection,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import {
  PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR,
  parseExplicitSpawnEnvKeysFromProcessEnv,
} from '@/daemon/spawn/spawnExplicitEnvKeysMarker';

import {
  CLAUDE_AUTH_ENV_KEYS,
  CLAUDE_ROUTING_COMPANION_ENV_KEYS,
  CLAUDE_ROUTING_ENV_KEYS,
  CLAUDE_RUNTIME_REFRESH_SECRET_ENV_KEYS,
  type ClaudeAuthEnvKey,
} from '../auth/claudeAuthEnvKeys';

function toMaterializedKeySet(env: Pick<NodeJS.ProcessEnv, string>): Set<string> {
  return new Set(readConnectedServiceMaterializedEnvKeysFromEnv(env));
}

function resolveAllowedConnectedAuthEnvKeys(
  env: Pick<NodeJS.ProcessEnv, string>,
  selection: ConnectedServiceChildSelection,
): Set<ClaudeAuthEnvKey> {
  const serviceAllowedKeys: readonly ClaudeAuthEnvKey[] = selection.serviceId === 'anthropic'
    ? ['ANTHROPIC_API_KEY']
    : [];
  const materializedKeys = toMaterializedKeySet(env);
  if (materializedKeys.size === 0) return new Set(serviceAllowedKeys);

  return new Set(serviceAllowedKeys.filter((key) => materializedKeys.has(key)));
}

/**
 * Sends an account's login to its own provider, whatever address the computer is set to. Only an API key
 * may go elsewhere, and only to the address its start names (a profile or `--env`).
 */
function dropForeignRouting(env: NodeJS.ProcessEnv, selection: ConnectedServiceChildSelection): void {
  const namedByStart = new Set(parseExplicitSpawnEnvKeysFromProcessEnv(env));
  const foreign = CLAUDE_ROUTING_ENV_KEYS.filter((key) => (
    env[key] !== undefined && !(selection.serviceId === 'anthropic' && namedByStart.has(key))
  ));
  if (foreign.length === 0) return;
  for (const key of [...foreign, ...CLAUDE_ROUTING_COMPANION_ENV_KEYS.filter((companion) => !namedByStart.has(companion))]) {
    delete env[key];
  }
}

function stripInternalConnectedServiceEnv(env: NodeJS.ProcessEnv): void {
  delete env[PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY];
  delete env[PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY];
  delete env[PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR];
}

/** The one owner of which login and which address a Claude Code process gets, for every way it is started. */
export function isolateClaudeRuntimeAuthEnv<T extends NodeJS.ProcessEnv>(env: T): T {
  const selection =
    findConnectedServiceChildSelection(env, 'claude-subscription')
    ?? findConnectedServiceChildSelection(env, 'anthropic');
  if (selection) {
    const allowedConnectedAuthKeys = resolveAllowedConnectedAuthEnvKeys(env, selection);
    for (const key of CLAUDE_AUTH_ENV_KEYS) {
      if (!allowedConnectedAuthKeys.has(key)) {
        delete env[key];
      }
    }
    dropForeignRouting(env, selection);
    stripInternalConnectedServiceEnv(env);
    return env;
  }

  for (const key of CLAUDE_RUNTIME_REFRESH_SECRET_ENV_KEYS) {
    delete env[key];
  }
  stripInternalConnectedServiceEnv(env);
  return env;
}
