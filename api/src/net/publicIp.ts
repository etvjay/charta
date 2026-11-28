import { isIP } from "node:net";

/**
 * Returns true only for globally routable unicast addresses. Anything in a special-purpose range
 * is refused, including loopback, RFC 1918, link-local, CGNAT, multicast, reserved, documentation,
 * IPv4-mapped and IPv6 transition ranges (6to4, NAT64) that can embed private IPv4 addresses.
 */
export function isPublicIpAddress(address: string): boolean {
  const ip = address.trim().toLowerCase();
  if (ip.includes("%")) return false;
  const version = isIP(ip);
  if (version === 4) return isPublicIpv4(ip);
  if (version === 6) return isPublicIpv6(ip);
  return false;
}

const IPV4_NON_PUBLIC: Array<[string, number]> = [
  ["0.0.0.0", 8], // "this" network, includes unspecified
  ["10.0.0.0", 8], // RFC 1918
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, includes cloud metadata 169.254.169.254
  ["172.16.0.0", 12], // RFC 1918
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // deprecated 6to4 relay anycast
  ["192.168.0.0", 16], // RFC 1918
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, includes broadcast
];

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, part) => ((acc << 8) | Number(part)) >>> 0, 0);
}

function inCidr4(value: number, base: string, bits: number): boolean {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((value & mask) >>> 0) === ((ipv4ToInt(base) & mask) >>> 0);
}

function isPublicIpv4(ip: string): boolean {
  const value = ipv4ToInt(ip);
  return !IPV4_NON_PUBLIC.some(([base, bits]) => inCidr4(value, base, bits));
}

/** Expands an IPv6 literal (with optional embedded dotted IPv4) into eight 16-bit groups. */
export function ipv6Groups(ip: string): number[] | null {
  let head = ip;
  if (ip.includes(".")) {
    const idx = ip.lastIndexOf(":");
    const parts = ip.slice(idx + 1).split(".").map((p) => Number(p));
    if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
    const hi = ((parts[0] << 8) | parts[1]).toString(16);
    const lo = ((parts[2] << 8) | parts[3]).toString(16);
    head = `${ip.slice(0, idx)}:${hi}:${lo}`;
  }
  const pieces = head.split("::");
  if (pieces.length > 2) return null;
  const left = pieces[0] ? pieces[0].split(":") : [];
  const right = pieces.length === 2 && pieces[1] ? pieces[1].split(":") : [];
  let groups: string[];
  if (pieces.length === 2) {
    const fill = 8 - left.length - right.length;
    if (fill < 0) return null;
    groups = [...left, ...Array<string>(fill).fill("0"), ...right];
  } else {
    groups = left;
  }
  if (groups.length !== 8) return null;
  const values = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return values.some((v) => Number.isNaN(v)) ? null : values;
}

function isPublicIpv6(ip: string): boolean {
  const groups = ipv6Groups(ip);
  if (!groups) return false;
  // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible/translated forms are refused outright.
  if (groups.slice(0, 5).every((g) => g === 0) && (groups[5] === 0xffff || groups[5] === 0)) return false;
  // Global unicast 2000::/3 only. This excludes ::1, ::, fc00::/7 (ULA), fe80::/10, ff00::/8.
  if ((groups[0] & 0xe000) !== 0x2000) return false;
  // Documentation 2001:db8::/32.
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return false;
  // Documentation 3fff::/20 (RFC 9637).
  if (groups[0] === 0x3fff && (groups[1] & 0xf000) === 0) return false;
  // IETF protocol assignments 2001::/23, which includes Teredo.
  if (groups[0] === 0x2001 && (groups[1] & 0xfe00) === 0) return false;
  // 6to4 2002::/16 can embed private IPv4 addresses.
  if (groups[0] === 0x2002) return false;
  return true;
}
