import { THIRD_PARTY_CONNECTED_SERVICE_ID } from '@piggercode/protocol';

import {
  PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY,
  PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
  readConnectedServiceMaterializedEnvKeysFromEnv,
  type ConnectedServiceChildSelection,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import {
  PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR,
  parseExplicitSpawnEnvKeysFromProcessEnv,
} from '@/daemon/spawn/spawnExplicitEnvKeysMarker';

import {
  CLAUDE_AUTH_ENV_KEYS,
  CLAUDE_DISABLE_ACCOUNT_DIALOG_ENV_KEY,
  CLAUDE_ROUTING_COMPANION_ENV_KEYS,
  CLAUDE_ROUTING_ENV_KEYS,
  CLAUDE_RUNTIME_REFRESH_SECRET_ENV_KEYS,
  type ClaudeAuthEnvKey,
} from '../auth/claudeAuthEnvKeys';
import { findClaudeConnectedServiceSelection } from '../connectedServices/claudeConnectedServiceIds';

function toMaterializedKeySet(env: Pick<NodeJS.ProcessEnv, string>): Set<string> {
  return new Set(readConnectedServiceMaterializedEnvKeysFromEnv(env));
}

function resolveAllowedConnectedAuthEnvKeys(
  env: Pick<NodeJS.ProcessEnv, string>,
  selection: ConnectedServiceChildSelection,
): Set<ClaudeAuthEnvKey> {
  const materializedKeys = toMaterializedKeySet(env);
  if (selection.serviceId === THIRD_PARTY_CONNECTED_SERVICE_ID) {
    return new Set(materializedKeys.has('ANTHROPIC_AUTH_TOKEN') ? ['ANTHROPIC_AUTH_TOKEN'] : []);
  }
  const serviceAllowedKeys: readonly ClaudeAuthEnvKey[] = selection.serviceId === 'anthropic'
    ? ['ANTHROPIC_API_KEY']
    : [];
  if (materializedKeys.size === 0) return new Set(serviceAllowedKeys);

  return new Set(serviceAllowedKeys.filter((key) => materializedKeys.has(key)));
}

/**
 * Sends an account's login to its own provider, whatever address the computer is set to. Only an API key of
 * Anthropic may go elsewhere, and only to the address its start names (a profile or `--env`). An account of a
 * third-party service brings its address and its models itself and takes none from elsewhere, not even from its start.
 */
function dropForeignRouting(env: NodeJS.ProcessEnv, selection: ConnectedServiceChildSelection): void {
  if (selection.serviceId === THIRD_PARTY_CONNECTED_SERVICE_ID) {
    const broughtByAccount = toMaterializedKeySet(env);
    for (const key of [...CLAUDE_ROUTING_ENV_KEYS, ...CLAUDE_ROUTING_COMPANION_ENV_KEYS]) {
      if (!broughtByAccount.has(key)) delete env[key];
    }
    return;
  }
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
  const selection = findClaudeConnectedServiceSelection(env);
  if (selection) {
    const allowedConnectedAuthKeys = resolveAllowedConnectedAuthEnvKeys(env, selection);
    for (const key of CLAUDE_AUTH_ENV_KEYS) {
      if (!allowedConnectedAuthKeys.has(key)) {
        delete env[key];
      }
    }
    dropForeignRouting(env, selection);
    stripInternalConnectedServiceEnv(env);
    // The user chose the account to go on with; there is nothing left to ask.
    Object.assign(env, { [CLAUDE_DISABLE_ACCOUNT_DIALOG_ENV_KEY]: '1' });
    return env;
  }

  for (const key of CLAUDE_RUNTIME_REFRESH_SECRET_ENV_KEYS) {
    delete env[key];
  }
  stripInternalConnectedServiceEnv(env);
  return env;
}
