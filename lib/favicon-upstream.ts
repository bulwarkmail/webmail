/**
 * Where sender icons come from: DuckDuckGo's icon service by default, or the
 * administrator's own service from FAVICON_UPSTREAM_URL. `{domain}` in the
 * template is replaced with the sender's root domain, for example:
 *   FAVICON_UPSTREAM_URL=https://api.xinac.net/icon/?url=https://{domain}
 *
 * The host in the template is fixed: the sender domain may only fill a path
 * or query part, never decide which host this server contacts. A host set
 * here is configured by the administrator, so it stays reachable with the
 * no-third-party mode on, unlike the built-in DuckDuckGo default.
 */

import { isBuiltInHost } from './built-in-hosts';

export const DEFAULT_FAVICON_UPSTREAM_TEMPLATE = 'https://icons.duckduckgo.com/ip3/{domain}.ico';

export interface FaviconUpstream {
  /** The template as configured, `{domain}` still in place. */
  template: string;
  /** The host (and port when not the default) this server contacts. */
  host: string;
  /** scheme://host[:port], for the admin list and the page's CSP. */
  origin: string;
}

// Used only to parse the template; a value no one would configure as a real
// host, so finding it in the hostname means `{domain}` controls the host.
const DOMAIN_PLACEHOLDER = 'favicon-domain-placeholder.invalid';

/** A template's parsed service, or null when it is malformed or unsafe. */
export function parseFaviconUpstream(value: string): FaviconUpstream | null {
  const template = value.trim();
  if (!template || [...template].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) return null;
  let url: URL;
  try {
    url = new URL(template.replaceAll('{domain}', DOMAIN_PLACEHOLDER));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  if (url.hostname.includes('*')) return null;
  // `{domain}` must not choose the host or port: that would turn a fixed
  // administrator-configured service into a lookup of arbitrary sender hosts.
  if (url.hostname.includes(DOMAIN_PLACEHOLDER) || url.port.includes(DOMAIN_PLACEHOLDER)) return null;
  return { template, host: url.host.toLowerCase(), origin: url.origin };
}

/** The upstream this server uses: the configured template, or DuckDuckGo when unset; null when invalid. */
export function resolveFaviconUpstream(value: string | undefined | null): FaviconUpstream | null {
  const configured = value?.trim();
  return parseFaviconUpstream(configured || DEFAULT_FAVICON_UPSTREAM_TEMPLATE);
}

/**
 * The upstream the administrator configured, when it is a valid template
 * pointing at a host of their own (not the built-in DuckDuckGo default).
 */
export function configuredFaviconUpstream(value: string | undefined | null): FaviconUpstream | null {
  const raw = value?.trim();
  if (!raw) return null;
  const parsed = parseFaviconUpstream(raw);
  return parsed && !isBuiltInHost(parsed.origin) ? parsed : null;
}

/** configuredFaviconUpstream from the process environment. */
export function envConfiguredFaviconUpstream(): FaviconUpstream | null {
  const env = typeof process !== 'undefined' ? process.env : undefined;
  return configuredFaviconUpstream(env?.FAVICON_UPSTREAM_URL);
}

/** The URL to fetch for a sender's root domain. */
export function faviconUpstreamUrl(domain: string, template: string): string {
  return template.replaceAll('{domain}', encodeURIComponent(domain));
}
