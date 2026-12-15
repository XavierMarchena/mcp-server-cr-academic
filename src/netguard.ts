import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Outbound-request guard. Addresses inside a repository record, a linked page or an external
 * API are untrusted, so every request goes through `safeFetch`, which refuses anything that
 * resolves to a private, loopback, link-local or metadata address and re-checks every redirect.
 */

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function ipv4Blocked(ip: string): boolean {
  const [a, b, c] = ip.split(".").map(Number);
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

/** IPv4 address carried inside 6to4 (2002::/16), NAT64 (64:ff9b::/96) or IPv4-compatible (::/96) addresses. */
function embeddedIPv4(lower: string): string | null {
  const toIPv4 = (hi: string, lo: string) => {
    const h = parseInt(hi, 16) || 0;
    const l = parseInt(lo, 16) || 0;
    return `${h >> 8}.${h & 255}.${l >> 8}.${l & 255}`;
  };
  const groups = lower.split(":");
  if (groups[0] === "2002" && groups.length >= 3) return toIPv4(groups[1], groups[2]);
  const tail = lower.match(/([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!tail) return null;
  if (lower.startsWith("64:ff9b:")) return toIPv4(tail[1], tail[2]);
  if (/^::([0-9a-f]{1,4}:)?[0-9a-f]{1,4}$/.test(lower)) return toIPv4(tail[1], tail[2]);
  return null;
}

function ipv6Blocked(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  const mapped = lower.match(/^::ffff:(.+)$/);
  if (mapped) {
    if (mapped[1].includes(".")) return ipv4Blocked(mapped[1]);
    const [hi, lo] = mapped[1].split(":").map(h => parseInt(h, 16));
    return ipv4Blocked(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  const embedded = embeddedIPv4(lower);
  if (embedded && ipv4Blocked(embedded)) return true;
  const first = parseInt(lower.split(":")[0] || "0", 16);
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  if ((first & 0xff00) === 0xff00) return true;
  return false;
}

/** True when an IP literal points somewhere a public web client should never reach. */
export function isBlockedAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return ipv4Blocked(ip);
  if (family === 6) return ipv6Blocked(ip);
  return true;
}

/** Throws unless `url` is an absolute http(s) address whose host resolves only to public addresses. */
export async function assertPublicUrl(url: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UnsafeUrlError(`not a valid URL: ${url}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UnsafeUrlError(`only http and https addresses are followed, not ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new UnsafeUrlError("addresses with embedded credentials are not followed");
  }
  const host = parsed.hostname.replace(/^\[(.*)\]$/, "$1");
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw new UnsafeUrlError(`address ${host} is not public`);
    return;
  }
  // Residual risk: DNS can change between this check and the connection (DNS rebinding).
  // Fully pinning the address would require a custom dispatcher and would break TLS SNI,
  // so the check is repeated on every request and redirect instead.
  let addresses: { address: string }[];
  try {
    addresses = await lookup(host, { all: true });
  } catch (e) {
    throw new UnsafeUrlError(`host ${host} does not resolve: ${(e as Error).message}`);
  }
  const blocked = addresses.find(a => isBlockedAddress(a.address));
  if (blocked) throw new UnsafeUrlError(`host ${host} resolves to a non-public address`);
}

/**
 * `fetch` that checks each hop before connecting. Redirects are followed by hand so that a
 * public address cannot bounce the request to an internal one.
 */
const HOST_LIMIT = 4;
const hostState = new Map<string, { active: number; queue: Array<() => void> }>();

/** Limits concurrent outbound requests per host to avoid hammering a repository. */
export async function withHostLimit<T>(host: string, task: () => Promise<T>): Promise<T> {
  const state = hostState.get(host) ?? { active: 0, queue: [] };
  hostState.set(host, state);
  if (state.active >= HOST_LIMIT) {
    await new Promise<void>(resolve => state.queue.push(resolve));
  }
  state.active++;
  try {
    return await task();
  } finally {
    state.active--;
    const next = state.queue.shift();
    if (next) next();
    if (state.active === 0 && state.queue.length === 0) hostState.delete(host);
  }
}

export async function safeFetch(url: string, init: RequestInit = {}): Promise<Response> {
  let current = url;
  for (let hop = 0; ; hop++) {
    await assertPublicUrl(current);
    const resp = await fetch(current, { ...init, redirect: "manual" });
    if (!REDIRECT_STATUSES.has(resp.status)) return resp;
    const location = resp.headers.get("location");
    await resp.body?.cancel().catch(() => {});
    if (!location) return resp;
    if (hop >= MAX_REDIRECTS) throw new UnsafeUrlError(`more than ${MAX_REDIRECTS} redirects`);
    current = new URL(location, current).toString();
  }
}
