import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { callbackIssuerAccepted, discoverOAuth, isOwnIssuer, type DiscoverOAuthOptions, type OAuthMetadata } from '../oauth/discovery';

const validateEndpoint = async (urlString: string) => {
  try {
    const url = new URL(urlString);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
    if (/^(127\.|169\.254\.|10\.|192\.168\.)/.test(host)) return false;
    if (host === '::1' || host === '0.0.0.0') return false;
    return true;
  } catch {
    return false;
  }
};

const VALID_METADATA: OAuthMetadata = {
  issuer: 'https://auth.example.com',
  authorization_endpoint: 'https://auth.example.com/authorize',
  token_endpoint: 'https://auth.example.com/token',
  revocation_endpoint: 'https://auth.example.com/revoke',
  end_session_endpoint: 'https://auth.example.com/logout',
};

// The module caches answers and failures per server, so every test uses its
// own host. The retry waits on a timer, which the tests run at once.
async function discover(serverUrl: string, options?: DiscoverOAuthOptions) {
  const pending = discoverOAuth(serverUrl, options);
  await vi.runAllTimersAsync();
  return pending;
}

describe('oauth/discovery', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('does not read a well-known document from another host the configured one redirects to', async () => {
    // The endpoints inside the document were validated, but the document
    // itself followed redirects anywhere.
    const redirect = { status: 302, ok: false, headers: new Headers({ location: 'https://evil.example/.well-known/openid-configuration' }), json: async () => ({}) };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(redirect));
    const result = await discover('https://mail.example.com', { validateEndpoint });
    expect(result).toBeNull();
    for (const call of (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls) {
      expect(String(call[0])).toContain('mail.example.com');
    }
  });

  it('keeps a registration endpoint the server names, for the desktop app, and only a string', async () => {
    const answer = (extra: Record<string, unknown>) => ({ status: 200, ok: true, headers: new Headers(), json: async () => ({ ...VALID_METADATA, ...extra }) });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer({ registration_endpoint: 'https://auth.example.com/register' })));
    expect((await discover('https://a.example.com', { validateEndpoint }))?.registration_endpoint).toBe('https://auth.example.com/register');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer({ registration_endpoint: 7 })));
    expect((await discover('https://b.example.com', { validateEndpoint }))?.registration_endpoint).toBeUndefined();
  });

  it('follows one redirect that stays on the same host', async () => {
    const redirect = { status: 301, ok: false, headers: new Headers({ location: '/auth/.well-known/openid-configuration' }), json: async () => ({}) };
    const document = { status: 200, ok: true, headers: new Headers(), json: async () => VALID_METADATA };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(redirect).mockResolvedValueOnce(document));
    const result = await discover('https://redirect.example.com', { validateEndpoint });
    expect(result).toEqual(VALID_METADATA);
    expect(fetch).toHaveBeenLastCalledWith(
      'https://redirect.example.com/auth/.well-known/openid-configuration',
      expect.objectContaining({ redirect: 'error' }),
    );
  });

  it('discovers metadata from oauth-authorization-server', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(VALID_METADATA),
    }));

    const result = await discover('https://discover.example.com', { validateEndpoint });

    expect(result).toEqual(VALID_METADATA);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      'https://discover.example.com/.well-known/oauth-authorization-server',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('falls back to openid-configuration when first returns 404', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(VALID_METADATA),
      }));

    const result = await discover('https://fallback.example.com', { validateEndpoint });

    expect(result).toEqual(VALID_METADATA);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      'https://fallback.example.com/.well-known/openid-configuration',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('returns null when both endpoints fail', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce({ ok: false, status: 404 }));

    const result = await discover('https://fail.example.com', { validateEndpoint });

    expect(result).toBeNull();
    expect(consoleSpy).toHaveBeenCalled();
  });

  it('returns null when required fields (authorization_endpoint, token_endpoint) are missing', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ issuer: 'https://auth.example.com' }),
      })
      .mockResolvedValueOnce({ ok: false, status: 404 }));

    const result = await discover('https://incomplete.example.com', { validateEndpoint });

    expect(result).toBeNull();
    expect(consoleSpy).toHaveBeenCalled();
  });

  it('rejects metadata pointing at loopback / link-local hosts (SSRF guard)', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          issuer: 'https://evil.example.com',
          authorization_endpoint: 'https://evil.example.com/authorize',
          token_endpoint: 'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
        }),
      })
      .mockResolvedValueOnce({ ok: false, status: 404 }));

    const result = await discover('https://evil.example.com', { validateEndpoint });

    expect(result).toBeNull();
    expect(consoleSpy).toHaveBeenCalled();
  });

  it('rejects metadata pointing at private RFC1918 hosts (SSRF guard)', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          issuer: 'https://evil.example.com',
          authorization_endpoint: 'https://evil.example.com/authorize',
          token_endpoint: 'https://evil.example.com/token',
          revocation_endpoint: 'http://127.0.0.1:9200/_cluster/state',
        }),
      })
      .mockResolvedValueOnce({ ok: false, status: 404 }));

    const result = await discover('https://private-revoke.example.com', { validateEndpoint });

    expect(result).toBeNull();
    expect(consoleSpy).toHaveBeenCalled();
  });

  it('accepts private/loopback endpoints when validateEndpoint is omitted (admin opted in)', async () => {
    // Split-DNS deployments: mail.example.com resolves to an RFC-1918 address
    // locally. With the SSRF validator off, discovery must succeed.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({
        issuer: 'https://mail.example.com',
        authorization_endpoint: 'http://10.0.0.5/authorize',
        token_endpoint: 'http://10.0.0.5/token',
      }),
    }));

    const result = await discover('https://split-dns.example.com');

    expect(result?.token_endpoint).toBe('http://10.0.0.5/token');
  });

  it('caches results - second call for same server URL does not re-fetch', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(VALID_METADATA),
    }));

    const first = await discover('https://cached.example.com', { validateEndpoint });
    const second = await discover('https://cached.example.com', { validateEndpoint });

    expect(first).toEqual(VALID_METADATA);
    expect(second).toEqual(VALID_METADATA);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('retries once when the first attempt fails, then succeeds', async () => {
    // Attempt 1: both well-known URLs fail. Attempt 2: first URL succeeds.
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(VALID_METADATA) }));

    const result = await discover('https://flaky.example.com', { validateEndpoint });

    expect(result).toEqual(VALID_METADATA);
    // 2 failures (attempt 1) + 1 success (attempt 2 retry).
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('serves stale cached metadata when a refresh fails (keeps the SSO button up)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // First call succeeds and caches the metadata.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(VALID_METADATA),
    }));
    const first = await discover('https://stale.example.com', { validateEndpoint });
    expect(first).toEqual(VALID_METADATA);

    // Expire the cache (positive TTL is 10 min).
    vi.advanceTimersByTime(10 * 60 * 1000 + 1);

    // Refresh now fails on every URL/attempt: the stale-but-usable value must
    // be returned instead of null so the SSO button keeps rendering.
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    const second = await discover('https://stale.example.com', { validateEndpoint });

    expect(second).toEqual(VALID_METADATA);
    expect(warnSpy).toHaveBeenCalled();
  });

  it('negative-caches a total failure (no cached value) to avoid hammering the IdP', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'));
    vi.stubGlobal('fetch', fetchMock);

    const first = await discover('https://down.example.com', { validateEndpoint });
    const callsAfterFirst = fetchMock.mock.calls.length;
    const second = await discover('https://down.example.com', { validateEndpoint });

    expect(first).toBeNull();
    expect(second).toBeNull();
    // The immediate second call is short-circuited by the negative cache, so no
    // additional fetches are made.
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterFirst);
  });
});

