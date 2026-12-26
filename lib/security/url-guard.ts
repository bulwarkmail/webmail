import { lookup } from 'node:dns/promises';
import type { LookupAddress, LookupOptions } from 'node:dns';
import { isIP, type LookupFunction, type Socket } from 'node:net';
import {
  Agent,
  Client,
  buildConnector,
  fetch as undiciFetch,
  type Dispatcher,
  type RequestInit as UndiciRequestInit,
  type Response as UndiciResponse,
} from 'undici';
import { lookupHost } from './host-lookup';
import { isPrivateAddress, parseV6Groups } from './ip-ranges';

const BLOCKED_HOSTNAMES = new Set(['localhost']);
const BLOCKED_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal', '.arpa', '.localdomain'];

/** Lower case, without the brackets of an IPv6 address and the closing dot of a full DNS name (`localhost.`). */
function normalizeHostname(hostname: string): string {
  let host = hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();
  while (host.endsWith('.')) host = host.slice(0, -1);
  return host;
}

function isBlockedIpAddress(hostname: string): boolean {
  return isPrivateAddress(normalizeHostname(hostname));
}

function isBlockedHostname(hostname: string): boolean {
  if (!hostname) return true;
  if (BLOCKED_HOSTNAMES.has(hostname)) return true;
  return BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => hostname.endsWith(suffix));
}

/**
 * An intranet address: RFC 1918, CGNAT or an IPv6 unique local address,
 * as such or IPv4-mapped. Never loopback, link-local (cloud metadata lives
 * there), unspecified, multicast or the AWS metadata ULA.
 */
export function isIntranetAddress(ip: string): boolean {
  const host = normalizeHostname(ip);
  const v4 = (a: string) => /^10\./.test(a) || /^172\.(1[6-9]|2\d|3[0-1])\./.test(a) || /^192\.168\./.test(a)
    || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a);
  const family = isIP(host);
  if (family === 4) return v4(host);
  if (family !== 6) return false;
  const g = parseV6Groups(host);
  if (!g) return false;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return v4(`${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`);
  }
  const awsMetadata = g[0] === 0xfd00 && g[1] === 0x0ec2 && g.slice(2, 7).every((x) => x === 0) && g[7] === 0x254;
  return (g[0] & 0xfe00) === 0xfc00 && !awsMetadata;
}

/**
 * Whether an admin-entered host names the intranet: an intranet address
 * literal, a name under a private suffix (.local, .internal, .localdomain)
 * or a single-label name. Public names and localhost never are, so a public
 * host whose DNS later points inside can't be used to reach it.
 */
export function isIntranetHostName(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  if (!host || host === 'localhost' || host.endsWith('.localhost')) return false;
  if (isIP(host)) return isIntranetAddress(host);
  if (['.local', '.internal', '.localdomain'].some((suffix) => host.endsWith(suffix))) return true;
  return !host.includes('.');
}

/** Private exceptions are exact HTTP(S) origins, without wildcards or credentials. */
export function isAllowedPrivateUrl(rawUrl: string, allowedPrivateUrls: readonly string[] = []): boolean {
  try {
    const target = new URL(rawUrl);
    return allowedPrivateUrls.some((entry) => {
      try {
        const allowed = new URL(entry.trim());
        return ['http:', 'https:'].includes(allowed.protocol)
          && !allowed.hostname.includes('*')
          && !allowed.username && !allowed.password && !allowed.search && !allowed.hash
          && allowed.pathname === '/' && allowed.origin === target.origin;
      } catch { return false; }
    });
  } catch { return false; }
}

/**
 * Synchronous part of the guard: protocol, embedded credentials, blocked
 * hostnames / suffixes, and literal IP addresses. Returns the parsed URL when
 * those checks pass, `null` otherwise. Does NOT touch DNS.
 */
