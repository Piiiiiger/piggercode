import {
  buildConnectedServicesDefaultAuthSettingsPatch,
  connectedServiceProfileSettingsKey,
  readConnectedServicesDefaultAuthSettings,
  resolveConnectedServiceProfilePriority,
  setConnectedServiceProfilePriorityInRecord,
  THIRD_PARTY_CONNECTED_SERVICE_ID,
  type ConnectedServicesDefaultAuthSettings,
} from '@piggercode/protocol';

export { resolveConnectedServiceProfilePriority, setConnectedServiceProfilePriorityInRecord };

export function connectedServiceProfileKey(params: Readonly<{ serviceId: string; profileId: string }>): string {
  return connectedServiceProfileSettingsKey(params);
}

function connectedServiceProfileLegacyKey(params: Readonly<{ serviceId: string; profileId: string }>): string {
  return `${String(params.serviceId).trim()}/${String(params.profileId).trim()}`;
}

export function pruneConnectedServiceProfilePreferencesForDeletedProfile(params: Readonly<{
  serviceId: string;
  profileId: string;
  connectedServicesDefaultProfileByServiceId: Readonly<Record<string, string | undefined>>;
  connectedServicesProfileLabelByKey: Readonly<Record<string, string | undefined>>;
  connectedServicesProfilePriorityByKey?: Readonly<Record<string, number | undefined>>;
  defaultAuthSettings?: ConnectedServicesDefaultAuthSettings;
}>): {
  connectedServicesDefaultProfileByServiceId: Record<string, string>;
  connectedServicesProfileLabelByKey: Record<string, string>;
  connectedServicesProfilePriorityByKey?: Record<string, number>;
} & Partial<ReturnType<typeof buildConnectedServicesDefaultAuthSettingsPatch>> {
  const serviceId = String(params.serviceId).trim();
  const profileId = String(params.profileId).trim();

  const connectedServicesDefaultProfileByServiceId = copyDefinedStringRecord(
    params.connectedServicesDefaultProfileByServiceId,
  );
  if (connectedServicesDefaultProfileByServiceId[serviceId] === profileId) {
    delete connectedServicesDefaultProfileByServiceId[serviceId];
  }

  return {
    connectedServicesDefaultProfileByServiceId,
    connectedServicesProfileLabelByKey: setConnectedServiceProfileLabelInRecord({
      labelsByKey: params.connectedServicesProfileLabelByKey,
      serviceId,
      profileId,
      label: null,
    }),
    ...(params.connectedServicesProfilePriorityByKey !== undefined ? {
      connectedServicesProfilePriorityByKey: setConnectedServiceProfilePriorityInRecord({
        prioritiesByKey: params.connectedServicesProfilePriorityByKey,
        serviceId,
        profileId,
        priority: 0,
      }),
    } : {}),
    ...(params.defaultAuthSettings
      ? withoutDefaultAccount(params.defaultAuthSettings, { serviceId, profileId })
      : {}),
  };
}

/** The agents' default accounts without this one; nothing when it is none of them. */
function withoutDefaultAccount(
  settings: ConnectedServicesDefaultAuthSettings,
  account: Readonly<{ serviceId: string; profileId: string }>,
): Partial<ReturnType<typeof buildConnectedServicesDefaultAuthSettingsPatch>> {
  const bindingsByAgentId = { ...readConnectedServicesDefaultAuthSettings(settings).bindingsByAgentId };
  let changed = false;
  for (const [agentId, { bindingsByServiceId }] of Object.entries(bindingsByAgentId)) {
    const binding = bindingsByServiceId[account.serviceId];
    if (binding?.source !== 'connected' || binding.selection === 'group' || binding.profileId !== account.profileId) continue;
    const { [account.serviceId]: _deleted, ...others } = bindingsByServiceId;
    changed = true;
    if (Object.keys(others).length > 0) bindingsByAgentId[agentId] = { v: 1, bindingsByServiceId: others };
    else delete bindingsByAgentId[agentId];
  }
  return changed ? buildConnectedServicesDefaultAuthSettingsPatch({ v: 1, bindingsByAgentId }) : {};
}

/** The labels with this account's replaced, or gone when it is left empty. */
export function setConnectedServiceProfileLabelInRecord(params: Readonly<{
  labelsByKey: Readonly<Record<string, string | undefined>> | null | undefined;
  serviceId: string;
  profileId: string;
  label: string | null;
}>): Record<string, string> {
  const next = copyDefinedStringRecord(params.labelsByKey ?? {});
  const key = connectedServiceProfileKey(params);
  delete next[key];
  delete next[connectedServiceProfileLegacyKey(params)];
  const label = params.label?.trim();
  if (label) next[key] = label;
  return next;
}

function copyDefinedStringRecord(input: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string') {
      out[key] = value;
    }
  }
  return out;
}

export function resolveConnectedServiceProfileLabel(params: Readonly<{
  labelsByKey: Readonly<Record<string, string | undefined>>;
  serviceId: string;
  profileId: string;
}>): string | null {
  const key = connectedServiceProfileKey({ serviceId: params.serviceId, profileId: params.profileId });
  const raw = params.labelsByKey[key]
    ?? params.labelsByKey[connectedServiceProfileLegacyKey({ serviceId: params.serviceId, profileId: params.profileId })];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

export function resolveConnectedServiceDefaultProfileId(params: Readonly<{
  serviceId: string;
  connectedProfileIds: ReadonlyArray<string>;
  defaultProfileByServiceId: Readonly<Record<string, string | undefined>>;
}>): string | null {
  const fallback = params.connectedProfileIds[0] ?? null;
  if (!fallback) return null;
  const preferredRaw = params.defaultProfileByServiceId[String(params.serviceId).trim()];
  const preferred = typeof preferredRaw === 'string' ? preferredRaw.trim() : '';
  if (!preferred) return fallback;
  return params.connectedProfileIds.includes(preferred) ? preferred : fallback;
}

/** The part of a third-party account's address that tells providers apart. */
export function readAddressHost(address: string): string {
  try {
    return new URL(address).host;
  } catch {
    return address;
  }
}

/** What tells accounts apart that have no name: whom the provider says it belongs to, or where it leads. */
export function readConnectedAccountIdentity(
  serviceId: string,
  account: Readonly<{ providerEmail?: unknown; providerAccountId?: unknown }> | null | undefined,
): Readonly<{ providerEmail?: string; address?: string }> {
  if (serviceId === THIRD_PARTY_CONNECTED_SERVICE_ID) {
    return typeof account?.providerAccountId === 'string' ? { address: account.providerAccountId } : {};
  }
  return typeof account?.providerEmail === 'string' ? { providerEmail: account.providerEmail } : {};
}
