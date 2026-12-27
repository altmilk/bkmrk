import { TLDS } from "./tlds.ts";

export const UNREACHABLE = "rules can't fetch";

/**
 * Returns why a rule may not send a request to `address`, or `undefined` if it
 * may. The host is checked as written, after the URL parser normalizes it. A
 * public name that resolves to a private address passes, since the browser
 * doesn't expose name lookups.
 */
export function unreachableAddress(address: string): string | undefined {
  if (!URL.canParse(address)) return `${UNREACHABLE} an address that doesn't parse`;
  const url = new URL(address);
  if (url.protocol !== "http:" && url.protocol !== "https:") return `${UNREACHABLE} ${url.protocol} addresses`;
  if (localHost(url.hostname)) return `${UNREACHABLE} addresses on this device or a local network: ${url.hostname}`;
  return undefined;
}

/**
 * Why rules can't fetch `address` when its host is written as an IP
 * address, public ones included: the extension's content security policy
 * lets it connect only to names under a public top-level domain.
 * `undefined` for a host written as a name.
 */
export function numericHost(address: string): string | undefined {
  const host = new URL(address).hostname;
  return host.startsWith("[") || parseIpv4(host) !== undefined || /^\d+(\.\d+){3}$/.test(host) ? `${UNREACHABLE} addresses that name their host by number: ${host}` : undefined;
}

/**
 * Names that are, or end in, one of these resolve on this device or a local
 * network, or never resolve publicly: the special-use names of RFC 6761, 6762,
 * 7686, 8375, and 9476; ICANN's `internal`; the names operating systems give
 * the loopback address; and suffixes home and office networks commonly use.
 */
export const LOCAL_NAMES: readonly string[] = [
  "localhost",
  "localdomain",
  "localdomain6",
  "local",
  "internal",
  "arpa",
  "alt",
  "test",
  "example",
  "invalid",
  "onion",
  "lan",
  "home",
  "corp",
  "intranet",
  "private",
];

function localHost(hostname: string): boolean {
  if (hostname.startsWith("[")) return localIpv6(hostname.slice(1, -1));
  const ipv4 = parseIpv4(hostname);
  if (ipv4 !== undefined) return localIpv4(ipv4);
  const name = hostname.toLowerCase().replace(/\.+$/, "");
  // A name of one label (`localhost6`, `intranet`) resolves through the local network's search domains.
  if (!name.includes(".")) return true;
  if (LOCAL_NAMES.some((suffix) => name.endsWith(`.${suffix}`))) return true;
  // A name under no public top-level domain (`jenkins.svc`, `kubernetes.default.svc`) resolves only inside a network.
  return !publicTlds().has(name.slice(name.lastIndexOf(".") + 1));
}

let tlds: Set<string> | undefined;

function publicTlds(): Set<string> {
  tlds ??= new Set(TLDS);
  return tlds;
}

/** Dotted decimal, the only form the URL parser leaves an IPv4 host in. */
function parseIpv4(hostname: string): number | undefined {
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (parts === null) return undefined;
  const bytes = parts.slice(1).map(Number);
  if (bytes.some((byte) => byte > 255)) return undefined;
  return (((bytes[0] as number) << 24) | ((bytes[1] as number) << 16) | ((bytes[2] as number) << 8) | (bytes[3] as number)) >>> 0;
}

/** IPv4 ranges that aren't the public internet, documentation ranges included, as [network, prefix length]. */
const LOCAL_IPV4: readonly [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function localIpv4(address: number): boolean {
  return LOCAL_IPV4.some(([network, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return ((address & mask) >>> 0) === parseIpv4(network);
  });
}

function parseIpv6(text: string): number[] | undefined {
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const groups = (half: string) => (half === "" ? [] : half.split(":").map((group) => Number.parseInt(group, 16)));
  const head = groups(halves[0] as string);
  const tail = halves.length === 2 ? groups(halves[1] as string) : [];
  const filled = halves.length === 2 ? [...head, ...Array<number>(8 - head.length - tail.length).fill(0), ...tail] : head;
  return filled.length === 8 && filled.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? filled : undefined;
}

function localIpv6(text: string): boolean {
  const g = parseIpv6(text);
  // An address that doesn't parse here isn't one the URL parser produced.
  if (g === undefined) return true;
  const [a, b, c, d, e, f, h, i] = g as [number, number, number, number, number, number, number, number];
  const embedded = ((h << 16) | i) >>> 0;
  // ::/96 holds the unspecified and loopback addresses and IPv4-compatible ones; ::ffff:0:0/96 IPv4-mapped ones.
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && (f === 0 || f === 0xffff)) return f === 0 && embedded <= 1 ? true : localIpv4(embedded);
  // ::ffff:0:0:0/96 holds IPv4-translated addresses.
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0xffff && f === 0) return localIpv4(embedded);
  // NAT64, 64:ff9b::/96, carries an IPv4 address; 64:ff9b:1::/48 is for local use.
  if (a === 0x64 && b === 0xff9b) return c === 1 || (c === 0 && d === 0 && e === 0 && f === 0 && localIpv4(embedded));
  // 6to4, 2002::/16, carries an IPv4 address in its second and third groups.
  if (a === 0x2002) return localIpv4(((b << 16) | c) >>> 0);
  // Teredo, 2001::/32, carries the client's IPv4 address inverted.
  if (a === 0x2001 && b === 0) return localIpv4(~embedded >>> 0);
  // fc00::/7 unique local, fe80::/10 link-local, fec0::/10 site-local, ff00::/8 multicast, 100::/64 discard.
  return (a & 0xfe00) === 0xfc00 || (a & 0xffc0) === 0xfe80 || (a & 0xffc0) === 0xfec0 || (a & 0xff00) === 0xff00 || (a === 0x100 && b === 0 && c === 0 && d === 0);
}
