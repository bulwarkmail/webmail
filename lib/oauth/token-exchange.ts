import { logger } from '@/lib/logger';
import { observeUpstream } from '@/lib/metrics/upstream';
import { discoverOAuth, discoverSignInMetadata } from '@/lib/oauth/discovery';
import type { EndpointValidator, IssuerRule, OAuthMetadata, SignInDiscovery } from '@/lib/oauth/discovery';
import { configuredServer, discoveryBase, globalDiscoveryBase, signInIssuerRule } from '@/lib/oauth/sign-in-servers';
import { isPublicHttpUrl } from '@/lib/security/url-guard';
import { readFileEnv } from '@/lib/read-file-env';
import { configManager } from '@/lib/admin/config-manager';
import { parseJmapServers, findServerById, type JmapServerEntry } from '@/lib/admin/jmap-servers';
import { stalwartDefaultClient, stalwartKnowsClient } from '@/lib/auth/stalwart-password-login';
import { getOauthResource } from '@/lib/oauth/tokens';
import type { CustomUpstream } from '@/lib/oauth/custom-upstream';
import { answerFields, readRefusal } from '@/lib/oauth/answer-summary';
import { oauthRequest, secretMethod, type OAuthRequest, type SecretMethod } from '@/lib/oauth/client-auth';
import { discoveryFetch, fetchProviderEndpoint } from '@/lib/oauth/provider-fetch';
import { OAUTH_ANSWER_MAX_BYTES, readJsonCapped } from '@/lib/security/capped-body';
import { httpOrigin } from '@/lib/http-url';

// Fallback OAuth client id used when no client is configured. The password+TOTP
// login route mints tokens against the mail server's built-in OAuth with this
// id (Stalwart gets a client of its own where it knows none by that id, see
// defaultClientOptions), so
// refreshing/revoking those tokens must fall back to the same id instead of
// failing on the missing OAUTH_CLIENT_ID (#873).
export const DEFAULT_CLIENT_ID = 'bulwark-webmail';

export interface ClientConfigOptions {
  /**
   * Client id to use when none is configured. Only pass this for operations on
   * tokens that may have been minted by the TOTP login fallback; flows that
   * initiate OAuth (authorize URL, code exchange, SSO) must keep failing loudly
   * so a misconfiguration surfaces at login rather than as a broken session.
   */
  fallbackClientId?: string;
  /**
   * The server this token belongs to when it's in no configured list: the
   * desktop app's accounts (lib/oauth/custom-upstream.ts). Wins over `serverId`
   * and the global server, and the configured client secret is never sent to it.
   */
  upstream?: CustomUpstream | null;
  /**
   * Exact OAuth client id that minted this password-login token (from the
   * sign-in stamp, parked handoff, or old-stamp resolution). Wins over the
   * currently configured client id and keeps discovery on `serverUrl`.
   */
  clientId?: string;
  /**
   * True when `clientId` was dynamically registered by Bulwark itself. Always
   * public: never sends the configured client secret.
   */
  clientRegistered?: boolean;
  /**
   * The token was minted by the mail server itself (password login), so
   * discovery, renewal and revocation must stay on `serverUrl` even if an
   * external OAuth issuer is configured later.
   */
  mailServerIssuer?: boolean;
}

// SSRF guard for OAuth discovery. `discoveryUrl` comes from admin config (the
// issuer or the JMAP server, see getRequiredConfig), and discovery has already
// connected to it, so endpoints on that same origin are trusted the way the
// configured JMAP server is in stalwart-context. Rejecting them broke
// split-horizon DNS, where the issuer's public hostname resolves to an
// in-cluster address (#1028). Every other endpoint in the document must still
// resolve publicly, so a spoofed or compromised document cannot aim the token
// or revocation request at another internal host. When
// `oauthAllowPrivateEndpoints` is set, the admin opts out of the guard
// entirely, for IdPs that advertise endpoints on other internal hosts.
// The request to an endpoint applies the same rule again when it connects
// (lib/oauth/provider-fetch.ts).
export function getDiscoveryValidator(
  discoveryUrl: string,
  extraTrustedUrls?: ReadonlyArray<string | null | undefined>,
  opts?: { typed?: boolean },
): EndpointValidator | undefined {
  if (opts?.typed) {
    return (endpoint: string) => isPublicHttpUrl(endpoint);
  }
  const allowPrivate = configManager.get<boolean>('oauthAllowPrivateEndpoints', false);
  if (allowPrivate) return undefined;
  const allowed = new Set<string>();
  const issuerOrigin = httpOrigin(discoveryUrl);
  if (issuerOrigin) allowed.add(issuerOrigin);
  for (const url of extraTrustedUrls ?? []) {
    const origin = url ? httpOrigin(url) : null;
    if (origin) allowed.add(origin);
  }
  return async (endpoint: string) => {
    const origin = httpOrigin(endpoint);
    return (origin !== null && allowed.has(origin)) || isPublicHttpUrl(endpoint);
  };
}