// The pairing re-auth reads scopes_supported to decide whether to ask for
// offline_access.
describe('discoverOAuth scopes_supported', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  let host = 0;
  function discoverDocument(document: Record<string, unknown>) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(document) }));
    host += 1;
    return discoverOAuth(`https://scopes-${host}.example.net`, { validateEndpoint: async () => true });
  }

  it('keeps the advertised scopes', async () => {
    const metadata = await discoverDocument({ ...VALID_METADATA, scopes_supported: ['openid', 'email', 'offline_access'] });
    expect(metadata?.scopes_supported).toEqual(['openid', 'email', 'offline_access']);
  });

  it('drops entries that are not strings', async () => {
    const metadata = await discoverDocument({ ...VALID_METADATA, scopes_supported: ['openid', 42, null, { x: 1 }, 'offline_access'] });
    expect(metadata?.scopes_supported).toEqual(['openid', 'offline_access']);
  });

  it('leaves the field out when the document has none or a malformed one', async () => {
    expect(await discoverDocument({ ...VALID_METADATA })).not.toHaveProperty('scopes_supported');
    expect(await discoverDocument({ ...VALID_METADATA, scopes_supported: 'openid offline_access' })).not.toHaveProperty('scopes_supported');
  });
});

// How issuers are compared: a callback's `iss` with the issuer a sign-in was
// sent to (RFC 9207), and a metadata document's `issuer` with the base it was
// fetched from (RFC 8414). Both are simple string comparisons; only trailing
// slashes are forgiven.
describe('the iss of a callback', () => {
  const issuer = 'https://idp.example';
  it('accepts the issuer itself and any number of trailing slashes', () => {
    expect(callbackIssuerAccepted(issuer, issuer, true)).toBe(true);
    expect(callbackIssuerAccepted(`${issuer}/`, issuer, true)).toBe(true);
    expect(callbackIssuerAccepted(`${issuer}//`, `${issuer}/`, true)).toBe(true);
  });
  it('refuses another case, a default port, another path, another scheme', () => {
    expect(callbackIssuerAccepted('https://IDP.example', issuer, true)).toBe(false);
    expect(callbackIssuerAccepted('https://idp.example:443', issuer, true)).toBe(false);
    expect(callbackIssuerAccepted('https://idp.example/realms/other', 'https://idp.example/realms/mine', true)).toBe(false);
    expect(callbackIssuerAccepted('http://idp.example', issuer, true)).toBe(false);
  });
  it('refuses a non-string iss (an array from a parser that keeps repeats)', () => {
    expect(callbackIssuerAccepted([issuer, 'https://other.example'], issuer, false)).toBe(false);
  });
  it('refuses an iss when no issuer is known to compare it with', () => {
    expect(callbackIssuerAccepted('https://anyone.example', undefined, true)).toBe(false);
    expect(callbackIssuerAccepted('https://anyone.example', undefined, false)).toBe(false);
  });
});

describe("a metadata document's issuer", () => {
  it('is its own when identical to the base it was fetched from, trailing slashes aside', () => {
    expect(isOwnIssuer('https://mail.example', 'https://mail.example')).toBe(true);
    expect(isOwnIssuer('https://mail.example/', 'https://mail.example')).toBe(true);
    expect(isOwnIssuer('https://id.example/realms/mail', 'https://id.example/realms/mail')).toBe(true);
  });
  it('is not when missing, another host, another path, a capitalised host or a named default port', () => {
    expect(isOwnIssuer(undefined, 'https://mail.example')).toBe(false);
    expect(isOwnIssuer('', 'https://mail.example')).toBe(false);
    expect(isOwnIssuer('https://honest.example', 'https://other.example')).toBe(false);
    expect(isOwnIssuer('https://id.example/realms/other', 'https://id.example/realms/mail')).toBe(false);
    expect(isOwnIssuer('https://Mail.example', 'https://mail.example')).toBe(false);
    expect(isOwnIssuer('https://mail.example:443', 'https://mail.example')).toBe(false);
  });
});
