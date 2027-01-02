/**
 * Multi-server JMAP support: schema, parsing, lookup, and redaction helpers.
 */
import { isDesktopTrustedServer } from '@/lib/desktop/trusted-servers';
import { parseHttpUrl, trimUrl } from '@/lib/http-url';
import { isTokenAuthMethod, type SecretMethod } from '@/lib/oauth/client-auth';
import { oauthClientOf } from './jmap-server-rows';


export interface JmapServerOAuthConfig {
  clientId?: string;
  issuerUrl?: string;
  clientSecret?: string;
  /**
   * Path of a file the secret is read from, as OAUTH_CLIENT_SECRET_FILE is.
   * Only from the environment or config.json, never from the dashboard, which
   * must not name a file of this server to send anywhere (withStoredClientSecrets).
   */
  clientSecretFile?: string;
  /** How the client secret goes to this server's provider; absent for automatic. Never sent to the browser outside the admin dashboard. */
  tokenAuthMethod?: SecretMethod;
  /** Text of this server's sign-in button, e.g. "Sign in with Google"; the generic SSO label otherwise. */
  buttonLabel?: string;
  /** The provider's logout URL, used instead of a discovered end_session_endpoint (#1279). Never sent to the browser. */
  endSessionUrl?: string;
}

export interface JmapServerEntry {
  id: string;
  label: string;
  url: string;
  domains?: string[];
  /**
   * The server's superusers may open the admin console without the admin
   * password (stalwartAdminAccess "auto"), as those of the instance's own
   * server (jmapServerUrl) may. Off unless the admin sets it: a listed server
   * may be run by someone else. Never sent to the browser outside the admin
   * dashboard.
   */
  adminAccess?: boolean;
  /**
   * Where Bulwark's own server reaches this server, when `url` (what browsers
   * use) doesn't work from inside its network (#1294). Never sent to the
   * browser outside the admin dashboard.
   */
  internalUrl?: string;
  /**
   * Only as an extra account, next to a sign-in to a server that isn't
   * extra-only (#1687): left off the sign-in page and refused by the sign-in
   * routes without one (lib/auth/extra-account.ts). For a legacy-proxy.
   */
  extraAccountOnly?: boolean;
  oauth?: JmapServerOAuthConfig & {
    /**
     * Set on the admin dashboard's view of an entry instead of the secret
     * itself: an admin session may change the secret but never read it
     * back. Never persisted.
     */
    hasClientSecret?: boolean;
    /** On the same view: serversWithoutClientSecret (lib/oauth/token-exchange.ts). Never persisted. */
    needsClientSecret?: boolean;
  };
}

export interface PublicJmapServerEntry {
  id: string;
  label: string;
  url: string;
  domains: string[];
  /** Offered when adding an account, not on the first sign-in. */
  extraAccountOnly?: boolean;
  oauth?: {
    clientId?: string;
    issuerUrl?: string;
    buttonLabel?: string;
  };
}

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

