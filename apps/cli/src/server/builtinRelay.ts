/**
 * The relay this build offers as its built-in profile (settings id `cloud`; the id stays because credentials,
 * machine ids and daemon state are keyed by it). Its address is not part of the source: a machine names it with
 * PIGGERCODE_BUILTIN_RELAY_URL. Without it the profile points at a reserved address that never resolves, and
 * `setup --relay <address>` (which the app's setup guide prints) connects to a relay instead.
 */
const UNCONFIGURED_RELAY_URL = 'https://relay.invalid';

function readConfiguredRelayUrl(): string | null {
  const raw = String(process.env.PIGGERCODE_BUILTIN_RELAY_URL ?? '').trim().replace(/\/+$/, '');
  if (!raw) return null;
  try {
    const protocol = new URL(raw).protocol;
    return protocol === 'https:' || protocol === 'http:' ? raw : null;
  } catch {
    return null;
  }
}

const configuredRelayUrl = readConfiguredRelayUrl();

/**
 * Whether an address is the stand-in of a computer that is not connected to a relay. It names no relay: lists leave
 * its profile out, and what needs a relay says how to get one instead of trying to reach it.
 */
export function isUnsetRelayUrl(serverUrl: string | null | undefined): boolean {
  return String(serverUrl ?? '').trim().replace(/\/+$/, '') === UNCONFIGURED_RELAY_URL;
}

export const NO_RELAY_YET = "This computer isn't connected to a relay yet";

/** How to connect it to one. */
export function relaySetupSteps(invoker = 'piggercode'): readonly string[] {
  return [
    `Set one up: ${invoker} setup`,
    `Use one you already have: ${invoker} setup --relay <address>`,
  ];
}

export const BUILTIN_RELAY = Object.freeze({
  name: 'PiggerCode',
  serverUrl: configuredRelayUrl ?? UNCONFIGURED_RELAY_URL,
  webappUrl: configuredRelayUrl ?? UNCONFIGURED_RELAY_URL,
  /** Whether this machine named the built-in relay's address. */
  configured: configuredRelayUrl !== null,
});

/** A stored profile as it is today: one saved before this computer named its built-in relay takes the named address. */
export function withNamedBuiltinRelay<T extends { serverUrl: string; webappUrl: string }>(profile: T): T {
  return isUnsetRelayUrl(profile.serverUrl)
    ? { ...profile, serverUrl: BUILTIN_RELAY.serverUrl, webappUrl: BUILTIN_RELAY.webappUrl }
    : profile;
}
