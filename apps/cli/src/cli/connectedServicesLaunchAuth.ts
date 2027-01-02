import {
  buildUnusedConnectedServiceBindings,
  ConnectedServiceBindingsV1Schema,
  isConnectedServiceCredentialHealthStatusUsable,
  normalizeConnectedServiceCredentialHealthStatus,
  type ConnectedServiceBindingSelectionV1,
  type ConnectedServiceBindingsV1,
  type ConnectedServiceId,
} from '@piggercode/protocol';

/** The accounts given as bindings in JSON, by the option that carries them. */
export function parseConnectedServicesBindingsJson(raw: string, flag: string): ConnectedServiceBindingsV1 {
  try {
    return ConnectedServiceBindingsV1Schema.parse(JSON.parse(raw));
  } catch {
    throw new Error(`Invalid ${flag}.`);
  }
}

export type ConnectedServicesLaunchAuthIntent =
  | Readonly<{ kind: 'default' }>
  | Readonly<{
      kind: 'connected';
      serviceId: string | null;
      selection: 'group' | 'profile' | null;
      id: string;
    }>;

function invalidLaunchAuth(message: string): never {
  throw new Error(
    `${message} Expected default, cs:<id>, cs:group:<id>, cs:profile:<id>, `
    + 'cs:<serviceId>:group:<id>, or cs:<serviceId>:profile:<id>.',
  );
}

function readNonBlank(value: string | undefined, message: string): string {
  const normalized = value?.trim() ?? '';
  if (!normalized) invalidLaunchAuth(message);
  return normalized;
}

export function parseConnectedServicesLaunchAuth(raw: string): ConnectedServicesLaunchAuthIntent {
  const normalized = raw.trim();
  if (normalized === 'default') return { kind: 'default' };
  if (normalized === 'native') {
    // Codex and Claude no longer run on the machine's own CLI login (the owner's decision, 2026-12-14).
    return invalidLaunchAuth(
      'The machine\'s own CLI login ("native") is no longer used: sessions run on PiggerCode accounts.',
    );
  }
  if (!normalized.startsWith('cs:')) {
    return invalidLaunchAuth(`Invalid connected-services auth selector "${normalized}".`);
  }

  const body = normalized.slice(3);
  const parts = body.split(':');
  if (parts.length === 1) {
    return {
      kind: 'connected',
      serviceId: null,
      selection: null,
      id: readNonBlank(parts[0], 'Missing connected-service id.'),
    };
  }
  if (parts[0] === 'group' || parts[0] === 'profile') {
    return {
      kind: 'connected',
      serviceId: null,
      selection: parts[0],
      id: readNonBlank(parts.slice(1).join(':'), `Missing connected-service ${parts[0]} id.`),
    };
  }
  if (parts.length >= 3 && (parts[1] === 'group' || parts[1] === 'profile')) {
    return {
      kind: 'connected',
      serviceId: readNonBlank(parts[0], 'Missing connected-service service id.'),
      selection: parts[1],
      id: readNonBlank(parts.slice(2).join(':'), `Missing connected-service ${parts[1]} id.`),
    };
  }
  return invalidLaunchAuth(`Invalid connected-services auth selector "${normalized}".`);
}

type InventoryCandidate = Readonly<{
  serviceId: string;
  selection: 'group' | 'profile';
  id: string;
}>;