function getGlobalClientSecret(): string {
  const adminSecret = configManager.get<string>('oauthClientSecret', '');
  if (adminSecret) return adminSecret;

  const adminFileSecret = readFileEnv(
    configManager.get<string>('oauthClientSecretFile', ''),
  );
  if (adminFileSecret) return adminFileSecret;

  return process.env.OAUTH_CLIENT_SECRET || readFileEnv(process.env.OAUTH_CLIENT_SECRET_FILE) || '';
}

function getServerEntry(serverId?: string | null) {
  if (!serverId) return undefined;
  const servers = parseJmapServers(configManager.get<unknown>('jmapServers', []));
  return findServerById(servers, serverId);
}

function getGlobalClientId(): string | undefined {
  return configManager.get<string>('oauthClientId', '') || process.env.OAUTH_CLIENT_ID;
}

export function getRequiredConfig(serverId?: string | null, options?: ClientConfigOptions) {
  if (options?.upstream) {
    const { clientId, serverUrl } = options.upstream;
    return {
      clientId,
      serverUrl,
      discoveryUrl: discoveryBase(serverUrl),
      serverId: undefined,
      endSessionUrl: undefined,
      resource: undefined,
      trustedUrls: undefined as ReadonlyArray<string> | undefined,
    };
  }
  const entry = getServerEntry(serverId);

  const globalClientId = getGlobalClientId();
  const { serverUrl: globalServerUrl, issuerUrl: globalIssuerUrl } = configuredServer();

  const serverUrl = entry?.url || globalServerUrl;
  // When the user picked a server, discovery must stay on that server: its
  // own issuer if configured, otherwise the server itself. The global
  // OAUTH_ISSUER_URL only applies when no server entry was resolved, or it
  // would silently send every server's SSO to server 1's IdP. (#952)
  const configuredIssuer = entry ? (entry.oauth?.issuerUrl || entry.url) : globalIssuerUrl;
  const mailServerOnly = Boolean(options?.mailServerIssuer || options?.clientId || options?.clientRegistered);
  const clientId = options?.clientId || entry?.oauth?.clientId || globalClientId || options?.fallbackClientId;
  const issuerUrl = mailServerOnly ? serverUrl : configuredIssuer;

  if (!clientId || !serverUrl) {
    throw new Error(`OAuth misconfigured: ${[!clientId && 'OAUTH_CLIENT_ID', !serverUrl && 'JMAP_SERVER_URL'].filter(Boolean).join(', ')} not set`);
  }
  const discoveryUrl = discoveryBase(issuerUrl?.trim() || serverUrl);
  if (issuerUrl !== undefined && issuerUrl !== '' && !issuerUrl.trim()) {
    logger.warn('OAUTH_ISSUER_URL is set but empty, falling back to JMAP_SERVER_URL for discovery');
  }
  // When a password login runs discovery on the mail server while an admin also
  // configured a second host name as OAUTH_ISSUER_URL (same Stalwart under two
  // names in a private network), endpoints on that configured issuer remain
  // trusted for this server; no other private host is allowed.
  const configuredIssuerBase = configuredIssuer?.trim() ? discoveryBase(configuredIssuer.trim()) : null;
  const trustedUrls = mailServerOnly && configuredIssuerBase && httpOrigin(configuredIssuerBase) !== httpOrigin(discoveryUrl)
    ? [configuredIssuerBase]
    : undefined;
  // Belongs to the same provider as the issuer, so the same rule applies:
  // the global OAUTH_END_SESSION_URL only without a server entry (#1279).
  const endSessionUrl = mailServerOnly
    ? undefined
    : entry
      ? entry.oauth?.endSessionUrl
      : (configManager.get<string>('oauthEndSessionUrl', '') || process.env.OAUTH_END_SESSION_URL)?.trim() || undefined;
  // The resource names an API of the global provider, so it follows the
  // issuer's rule too: never sent to a server entry's provider (#1461).
  const resource = mailServerOnly || entry ? undefined : getOauthResource() || undefined;
  return { clientId, serverUrl, discoveryUrl, serverId: entry?.id, endSessionUrl, resource, trustedUrls };
}