/** Parse the raw config value (may be array, string JSON, or null). */
export function parseJmapServers(raw: unknown): JmapServerEntry[] {
  if (!raw) return [];
  let value = raw;
  if (typeof value === 'string') {
    if (!value.trim()) return [];
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: JmapServerEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Record<string, unknown>;
    const id = typeof e.id === 'string' ? e.id.trim() : '';
    const label = typeof e.label === 'string' ? e.label.trim() : '';
    const url = typeof e.url === 'string' ? trimUrl(e.url) : '';
    if (!id || !ID_RE.test(id) || seen.has(id)) continue;
    if (!url || !parseHttpUrl(url)) continue;
    seen.add(id);
    const domains = Array.isArray(e.domains)
      ? e.domains
          .filter((d): d is string => typeof d === 'string')
          .map((d) => d.trim().toLowerCase())
          .filter(Boolean)
      : [];
    let oauth: JmapServerOAuthConfig | undefined;
    if (e.oauth && typeof e.oauth === 'object') {
      const o = e.oauth as Record<string, unknown>;
      const clientId = typeof o.clientId === 'string' ? o.clientId.trim() : '';
      const issuerUrl = typeof o.issuerUrl === 'string' ? trimUrl(o.issuerUrl) : '';
      const clientSecret = typeof o.clientSecret === 'string' ? o.clientSecret : '';
      const clientSecretFile = typeof o.clientSecretFile === 'string' ? o.clientSecretFile.trim() : '';
      const tokenAuthMethod = isTokenAuthMethod(o.tokenAuthMethod) && o.tokenAuthMethod !== 'auto' ? o.tokenAuthMethod : undefined;
      const buttonLabel = typeof o.buttonLabel === 'string' ? o.buttonLabel.trim().slice(0, 64) : '';
      // Kept as written: some providers' logout path ends in a slash.
      const endSessionUrl = typeof o.endSessionUrl === 'string' ? o.endSessionUrl.trim() : '';
      if (clientId || issuerUrl || clientSecret || clientSecretFile || tokenAuthMethod || endSessionUrl) {
        oauth = {};
        if (clientId) oauth.clientId = clientId;
        if (issuerUrl && parseHttpUrl(issuerUrl)) oauth.issuerUrl = issuerUrl;
        if (clientSecret) oauth.clientSecret = clientSecret;
        if (clientSecretFile) oauth.clientSecretFile = clientSecretFile;
        if (tokenAuthMethod) oauth.tokenAuthMethod = tokenAuthMethod;
        if (buttonLabel) oauth.buttonLabel = buttonLabel;
        if (endSessionUrl && parseHttpUrl(endSessionUrl)) oauth.endSessionUrl = endSessionUrl;
      }
    }
    const internalUrl = typeof e.internalUrl === 'string' ? trimUrl(e.internalUrl) : '';
    out.push({
      id,
      label: label || id,
      url,
      ...(domains.length > 0 ? { domains } : {}),
      ...(internalUrl && parseHttpUrl(internalUrl) ? { internalUrl } : {}),
      ...(oauth ? { oauth } : {}),
      // Only an explicit true: anything else is the default, off.
      ...(e.adminAccess === true ? { adminAccess: true } : {}),
      ...(e.extraAccountOnly === true ? { extraAccountOnly: true } : {}),
    });
  }
  return out;
}

/**
 * Whether a superuser of `serverUrl` counts as an admin of this webmail: the
 * instance's own server (`globalServerUrl`; without one, the only entry of a
 * list of one), or a listed server the admin marked with `adminAccess`. URLs
 * compare like {@link findServerByUrl}: scheme, host in any letter case, path
 * without trailing slashes.
 */
export function grantsAdminAccess(
  serverUrl: string,
  globalServerUrl: string | null | undefined,
  servers: JmapServerEntry[],
): boolean {
  const target = normalizeUrl(serverUrl);
  if (globalServerUrl) {
    if (normalizeUrl(globalServerUrl) === target) return true;
  } else if (servers.length === 1 && normalizeUrl(servers[0].url) === target) {
    return true;
  }
  return servers.some((s) => s.adminAccess === true && normalizeUrl(s.url) === target);
}

/**
 * An entry with its own OAuth client and a button label gets a sign-in button
 * of its own on the login page, even while OAuth is off globally. A client id
 * alone keeps its older meaning: the registered client that password and TOTP
 * logins use, which must not start offering OAuth on its own.
 */
export function offersOwnOAuth(server: PublicJmapServerEntry | undefined): boolean {
  return !!(server?.oauth?.clientId && server.oauth.buttonLabel);
}

/** Strip secrets for client-side exposure. */
export function redactJmapServers(servers: JmapServerEntry[]): PublicJmapServerEntry[] {
  return servers.map((s) => ({
    id: s.id,
    label: s.label,
    url: s.url,
    domains: s.domains ?? [],
    ...(s.extraAccountOnly ? { extraAccountOnly: true } : {}),
    ...(s.oauth && (s.oauth.clientId || s.oauth.issuerUrl)
      ? {
          oauth: {
            ...(s.oauth.clientId ? { clientId: s.oauth.clientId } : {}),
            ...(s.oauth.issuerUrl ? { issuerUrl: s.oauth.issuerUrl } : {}),
            ...(s.oauth.buttonLabel ? { buttonLabel: s.oauth.buttonLabel } : {}),
          },
        }
      : {}),
  }));
}