function parseAllowedUrl(urlString: string, privateHost?: string, allowedPrivateUrls: readonly string[] = []): URL | null {
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    return null;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;

  const hostname = normalizeHostname(url.hostname);
  if (privateHost && hostname === privateHost && isIntranetHostName(hostname)) return url;
  if ((isBlockedHostname(hostname) || isBlockedIpAddress(hostname))
    && !isAllowedPrivateUrl(urlString, allowedPrivateUrls)) return null;

  return url;
}

/**
 * Whether an address passes the checks that need no DNS: http(s), no
 * credentials, no internal host name and no literal internal address. For an
 * address handed to a proxy that connects by itself; whatever this server
 * connects to goes through {@link fetchPublicUrl}.
 */
export function namesPublicHost(urlString: string): boolean {
  return parseAllowedUrl(urlString) !== null;
}

/**
 * Returns true only when the URL targets a public host reachable over http(s).
 * Rejects every non-public range in {@link isPrivateAddress} (loopback,
 * RFC 1918, link-local, CGNAT, multicast, IPv6 transition forms), special hostname
 * suffixes (.local, .internal, .arpa, ...), URLs with embedded credentials,
 * and any hostname whose DNS resolves to a blocked address.
 *
 * This is a point-in-time check: the DNS answer it sees is not the one the
 * eventual socket will use, so on its own it is vulnerable to DNS rebinding.
 * Anything that actually connects to a caller-supplied URL must go through
 * {@link fetchPublicUrl}, which re-validates the resolved address inside the
 * socket's own lookup (GHSA-24w9-8r42-8jwm).
 */
export async function isPublicHttpUrl(urlString: string): Promise<boolean> {
  const url = parseAllowedUrl(urlString);
  if (!url) return false;

  const hostname = normalizeHostname(url.hostname);
  if (isIP(hostname)) return true;

  try {
    const records = await lookupHost(hostname);
    if (records.length === 0) return false;
    return records.every((record) => !isBlockedIpAddress(record.address));
  } catch {
    return false;
  }
}

/** Thrown by {@link fetchPublicUrl} when the URL (or the address it resolved to) is not public. */
export class DisallowedUrlError extends Error {
  readonly code = 'EDISALLOWED';

  constructor(public readonly url: string, cause?: unknown) {
    super('URL is not allowed', cause === undefined ? undefined : { cause });
    this.name = 'DisallowedUrlError';
  }
}

/** Raised from inside the socket lookup when the resolved address is blocked. */
export class BlockedAddressError extends Error {
  readonly code = 'EBLOCKED';

  constructor(public readonly hostname: string, public readonly address: string | null) {
    super(
      address
        ? `Refusing to connect to ${hostname}: resolved to blocked address ${address}`
        : `Refusing to connect to blocked hostname ${hostname}`,
    );
    this.name = 'BlockedAddressError';
  }
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address?: string | LookupAddress[],
  family?: number,
) => void;

/**
 * `net.connect`-compatible `lookup` that refuses to hand back a blocked
 * address. Because the socket is created with the address this function
 * returns, there is no window between validation and connect for a rebinding
 * DNS server to exploit.
 *
 * Honours `options.all` (Node's happy-eyeballs path passes it) and the
 * callback-only shorthand.
 */
