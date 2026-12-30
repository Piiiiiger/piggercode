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
 * Can another device reach a URL on this host?
 *
 * Reachability, not identity. This is the app-side reader of the same question
 * the CLI asks in `apps/cli/src/server/serverUrlClassification.ts`
 * (`isLoopbackServerHost`), and it delegates the networking part to the one
 * owner of it, `isLoopbackHostname` in `@piggercode/protocol` — a private copy
 * here was narrower than the owner and published `http://127.0.0.2:3005` and
 * `http://localhost.:3005` into shareable links as if a phone could reach them.
 *
 * `0.0.0.0` is deliberately not part of the protocol owner: it is every
 * interface, not loopback. It is added back here because every consumer of this
 * predicate is asking whether a *remote device* can use the address, and an
 * all-interfaces bind reported as a URL is just as useless to that device.
 *
 * NOT the predicate for "are these two URLs the same server?" — that is
 * `createServerUrlComparableKey` in `./serverUrlCanonical`, which is
 * deliberately stricter and must stay so: it keys persisted credential scope.
 */
export function isLoopbackHostname(hostname: string): boolean {
    if (isProtocolLoopbackHostname(hostname)) return true;
    return normalizeHostnameForLoopbackCheck(hostname) === '0.0.0.0';
}

export function isLocalishServerUrl(serverUrl: string): boolean {
    try {
        const url = new URL(serverUrl);
        return isLocalishHostname(url.hostname);
    } catch {
        return false;
    }
}

export function isLoopbackServerUrl(serverUrl: string): boolean {
    try {
        const url = new URL(serverUrl);
        return isLoopbackHostname(url.hostname);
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

export function canSafelyAutoAdoptCanonicalServerUrl(params: Readonly<{
    currentUrl: string;
    advertisedUrl: string;
}>): boolean {
    let current: URL;
    let advertised: URL;
    try {
        current = new URL(params.currentUrl);
        advertised = new URL(params.advertisedUrl);
    } catch {
        return false;
    }

    if (advertised.protocol !== 'http:' && advertised.protocol !== 'https:') return false;
    if (current.protocol === 'https:' && advertised.protocol === 'http:') return false;

    const currentPath = current.pathname.replace(/\/+$/, '');
    const advertisedPath = advertised.pathname.replace(/\/+$/, '');

    // Safe upgrade: same host/path, http -> https.
    if (current.protocol === 'http:' && advertised.protocol === 'https:' && current.host === advertised.host && currentPath === advertisedPath) {
        return true;
    }

    const currentLocalish = isLocalishHostname(current.hostname);
    const advertisedLocalish = isLocalishHostname(advertised.hostname);

    // Safe upgrade: local-only URL -> non-local canonical URL (shareable).
    if (currentLocalish && !advertisedLocalish) return true;

    return false;
}