/**
 * The admin dashboard's view: every field except the per-server OAuth client
 * secret, which is replaced by `hasClientSecret`. The dashboard shows the
 * global client secret and the session secret the same way (`hasValue`), so
 * that a stolen admin session cannot lift the secrets in one request.
 */
export function redactJmapServersForAdmin(servers: JmapServerEntry[]): JmapServerEntry[] {
  return servers.map((s) => {
    if (!s.oauth) return s;
    const { clientSecret, clientSecretFile, hasClientSecret: _ignored, ...rest } = s.oauth;
    void _ignored;
    return { ...s, oauth: { ...rest, ...(clientSecret || clientSecretFile ? { hasClientSecret: true } : {}) } };
  });
}

/**
 * Complete a dashboard-submitted server list with the client secrets already
 * stored. The dashboard never holds the secret, so an entry that still has an
 * OAuth block but names no `clientSecret` keeps the stored one; an explicit
 * empty string clears it, and dropping the OAuth block or naming another
 * client or provider drops the secret with it. The path of a secret's file
 * comes from the stored entry alone, whatever was sent. Operates on the raw
 * request value so the caller can still validate it.
 */
export function withStoredClientSecrets(incoming: unknown, stored: JmapServerEntry[]): unknown {
  if (!Array.isArray(incoming)) return incoming;
  const storedById = new Map(stored.map((entry) => [entry.id, entry]));
  return incoming.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const e = item as Record<string, unknown>;
    if (typeof e.id !== 'string' || !e.oauth || typeof e.oauth !== 'object') return item;
    const o = e.oauth as Record<string, unknown>;
    const { hasClientSecret: _flag, clientSecretFile: _sent, ...oauth } = o;
    void _flag;
    void _sent;
    const before = storedById.get(e.id.trim());
    if (!before || oauthClientOf({ ...before.oauth, url: before.url }) !== oauthClientOf({ ...oauth, url: e.url })) return { ...e, oauth };
    const { clientSecret, clientSecretFile } = before.oauth ?? {};
    if (oauth.clientSecret === undefined && clientSecret) oauth.clientSecret = clientSecret;
    if (clientSecretFile) oauth.clientSecretFile = clientSecretFile;
    return { ...e, oauth };
  });
}

export function findServerById(servers: JmapServerEntry[], id: string | null | undefined): JmapServerEntry | undefined {
  if (!id) return undefined;
  return servers.find((s) => s.id === id);
}

/** The form two server URLs are compared in: host lower-cased, no trailing slash. */
export function normalizeUrl(url: string): string {
  try {
    const u = new URL(trimUrl(url));
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return trimUrl(url).toLowerCase();
  }
}

export function findServerByUrl(servers: JmapServerEntry[], url: string | null | undefined): JmapServerEntry | undefined {
  if (!url) return undefined;
  const target = normalizeUrl(url);
  return servers.find((s) => normalizeUrl(s.url) === target);
}

/**
 * Resolve a client-supplied JMAP URL to a trusted upstream URL by checking it
 * against the configured server list and the global `jmapServerUrl`. Returns
 * null when no match is found. Used by API routes that need to forward auth
 * requests upstream without being tricked into hitting internal hosts.
 */
export function resolveTrustedJmapUrl(
  requestedUrl: string | null | undefined,
  globalServerUrl: string | null | undefined,
  servers: JmapServerEntry[],
): string | null {
  if (!requestedUrl) {
    return globalServerUrl ? trimUrl(globalServerUrl) : null;
  }
  const target = normalizeUrl(requestedUrl);
  if (globalServerUrl && normalizeUrl(globalServerUrl) === target) {
    return trimUrl(globalServerUrl);
  }
  const matched = servers.find((s) => normalizeUrl(s.url) === target);
  if (matched) return matched.url;
  // A server the user approved in the desktop app. Spelled out, not IS_DESKTOP_BUILD:
  // only this form lets the bundler drop the branch and the module behind it, so
  // that no other build holds this path at all (scripts/standalone-guard.mjs checks).
  if (process.env.NEXT_PUBLIC_BULWARK_DESKTOP === '1' && isDesktopTrustedServer(requestedUrl)) return trimUrl(requestedUrl);
  // No match - caller decides whether to honor the request anyway (e.g. when
  // allowCustomJmapEndpoint is enabled).
  return null;
}
