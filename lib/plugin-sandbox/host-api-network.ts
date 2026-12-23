// The network a plugin reaches: same-origin /api/* routes it declared
// (http.post), outside servers on its httpOrigins allowlist (http.fetch,
// event streams), OAuth with a third party, and requests that carry a
// stored credential through the server (proxy.*).

import type { InstalledPlugin } from '../plugin-types';
import type { ApiMethods } from './api-method';
import { useAuthStore } from '@/stores/auth-store';
import { apiFetch, getPathPrefix, withBasePath } from '../browser-navigation';
import { createOAuthState } from '../plugin-oauth';
import { reportUploadProgress } from '../upload-progress';
import { noThirdPartyTraffic } from '../third-party-mode';
import { closeEventStream, openEventStream, OUTSIDE_OFF_MESSAGE } from './event-streams';
import { proxyAccounts, proxyCancel, proxyConnect, proxyDisconnect, proxyFetch } from './proxy-client';
import { MAX_PLUGIN_FETCH_BYTES } from './host-api-input';
import { originInHttpOrigins } from './http-origins';

// ─── http.post (same-origin /api/*) ───────────────────────────

/**
 * Returns true iff `path` is permitted by the plugin's `apiPostPaths`
 * allowlist. Entries are either exact paths (must equal `path`) or prefixes
 * that end with `/` (`path` must start with the entry).
 */
function isApiPostPathAllowed(path: string, allowlist: readonly string[]): boolean {
  for (const entry of allowlist) {
    if (typeof entry !== 'string' || !entry.startsWith('/api/')) continue;
    if (entry.endsWith('/')) {
      if (path === entry || path.startsWith(entry)) return true;
    } else if (path === entry) {
      return true;
    }
  }
  return false;
}

/**
 * Whether a plugin may still POST to the translation route itself, with
 * "/api/translate" in its `apiPostPaths`: the form Translate 1.x and other
 * older plugins use. Deprecated: api.translate (the `translate` permission)
 * does the same without the plugin naming the route or the provider. Set
 * this to false to close the route to plugins again; api.translate keeps
 * working, the host calls the route itself.
 *
 * While open it hands the plugin no user data and no reach the admin didn't
 * accept: the admin sees the path in apiPostPaths at install, the route
 * returns only the translation of the text the plugin sends, goes only to
 * the admin's own LibreTranslate, whatever provider the plugin names (none
 * set up: `not_configured`), and limits the calls per user.
 */
export const PLUGIN_TRANSLATE_ROUTE_OPEN: boolean = true;

/**
 * The webmail's own routes under `/api/`. They are the webmail's, not the
 * plugins': they act with the user's session, or make this server do
 * something. A plugin may POST to those in PLUGIN_POST_OPEN_ROUTES and to
 * none of the others, whatever its `apiPostPaths` lists; any other path is
 * a service the operator put beside the webmail (jitsi-meet's sidecar).
 *
 * Every folder in `app/api` is named here; plugin-http-post-denied-paths.test.ts
 * fails while one is missing.
 *
 * Listed by their segment, not as `/api/...` strings: the Lite build reads
 * every such string in a client chunk as an endpoint the browser calls and
 * refuses the ones it has no stand-in for (scripts/lite/verify.mjs).
 */
export const WEBMAIL_API_ROUTES: ReadonlySet<string> = new Set([
  'account', 'account-archive', 'admin', 'auth', 'bimi', 'booking-pages', 'caldav', 'config', 'connector', 'dev-jmap',
  'devices', 'errors', 'favicon', 'fetch-ical', 'health', 'meeting-polls', 'metrics', 'notification-badge', 'offline',
  'og-image', 'plugin-approval-status', 'plugin-proxy', 'plugin-secrets', 'plugin-signing-pubkey', 'plugins', 'push',
  'pwa-icon', 'pwa-screenshot', 'ready', 'remote-content', 'settings', 'setup', 'system', 'translate', 'version',
  'webdav', 'wkd-lookup', 'wopi',
]);