function formatConnectedIntent(intent: Extract<ConnectedServicesLaunchAuthIntent, { kind: 'connected' }>): string {
  if (intent.serviceId && intent.selection) {
    return `cs:${intent.serviceId}:${intent.selection}:${intent.id}`;
  }
  if (intent.selection) return `cs:${intent.selection}:${intent.id}`;
  return `cs:${intent.id}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function collectOptions(
  candidates: InventoryCandidate[],
  serviceId: string,
  selection: 'group' | 'profile',
  options: unknown,
): void {
  if (!Array.isArray(options)) return;
  const idKey = selection === 'group' ? 'groupId' : 'profileId';
  for (const raw of options) {
    const option = asRecord(raw);
    const id = readString(option?.[idKey]);
    const status = readString(option?.status);
    if (!id) continue;
    if (selection === 'profile' && status
      && !isConnectedServiceCredentialHealthStatusUsable(normalizeConnectedServiceCredentialHealthStatus(status))) continue;
    candidates.push({ serviceId, selection, id });
  }
}

function readInventoryCandidates(inventory: unknown): InventoryCandidate[] {
  const record = asRecord(inventory);
  if (!record) return [];
  const candidates: InventoryCandidate[] = [];

  if (Array.isArray(record.items)) {
    for (const raw of record.items) {
      const item = asRecord(raw);
      const serviceId = readString(item?.serviceId);
      if (!item || !serviceId) continue;
      collectOptions(candidates, serviceId, 'profile', item.profiles);
      collectOptions(candidates, serviceId, 'group', item.accountGroups);
    }
  }

  const profilesByService = asRecord(record.profileOptionsByServiceId);
  for (const [serviceId, options] of Object.entries(profilesByService ?? {})) {
    collectOptions(candidates, serviceId, 'profile', options);
  }
  const groupsByService = asRecord(record.groupOptionsByServiceId);
  for (const [serviceId, options] of Object.entries(groupsByService ?? {})) {
    collectOptions(candidates, serviceId, 'group', options);
  }

  return candidates.filter((candidate, index, all) => all.findIndex((entry) => (
    entry.serviceId === candidate.serviceId
    && entry.selection === candidate.selection
    && entry.id === candidate.id
  )) === index);
}

export function resolveConnectedServicesLaunchAuth(params: Readonly<{
  intent: ConnectedServicesLaunchAuthIntent;
  supportedServiceIds: readonly ConnectedServiceId[];
  inventory: unknown;
}>): ConnectedServiceBindingsV1 | null {
  if (params.intent.kind === 'default') return null;
  if (params.supportedServiceIds.length === 0) {
    throw new Error('This agent takes no PiggerCode account by name.');
  }
  const connectedIntent = params.intent;
  const supported = new Set<string>(params.supportedServiceIds);
  const matches = readInventoryCandidates(params.inventory).filter((candidate) => (
    supported.has(candidate.serviceId)
    && candidate.id === connectedIntent.id
    && (connectedIntent.serviceId === null || candidate.serviceId === connectedIntent.serviceId)
    && (connectedIntent.selection === null || candidate.selection === connectedIntent.selection)
  ));
  if (matches.length === 0) {
    throw new Error(`No usable account "${formatConnectedIntent(connectedIntent)}" for this agent.`);
  }
  if (matches.length > 1) {
    const qualified = matches.map((candidate) => (
      `cs:${candidate.serviceId}:${candidate.selection}:${candidate.id}`
    )).join(', ');
    throw new Error(`More than one account goes by "${formatConnectedIntent(connectedIntent)}": choose ${qualified}.`);
  }

  const match = matches[0];
  const binding: ConnectedServiceBindingSelectionV1 = match.selection === 'group'
    ? { source: 'connected', selection: 'group', groupId: match.id }
    : { source: 'connected', selection: 'profile', profileId: match.id };
  return ConnectedServiceBindingsV1Schema.parse({
    v: 1,
    bindingsByServiceId: {
      ...buildUnusedConnectedServiceBindings(params.supportedServiceIds),
      [match.serviceId]: binding,
    },
  });
}

export async function resolveConnectedServicesLaunchAuthWithInventory(params: Readonly<{
  intent: ConnectedServicesLaunchAuthIntent;
  supportedServiceIds: readonly ConnectedServiceId[];
  listInventory: () => Promise<unknown>;
}>): Promise<ConnectedServiceBindingsV1 | null> {
  const inventory = params.intent.kind === 'connected'
    ? await params.listInventory()
    : null;
  return resolveConnectedServicesLaunchAuth({
    intent: params.intent,
    supportedServiceIds: params.supportedServiceIds,
    inventory,
  });
}
