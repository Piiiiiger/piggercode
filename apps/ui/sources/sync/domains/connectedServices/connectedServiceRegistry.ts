import { THIRD_PARTY_CONNECTED_SERVICE_ID, type ConnectedServiceId } from '@piggercode/protocol';

import { buildGithubPersonalAccessTokenUrl } from './github/buildGithubPersonalAccessTokenUrl';

export type ConnectedServiceRegistryEntry = Readonly<{
  serviceId: ConnectedServiceId;
  /** Missing where only the app adds accounts. */
  connectCommand?: string;
  supportsOauth: boolean;
  /**
   * Optional list of OAuth "add profile" surface modes this service wants to expose
   * explicitly in the service detail Actions group.
   *
   * When omitted or length <= 1, the UI uses the generic "Add OAuth profile" action.
   */
  oauthAddActionModes?: ReadonlyArray<'device' | 'paste' | 'browser'>;
  oauthAddActionTitleKey?: 'connectedServices.detail.signInWithGoogle';
  supportsToken?: boolean;
  /** `endpoint`: a key with an address and model names of its own, entered in a form instead of a prompt. */
  tokenKind?: 'access-token' | 'api-key' | 'setup-token' | 'endpoint';
  tokenSetupUrl?: string;
}>;

export const CONNECTED_SERVICES_REGISTRY: readonly ConnectedServiceRegistryEntry[] = Object.freeze([
  {
    serviceId: 'claude-subscription',
    connectCommand: 'piggercode connect claude',
    supportsOauth: true,
    oauthAddActionModes: ['paste', 'browser'],
    supportsToken: true,
    tokenKind: 'setup-token',
  },
  {
    serviceId: 'openai-codex',
    connectCommand: 'piggercode connect codex',
    supportsOauth: true,
    oauthAddActionModes: ['device', 'paste', 'browser'],
  },
  {
    serviceId: 'openai',
    connectCommand: 'piggercode connect codex --api-key',
    supportsOauth: false,
    supportsToken: true,
    tokenKind: 'api-key',
  },
  {
    serviceId: 'anthropic',
    connectCommand: 'piggercode connect claude --api-key',
    supportsOauth: false,
    supportsToken: true,
    tokenKind: 'api-key',
  },
  {
    serviceId: THIRD_PARTY_CONNECTED_SERVICE_ID,
    supportsOauth: false,
    supportsToken: true,
    tokenKind: 'endpoint',
  },
  {
    serviceId: 'github',
    connectCommand: 'piggercode connect github --token',
    supportsOauth: false,
    supportsToken: true,
    tokenKind: 'access-token',
    tokenSetupUrl: buildGithubPersonalAccessTokenUrl(),
  },
]);

/** Who sends a bill for what sessions on an account of this service use. Null for a subscription and for GitHub. */
export type ConnectedServiceBilling = 'byUse' | 'thirdParty' | null;

export function readConnectedServiceBilling(serviceId: ConnectedServiceId): ConnectedServiceBilling {
  const { tokenKind } = getConnectedServiceRegistryEntry(serviceId);
  return tokenKind === 'api-key' ? 'byUse' : tokenKind === 'endpoint' ? 'thirdParty' : null;
}

export function getConnectedServiceRegistryEntry(serviceId: ConnectedServiceId): ConnectedServiceRegistryEntry {
  const entry = CONNECTED_SERVICES_REGISTRY.find((s) => s.serviceId === serviceId);
  if (entry) return entry;
  return {
    serviceId,
    connectCommand: `piggercode connect ${serviceId}`,
    supportsOauth: false,
    oauthAddActionModes: [],
    supportsToken: false,
  };
}