/**
 * Options for refreshing or revoking a token.
 *
 * - Typed servers (`upstream`) always use their own sealed client id.
 * - Password sign-ins with a client id in the stamp/handoff always use that
 *   exact id at the mail server (`mailServerIssuer: true`).
 * - Old password-login stamps without a client id ask the mail server whether
 *   it knows the configured client (using it if yes, falling back to the
 *   default/registered client if no, and throwing on outage so renewal retries
 *   instead of guessing or leaking a secret).
 * - Other slots (SSO or pre-stamp cookies) use the configured client, or ask
 *   Stalwart for its default/registered client when none is configured.
 */
export async function defaultClientOptions(
  serverId?: string | null,
  upstream?: CustomUpstream | null,
  opts?: { clientId?: string; clientRegistered?: boolean; mailServerIssuer?: boolean },
): Promise<ClientConfigOptions> {
  if (upstream) return { upstream };
  if (opts?.clientId) {
    return {
      clientId: opts.clientId,
      ...(opts.clientRegistered ? { clientRegistered: true } : {}),
      mailServerIssuer: true,
    };
  }
  if (opts?.mailServerIssuer) {
    const entry = getServerEntry(serverId);
    const configuredClientId = entry?.oauth?.clientId || getGlobalClientId();
    const { serverUrl } = getRequiredConfig(serverId, { fallbackClientId: DEFAULT_CLIENT_ID, mailServerIssuer: true });
    if (configuredClientId) {
      const knowsConfigured = await stalwartKnowsClient(serverUrl, configuredClientId, true);
      if (knowsConfigured) return { clientId: configuredClientId, mailServerIssuer: true };
    }
    const fallback = await stalwartDefaultClient(serverUrl, DEFAULT_CLIENT_ID, true);
    return {
      clientId: fallback.clientId,
      ...(fallback.registered ? { clientRegistered: true } : {}),
      mailServerIssuer: true,
    };
  }
  const baseOptions: ClientConfigOptions = { fallbackClientId: DEFAULT_CLIENT_ID };
  const { clientId, serverUrl } = getRequiredConfig(serverId, baseOptions);
  if (clientId !== DEFAULT_CLIENT_ID) return baseOptions;
  const fallback = await stalwartDefaultClient(serverUrl, DEFAULT_CLIENT_ID, true);
  return {
    fallbackClientId: fallback.clientId,
    ...(fallback.registered ? { clientRegistered: true } : {}),
  };
}

/**
 * Whether an entry's client is the global one at the global provider, the
 * only place the global secret goes. A client id or an issuer the entry names
 * must be the global one; issuers compare as the addresses discovery runs
 * against.
 *
 * An entry that names no issuer has its own mail server as provider
 * (getRequiredConfig), and gets the global secret there on purpose: a global
 * client beside servers without OAuth details of their own means that client
 * on each of them.
 */
function hasGlobalClient({ oauth }: JmapServerEntry): boolean {
  return (!oauth?.clientId || oauth.clientId === getGlobalClientId())
    && (!oauth?.issuerUrl || discoveryBase(oauth.issuerUrl) === globalDiscoveryBase());
}

/**
 * The client secret for a server and whose it is: the entry's own, the global
 * one, or none. An entry that names a file has a secret of its own, so it gets
 * none while the file can't be read.
 */
