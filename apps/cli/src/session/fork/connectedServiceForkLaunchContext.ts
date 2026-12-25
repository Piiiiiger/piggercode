import {
  ConnectedServiceBindingsV1Schema,
  type ConnectedServiceBindingsV1,
  type ConnectedServiceMaterializationIdentityV1,
} from '@piggercode/protocol';

import { createConnectedServiceMaterializationIdentity } from '@/daemon/connectedServices/materialize/createConnectedServiceMaterializationIdentity';
import { shouldResolveConnectedServiceAuthForSpawn } from '@/daemon/connectedServices/shouldResolveConnectedServiceAuthForSpawn';
import { isTerminalSwitchAgentId } from '@/daemon/connectedServices/terminalSwitch/terminalConnectedAccountBroker';

export type ConnectedServiceForkLaunchPatch = Readonly<{
  connectedServices?: ConnectedServiceBindingsV1;
  connectedServicesUpdatedAt?: number;
  connectedServiceMaterializationIdentityV1?: ConnectedServiceMaterializationIdentityV1;
}>;

export type ConnectedServiceForkInheritedOverrides = Readonly<{
  spawn: ConnectedServiceForkLaunchPatch;
  metadata: ConnectedServiceForkLaunchPatch;
}>;

export type ConnectedServiceForkLaunchContext = Readonly<{
  hasConnectedServices: boolean;
  materializationIdentity: ConnectedServiceMaterializationIdentityV1 | null;
  spawn: ConnectedServiceForkLaunchPatch;
  metadata: ConnectedServiceForkLaunchPatch;
}>;

function readNonEmptyConnectedServices(value: unknown): ConnectedServiceBindingsV1 | null {
  const parsed = ConnectedServiceBindingsV1Schema.safeParse(value);
  if (!parsed.success) return null;
  return Object.keys(parsed.data.bindingsByServiceId).length > 0 ? parsed.data : null;
}

/**
 * What a forked session needs of its accounts: the row and the spawn attaching its runner have to carry the same fresh
 * identity.
 *
 * A Codex or Claude child always runs on a PiggerCode account: when it
 * inherits none, the daemon's terminal account broker binds one as it starts,
 * so it gets a fresh identity either way.
 */
export function createConnectedServiceForkLaunchContext(params: Readonly<{
  agentId: string;
  inherited: ConnectedServiceForkInheritedOverrides;
  nowMs?: () => number;
  randomBytes?: (length: number) => Uint8Array;
}>): ConnectedServiceForkLaunchContext {
  const inheritedConnectedServices =
    readNonEmptyConnectedServices(params.inherited.spawn.connectedServices)
    ?? readNonEmptyConnectedServices(params.inherited.metadata.connectedServices);
  if (!isTerminalSwitchAgentId(params.agentId)) {
    if (!inheritedConnectedServices) {
      return {
        hasConnectedServices: false,
        materializationIdentity: null,
        spawn: {},
        metadata: {},
      };
    }
    if (!shouldResolveConnectedServiceAuthForSpawn({ connectedServices: inheritedConnectedServices })) {
      return {
        hasConnectedServices: true,
        materializationIdentity: null,
        spawn: {},
        metadata: {},
      };
    }
  }

  const materializationIdentity = createConnectedServiceMaterializationIdentity({
    ...(params.nowMs ? { nowMs: params.nowMs } : {}),
    ...(params.randomBytes ? { randomBytes: params.randomBytes } : {}),
  });

  return {
    hasConnectedServices: true,
    materializationIdentity,
    spawn: {
      connectedServiceMaterializationIdentityV1: materializationIdentity,
    },
    metadata: {
      connectedServiceMaterializationIdentityV1: materializationIdentity,
    },
  };
}