/**
/** The webmail's routes a plugin may POST to when it lists them. */
const PLUGIN_POST_OPEN_ROUTES: ReadonlySet<string> = new Set(PLUGIN_TRANSLATE_ROUTE_OPEN ? ['translate'] : []);

 * Checked on the path the router will see: decoded once and with repeated
 * slashes collapsed, so `/api/%61dmin/...` cannot pass for something else.
 */
export function isPluginPostDenied(pathname: string): boolean {
  let routePath: string;
  try {
    routePath = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  routePath = routePath.replace(/\/{2,}/g, '/');
  if (!routePath.startsWith('/api/')) return false;
  const route = routePath.slice('/api/'.length).split('/')[0].toLowerCase();
  return WEBMAIL_API_ROUTES.has(route) && !PLUGIN_POST_OPEN_ROUTES.has(route);
}

interface PluginHttpPostOptions {
  headers?: Record<string, string>;
  /**
   * Staged-attachment file id (the one `onBeforeBlobUpload` handed to the
   * plugin) to report byte-level upload progress for. Only meaningful on a
   * `Blob`/`File` body. Progress goes to the host-side registry the composer
   * listens on (`lib/upload-progress.ts`), never back into the sandbox, so
   * the attachment chip can show a real percentage while a plugin offloads
   * the file. Reports for an id the composer isn't tracking are dropped.
   */
  progressFileId?: string;
}

/**
 * Namespace a plugin must use for its own upload metadata headers. Anything
 * outside it (and `Content-Type`) is refused, so a plugin can never reach the
 * credential headers the host attaches to the request.
 */
const PLUGIN_HEADER_PREFIX = 'x-plugin-';

function applyPluginUploadHeaders(
  provided: Record<string, string> | undefined,
  target: Record<string, string>,
): void {
  for (const [name, value] of Object.entries(provided ?? {})) {
    const lower = name.toLowerCase();
    if (lower !== 'content-type' && !lower.startsWith(PLUGIN_HEADER_PREFIX)) {
      throw new Error(
        `Header ${name} is not allowed on a binary plugin upload (use Content-Type or an X-Plugin-* header)`,
      );
    }
    target[name] = String(value);
  }
}

async function doHttpPost(
  plugin: InstalledPlugin,
  path: string,
  body: unknown,
  options?: PluginHttpPostOptions,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  if (typeof path !== 'string' || !path.startsWith('/api/')) {
    throw new Error('path must start with /api/');
  }
  const url = new URL(path, window.location.origin);
  if (url.origin !== window.location.origin) {
    throw new Error('path must resolve to the same origin');
  }
  // Per-plugin path allow-list. Comparison is on the pathname only (query
  // strings don't widen the surface, so we ignore them here).
  const allow = plugin.apiPostPaths ?? [];
  if (allow.length === 0) {
    throw new Error(`Plugin "${plugin.id}" has no apiPostPaths declared`);
  }
  if (!isApiPostPathAllowed(url.pathname, allow)) {
    throw new Error(`Path ${url.pathname} not in plugin apiPostPaths allowlist`);
  }
  if (isPluginPostDenied(url.pathname)) {
    throw new Error(`Path ${url.pathname} is not available to plugins`);
  }
  const { client } = useAuthStore.getState();
  const headers: Record<string, string> = {};
  let requestBody: BodyInit;

  if (body instanceof Blob) {
    // Binary upload: the plugin owns Content-Type and any X-Plugin-* metadata
    // the receiving route needs. Stock behaviour for every other body type is
    // unchanged - it is still serialized as JSON.
    applyPluginUploadHeaders(options?.headers, headers);
    const hasContentType = Object.keys(headers).some(h => h.toLowerCase() === 'content-type');
    if (!hasContentType && body.type) {
      headers['Content-Type'] = body.type;
    }
    requestBody = body;
  } else {
    headers['Content-Type'] = 'application/json';
    requestBody = JSON.stringify(body);
  }

  // Applied last so plugin-supplied headers can never override credentials.
  if (client) {
    headers['Authorization'] = client.getAuthHeader();
    headers['X-JMAP-Username'] = client.getUsername();
  }

  // Progress requires XMLHttpRequest: fetch() exposes no upload progress
  // events (request streaming is Chrome-only), and the JMAP client's blob
  // upload already made the same trade for the same reason (#333). Callers
  // that don't ask for progress keep the fetch path untouched.
  if (body instanceof Blob && options?.progressFileId !== undefined) {
    const fileId = options.progressFileId;
    if (typeof fileId !== 'string' || fileId.length === 0 || fileId.length > 128) {
      throw new Error('progressFileId must be a non-empty string of at most 128 characters');
    }
    return xhrPost(url.pathname + url.search, headers, body, (loaded, total) =>
      reportUploadProgress(fileId, loaded, total),
    );
  }

  const res = await apiFetch(url.pathname + url.search, {
    method: 'POST',
    headers,
    body: requestBody,
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

/**
 * POST via XMLHttpRequest so `xhr.upload.onprogress` can report transferred
 * bytes. Same shape of result as the fetch path in `doHttpPost`; the path is
 * prefixed exactly like `apiFetch` does for a same-origin `/api/*` path.
 */
function xhrPost(
  path: string,
  headers: Record<string, string>,
  body: Blob,
  onProgress: (loaded: number, total: number) => void,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', getPathPrefix() + path);
    for (const [name, value] of Object.entries(headers)) {
      xhr.setRequestHeader(name, value);
    }
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded, event.total);
    };
    xhr.onload = () => {
      let data: unknown = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* non-JSON body */ }
      resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data });
    };
    xhr.onerror = () => reject(new Error('Network error during plugin upload'));
    xhr.ontimeout = () => reject(new Error('Plugin upload timed out'));
    xhr.send(body);
  });
}

