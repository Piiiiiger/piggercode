/** Where the packets for an IP address go, as far as the address itself says it. */
export type IpLiteralScope =
  /** Back to the machine that uses the address. */
  | 'loopback'
  /** A network the user runs (RFC 1918, RFC 4193). */
  | 'private'
  | 'link_local'
  /** 100.64.0.0/10: an internet provider's own network, also used by VPNs such as Tailscale. */
  | 'shared'
  /** `0.0.0.0` and `::` name every interface, not one place. */
  | 'unspecified'
  /** Everything else. */
  | 'public';

function readIpv4Octets(host: string): readonly number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/u.test(part))) return null;
  const octets = parts.map(Number);
  return octets.every((octet) => octet <= 255) ? octets : null;
}

function readIpv6Side(text: string, endsAddress: boolean): readonly number[] | null {
  if (!text) return [];
  const groups: number[] = [];
  const parts = text.split(':');
  for (const [index, part] of parts.entries()) {
    const ipv4 = endsAddress && index === parts.length - 1 ? readIpv4Octets(part) : null;
    if (ipv4) groups.push(ipv4[0]! * 256 + ipv4[1]!, ipv4[2]! * 256 + ipv4[3]!);
    else if (/^[0-9a-f]{1,4}$/u.test(part)) groups.push(Number.parseInt(part, 16));
    else return null;
  }
  return groups;
}

/** The eight groups of an IPv6 address, however it is written. */
function readIpv6Groups(host: string): readonly number[] | null {
  if (!host.includes(':')) return null;
  const sides = host.split('::');
  if (sides.length > 2) return null;
  const before = readIpv6Side(sides[0]!, sides.length === 1);
  const after = sides.length === 2 ? readIpv6Side(sides[1]!, true) : [];
  if (!before || !after) return null;
  const missing = 8 - before.length - after.length;
  if (sides.length === 2 ? missing < 1 : missing !== 0) return null;
  return [...before, ...Array.from({ length: missing }, () => 0), ...after];
}

function classifyIpv4([a, b, c, d]: readonly number[]): IpLiteralScope {
  if (a === 127) return 'loopback';
  if (a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168)) return 'private';
  if (a === 169 && b === 254) return 'link_local';
  if (a === 100 && b! >= 64 && b! <= 127) return 'shared';
  if (a === 0 && b === 0 && c === 0 && d === 0) return 'unspecified';
  return 'public';
}

function classifyIpv6(groups: readonly number[]): IpLiteralScope {
  const [first, , , , , sixth, seventh, last] = groups as readonly [number, number, number, number, number, number, number, number];
  if (groups.slice(0, 5).every((group) => group === 0)) {
    // `::ffff:192.168.1.5` is an IPv4 address in IPv6 notation.
    if (sixth === 0xffff) return classifyIpv4([seventh >> 8, seventh & 0xff, last >> 8, last & 0xff]);
    if (sixth === 0 && seventh === 0 && last <= 1) return last === 1 ? 'loopback' : 'unspecified';
  }
  if ((first & 0xfe00) === 0xfc00) return 'private';
  if ((first & 0xffc0) === 0xfe80) return 'link_local';
  return 'public';
}

/**
 * Which kind of network an IP address belongs to; null for a name. Names say nothing about where they lead, so
 * every caller decides about them itself. Takes a hostname as `URL` gives it (`[::1]`) or as it is typed.
 */
export function classifyIpLiteral(hostname: string): IpLiteralScope | null {
  const host = hostname.trim().toLowerCase().replace(/^\[(.*)\]$/u, '$1').replace(/%.*$/u, '');
  const ipv4 = readIpv4Octets(host);
  if (ipv4) return classifyIpv4(ipv4);
  const ipv6 = readIpv6Groups(host);
  return ipv6 ? classifyIpv6(ipv6) : null;
}
