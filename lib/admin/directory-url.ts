import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isPrivateAddress } from '@/lib/security/ip-ranges';
import { DisallowedUrlError, fetchPublicUrl } from '@/lib/security/url-guard';
import { isBuiltInHost } from '@/lib/outgoing-hosts';
import { envFlag } from '@/lib/env-flag';

const allowsPrivate = () => envFlag('EXTENSION_DIRECTORY_ALLOW_PRIVATE') === true;

/**
 * Whether an extension directory URL may be stored. The server fetches the
 * directory's listing, detail and bundle endpoints with an admin session's
 * say-so and returns their JSON to the dashboard, so a directory on an
 * internal address would let an admin session read what internal services
 * answer at those paths. Self-hosted directories on a LAN exist; the
 * operator allows them with EXTENSION_DIRECTORY_ALLOW_PRIVATE=true.
 *
 * Returns null when the URL is acceptable, otherwise the reason.
 */
export async function checkExtensionDirectoryUrl(raw: unknown): Promise<string | null> {
  if (typeof raw !== 'string' || !raw.trim()) return null; // cleared: the default applies
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'extensionDirectoryUrl must be a valid URL';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'extensionDirectoryUrl must be an http(s) URL';
  if (url.username || url.password) return 'extensionDirectoryUrl must not carry credentials';
  if (allowsPrivate()) return null;

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost')) {
    return 'extensionDirectoryUrl must not point at this host (set EXTENSION_DIRECTORY_ALLOW_PRIVATE=true for a directory on your own network)';
  }
  if (isIP(host)) {
    return isPrivateAddress(host)
      ? 'extensionDirectoryUrl resolves to a private address (set EXTENSION_DIRECTORY_ALLOW_PRIVATE=true for a directory on your own network)'
      : null;
  }
  try {
    const addresses = await lookup(host, { all: true });
    if (addresses.some((a) => isPrivateAddress(a.address))) {
      return 'extensionDirectoryUrl resolves to a private address (set EXTENSION_DIRECTORY_ALLOW_PRIVATE=true for a directory on your own network)';
    }
  } catch {
    return `extensionDirectoryUrl: ${host} could not be resolved`;
  }
  return null;
}

export class DirectoryError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'DirectoryError';
  }
}

const MAX_REDIRECTS = 5;

export interface DirectoryRequest {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export type DirectoryFetch = (url: string, init?: DirectoryRequest) => Promise<Response>;

/**
 * Whether the deployment itself names this address: the official directory,
 * or EXTENSION_DIRECTORY_URL, whose host may be on the operator's own network
 * (also over https where the variable says http). An address saved in the
 * admin is not one.
 */
function isNamedByDeployment(url: URL): boolean {
  if (url.protocol === 'https:' && isBuiltInHost(url.href)) return true;
  const configured = process.env.EXTENSION_DIRECTORY_URL;
  if (!configured || !URL.canParse(configured)) return false;
  const named = new URL(configured);
  return url.origin === named.origin
    || (named.protocol === 'http:' && url.protocol === 'https:' && url.hostname === named.hostname);
}

/**
 * Every request to the extension directory. The answers go back to the admin
 * session, so a private address is asked only when the operator named it or
 * allows them all (EXTENSION_DIRECTORY_ALLOW_PRIVATE=true). That is decided
 * for the address the request connects to, and again for each redirect.
 */
export const fetchFromDirectory: DirectoryFetch = async (url, init = {}) => {
  if (allowsPrivate()) return fetch(url, init);
  let current = new URL(url);
  let request = init;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let res: Response;
    try {
      res = isNamedByDeployment(current)
        ? await fetch(current.href, { ...request, redirect: 'manual' })
        : (await fetchPublicUrl(current.href, request)) as unknown as Response;
    } catch (error) {
      if (!(error instanceof DisallowedUrlError)) throw error;
      throw new DirectoryError(
        `The extension directory leads to ${current.host}, which is a private address (set EXTENSION_DIRECTORY_ALLOW_PRIVATE=true for a directory on your own network)`,
        502,
      );
    }
    const location = [301, 302, 303, 307, 308].includes(res.status) ? res.headers.get('location') : null;
    if (!location) return res;
    await res.body?.cancel().catch(() => {});
    current = new URL(location, current);
    // As fetch does it: only 307 and 308 repeat a POST.
    if (request.method === 'POST' && res.status < 307) request = { signal: request.signal, headers: { Accept: 'application/json' } };
  }
  throw new DirectoryError('The extension directory redirects too many times', 502);
};
