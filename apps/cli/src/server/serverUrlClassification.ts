import {
  classifyIpLiteral,
  isLoopbackHostname as isProtocolLoopbackHostname,
  normalizeHostnameForLoopbackCheck,
} from '@piggercode/protocol';

/**
 * Whether a host stays on this machine or on a network of its user. An address says so itself. A name does only by
 * its form: one without a dot is most likely a machine on the local network.
 */
export function isLocalishHostname(hostname: string): boolean {
  const host = String(hostname ?? '').trim().toLowerCase();
  if (!host) return false;
  const scope = classifyIpLiteral(host);
  if (scope) return scope !== 'public';
  return !host.includes('.') || host.endsWith('.localhost') || host.endsWith('.local');
}

/**
 * Hosts that only resolve back to the machine the URL is read on.
 *
 * Reachability, not identity: this answers "can another device reach this
 * URL?", and its correctness criterion is being accurate about networking. For
 * "are these two URLs the same server?" use `createServerUrlComparableKey` from
 * `@piggercode/protocol`, which is deliberately stricter.
 *
 * Broader than protocol's `isLoopbackHostname`: a bind address of `0.0.0.0` is
 * not a loopback address, but a *URL* carrying it is just as useless to another
 * device, and so is a `*.localhost` name.
 */
export function isLoopbackServerHost(serverUrl: string): boolean {
  try {
    const rawHost = String(new URL(serverUrl).hostname ?? '');

    // Loopback itself belongs to `@piggercode/protocol`: it owns the bracket
    // and trailing-dot parsing that private copies of this check kept getting
    // wrong. `new URL('http://[::1]:3005').hostname` is `"[::1]"`, so comparing
    // raw strings classified an IPv6 loopback relay as remote.
    if (isProtocolLoopbackHostname(rawHost)) return true;

    // Not loopback in the networking sense, but a relay that reports 0.0.0.0 as
    // its own address is not something another device can be pointed at either.
    return normalizeHostnameForLoopbackCheck(rawHost) === '0.0.0.0';
  } catch {
    return false;
  }
}

export function isLoopbackHttpServerUrl(serverUrl: string): boolean {
  try {
    if (new URL(serverUrl).protocol !== 'http:') return false;
  } catch {
    return false;
  }
  return isLoopbackServerHost(serverUrl);
}

export function isLocalishServerUrl(serverUrl: string): boolean {
  try {
    const url = new URL(serverUrl);
    return isLocalishHostname(url.hostname);
  } catch {
    return false;
  }
}

export function isInsecureRemoteHttpServerUrl(serverUrl: string): boolean {
  try {
    const url = new URL(serverUrl);
    if (url.protocol !== 'http:') return false;
    return !isLocalishHostname(url.hostname);
  } catch {
    return false;
  }
}