// ─── http.fetch (cross-origin, manifest-allowlisted) ──────────

interface PluginFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | ArrayBuffer | ArrayBufferView | null;
}

// The http.fetch body is copied across postMessage twice (text and bytes);
// MAX_PLUGIN_FETCH_BYTES (host-api-input.ts) caps it like every other body
// the host hands a plugin.

async function readCapped(res: Response, limit: number): Promise<ArrayBuffer> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    void res.body?.cancel().catch(() => {});
    throw new Error(`Response is larger than ${limit} bytes`);
  }
  if (!res.body) return res.arrayBuffer();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      void reader.cancel().catch(() => {});
      throw new Error(`Response is larger than ${limit} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

/** The address a plugin may reach from the browser, or the reason it may not. */
function outsideTarget(plugin: InstalledPlugin, rawUrl: unknown): { url: URL; allowlist: string[] } {
  // Such a plugin isn't started in the no-third-party mode; this is the
  // second lock in case one runs anyway (#903). A plugin the mode lets run
  // (admin-entered servers through the proxy) has no outside fetch either.
  if (noThirdPartyTraffic()) throw new Error(OUTSIDE_OFF_MESSAGE);
  if (typeof rawUrl !== 'string') throw new Error('url must be a string');
  let url: URL;
  try { url = new URL(rawUrl); } catch { throw new Error('url must be absolute https://'); }
  const allowlist = plugin.httpOrigins ?? [];
  if (allowlist.length === 0) {
    throw new Error(`Plugin "${plugin.id}" has no httpOrigins declared`);
  }
  if (!originInHttpOrigins(url, allowlist)) {
    throw new Error(`Origin ${url.origin} not in plugin httpOrigins allowlist`);
  }
  return { url, allowlist };
}

async function doHttpFetch(plugin: InstalledPlugin, rawUrl: string, init?: PluginFetchInit) {
  const { url, allowlist } = outsideTarget(plugin, rawUrl);
  const safeHeaders: Record<string, string> = {};
  if (init?.headers) {
    for (const [k, v] of Object.entries(init.headers)) {
      const lower = k.toLowerCase();
      if (lower === 'cookie' || lower === 'x-jmap-username') continue;
      safeHeaders[k] = v;
    }
  }
  const res = await fetch(url.toString(), {
    method: init?.method ?? 'GET',
    headers: safeHeaders,
    body: (init?.body ?? undefined) as BodyInit | undefined,
    credentials: 'omit',
    mode: 'cors',
    redirect: 'follow',
  });
  // fetch() can't stop at a cross-origin redirect and still tell us where it
  // was going, so it follows, and the plugin only gets the answer if the
  // last hop is still allowlisted. The request carries the webmail origin,
  // so a host that trusts that origin in CORS would otherwise answer it.
  if (res.url) {
    let finalUrl: URL | null = null;
    try { finalUrl = new URL(res.url); } catch { /* opaque */ }
    if (!finalUrl || !originInHttpOrigins(finalUrl, allowlist)) {
      void res.body?.cancel().catch(() => {});
      throw new Error(`Request was redirected to ${finalUrl?.origin ?? 'an unknown origin'}, which is not in plugin httpOrigins allowlist`);
    }
  }
  // Sandboxed plugin can't hold a Response object across the boundary, so
  // we read the body once and return it as text + arrayBuffer (base64).
  const headers: Record<string, string> = {};
  res.headers.forEach((val, key) => { headers[key.toLowerCase()] = val; });
  const buf = await readCapped(res, MAX_PLUGIN_FETCH_BYTES);
  let text: string | null = null;
  try { text = new TextDecoder('utf-8', { fatal: false }).decode(buf); } catch { text = null; }
  return {
    ok: res.ok,
    status: res.status,
    statusText: res.statusText,
    headers,
    bodyText: text,
    bodyBytes: new Uint8Array(buf),
  };
}

export const NETWORK_METHODS: ApiMethods = {
  'http.post': { permission: 'http:post', run: (plugin, args) => doHttpPost(plugin, args[0] as string, args[1], args[2] as PluginHttpPostOptions | undefined) },
  'http.fetch': { permission: 'http:fetch', run: (plugin, args) => doHttpFetch(plugin, args[0] as string, args[1] as PluginFetchInit | undefined) },
  'http.openEventStream': {
    permission: 'http:fetch',
    run: (plugin, args, context) => {
      const { url, allowlist } = outsideTarget(plugin, args[0]);
      openEventStream(plugin.id, url, (to) => originInHttpOrigins(to, allowlist), args[1], context?.eventSink ?? null);
    },
  },
  'http.closeEventStream': { permission: 'http:fetch', run: (plugin, args) => { closeEventStream(plugin.id, args[0]); } },
  // OAuth with a third party: a state value bound to this plugin, and the
  // redirect URI the provider sends the user back to.
  'oauth.createState': { permission: 'http:fetch', run: (plugin) => createOAuthState(plugin.id) },
  'oauth.getRedirectUri': {
    permission: 'http:fetch',
    run: () => {
      const locale = (globalThis as unknown as { __APP_LOCALE__?: string }).__APP_LOCALE__ || 'en';
      return `${window.location.origin}${withBasePath(`/${encodeURIComponent(locale)}/plugins/oauth/callback`)}`;
    },
  },
  // Requests with a credential, through the server (lib/plugin-secrets).
  'proxy.fetch': { permission: 'http:proxy', run: (plugin, args, context) => proxyFetch(plugin, args, context?.sink ?? null) },
  'proxy.cancel': { permission: 'http:proxy', run: (plugin, args) => { proxyCancel(plugin, args[0]); } },
  'proxy.connect': { permission: 'http:proxy', run: (plugin, args) => proxyConnect(plugin, args) },
  'proxy.accounts': { permission: 'http:proxy', run: (plugin) => proxyAccounts(plugin) },
  'proxy.disconnect': { permission: 'http:proxy', run: (plugin, args) => proxyDisconnect(plugin, args) },
};
