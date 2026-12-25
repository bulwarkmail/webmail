import { formatDomainList, rowToServerEntry, type JmapServerRow } from '@/lib/admin/jmap-server-rows';

/** The setup wizard's settings, and the checks it runs on them before saving. */

export type State = 'bootstrap' | 'configured' | 'env-managed';

export interface StatusResponse {
  state: State;
  authenticated: boolean;
  readOnly: boolean;
  partialConfig: Record<string, unknown> | null;
  /** A mail proxy for IMAP servers runs next to Bulwark (LEGACY_PROXY_URL). */
  mailProxy?: boolean;
}

export interface WizardConfig {
  // Server
  appName: string;
  jmapServerUrl: string;
  stalwartFeaturesEnabled: boolean;
  jmapServers: JmapServerRow[];
  jmapServerAutoPickByDomain: boolean;
  /** The mail server speaks IMAP, so the mail proxy is Bulwark's server; saved by its own route. */
  usesMailProxy: boolean;
  // Auth
  oauthEnabled: boolean;
  oauthOnly: boolean;
  oauthClientId: string;
  oauthClientSecret: string;
  oauthIssuerUrl: string;
  // Security
  sessionSecret: string;
  settingsSyncEnabled: boolean;
  telemetryEnabled: boolean;
  // Logging
  logFormat: 'text' | 'json';
  logLevel: 'error' | 'warn' | 'info' | 'debug';
  // Branding
  faviconUrl: string;
  appLogoLightUrl: string;
  appLogoDarkUrl: string;
  loginLogoLightUrl: string;
  loginLogoDarkUrl: string;
  loginCompanyName: string;
  loginImprintUrl: string;
  loginPrivacyPolicyUrl: string;
  loginWebsiteUrl: string;
}

export const EMPTY_CONFIG: WizardConfig = {
  appName: 'Bulwark Webmail',
  jmapServerUrl: '',
  stalwartFeaturesEnabled: true,
  jmapServers: [],
  jmapServerAutoPickByDomain: false,
  usesMailProxy: false,
  oauthEnabled: false,
  oauthOnly: false,
  oauthClientId: '',
  oauthClientSecret: '',
  oauthIssuerUrl: '',
  sessionSecret: '',
  settingsSyncEnabled: true,
  telemetryEnabled: false,
  logFormat: 'text',
  logLevel: 'info',
  faviconUrl: '',
  appLogoLightUrl: '',
  appLogoDarkUrl: '',
  loginLogoLightUrl: '',
  loginLogoDarkUrl: '',
  loginCompanyName: '',
  loginImprintUrl: '',
  loginPrivacyPolicyUrl: '',
  loginWebsiteUrl: '',
};

/** The shortest session secret the server takes (app/api/setup/step). */
export const MIN_SESSION_SECRET_LENGTH = 32;


export function generateSessionSecret(): string {
  // 32 random bytes, base64-encoded - same shape as `openssl rand -base64 32`.
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}


/** The branding fields, the empty ones too: the step route drops their saved value, so the bundled default applies. */
export function brandingValues(config: WizardConfig): Record<string, string> {
  const fields: Record<string, string> = {
    faviconUrl: config.faviconUrl,
    appLogoLightUrl: config.appLogoLightUrl,
    appLogoDarkUrl: config.appLogoDarkUrl,
    loginLogoLightUrl: config.loginLogoLightUrl,
    loginLogoDarkUrl: config.loginLogoDarkUrl,
    loginCompanyName: config.loginCompanyName,
    loginImprintUrl: config.loginImprintUrl,
    loginPrivacyPolicyUrl: config.loginPrivacyPolicyUrl,
    loginWebsiteUrl: config.loginWebsiteUrl,
  };
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value.trim()]));
}


/** Whether the saved settings send Bulwark's own requests to the mail proxy (PUT /api/setup/mail-proxy). */
export function usesMailProxy(partial: Record<string, unknown>): boolean {
  return typeof partial.jmapInternalServerUrl === 'string' && partial.jmapInternalServerUrl !== '';
}

/**
 * The wizard's settings with what is saved already. With a mail proxy set up
 * and no server chosen, the first step starts with an IMAP server.
 */
export function savedConfig(prev: WizardConfig, status: StatusResponse): WizardConfig {
  const partial = status.partialConfig ?? {};
  return { ...mergePartial(prev, partial), usesMailProxy: usesMailProxy(partial) || (status.mailProxy === true && !partial.jmapServerUrl) };
}

function mergePartial(prev: WizardConfig, partial: Record<string, unknown>): WizardConfig {
  const next: WizardConfig = { ...prev };
  for (const key of Object.keys(prev) as (keyof WizardConfig)[]) {
    const incoming = partial[key];
    if (incoming === undefined) continue;
    if (key === 'jmapServers') {
      // Server stores canonical shape; wizard form uses csv domains string.
      next.jmapServers = canonicalToRows(incoming);
      continue;
    }
    if (typeof incoming === typeof prev[key] || prev[key] === '' || prev[key] === false) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (next as any)[key] = incoming;
    }
  }
  return next;
}

function canonicalToRows(value: unknown): JmapServerRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item): JmapServerRow | null => {
      if (!item || typeof item !== 'object') return null;
      const e = item as Record<string, unknown>;
      const id = typeof e.id === 'string' ? e.id : '';
      const label = typeof e.label === 'string' ? e.label : '';
      const url = typeof e.url === 'string' ? e.url : '';
      const domains = Array.isArray(e.domains) ? formatDomainList(e.domains) : '';
      if (!id || !url) return null;
      return { id, label, url, domains };
    })
    .filter((r): r is JmapServerRow => r !== null);
}

export function rowsToCanonical(rows: JmapServerRow[]) {
  return rows.map(rowToServerEntry).filter((entry) => entry !== null);
}

export function hasAnyBranding(c: WizardConfig): boolean {
  return Boolean(
    c.loginCompanyName ||
      c.faviconUrl ||
      c.appLogoLightUrl ||
      c.appLogoDarkUrl ||
      c.loginLogoLightUrl ||
      c.loginLogoDarkUrl ||
      c.loginWebsiteUrl ||
      c.loginImprintUrl ||
      c.loginPrivacyPolicyUrl,
  );
}

export function isInsecureHttpUrl(url: string): boolean {
  return /^http:\/\//i.test(url.trim());
}

/**
 * The JMAP URL is called directly from the user's browser. A URL that only
 * resolves on the operator's machine or LAN (localhost, RFC1918, .local mDNS)
 * works during setup but breaks for any real user. Surface a soft warning
 * so the operator catches this before going live.
 */
export function isPrivateOrLocalHostUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  let host: string;
  try {
    host = new URL(trimmed).hostname.toLowerCase();
  } catch {
    return false;
  }
  // Strip IPv6 brackets, if any.
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local')) return true;
  if (host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
  // IPv4 literal: only flag the well-known private/loopback/link-local ranges.
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

export function detectInsecureContext(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.location.protocol !== 'http:') return false;
  // Browsers treat localhost/loopback as "potentially trustworthy" and accept
  // Secure cookies even without TLS, so the wizard still works there. In dev
  // we still want to render the warning so we can preview it without spinning
  // up a non-loopback host.
  const host = window.location.hostname;
  const isLoopback =
    host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (isLoopback && process.env.NODE_ENV !== 'development') {
    return false;
  }
  return true;
}
