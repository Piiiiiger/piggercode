import type { ConnectedServiceId } from '@piggercode/agents';
import {
  readConnectedServicesDefaultAuthSettings,
  TerminalAccountAssignmentV1Schema,
  THIRD_PARTY_CONNECTED_SERVICE_ID,
  type AccountProfile,
  type ConnectedServiceBindingsV1,
  type ConnectedServicesDefaultAuthByAgentIdV1,
  type ConnectedServicesDefaultAuthSettings,
  type TerminalAccountAssignmentV1,
} from '@piggercode/protocol';
import {
  buildConnectedServiceAccountGroupOptionsByServiceId,
  buildConnectedServiceProfileOptionsByServiceId as buildCoreConnectedServiceProfileOptionsByServiceId,
  buildConnectedServicesBindingsPayload,
  isConnectedServiceProfileOptionSelectable,
  resolveAgentSupportedConnectedServiceIds,
  resolveConnectedServiceAccountGroupViableProfileId,
  resolveConnectedServiceDefaultProfileId,
  type ConnectedServiceSessionProjection,
  type ConnectedServicesAccountGroupOption,
  type ConnectedServicesAccountGroupOptionsByServiceId,
  type ConnectedServicesAccountGroupReadiness,
  type ConnectedServicesProfileOption as CoreConnectedServicesProfileOption,
  type ConnectedServicesProfileOptionsByServiceId as CoreConnectedServicesProfileOptionsByServiceId,
  type ConnectedServicesSessionAgentCore,
} from '@piggercode/agents';

import { getConnectedServiceRegistryEntry } from '@/sync/domains/connectedServices/connectedServiceRegistry';

export {
  buildConnectedServiceAccountGroupOptionsByServiceId,
  buildConnectedServicesBindingsPayload,
  isConnectedServiceProfileOptionSelectable,
  resolveAgentSupportedConnectedServiceIds,
  resolveConnectedServiceAccountGroupViableProfileId,
};

export type ConnectedServicesProfileOption = CoreConnectedServicesProfileOption & Readonly<{
  unsupportedSubtitleKey?:
    | 'connectedServices.defaultAuth.warning.connected_service_unsupported'
    | 'connectedServices.detail.connectSetupTokenSubtitle';
}>;

export type ConnectedServicesProfileOptionsByServiceId = Readonly<Record<string, ConnectedServicesProfileOption[]>>;
export type {
  ConnectedServicesAccountGroupOption,
  ConnectedServicesAccountGroupOptionsByServiceId,
  ConnectedServicesAccountGroupReadiness,
};

export type NewSessionConnectedServicesAgentCore = ConnectedServicesSessionAgentCore;
export type NewSessionConnectedServiceProjection = ConnectedServiceSessionProjection;

const EMPTY_DEFAULT_AUTH_SETTINGS: ConnectedServicesDefaultAuthByAgentIdV1 = {
  v: 1,
  bindingsByAgentId: {},
};

function parseConnectedServicesDefaultAuthSettings(settings: ConnectedServicesDefaultAuthSettings): ConnectedServicesDefaultAuthByAgentIdV1 {
  try {
    return readConnectedServicesDefaultAuthSettings(settings);
  } catch {
    return EMPTY_DEFAULT_AUTH_SETTINGS;
  }
}

function resolveUnsupportedProfileSubtitleKey(serviceId: ConnectedServiceId):
  | 'connectedServices.defaultAuth.warning.connected_service_unsupported'
  | 'connectedServices.detail.connectSetupTokenSubtitle' {
  const entry = getConnectedServiceRegistryEntry(serviceId);
  return entry.supportsToken && entry.tokenKind === 'setup-token'
    ? 'connectedServices.detail.connectSetupTokenSubtitle'
    : 'connectedServices.defaultAuth.warning.connected_service_unsupported';
}

export function buildConnectedServiceProfileOptionsByServiceId(
  params: Parameters<typeof buildCoreConnectedServiceProfileOptionsByServiceId>[0],
): ConnectedServicesProfileOptionsByServiceId {
  const coreOptions = buildCoreConnectedServiceProfileOptionsByServiceId(params) as CoreConnectedServicesProfileOptionsByServiceId;
  const out: Record<string, ConnectedServicesProfileOption[]> = {};

  for (const [serviceId, options] of Object.entries(coreOptions)) {
    out[serviceId] = options.map((option) => option.status === 'unsupported_kind'
      ? {
          ...option,
          unsupportedSubtitleKey: resolveUnsupportedProfileSubtitleKey(serviceId as ConnectedServiceId),
        }
      : option);
  }

  return out;
}

