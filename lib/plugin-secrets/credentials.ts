// Credentials a plugin may use through the server proxy (/api/plugin-proxy).
// The plugin names a credential by id; the server adds the secret to the
// request and forwards it only to the credential's origin. The secret never
// reaches the plugin.
//
// A plugin declares its credentials in its manifest:
//
//   "credentials": {
//     "nextcloud": { "label": "Nextcloud", "scope": "user", "inject": { "type": "basic" } },
//     "openai": {
//       "label": "OpenAI", "scope": "admin", "inject": { "type": "bearer" },
//       "secretKey": "apiKey", "originKey": "baseUrl"
//     }
//   }
//
// scope "admin": the secret is a `type: "secret"` field of the plugin's admin
// config (configSchema), and the origin is fixed in the manifest (`origin`) or
// read from an admin config field (`originKey`).
// scope "user": the user connects their own account in a dialog the host
// shows; the origin is fixed in the manifest or chosen by the user there.
// With `appPassword: { permissions: [...] }` (and `inject: { type: "basic" }`)
// the account is the one the user is signed in to: the server makes an app
// password on it with only the listed Stalwart permissions and stores it with
// the login name, so the user types nothing.

import { checkAppPasswordPermissions } from './app-password-permissions';

export type CredentialInject =
  | { type: 'none' }
  | { type: 'bearer' }
  | { type: 'basic' }
  | { type: 'header'; name: string; prefix?: string };

export interface AdminCredentialSpec {
  label: string;
  scope: 'admin';
  inject: CredentialInject;
  /** configSchema key holding the secret; it must be `type: "secret"`. */
  secretKey: string;
  /** Fixed origin, or */
  origin?: string;
  /** configSchema key holding the origin (a URL; only its origin is used). */
  originKey?: string;
  /** configSchema key holding the user name for basic auth. */
  usernameKey?: string;
}

export interface UserCredentialSpec {
  label: string;
  scope: 'user';
  inject: CredentialInject;
  /** Fixed origin; when absent the user enters the server address. */
  origin?: string;
  /**
   * The server makes the secret: an app password on the mail server the user
   * is signed in to, which is then also the origin, with only these Stalwart
   * permissions (and sign-in). Only with `basic`.
   */
  appPassword?: { permissions: string[] };
  /**
   * How to revoke the secret on its own server, when the administrator
   * removes the plugin: the server then sends this request with each user's
   * stored secret (as `inject` adds it) to that user's server, before it
   * deletes their account here. Best effort and bounded in time
   * (revoke.ts). A path on the credential's own server, no query.
   */
  revoke?: CredentialRevoke;
}

/** A request that revokes a user credential's secret on its own server (UserCredentialSpec.revoke). */
export interface CredentialRevoke {
  method: 'DELETE' | 'POST';
  path: string;
  /** A few plain headers the service needs (Nextcloud: OCS-APIRequest). */
  headers?: Record<string, string>;
}

export const MAX_REVOKE_HEADERS = 4;
const REVOKE_PATH_RE = /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]{0,255}$/;
const REVOKE_HEADER_VALUE_RE = /^[\x20-\x7e]{0,200}$/;
/** Headers a revoke may not set: the secret goes in by `inject` alone, the rest is the server's. */
const REVOKE_FORBIDDEN_HEADERS = new Set(['authorization', 'cookie', 'host', 'content-length', 'transfer-encoding', 'connection', 'proxy-authorization', 'user-agent']);

/** A credential's `revoke`, or an error. */
export function checkRevoke(value: unknown): { revoke: CredentialRevoke } | { error: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'revoke must be an object' };
  const r = value as Record<string, unknown>;
  if (r.method !== 'DELETE' && r.method !== 'POST') return { error: 'revoke.method must be "DELETE" or "POST"' };
  // Not "//host/...": that is another server's address.
  if (typeof r.path !== 'string' || !REVOKE_PATH_RE.test(r.path) || r.path.startsWith('//') || r.path.split('/').some((part) => part === '..' || part === '.')) {
    return { error: 'revoke.path must be a path on the credential\'s server, starting with /, without a query' };
  }
  let headers: Record<string, string> | undefined;
  if (r.headers !== undefined) {
    if (!r.headers || typeof r.headers !== 'object' || Array.isArray(r.headers)) return { error: 'revoke.headers must be an object' };
    const entries = Object.entries(r.headers as Record<string, unknown>);
    if (entries.length > MAX_REVOKE_HEADERS) return { error: `revoke.headers: at most ${MAX_REVOKE_HEADERS}` };
    headers = {};
    for (const [name, v] of entries) {
      if (!HEADER_NAME_RE.test(name) || REVOKE_FORBIDDEN_HEADERS.has(name.toLowerCase()) || isCredentialHeader(name)) {
        return { error: `revoke.headers: "${name}" can't be set` };
      }
      if (typeof v !== 'string' || !REVOKE_HEADER_VALUE_RE.test(v)) return { error: `revoke.headers.${name} must be plain text of at most 200 characters` };
      headers[name] = v;
    }
  }
  return { revoke: { method: r.method, path: r.path, ...(headers ? { headers } : {}) } };
}