function resolveClientSecret(entry: JmapServerEntry | undefined): { secret: string; from: 'entry' | 'global' | null } {
  const own = entry?.oauth?.clientSecret || readFileEnv(entry?.oauth?.clientSecretFile);
  if (own) return { secret: own, from: 'entry' };
  const usesGlobal = !entry || (!entry.oauth?.clientSecretFile && hasGlobalClient(entry));
  return usesGlobal ? { secret: getGlobalClientSecret(), from: 'global' } : { secret: '', from: null };
}

export function getClientSecret(serverId?: string | null): string {
  return resolveClientSecret(getServerEntry(serverId)).secret;
}

/**
 * The listed servers whose client is left without the secret its admin may
 * expect: a global one is set but isn't theirs (hasGlobalClient), or their
 * own file can't be read. Fine for a public client; a confidential one can't
 * sign in until its secret is set.
 */
export function serversWithoutClientSecret(): JmapServerEntry[] {
  return parseJmapServers(configManager.get<unknown>('jmapServers', [])).filter((entry) =>
    resolveClientSecret(entry).from === null && (!!entry.oauth?.clientSecretFile || getGlobalClientSecret() !== ''));
}

/** At start: name the servers of serversWithoutClientSecret and what to set. */
export function reportServersWithoutClientSecret(): void {
  for (const { id, oauth } of serversWithoutClientSecret()) {
    const why = oauth?.clientSecretFile
      ? 'its clientSecretFile is empty or can\'t be read'
      : 'its client ID or issuer isn\'t the global one, so the global client secret isn\'t used for it';
    logger.warn(`The server "${id}" in the server list has no OAuth client secret of its own: ${why}. Set clientSecret or clientSecretFile in its oauth block, unless its client is public.`);
  }
}

/**
 * How the secret of getClientSecret goes to a provider that announces `supported`.
 * The setting belongs to the secret: the global one applies to the global
 * secret, unless the server entry has one.
 */
export function clientSecretMethod(supported: readonly string[] | undefined, serverId?: string | null): SecretMethod {
  const entry = getServerEntry(serverId);
  const setting = entry?.oauth?.tokenAuthMethod
    ?? (resolveClientSecret(entry).from === 'global' ? configManager.get<string>('oauthTokenAuthMethod', 'auto') : 'auto');
  return secretMethod(setting, supported);
}

/**
 * Whether the server's client is confidential. Tokens minted for it can only
 * be refreshed with the secret, which never leaves this server - so a paired
 * phone renews them through the webmail (see lib/auth/pair-bundle.ts).
 */
export function hasClientSecret(serverId?: string | null): boolean {
  return getClientSecret(serverId) !== '';
}

/**
 * `issuerRule` (for a sign-in, lib/oauth/sign-in-servers.ts signInIssuerRule):
 * which metadata `issuer` counts (lib/oauth/discovery.ts). Without it the
 * issuer isn't checked, as for renewing and revoking tokens.
 */
export async function getMetadata(serverId?: string | null, options?: ClientConfigOptions, issuerRule?: IssuerRule): Promise<OAuthMetadata | null> {
  const { discoveryUrl, trustedUrls } = getRequiredConfig(serverId, options);
  const typed = Boolean(options?.upstream && !options.upstream.trusted);
  return discoverOAuth(discoveryUrl, {
    validateEndpoint: getDiscoveryValidator(discoveryUrl, trustedUrls, { typed }),
    request: discoveryFetch(options?.upstream),
    issuerRule,
  });
}

/** The metadata for a request to the token endpoint, which it is sure to name. */
export async function getTokenMetadata(serverId?: string | null, options?: ClientConfigOptions, issuerRule?: IssuerRule): Promise<OAuthMetadata> {
  const metadata = await getMetadata(serverId, options, issuerRule);
  if (!metadata?.token_endpoint) {
    throw new Error('OAuth token endpoint not found');
  }
  return metadata;
}

export async function getTokenEndpoint(serverId?: string | null, options?: ClientConfigOptions, issuerRule?: IssuerRule): Promise<string> {
  return (await getTokenMetadata(serverId, options, issuerRule)).token_endpoint;
}