export function guardedLookup(
  hostname: string,
  options: LookupOptions | number | LookupCallback,
  callback?: LookupCallback,
  allowedPrivateHostname?: string,
): void {
  let cb: LookupCallback;
  let opts: LookupOptions;
  if (typeof options === 'function') {
    cb = options;
    opts = {};
  } else {
    cb = callback as LookupCallback;
    opts = typeof options === 'number' ? { family: options } : (options ?? {});
  }

  const normalized = normalizeHostname(hostname);
  const privateAllowed = normalized === allowedPrivateHostname;
  if (!privateAllowed && (isBlockedHostname(normalized) || isBlockedIpAddress(normalized))) {
    queueMicrotask(() => cb(new BlockedAddressError(hostname, isIP(normalized) ? normalized : null)));
    return;
  }

  // A host with a private exception was named by the admin; the system looks it up.
  const found = privateAllowed
    ? lookup(normalized, { family: opts.family, hints: opts.hints, all: true, verbatim: true })
    : lookupHost(normalized, opts);
  found
    .then((records) => {
      if (records.length === 0) {
        const err: NodeJS.ErrnoException = new Error(`getaddrinfo ENOTFOUND ${hostname}`);
        err.code = 'ENOTFOUND';
        cb(err);
        return;
      }
      const blocked = records.find((record) => isBlockedIpAddress(record.address));
      if (blocked && !privateAllowed) {
        cb(new BlockedAddressError(hostname, blocked.address));
        return;
      }
      if (opts.all) {
        cb(null, records);
      } else {
        cb(null, records[0].address, records[0].family);
      }
    })
    .catch((err: NodeJS.ErrnoException) => cb(err));
}

let publicDispatcher: Dispatcher | null = null;

/**
 * Shared undici Agent whose sockets resolve hostnames through
 * {@link guardedLookup}. Lazily built so importing this module stays cheap.
 */
export function getPublicDispatcher(): Dispatcher {
  if (!publicDispatcher) {
    // net's LookupFunction type marks the callback's address as required even
    // though Node itself calls back with just an error; the cast bridges that.
    publicDispatcher = new Agent({ connect: { lookup: guardedLookup as unknown as LookupFunction } });
  }
  return publicDispatcher;
}

/**
 * The outbound proxy Node's own fetch would use for this URL, or null: the
 * environment proxy only applies with NODE_USE_ENV_PROXY=1 (or
 * --use-env-proxy), picked and skipped (NO_PROXY) the way Node's fetch does.
 */