/** Where the draft of a new session keeps the account the person picked. */
export const NEW_SESSION_TERMINAL_ASSIGNMENT_OPTION_KEY = 'terminalAccountAssignmentV1' as const;

/** The account a new session starts with, as every part of the page shows it and as the start sends it. */
export type NewSessionAccountChoice = Readonly<{
  /** What the draft says. A machine reads the bindings only when there is none that says “automatic”. */
  assignment: TerminalAccountAssignmentV1 | null;
  bindings: ConnectedServiceBindingsV1 | null;
  /** The one account the bindings name. None: a pool, or the machine chooses among the subscription accounts. */
  account: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    /** Null when the account list does not hold it. */
    option: ConnectedServicesProfileOption | null;
    /** The relay just said that this account is gone or needs signing in again. */
    unavailable: boolean;
    /** Who sends a bill for what the session uses. Null for a subscription. */
    billing: 'byUse' | 'thirdParty' | null;
  }> | null;
  /** Nobody named an account: the page chose it, or the machine will. */
  automatic: boolean;
}>;

type NewSessionAccountChoiceParams = Readonly<{
  agentId: string;
  agentCore: NewSessionConnectedServicesAgentCore;
  /** What the draft holds for this agent. */
  agentOptionState: Readonly<Record<string, unknown>> | null;
  accountProfileConnectedServicesV2: AccountProfile['connectedServicesV2'];
  /** The account list and the settings are what the relay last said, not what this device remembers. */
  accountDataIsCurrent: boolean;
  settings: {
    connectedServicesProfileLabelByKey: Record<string, string | undefined>;
    connectedServicesDefaultProfileByServiceId: Record<string, string | undefined>;
    connectedServicesDefaultAuthByAgentIdV1?: unknown;
    connectedServicesAdditionalDefaultAuthByAgentIdV2?: unknown;
  };
  connectedServicesFeatureEnabled: boolean;
  accountGroupsFeatureEnabled: boolean;
  /** The person chose a set of environment variables (`profileId`), which may bring its own key. */
  profileChosen: boolean;
  resumesConversation: boolean;
}>;

/**
 * The key account that takes the place of a missing subscription. Only where the relay just said that there is no
 * subscription account at all: one that needs signing in again is the person's to renew, not a reason to bill a key.
 */
function findKeyAccountForMissingSubscription(
  params: NewSessionAccountChoiceParams,
  options: Readonly<{ serviceIds: ReadonlyArray<ConnectedServiceId>; profileOptionsByServiceId: ConnectedServicesProfileOptionsByServiceId }>,
): Readonly<{ serviceId: ConnectedServiceId; profileId: string }> | null {
  const subscriptionServiceId = params.agentCore.connectedServices?.subscriptionServiceId;
  if (!subscriptionServiceId || !params.accountDataIsCurrent || params.profileChosen) return null;
  if ((options.profileOptionsByServiceId[subscriptionServiceId] ?? []).length > 0) return null;

  for (const serviceId of options.serviceIds) {
    // An earlier conversation goes to another provider only when the person says so.
    if (params.resumesConversation && serviceId === THIRD_PARTY_CONNECTED_SERVICE_ID) continue;
    const profileId = resolveConnectedServiceDefaultProfileId({
      serviceId,
      connectedProfileIds: (options.profileOptionsByServiceId[serviceId] ?? [])
        .filter(isConnectedServiceProfileOptionSelectable)
        .map((option) => option.profileId)
        .sort(),
      defaultProfileByServiceId: params.settings.connectedServicesDefaultProfileByServiceId,
    });
    if (profileId) return { serviceId, profileId };
  }
  return null;
}

/**
 * The one decision which account a new session starts with: the account its draft names, else the agent's default,
 * else a key account where there is no subscription, else the machine's own choice among the subscription accounts.
 */