/** A configured server's metadata under the sign-in rule, or why there is none (lib/oauth/discovery.ts). */
export async function discoverSignIn(serverId?: string | null): Promise<SignInDiscovery> {
  const { discoveryUrl } = getRequiredConfig(serverId);
  return discoverSignInMetadata(discoveryUrl, { validateEndpoint: getDiscoveryValidator(discoveryUrl), issuerRule: signInIssuerRule() });
}

/** The request for `base` to the token or revocation endpoint of the provider with this metadata, from the configured client. */
export function buildOAuthRequest(base: Record<string, string>, metadata: OAuthMetadata | null, serverId?: string | null, options?: ClientConfigOptions): OAuthRequest {
  const { clientId, resource } = getRequiredConfig(serverId, options);
  const fields = { ...base };
  // RFC 8707 section 2.2: the resource indicator from the authorization request
  // also goes on the token request. IdPs built on node-oidc-provider with
  // useGrantedResource off (Logto, for one) only issue a JWT for the API when
  // the token request names it, and otherwise return an opaque token that
  // Stalwart rejects. Revocation (no grant_type) does not take a resource.
  if (resource && (base.grant_type === 'authorization_code' || base.grant_type === 'refresh_token')) {
    fields.resource = resource;
  }
  const entry = options?.upstream ? undefined : getServerEntry(serverId);
  const configuredClientId = entry?.oauth?.clientId || getGlobalClientId() || DEFAULT_CLIENT_ID;
  // The secret goes along only when this id is the client configured now for
  // this server (matching sign-in), never for a typed server or a client we
  // registered ourselves.
  const sendSecret = !options?.upstream && !options?.clientRegistered && clientId === configuredClientId;
  const secret = sendSecret ? getClientSecret(serverId) : '';
  const supported = (base.grant_type ? undefined : metadata?.revocation_endpoint_auth_methods_supported)
    ?? metadata?.token_endpoint_auth_methods_supported;
  return {
    ...oauthRequest(fields, { id: clientId, secret, method: clientSecretMethod(supported, serverId) }),
    providerSupports: supported ?? 'not announced',
  };
}

export interface TokenResult {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  /** OIDC id token, kept for RP-initiated logout (`id_token_hint`). */
  id_token?: string;
}

export async function exchangeCodeForTokens(
  code: string,
  codeVerifier: string,
  redirectUri: string,
  serverId?: string | null,
  options?: ClientConfigOptions,
): Promise<TokenResult> {
  // A code goes only to the token endpoint of metadata whose issuer passes the
  // sign-in rule: the issuer the callback was checked against. The desktop
  // app's server of its own (`upstream`) is the one the user typed; it checks
  // the answer itself.
  const metadata = await getTokenMetadata(serverId, options, options?.upstream ? undefined : signInIssuerRule());

  const request = buildOAuthRequest({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  }, metadata, serverId, options);

  // It carries the code, the PKCE verifier and the client secret. The
  // endpoint was validated; a redirect would re-send all of it to a host
  // that was not, so none is followed.
  const { discoveryUrl, trustedUrls } = getRequiredConfig(serverId, options);
  const tokenResponse = await observeUpstream('oauth', () => fetchProviderEndpoint(metadata.token_endpoint, {
    method: 'POST',
    headers: request.headers,
    body: request.body,
    redirect: 'error',
  }, { discoveryUrl, upstream: options?.upstream, trustedUrls }));

  if (!tokenResponse.ok) {
    logger.error('Token exchange failed', { ...await readRefusal(tokenResponse, request) });
    throw new Error('Token exchange failed');
  }

  let tokens;
  try {
    tokens = await readJsonCapped<Partial<TokenResult> | null>(tokenResponse, OAUTH_ANSWER_MAX_BYTES);
  } catch {
    // The parser's message would quote the answer, tokens and all.
    logger.error('Token answer is not readable JSON', { status: tokenResponse.status });
    throw new Error('Invalid token response');
  }

  if (!tokens?.access_token) {
    // Which fields came, not their values: the answer may still hold tokens.
    logger.error('Token response missing access_token', { fields: answerFields(tokens) });
    throw new Error('Invalid token response');
  }

  return {
    access_token: tokens.access_token,
    expires_in: tokens.expires_in || 3600,
    refresh_token: tokens.refresh_token,
    id_token: typeof tokens.id_token === 'string' ? tokens.id_token : undefined,
  };
}