export function envProxyFor(url: URL): URL | null {
  const env = process.env;
  const enabled = env.NODE_USE_ENV_PROXY === '1'
    || process.execArgv.includes('--use-env-proxy')
    || /(^|\s)--use-env-proxy(\s|$)/.test(env.NODE_OPTIONS ?? '');
  if (!enabled) return null;

  const httpProxy = env.http_proxy ?? env.HTTP_PROXY;
  const raw = url.protocol === 'https:' ? (env.https_proxy ?? env.HTTPS_PROXY ?? httpProxy) : httpProxy;
  if (!raw) return null;

  const noProxy = env.no_proxy ?? env.NO_PROXY ?? '';
  if (noProxy.trim() === '*') return null;
  const hostname = normalizeHostname(url.hostname);
  const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
  for (const entry of noProxy.split(/[,\s]/)) {
    if (!entry) continue;
    const parsed = entry.match(/^(.+):(\d+)$/);
    const host = (parsed ? parsed[1] : entry).replace(/^\*?\./, '').toLowerCase();
    if (parsed && Number(parsed[2]) !== port) continue;
    if (hostname === host || hostname.endsWith(`.${host}`)) return null;
  }

  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

/**
 * guardedLookup, except that `privateHost` may resolve to an intranet
 * address (isIntranetAddress): a host on the intranet the admin entered
 * themselves (company calendars). Loopback, link-local and metadata
 * addresses stay refused for it too; every other name, redirect targets
 * included, is checked as always; and the address is still the one the
 * socket connects to.
 */
function lookupAllowing(privateHost: string): typeof guardedLookup {
  return (hostname, options, callback) => {
    if (normalizeHostname(hostname) !== privateHost) {
      guardedLookup(hostname, options, callback);
      return;
    }
    const cb = (typeof options === 'function' ? options : callback) as LookupCallback;
    const opts: LookupOptions = typeof options === 'function' ? {} : typeof options === 'number' ? { family: options } : (options ?? {});
    lookup(normalizeHostname(hostname), { family: opts.family, hints: opts.hints, all: true, verbatim: true })
      .then((records) => {
        if (records.length === 0) {
          const err: NodeJS.ErrnoException = new Error(`getaddrinfo ENOTFOUND ${hostname}`);
          err.code = 'ENOTFOUND';
          cb(err);
          return;
        }
        const refused = records.find((record) => isBlockedIpAddress(record.address) && !isIntranetAddress(record.address));
        if (refused) {
          cb(new BlockedAddressError(hostname, refused.address));
          return;
        }
        if (opts.all) cb(null, records);
        else cb(null, records[0].address, records[0].family);
      })
      .catch((err: NodeJS.ErrnoException) => cb(err));
  };
}

const privateHostDispatchers = new Map<string, Dispatcher>();

function getPrivateHostDispatcher(privateHost: string): Dispatcher {
  let dispatcher = privateHostDispatchers.get(privateHost);
  if (!dispatcher) {
    dispatcher = new Agent({ connect: { lookup: lookupAllowing(privateHost) as unknown as LookupFunction } });
    privateHostDispatchers.set(privateHost, dispatcher);
  }
  return dispatcher;
}

function lookupChecked(
  hostname: string,
  privateHost?: string,
  allowedPrivateHostname?: string,
): Promise<string> {
  const look: typeof guardedLookup = privateHost
    ? lookupAllowing(privateHost)
    : (host, options, callback) => guardedLookup(host, options, callback, allowedPrivateHostname);
  return new Promise((resolve, reject) => {
    look(hostname, {}, (err, address) => (err ? reject(err) : resolve(address as string)));
  });
}

const proxiedDispatchers = new Map<string, Dispatcher>();

/**
 * Like {@link getPublicDispatcher}, but through an outbound proxy (#1367).
 * Handing the proxy the hostname would let the proxy's DNS pick the address
 * and bypass the private-address check, so each connection resolves and
 * checks the name here, then asks the proxy to CONNECT to exactly that
 * address. The request keeps its Host header, and TLS inside the tunnel uses
 * the hostname for SNI and the certificate check. A private exception applies
 * here too: the proxy must not undo an origin the caller was allowed to use.
 */
function getProxiedPublicDispatcher(
  proxy: URL,
  privateHost?: string,
  allowedPrivateHostname?: string,
): Dispatcher {
  const cacheKey = JSON.stringify([proxy.href, privateHost ?? null, allowedPrivateHostname ?? null]);
  let dispatcher = proxiedDispatchers.get(cacheKey);
  if (dispatcher) return dispatcher;

  const proxyClient = new Client(proxy.origin);
  const proxyAuth = proxy.username || proxy.password
    ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`
    : null;
  const tlsInTunnel = buildConnector({});
  const connect: buildConnector.connector = (opts, callback) => {
    const hostname = normalizeHostname(opts.hostname);
    const port = Number(opts.port) || (opts.protocol === 'https:' ? 443 : 80);
    lookupChecked(hostname, privateHost, allowedPrivateHostname)
      .then(async (address) => {
        const authority = `${isIP(address) === 6 ? `[${address}]` : address}:${port}`;
        const tunnel = await proxyClient.connect({
          path: authority,
          headers: { host: authority, ...(proxyAuth ? { 'proxy-authorization': proxyAuth } : {}) },
        });
        // The tunnel is the proxy connection's own socket (typed as a Duplex).
        const socket = tunnel.socket as Socket;
        const { statusCode } = tunnel;
        if (statusCode !== 200) {
          socket.destroy();
          throw new Error(`Proxy answered ${statusCode} to CONNECT ${authority}`);
        }
        if (opts.protocol !== 'https:') {
          callback(null, socket);
          return;
        }
        const servername = opts.servername || (isIP(hostname) ? undefined : hostname);
        tlsInTunnel({ ...opts, servername, httpSocket: socket }, callback);
      })
      .catch((err: Error) => callback(err, null));
  };
  dispatcher = new Agent({ connect });
  proxiedDispatchers.set(cacheKey, dispatcher);
  return dispatcher;
}

/** Separate connections keep the exact allowlisted origin's DNS exception scoped to this fetch. */
function createPrivateDispatcher(hostname: string): Agent {
  return new Agent({ connect: { lookup: ((host, options, callback) =>
    guardedLookup(host, options, callback as LookupCallback, hostname)) as LookupFunction } });
}

function findBlockedCause(err: unknown, depth = 0): BlockedAddressError | null {
  if (depth > 5 || !(err instanceof Error)) return null;
  if (err instanceof BlockedAddressError) return err;
  if ((err as NodeJS.ErrnoException).code === 'EBLOCKED') return err as BlockedAddressError;
  return findBlockedCause((err as { cause?: unknown }).cause, depth + 1);
}

export type PublicFetchResponse = UndiciResponse;

/**
 * Rebinding-safe fetch for caller-supplied URLs. Performs the synchronous
 * checks up front (protocol, credentials, blocked hostnames, literal IPs) and
 * then validates the DNS answer *inside the socket's own lookup*, so the
 * address that passed the check is the one the socket connects to. With an
 * outbound proxy configured for Node ({@link envProxyFor}) the checked
 * address is the one the proxy tunnels to, and a private exception applies to
 * that check as well.
 *
 * Optional private exceptions: `allowPrivateHost` for an admin-entered company
 * intranet host, or `allowedPrivateUrls` for exact origins enabled by
 * ICAL_ALLOWED_LOCAL_ORIGINS (which trust those hostnames' DNS answers). All
 * other hosts retain the DNS guard.
 *
 * Redirects are never followed automatically: a redirect target is a fresh
 * caller-supplied URL and must be passed back through this function so its
 * literal-IP / hostname checks run as well. Callers loop on 3xx themselves.
 *
 * Throws {@link DisallowedUrlError} when the URL is rejected either up front or
 * at connect time; any other failure propagates unchanged.
 */
export async function fetchPublicUrl(
  url: string,
  init: Omit<UndiciRequestInit, 'dispatcher' | 'redirect'> = {},
  options: {
    /**
     * One hostname on the intranet (isIntranetHostName) that may resolve to
     * an intranet address: only for an address the admin entered (company
     * calendars). It must equal the URL's hostname to make any difference;
     * a public name here changes nothing.
     */
    allowPrivateHost?: string;
    /** Exact HTTP(S) origins enabled via ICAL_ALLOWED_LOCAL_ORIGINS. */
    allowedPrivateUrls?: readonly string[];
  } = {},
): Promise<PublicFetchResponse> {
  const privateHost = options.allowPrivateHost && isIntranetHostName(options.allowPrivateHost)
    ? normalizeHostname(options.allowPrivateHost)
    : undefined;
  const parsed = parseAllowedUrl(url, privateHost, options.allowedPrivateUrls);
  if (!parsed) {
    throw new DisallowedUrlError(url);
  }
  const proxy = envProxyFor(parsed);
  const exempt = privateHost && normalizeHostname(parsed.hostname) === privateHost ? privateHost : undefined;

  const hostname = normalizeHostname(parsed.hostname);
  const privateUrlHost = !exempt && isAllowedPrivateUrl(url, options.allowedPrivateUrls) ? hostname : undefined;
  const privateDispatcher = privateUrlHost && !isIP(hostname)
    ? createPrivateDispatcher(privateUrlHost)
    : null;

  try {
    return await undiciFetch(url, {
      ...init,
      redirect: 'manual',
      dispatcher: proxy
        ? getProxiedPublicDispatcher(proxy, exempt, privateUrlHost)
        : exempt ? getPrivateHostDispatcher(exempt) : privateDispatcher ?? getPublicDispatcher(),
    });
  } catch (err) {
    const blocked = findBlockedCause(err);
    if (blocked) {
      throw new DisallowedUrlError(url, blocked);
    }
    throw err;
  } finally {
    // Graceful close waits for the response body before releasing sockets.
    if (privateDispatcher) void privateDispatcher.close().catch(() => undefined);
  }
}
