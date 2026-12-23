import { logger } from '@/lib/logger';
import { readFileEnv } from '@/lib/read-file-env';
import { encodeRemoteUrl } from '@/lib/remote-content-proxy';
import { namesPublicHost } from '@/lib/security/url-guard';

/**
 * A remote content proxy the operator runs, which /api/remote-content hands
 * its fetches to: REMOTE_CONTENT_PROXY_URL, and REMOTE_CONTENT_PROXY_KEY or
 * REMOTE_CONTENT_PROXY_KEY_FILE.
 *
 * Such a proxy keeps one cache and one egress point for remote pictures,
 * shared by every mail client behind it. The route still decides from the
 * bytes what the browser gets; only the fetch moves.
 *
 * Read from the environment only, like LIBRETRANSLATE_URL: the key goes
 * wherever the URL points, so neither is an admin setting.
 */
export interface RemoteContentDelegate {
  /** Base URL, no trailing slash; a picture is requested at `<url>/i/<token>`. */
  url: string;
  /** Sent as `Authorization: Bearer`; never leaves the server otherwise. */
  key: string;
}

let lastWarning = '';

function warnOnce(message: string): void {
  if (message === lastWarning) return;
  lastWarning = message;
  logger.warn(message);
}

export function resetDelegateWarningForTests(): void {
  lastWarning = '';
}

/** An http(s) base URL without credentials, query or fragment, or null. */
function parseBaseUrl(raw: string): string | null {
  if (/[?#]/.test(raw)) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  return parsed.href.replace(/\/+$/, '');
}

/**
 * The configured proxy, or null when the route fetches pictures itself.
 * Half a configuration, or a URL that isn't one, is logged once and leaves
 * the route fetching by itself.
 */
export function remoteContentDelegate(): RemoteContentDelegate | null {
  const rawUrl = (process.env.REMOTE_CONTENT_PROXY_URL ?? '').trim();
  const key = (process.env.REMOTE_CONTENT_PROXY_KEY ?? '').trim()
    || readFileEnv(process.env.REMOTE_CONTENT_PROXY_KEY_FILE)
    || '';
  if (!rawUrl && !key) return null;
  if (!rawUrl || !key) {
    warnOnce('Remote content proxy not used: REMOTE_CONTENT_PROXY_URL and a key (REMOTE_CONTENT_PROXY_KEY or _KEY_FILE) are both needed; remote pictures are fetched directly');
    return null;
  }
  const url = parseBaseUrl(rawUrl);
  if (!url) {
    warnOnce('Remote content proxy not used: REMOTE_CONTENT_PROXY_URL must be an http(s) address without credentials, query or fragment; remote pictures are fetched directly');
    return null;
  }
  return { url, key };
}

/**
 * The proxy's answer for one picture, or null when it has none. The token is
 * written again from the address, so one picture has one token at the proxy.
 * The proxy's address is operator configuration, not something a message
 * chose, so it skips the public-address guard: a proxy on a private network
 * is the usual case. The picture's address is what a message chose: one that
 * names an internal host is not handed on. What a public name resolves to,
 * and where a picture redirects, only the proxy sees. A redirect of the
 * proxy's own is not followed.
 */
export async function fetchFromDelegate(
  delegate: RemoteContentDelegate,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Response | null> {
  if (!namesPublicHost(url)) return null;
  const res = await fetch(`${delegate.url}/i/${encodeRemoteUrl(url)}`, {
    method: 'GET',
    redirect: 'manual',
    headers: { ...headers, Authorization: `Bearer ${delegate.key}` },
    signal,
  });
  if (res.ok) return res;
  await res.body?.cancel().catch(() => {});
  return null;
}
