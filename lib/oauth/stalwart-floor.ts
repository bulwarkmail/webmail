import { STALWART_SCOPE_FULL } from '@/lib/oauth/scopes';

/**
 * What Stalwart's OAuth discovery document (`/.well-known/oauth-authorization-server`)
 * says about the floor. Stalwart lists its own scopes there from 1.0.3 on, so
 * its document without `urn:stalwart:oauth:scope:full` comes from 0.16 or
 * 1.0.0 to 1.0.2. Only Stalwart's own document counts, told by its token
 * endpoint (`<issuer>/auth/token`; the issuer is Stalwart's public URL,
 * which may be another host than the JMAP URL). Another provider behind a
 * reverse proxy, or a server that isn't Stalwart, is `unknown`.
 */
export function discoveredStalwartFloor(metadata: unknown): 'supported' | 'too_old' | 'unknown' {
  const document = (metadata && typeof metadata === 'object' ? metadata : {}) as {
    issuer?: unknown;
    token_endpoint?: unknown;
    scopes_supported?: unknown;
  };
  if (typeof document.issuer !== 'string' || !Array.isArray(document.scopes_supported)) return 'unknown';
  if (document.token_endpoint !== `${document.issuer.replace(/\/+$/, '')}/auth/token`) return 'unknown';
  return document.scopes_supported.includes(STALWART_SCOPE_FULL) ? 'supported' : 'too_old';
}