export function resolveNewSessionAccountChoice(params: NewSessionAccountChoiceParams): NewSessionAccountChoice {
  const draft = TerminalAccountAssignmentV1Schema
    .safeParse(params.agentOptionState?.[NEW_SESSION_TERMINAL_ASSIGNMENT_OPTION_KEY]).data ?? null;
  const supportedConnectedServiceIds = resolveAgentSupportedConnectedServiceIds({
    connectedServicesFeatureEnabled: params.connectedServicesFeatureEnabled,
    agentCore: params.agentCore,
  });
  const profileOptionsByServiceId = buildConnectedServiceProfileOptionsByServiceId({
    accountProfileConnectedServicesV2: params.accountProfileConnectedServicesV2,
    agentCore: params.agentCore,
    supportedConnectedServiceIds,
    labelsByKey: params.settings.connectedServicesProfileLabelByKey,
  });
  const describeAccount = (serviceId: ConnectedServiceId, profileId: string): NonNullable<NewSessionAccountChoice['account']> => {
    const option = (profileOptionsByServiceId[serviceId] ?? []).find((candidate) => candidate.profileId === profileId) ?? null;
    return {
      serviceId,
      profileId,
      option,
      unavailable: params.accountDataIsCurrent && !(option && isConnectedServiceProfileOptionSelectable(option)),
      billing: serviceId === THIRD_PARTY_CONNECTED_SERVICE_ID ? 'thirdParty'
        : serviceId === params.agentCore.connectedServices?.subscriptionServiceId ? null
          : 'byUse',
    };
  };
  const buildBindings = (connectedServicesBindingsByServiceId: ConnectedServiceBindingsV1['bindingsByServiceId']) =>
    buildConnectedServicesBindingsPayload({
      supportedConnectedServiceIds,
      connectedServiceProfileOptionsByServiceId: profileOptionsByServiceId,
      accountGroupsFeatureEnabled: params.accountGroupsFeatureEnabled,
      accountGroupSwitchingEnabled: Boolean(params.agentCore.connectedServices?.sessionAuthSwitch),
      connectedServiceAccountGroupOptionsByServiceId: buildConnectedServiceAccountGroupOptionsByServiceId({
        accountGroupsFeatureEnabled: params.accountGroupsFeatureEnabled,
        accountProfileConnectedServicesV2: params.accountProfileConnectedServicesV2,
        supportedConnectedServiceIds,
      }),
      connectedServicesBindingsByServiceId,
      defaultProfileByServiceId: params.settings.connectedServicesDefaultProfileByServiceId,
    });

  if (draft?.mode === 'profile' && (params.agentCore.connectedServices?.supportedServiceIds ?? []).includes(draft.serviceId)) {
    return {
      assignment: draft,
      bindings: {
        v: 1,
        bindingsByServiceId: {
          [draft.serviceId]: { source: 'connected', selection: 'profile', profileId: draft.profileId },
        },
      },
      account: describeAccount(draft.serviceId, draft.profileId),
      automatic: false,
    };
  }

  if (draft?.mode !== 'auto') {
    const bindings = buildBindings(
      parseConnectedServicesDefaultAuthSettings(params.settings).bindingsByAgentId[params.agentId]?.bindingsByServiceId ?? {},
    );
    // Where several services have a default, the machine too goes by the order of the agent's own list.
    for (const serviceId of supportedConnectedServiceIds) {
      const binding = bindings?.bindingsByServiceId[serviceId];
      if (binding?.source !== 'connected') continue;
      return binding.selection === 'group'
        ? { assignment: null, bindings, account: null, automatic: true }
        : { assignment: null, bindings, account: describeAccount(serviceId, binding.profileId), automatic: false };
    }
  }

  const keyAccount = findKeyAccountForMissingSubscription(params, {
    serviceIds: supportedConnectedServiceIds,
    profileOptionsByServiceId,
  });
  if (keyAccount) {
    return {
      assignment: null,
      bindings: buildBindings({
        [keyAccount.serviceId]: { source: 'connected', selection: 'profile', profileId: keyAccount.profileId },
      }),
      account: describeAccount(keyAccount.serviceId, keyAccount.profileId),
      automatic: true,
    };
  }

  return { assignment: draft?.mode === 'auto' ? draft : null, bindings: null, account: null, automatic: true };
}