export type CredentialSpec = AdminCredentialSpec | UserCredentialSpec;

export const MAX_CREDENTIALS_PER_PLUGIN = 8;
export const CREDENTIAL_ID_RE = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * The request headers a credential may put its secret into: `Authorization`
 * and the API-key headers of the services the official plugins talk to,
 * none of which the proxy hands back to a plugin. A name is letters, digits
 * and hyphens, compared without regard to case. A service with another
 * header gets its name added here.
 */
export const CREDENTIAL_HEADER_NAMES: readonly string[] = [
  'Authorization', 'X-API-Key', 'X-Goog-Api-Key', 'DHL-API-Key', '17token', 'secretkey',
];
const CREDENTIAL_HEADERS = new Set(CREDENTIAL_HEADER_NAMES.map((name) => name.toLowerCase()));
/** What a header name looks like at all. */
const HEADER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

/** Whether a credential may put its secret into the request header `name`. */
export function isCredentialHeader(name: unknown): name is string {
  return typeof name === 'string' && HEADER_NAME_RE.test(name) && CREDENTIAL_HEADERS.has(name.toLowerCase());
}

/**
 * The header names in a `credentials` block that are outside the list, for
 * a block that was stored before the list existed (a kept version).
 */
export function unlistedCredentialHeaders(credentials: unknown): string[] {
  if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) return [];
  const out = new Set<string>();
  for (const spec of Object.values(credentials as Record<string, unknown>)) {
    const inject = (spec as { inject?: { type?: unknown; name?: unknown } } | null)?.inject;
    if (inject?.type === 'header' && !isCredentialHeader(inject.name)) out.add(String(inject.name));
  }
  return [...out];
}

/**
 * The origin (scheme + host + port) of a URL, or null. https only, except
 * http for origins the admin listed in PLUGIN_PROXY_PRIVATE_ORIGINS.
 */
export function credentialOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === 'https:') return url.origin;
  if (url.protocol === 'http:' && privateProxyOrigins().includes(url.origin)) return url.origin;
  return null;
}

/**
 * Why an address an admin enters for a credential's server (a config field
 * named as `originKey`) can't be used, or null when it can or the field is
 * no credential's server. The proxy uses only what credentialOrigin accepts
 * and otherwise treats the credential as missing, so the plugin would tell
 * its users that the administrator hasn't set it up.
 */
export function credentialOriginProblem(
  credentials: Record<string, CredentialSpec> | undefined,
  key: string,
  value: unknown,
): string | null {
  if (!credentials || typeof value !== 'string' || !value.trim()) return null;
  if (!Object.values(credentials).some((c) => c?.scope === 'admin' && c.originKey === key)) return null;
  const trimmed = value.trim();
  if (credentialOrigin(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return 'Enter the whole address, starting with https://.';
  }
  if (url.username || url.password) return 'Leave the user name and password out of the address.';
  if (url.protocol === 'http:') {
    return `Bulwark reaches this server only over https. For a server on your own network without https, add ${url.origin} to PLUGIN_PROXY_PRIVATE_ORIGINS in the webmail's environment and restart the webmail.`;
  }
  return 'Enter an address that starts with https://.';
}

/**
 * Origins on the admin's own network the proxy may reach although they are
 * private addresses (a Nextcloud on the LAN). Comma separated, from
 * PLUGIN_PROXY_PRIVATE_ORIGINS. Everything else must resolve to a public
 * address.
 */
export function privateProxyOrigins(): string[] {
  const raw = (typeof process !== 'undefined' && process.env?.PLUGIN_PROXY_PRIVATE_ORIGINS) || '';
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      const url = new URL(trimmed);
      if (url.protocol === 'https:' || url.protocol === 'http:') out.push(url.origin);
    } catch { /* ignore */ }
  }
  return out;
}

export function checkInject(value: unknown): CredentialInject | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  switch (v.type) {
    case 'none':
    case 'bearer':
    case 'basic':
      return { type: v.type };
    case 'header': {
      if (!isCredentialHeader(v.name)) return null;
      if (v.prefix !== undefined && (typeof v.prefix !== 'string' || v.prefix.length > 32 || /[\r\n]/.test(v.prefix))) return null;
      return { type: 'header', name: v.name, ...(typeof v.prefix === 'string' ? { prefix: v.prefix } : {}) };
    }
    default:
      return null;
  }
}

/**
 * Check a manifest's `credentials` block. `configSchema` is the manifest's
 * admin config schema, which admin credentials must point into.
 */
