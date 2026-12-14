import { AGENTS_CORE, type AgentCore, type AgentId } from '@piggercode/agents';
import type { AccountSettings, ConnectedServiceBindingsV1 } from '@piggercode/protocol';

import { resolveCliConnectedServicesLaunchBindings } from '@/cli/connectedServicesLaunchAuth';
import { normalizeActionExecuteResult } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { requireDirectLaunchAccount } from '@/daemon/connectedServices/terminalSwitch/ensureConnectedLaunchBindings';
import type { Credentials } from '@/persistence';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { resolveSpawnConnectedServicesDefaultDisposition } from '@/session/services/spawnConnectedServicesDefaults';

/**
 * The Remote direct-CLI selection adapter. Direct agent commands share this
 * settings/default/inventory path and hand only canonical bindings to the
 * existing materialization owner. Codex and Claude with no PiggerCode account
 * chosen (no `--auth`, no account default) do not start here: they never run
 * on the machine's own CLI login.
 */
export async function resolveDirectCliConnectedServiceBindings(params: Readonly<{
  agentId: AgentId;
  credentials: Credentials;
  accountSettings: AccountSettings;
  authRaw: string | undefined;
  authJsonRaw: string | undefined;
}>): Promise<ConnectedServiceBindingsV1 | null> {
  const connectedServices: AgentCore['connectedServices'] = AGENTS_CORE[params.agentId].connectedServices;
  const supportedServiceIds = connectedServices?.supportedServiceIds ?? [];
  if (
    supportedServiceIds.length === 0
    && params.authRaw === undefined
    && params.authJsonRaw === undefined
  ) {
    return null;
  }

  const chosen = await resolveCliConnectedServicesLaunchBindings({
    authRaw: params.authRaw,
    authJsonRaw: params.authJsonRaw,
    supportedServiceIds,
    defaultDisposition: resolveSpawnConnectedServicesDefaultDisposition({
      accountSettings: params.accountSettings,
      agentId: params.agentId,
    }),
    listInventory: async () => {
      const executor = createCliActionExecutorFromCredentials({ credentials: params.credentials });
      const result = normalizeActionExecuteResult(await executor.execute(
        'sessions.spawn.connected_services.list',
        { agentId: params.agentId, includeUnavailable: false },
        { surface: 'cli', defaultSessionId: null },
      ));
      if (!result.ok) throw new Error(result.errorMessage ?? result.errorCode);
      return result.data ?? null;
    },
  });
  return requireDirectLaunchAccount(params.agentId, chosen);
}
