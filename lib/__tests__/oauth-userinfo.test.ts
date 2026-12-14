// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The provider's userinfo endpoint, asked with a sign-in's own token: where
// the admin dashboard reads group membership. The token must only ever go to
// the provider it was issued by, over a connection nobody can redirect.

vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/metrics/upstream', () => ({ observeUpstream: (_target: string, run: () => unknown) => run() }));

const ISSUER = 'https://id.example.com';
const provider = {
  configured: true,
  signInIssuer: ISSUER as string | null,
  document: { issuer: ISSUER, userinfo_endpoint: `${ISSUER}/userinfo` } as Record<string, unknown> | null,
  endpointAllowed: true,
};
const fetchDiscoveryDocument = vi.fn(async (_url: string) => ({
  ok: provider.document !== null,
  json: async () => provider.document,
}));
vi.mock('@/lib/oauth/discovery', () => ({ fetchDiscoveryDocument: (url: string) => fetchDiscoveryDocument(url) }));
vi.mock('@/lib/oauth/token-exchange', () => ({
  getRequiredConfig: () => {
    if (!provider.configured) throw new Error('OAuth misconfigured');
    return { discoveryUrl: ISSUER };
  },
  discoverSignIn: async () => (provider.signInIssuer
    ? { metadata: { issuer: provider.signInIssuer } }
    : { metadata: null, refusal: 'unavailable' }),
  getDiscoveryValidator: () => async () => provider.endpointAllowed,
}));

const answer = {
  status: 200,
  type: 'application/json',
  body: JSON.stringify({ sub: 'u1', groups: ['mail-admins'] }),
};
const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
  ok: answer.status >= 200 && answer.status < 300,
  status: answer.status,
  headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? answer.type : null) },
  text: async () => answer.body,
}));

let userinfo: typeof import('@/lib/oauth/userinfo');

beforeEach(async () => {
  vi.clearAllMocks();
  Object.assign(provider, {
    configured: true,
    signInIssuer: ISSUER,
    document: { issuer: ISSUER, userinfo_endpoint: `${ISSUER}/userinfo` },
    endpointAllowed: true,
  });
  Object.assign(answer, { status: 200, type: 'application/json', body: JSON.stringify({ sub: 'u1', groups: ['mail-admins'] }) });
  vi.stubGlobal('fetch', fetchMock);
  // A fresh module per test, so its endpoint cache starts empty.
  vi.resetModules();
  userinfo = await import('@/lib/oauth/userinfo');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('userinfo', () => {
  it('asks the provider with the token and returns its claims', async () => {
    expect(await userinfo.fetchUserinfo(null, 'Bearer tok')).toEqual({ sub: 'u1', groups: ['mail-admins'] });
    expect(fetchDiscoveryDocument).toHaveBeenCalledWith(`${ISSUER}/.well-known/openid-configuration`);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${ISSUER}/userinfo`);
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    // A redirect would hand the token to a host discovery did not name.
    expect(init!.redirect).toBe('error');
  });

  it('sends no password: a Basic credential is asked nowhere', async () => {
    expect(await userinfo.fetchUserinfo(null, 'Basic dXNlcjpwYXNz')).toBeNull();
    expect(fetchDiscoveryDocument).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not send the token when the discovery document names another issuer', async () => {
    provider.document = { issuer: 'https://evil.example.net', userinfo_endpoint: 'https://evil.example.net/userinfo' };
    expect(await userinfo.fetchUserinfo(null, 'Bearer tok')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not send the token to an endpoint the discovery guard refuses', async () => {
    provider.document = { issuer: ISSUER, userinfo_endpoint: 'https://10.0.0.5/userinfo' };
    provider.endpointAllowed = false;
    expect(await userinfo.fetchUserinfo(null, 'Bearer tok')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not send the token over http when the provider is on https', async () => {
    provider.document = { issuer: ISSUER, userinfo_endpoint: 'http://id.example.com/userinfo' };
    expect(await userinfo.fetchUserinfo(null, 'Bearer tok')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('has nothing to ask when sign-in discovery fails or OAuth is not configured', async () => {
    provider.signInIssuer = null;
    expect(await userinfo.fetchUserinfo(null, 'Bearer tok')).toBeNull();
    provider.configured = false;
    expect(await userinfo.fetchUserinfo('other', 'Bearer tok')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('has nothing to ask when the provider names no userinfo endpoint', async () => {
    provider.document = { issuer: ISSUER };
    expect(await userinfo.fetchUserinfo(null, 'Bearer tok')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns nothing for a token the provider refuses', async () => {
    answer.status = 401;
    expect(await userinfo.fetchUserinfo(null, 'Bearer expired')).toBeNull();
  });

  it('does not read a signed (JWT) answer as claims', async () => {
    answer.type = 'application/jwt';
    answer.body = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ1MSIsImdyb3VwcyI6WyJtYWlsLWFkbWlucyJdfQ.';
    expect(await userinfo.fetchUserinfo(null, 'Bearer tok')).toBeNull();
  });

  it('returns nothing for an answer without a subject, or that is no object', async () => {
    answer.body = JSON.stringify({ groups: ['mail-admins'] });
    expect(await userinfo.fetchUserinfo(null, 'Bearer tok')).toBeNull();
    answer.body = JSON.stringify(['mail-admins']);
    expect(await userinfo.fetchUserinfo(null, 'Bearer tok')).toBeNull();
    answer.body = 'not json';
    expect(await userinfo.fetchUserinfo(null, 'Bearer tok')).toBeNull();
  });

  it('reads the discovery document once for several questions', async () => {
    await userinfo.fetchUserinfo(null, 'Bearer one');
    await userinfo.fetchUserinfo(null, 'Bearer two');
    expect(fetchDiscoveryDocument).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