export function checkCredentials(
  value: unknown,
  configSchema: Record<string, { type?: string }> | undefined,
): { credentials?: Record<string, CredentialSpec>; errors: string[] } {
  if (value === undefined) return { errors: [] };
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { errors: ['credentials must be an object'] };
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_CREDENTIALS_PER_PLUGIN) {
    return { errors: [`At most ${MAX_CREDENTIALS_PER_PLUGIN} credentials`] };
  }
  const errors: string[] = [];
  const out: Record<string, CredentialSpec> = {};
  for (const [id, raw] of entries) {
    const where = `credentials.${id}`;
    if (!CREDENTIAL_ID_RE.test(id)) { errors.push(`${where}: invalid id`); continue; }
    if (!raw || typeof raw !== 'object') { errors.push(`${where} must be an object`); continue; }
    const c = raw as Record<string, unknown>;
    if (typeof c.label !== 'string' || !c.label.trim() || c.label.length > 80) { errors.push(`${where}.label is required (max 80 characters)`); continue; }
    const inject = checkInject(c.inject);
    if (!inject) {
      const asked = c.inject as { type?: unknown; name?: unknown } | null | undefined;
      // Name the header when it is one, so the admin and the author see what to change.
      const named = asked && typeof asked === 'object' && asked.type === 'header'
        && typeof asked.name === 'string' && HEADER_NAME_RE.test(asked.name) && !isCredentialHeader(asked.name);
      errors.push(named
        ? `${where}.inject is invalid: "${asked.name}" is not a header a credential may use (${CREDENTIAL_HEADER_NAMES.join(', ')})`
        : `${where}.inject is invalid`);
      continue;
    }
    let fixedOrigin: string | undefined;
    if (c.origin !== undefined) {
      const origin = credentialOrigin(c.origin);
      if (!origin) { errors.push(`${where}.origin must be an https origin`); continue; }
      fixedOrigin = origin;
    }
    if (c.scope === 'user') {
      let appPassword: { permissions: string[] } | undefined;
      if (c.appPassword !== undefined) {
        const checked = checkAppPasswordPermissions(c.appPassword);
        if ('error' in checked) { errors.push(`${where}.${checked.error}`); continue; }
        if (inject.type !== 'basic') { errors.push(`${where}.appPassword needs inject "basic"`); continue; }
        appPassword = checked;
      }
      let revoke: CredentialRevoke | undefined;
      if (c.revoke !== undefined) {
        const checked = checkRevoke(c.revoke);
        if ('error' in checked) { errors.push(`${where}.${checked.error}`); continue; }
        // An app password on the mail server is revoked with the user's own session.
        if (appPassword) { errors.push(`${where}.revoke can't go with appPassword`); continue; }
        if (inject.type === 'none') { errors.push(`${where}.revoke needs a secret to send`); continue; }
        revoke = checked.revoke;
      }
      out[id] = {
        label: c.label, scope: 'user', inject,
        ...(fixedOrigin ? { origin: fixedOrigin } : {}),
        ...(appPassword ? { appPassword } : {}),
        ...(revoke ? { revoke } : {}),
      };
      continue;
    }
    if (c.scope !== 'admin') { errors.push(`${where}.scope must be "admin" or "user"`); continue; }
    if (c.appPassword !== undefined) { errors.push(`${where}.appPassword is only for scope "user"`); continue; }
    if (c.revoke !== undefined) { errors.push(`${where}.revoke is only for scope "user"`); continue; }
    const field = (key: unknown, name: string, type?: string): string | null => {
      if (typeof key !== 'string' || !configSchema?.[key]) {
        errors.push(`${where}.${name} must name a configSchema field`);
        return null;
      }
      if (type && configSchema[key].type !== type) {
        errors.push(`${where}.${name} must name a "${type}" field`);
        return null;
      }
      return key;
    };
    const secretKey = field(c.secretKey, 'secretKey', 'secret');
    if (!secretKey) continue;
    if (!fixedOrigin && c.originKey === undefined) { errors.push(`${where} needs origin or originKey`); continue; }
    const originKey = c.originKey === undefined ? undefined : field(c.originKey, 'originKey');
    if (originKey === null) continue;
    const usernameKey = c.usernameKey === undefined ? undefined : field(c.usernameKey, 'usernameKey');
    if (usernameKey === null) continue;
    out[id] = {
      label: c.label, scope: 'admin', inject, secretKey,
      ...(fixedOrigin ? { origin: fixedOrigin } : {}),
      ...(originKey ? { originKey } : {}),
      ...(usernameKey ? { usernameKey } : {}),
    };
  }
  return { credentials: errors.length ? undefined : out, errors };
}

/**
 * The header to add for a secret, or null when the credential adds none: it
 * has no secret, it is of the `none` kind, or it names a header outside the
 * list. The last one holds for a credential that was stored before the list
 * existed (an installed plugin, an account a user connected): its request
 * goes out without the secret, and the service answers as it does to anyone.
 */
export function authHeaderFor(
  inject: CredentialInject,
  secret: string | undefined,
  username: string | undefined,
): [string, string] | null {
  if (!secret || inject.type === 'none') return null;
  switch (inject.type) {
    case 'bearer':
      return ['authorization', `Bearer ${secret}`];
    case 'basic':
      return ['authorization', `Basic ${Buffer.from(`${username ?? ''}:${secret}`, 'utf8').toString('base64')}`];
    case 'header':
      if (!isCredentialHeader(inject.name)) return null;
      return [inject.name.toLowerCase(), `${inject.prefix ?? ''}${secret}`];
  }
}
