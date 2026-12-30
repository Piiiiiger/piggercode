import { AGENTS_CORE } from '@piggercode/agents';
import type { ConnectedServiceBindingsV1 } from '@piggercode/protocol';

import {
  findConnectedServiceChildSelection,
  type ConnectedServiceChildSelection,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';

/** The services whose accounts run Claude, in the order in which the account of a process is looked for. */
const CLAUDE_CONNECTED_SERVICE_IDS = AGENTS_CORE.claude.connectedServices.supportedServiceIds;

export type ClaudeConnectedServiceId = typeof CLAUDE_CONNECTED_SERVICE_IDS[number];

export function readClaudeConnectedServiceId(value: string): ClaudeConnectedServiceId | null {
  return CLAUDE_CONNECTED_SERVICE_IDS.find((serviceId) => serviceId === value) ?? null;
}

/** The first that `find` has something for. */
export function findByClaudeConnectedServiceId<T>(find: (serviceId: ClaudeConnectedServiceId) => T | null | undefined): T | null {
  for (const serviceId of CLAUDE_CONNECTED_SERVICE_IDS) {
    const found = find(serviceId);
    if (found) return found;
  }
  return null;
}

export type ClaudeConnectedServiceBinding = Readonly<{
  serviceId: ClaudeConnectedServiceId;
  selection:
    | Readonly<{ kind: 'group'; groupId: string }>
    | Readonly<{ kind: 'profile'; profileId: string }>;
}>;

/** The account, or group of accounts, that bindings name for Claude. */
export function readClaudeConnectedServiceBinding(
  connectedServices: ConnectedServiceBindingsV1 | null | undefined,
): ClaudeConnectedServiceBinding | null {
  return findByClaudeConnectedServiceId((serviceId) => {
    const binding = connectedServices?.bindingsByServiceId[serviceId];
    if (!binding || binding.source === 'native') return null;
    if (binding.selection === 'group') {
      const groupId = binding.groupId?.trim();
      return groupId ? { serviceId, selection: { kind: 'group', groupId } } : null;
    }
    const profileId = binding.profileId?.trim();
    return profileId ? { serviceId, selection: { kind: 'profile', profileId } } : null;
  });
}

/** The PiggerCode account an environment was made for; null when Claude runs on what the computer has. */
export function findClaudeConnectedServiceSelection(
  env: Pick<NodeJS.ProcessEnv, string>,
): ConnectedServiceChildSelection | null {
  return findByClaudeConnectedServiceId((serviceId) => findConnectedServiceChildSelection(env, serviceId));
}
