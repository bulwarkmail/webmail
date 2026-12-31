import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

vi.mock('@/lib/oauth/discovery', () => ({
  discoverOAuth: vi.fn(),
}));

vi.mock('@/lib/security/url-guard', () => ({
  isPublicHttpUrl: vi.fn(),
}));

vi.mock('@/lib/read-file-env', () => ({
  readFileEnv: () => '',
}));

// Only what a test puts in adminConfig comes from the admin config; every
// other lookup falls through to its default so the stubbed env vars apply.
const adminConfig: Record<string, unknown> = {};
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    get: (key: string, def: unknown) => (key in adminConfig ? adminConfig[key] : def),
    ensureLoaded: async () => {},
  },
}));

import { getRequiredConfig, buildOAuthRequest, DEFAULT_CLIENT_ID, type ClientConfigOptions } from '@/lib/oauth/token-exchange';

const buildOAuthParams = (fields: Record<string, string>, serverId?: string | null, options?: ClientConfigOptions) =>
  new URLSearchParams(buildOAuthRequest(fields, null, serverId, options).body);

describe('token-exchange client id fallback (#873)', () => {
  beforeEach(() => {
    vi.stubEnv('JMAP_SERVER_URL', 'https://mail.example.com');
    vi.stubEnv('OAUTH_CLIENT_ID', '');
    vi.stubEnv('OAUTH_ISSUER_URL', '');
    vi.stubEnv('OAUTH_CLIENT_SECRET', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('still fails loudly without a fallback so OAuth-initiating flows surface misconfiguration', () => {
    expect(() => getRequiredConfig(null)).toThrow(/OAUTH_CLIENT_ID/);
  });

  it('uses the fallback client id when no client is configured', () => {
    const config = getRequiredConfig(null, { fallbackClientId: DEFAULT_CLIENT_ID });
    expect(config.clientId).toBe('bulwark-webmail');
    // Discovery must target the mail server itself - that is where the TOTP
    // login route minted the token.
    expect(config.discoveryUrl).toBe('https://mail.example.com');
  });

  it('prefers a configured client id over the fallback', () => {
    vi.stubEnv('OAUTH_CLIENT_ID', 'configured-client');
    const config = getRequiredConfig(null, { fallbackClientId: DEFAULT_CLIENT_ID });
    expect(config.clientId).toBe('configured-client');
  });

  it('builds refresh params with the fallback client id', () => {
    const params = buildOAuthParams(
      { grant_type: 'refresh_token', refresh_token: 'rt' },
      null,
      { fallbackClientId: DEFAULT_CLIENT_ID },
    );
    expect(params.get('client_id')).toBe('bulwark-webmail');
    expect(params.get('grant_type')).toBe('refresh_token');
  });
});

// OAuth discovery metadata lives at the origin root (RFC 8414), but JMAP_SERVER_URL
// is often the session URL. Discovery must normalize to the root, or
// discoverOAuth fetches `<session-url>/.well-known/oauth-authorization-server` (404)
// and refresh fails with "OAuth token endpoint not found". (#971)
describe('OAuth discovery base normalization (#971)', () => {
  beforeEach(() => {
    vi.stubEnv('OAUTH_CLIENT_ID', 'client');
    vi.stubEnv('OAUTH_ISSUER_URL', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const discoveryFor = (serverUrl: string) => {
    vi.stubEnv('JMAP_SERVER_URL', serverUrl);
    return getRequiredConfig().discoveryUrl;
  };

  it('strips a trailing /jmap/session so discovery hits the server root', () => {
    expect(discoveryFor('https://mail.example.com/jmap/session')).toBe('https://mail.example.com');
  });

  it('strips a trailing /.well-known/jmap', () => {
    expect(discoveryFor('https://mail.example.com/.well-known/jmap')).toBe('https://mail.example.com');
  });

  it('strips a session path that has a trailing slash', () => {
    expect(discoveryFor('https://mail.example.com/jmap/session/')).toBe('https://mail.example.com');
  });

  it('drops query and fragment', () => {
    expect(discoveryFor('https://mail.example.com/jmap/session?slot=0#x')).toBe('https://mail.example.com');
  });

  it('leaves a plain server root unchanged', () => {
    expect(discoveryFor('https://mail.example.com')).toBe('https://mail.example.com');
  });

  it('only strips the session suffix, keeping any base path prefix', () => {
    expect(discoveryFor('https://mail.example.com/api/jmap/session')).toBe('https://mail.example.com/api');
    expect(discoveryFor('https://mail.example.com/mail')).toBe('https://mail.example.com/mail');
  });

  it('does not strip a path-based OAuth issuer (would break e.g. a Keycloak realm)', () => {
    // Discovery also runs against OAUTH_ISSUER_URL, which takes precedence. A
    // path-based issuer must keep its path, so this is not normalized to the origin.
    vi.stubEnv('JMAP_SERVER_URL', 'https://mail.example.com/jmap/session');
    vi.stubEnv('OAUTH_ISSUER_URL', 'https://kc.example.com/realms/mail');
    expect(getRequiredConfig().discoveryUrl).toBe('https://kc.example.com/realms/mail');
  });
});

describe('resource indicator on token requests (RFC 8707 section 2.2)', () => {
  beforeEach(() => {
    vi.stubEnv('JMAP_SERVER_URL', 'https://mail.example.com');
    vi.stubEnv('OAUTH_CLIENT_ID', 'webmail');
    vi.stubEnv('OAUTH_ISSUER_URL', 'https://idp.example.com/oidc');
    vi.stubEnv('OAUTH_CLIENT_SECRET', '');
    adminConfig.oauthResource = 'https://mail.example.com';
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete adminConfig.oauthResource;
  });

  it('sends the resource with the authorization code exchange', () => {
    const params = buildOAuthParams({ grant_type: 'authorization_code', code: 'c', redirect_uri: 'https://wm/cb', code_verifier: 'v' });
    expect(params.get('resource')).toBe('https://mail.example.com');
  });

  it('sends the resource with a refresh', () => {
    const params = buildOAuthParams({ grant_type: 'refresh_token', refresh_token: 'r' });
    expect(params.get('resource')).toBe('https://mail.example.com');
  });

  it('does not send it with a revocation request', () => {
    const params = buildOAuthParams({ token: 'r', token_type_hint: 'refresh_token' });
    expect(params.has('resource')).toBe(false);
  });

  it('sends nothing when no resource is configured', () => {
    delete adminConfig.oauthResource;
    const params = buildOAuthParams({ grant_type: 'authorization_code', code: 'c', redirect_uri: 'https://wm/cb', code_verifier: 'v' });
    expect(params.has('resource')).toBe(false);
  });

  it('never sends the global resource to a custom upstream', () => {
    const params = buildOAuthParams(
      { grant_type: 'refresh_token', refresh_token: 'r' },
      null,
      { upstream: { clientId: 'other', serverUrl: 'https://other.example.com' } } as never,
    );
    expect(params.has('resource')).toBe(false);
  });
});
