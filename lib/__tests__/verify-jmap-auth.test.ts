import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const lookup = vi.fn();
const guardedFetch = vi.fn();

// Untrusted endpoints connect through the rebinding-safe fetch; stub only
// that export and keep the real isPublicHttpUrl (which uses the mocked DNS).
vi.mock('@/lib/security/url-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/security/url-guard')>();
  return {
    ...actual,
    fetchPublicUrl: (...args: unknown[]) => guardedFetch(...args),
  };
});

vi.mock('@/lib/security/host-lookup', () => ({ lookupHost: (...args: unknown[]) => lookup(...args) }));
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>();
  return {
    ...actual,
    default: { ...actual, lookup: (...args: unknown[]) => lookup(...args) },
    lookup: (...args: unknown[]) => lookup(...args),
  };
});

import { DisallowedUrlError } from '@/lib/security/url-guard';
import {
  JmapAuthVerificationError,
  normalizeJmapServerUrl,
  resolveJmapIdentity,
  usernameMatchesSession,
  verifyJmapAuth,
  verifyJmapIdentity,
} from '@/lib/auth/verify-jmap-auth';

describe('verifyJmapAuth SSRF protection', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    lookup.mockReset();
    guardedFetch.mockReset();
    fetchSpy = vi.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it('rejects loopback literal without issuing fetch', async () => {
    await expect(verifyJmapAuth('http://127.0.0.1', 'Bearer x')).rejects.toBeInstanceOf(
      JmapAuthVerificationError,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects AWS IMDS endpoint without issuing fetch', async () => {
    await expect(
      verifyJmapAuth('http://169.254.169.254', 'Bearer x'),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects RFC-1918 literals without issuing fetch', async () => {
    for (const target of ['http://10.0.0.5', 'http://172.16.0.1', 'http://192.168.1.1']) {
      await expect(verifyJmapAuth(target, 'Bearer x')).rejects.toMatchObject({ status: 400 });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects localhost hostname without issuing fetch', async () => {
    await expect(verifyJmapAuth('http://localhost', 'Bearer x')).rejects.toMatchObject({
      status: 400,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects IPv6 loopback literal without issuing fetch', async () => {
    await expect(verifyJmapAuth('http://[::1]', 'Bearer x')).rejects.toMatchObject({
      status: 400,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects hostnames whose DNS resolves to a private IP without issuing fetch', async () => {
    lookup.mockResolvedValue([{ address: '10.0.0.1', family: 4 }]);
    await expect(verifyJmapAuth('https://internal.example.com', 'Bearer x')).rejects.toMatchObject({
      status: 400,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects file:// URLs', async () => {
    await expect(verifyJmapAuth('file:///etc/passwd', 'Bearer x')).rejects.toMatchObject({
      status: 400,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses to follow a redirect to a private address', async () => {
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    guardedFetch.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/.well-known/jmap' } }),
    );
    await expect(verifyJmapAuth('https://example.com', 'Bearer x')).rejects.toMatchObject({
      status: 400,
    });
    expect(guardedFetch).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses to follow a redirect to AWS IMDS', async () => {
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    guardedFetch.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      }),
    );
    await expect(verifyJmapAuth('https://example.com', 'Bearer x')).rejects.toMatchObject({
      status: 400,
    });
    expect(guardedFetch).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('maps a connect-time rebinding rejection to a 400', async () => {
    // isPublicHttpUrl saw a public address, but by the time the socket
    // resolved the name it pointed somewhere private: fetchPublicUrl throws.
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    guardedFetch.mockRejectedValueOnce(new DisallowedUrlError('https://example.com/.well-known/jmap'));
    await expect(verifyJmapAuth('https://example.com', 'Bearer x')).rejects.toMatchObject({
      status: 400,
      message: 'Server URL is not allowed',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('accepts a public host that returns a valid JMAP session', async () => {
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    guardedFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ apiUrl: 'https://example.com/api', accounts: {} }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(verifyJmapAuth('https://example.com', 'Bearer x')).resolves.toBe(
      'https://example.com',
    );
    expect(guardedFetch).toHaveBeenCalledWith(
      'https://example.com/.well-known/jmap',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects an invalid Authorization header before any fetch', async () => {
    await expect(verifyJmapAuth('https://example.com', 'NotAuth')).rejects.toMatchObject({
      status: 400,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('with trusted=true, accepts a hostname resolving to a private IP', async () => {
    lookup.mockResolvedValue([{ address: '10.0.20.5', family: 4 }]);
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ apiUrl: 'https://mail.internal/api', accounts: {} }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(
      verifyJmapAuth('https://mail.internal', 'Bearer x', { trusted: true }),
    ).resolves.toBe('https://mail.internal');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://mail.internal/.well-known/jmap',
      expect.objectContaining({ redirect: 'manual' }),
    );
    expect(guardedFetch).not.toHaveBeenCalled();
  });

  it('with trusted=true, still rejects unsupported protocols', async () => {
    await expect(
      verifyJmapAuth('file:///etc/passwd', 'Bearer x', { trusted: true }),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('with trusted=true, still rejects an invalid Authorization header', async () => {
    await expect(
      verifyJmapAuth('https://mail.internal', 'NotAuth', { trusted: true }),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('normalizeJmapServerUrl', () => {
  it('accepts an app-relative URL (dev mock JMAP server)', async () => {
    expect(normalizeJmapServerUrl('/api/dev-jmap')).toBe('/api/dev-jmap');
  });

  it('strips query, hash, and trailing slashes from an app-relative URL', async () => {
    expect(normalizeJmapServerUrl('/api/dev-jmap/?x=1#frag')).toBe('/api/dev-jmap');
  });

  it('rejects protocol-relative URLs', async () => {
    expect(() => normalizeJmapServerUrl('//evil.example.com/api')).toThrow('Invalid server URL');
  });

  it('normalizes absolute URLs unchanged', async () => {
    expect(normalizeJmapServerUrl('https://mail.example.com/jmap/?a=b')).toBe(
      'https://mail.example.com/jmap',
    );
  });
});

/**
 * verifyJmapIdentity binds a username claim to a verified credential
 * (GHSA-wxcm-j4jc-9fxq). The route-level behaviour for admin-configured
 * servers is covered in auth-routes-credential-check.test.ts; this file
 * covers the matching rules and the user-chosen (untrusted) endpoint path,
 * which must keep every hop on the rebinding-safe fetch.
 */


function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function basic(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
}

const SUBMISSION = 'urn:ietf:params:jmap:submission';

/**
 * An `Identity/get` answer the way Stalwart gives it: without the submission
 * capability in `using`, the call fails with `unknownMethod` (#1643).
 */
function identityResponse(init: RequestInit | undefined, accountId: string, emails: string[]) {
  const request = JSON.parse(String(init?.body)) as { using?: string[] };
  if (!request.using?.includes(SUBMISSION)) {
    return json({ methodResponses: [['error', { type: 'unknownMethod' }, '0']] });
  }
  const list = emails.map((email, i) => ({ id: `i${i}`, email }));
  return json({ methodResponses: [['Identity/get', { accountId, list }, '0']] });
}

describe('usernameMatchesSession', () => {
  it('matches exact and case-different login names', async () => {
    expect(usernameMatchesSession('usera@example.org', 'usera@example.org')).toBe(true);
    expect(usernameMatchesSession('UserA@Example.org', 'usera@example.org')).toBe(true);
  });

  it('matches a bare local part against the canonical e-mail login', async () => {
    expect(usernameMatchesSession('usera', 'usera@example.org')).toBe(true);
  });

  it('does not let a bare login name vouch for an address on any domain', async () => {
    // `linus` says nothing about which domain is his; his identities do.
    expect(usernameMatchesSession('linus@example.org', 'linus')).toBe(false);
  });

  it('rejects different users, different domains and missing session usernames', async () => {
    expect(usernameMatchesSession('alice@example.org', 'mallory@example.org')).toBe(false);
    expect(usernameMatchesSession('alice@example.org', 'alice@other.example')).toBe(false);
    expect(usernameMatchesSession('alice', 'alicia@example.org')).toBe(false);
    expect(usernameMatchesSession('alice@example.org', undefined)).toBe(false);
    expect(usernameMatchesSession('alice@example.org', '')).toBe(false);
  });
});

describe('verifyJmapIdentity', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    lookup.mockReset();
    guardedFetch.mockReset();
    fetchSpy = vi.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it('rejects an empty username before any fetch', async () => {
    await expect(verifyJmapIdentity('https://example.com', 'Bearer x', '', { trusted: true }))
      .rejects.toMatchObject({ status: 400 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a Basic credential for another user before any fetch', async () => {
    await expect(
      verifyJmapIdentity('https://example.com', basic('mallory@example.org', 'pw'), 'alice@example.org', { trusted: true }),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('surfaces the upstream 401 for a Basic credential the server rejects', async () => {
    fetchSpy.mockResolvedValueOnce(json({ status: 401 }, 401));
    await expect(
      verifyJmapIdentity('https://mail.internal', basic('alice@example.org', 'wrong'), 'alice@example.org', { trusted: true }),
    ).rejects.toMatchObject({ status: 401, upstreamStatus: 401 });
  });

  it('accepts a Basic credential the server accepts without inspecting Session.username', async () => {
    // Stalwart canonicalizes the login; a Basic caller who typed an alias is
    // still proven by the server accepting exactly that user:password pair.
    fetchSpy.mockResolvedValueOnce(json({ apiUrl: 'https://mail.internal/jmap/', username: 'alice', accounts: {} }));
    await expect(
      verifyJmapIdentity('https://mail.internal/', basic('a.smith@example.org', 'pw'), 'a.smith@example.org', { trusted: true }),
    ).resolves.toBe('https://mail.internal');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('on a user-chosen endpoint, runs the identity lookup through the guarded fetch on the verified origin', async () => {
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    guardedFetch
      .mockResolvedValueOnce(json({
        apiUrl: 'https://public.example.com:8443/jmap/',
        username: 'linus',
        primaryAccounts: { 'urn:ietf:params:jmap:mail': 'c' },
        accounts: {},
      }))
      .mockResolvedValueOnce(json({
        methodResponses: [['Identity/get', { accountId: 'c', list: [{ id: 'i0', email: 'Linus.Rath@example.com' }] }, '0']],
      }));
    await expect(
      verifyJmapIdentity('https://example.com', 'Bearer tok', 'linus.rath@example.com', { trusted: false }),
    ).resolves.toBe('https://example.com');
    expect(guardedFetch).toHaveBeenCalledTimes(2);
    expect(guardedFetch).toHaveBeenLastCalledWith(
      'https://example.com/jmap/',
      expect.objectContaining({ method: 'POST' }),
    );
    const body = JSON.parse((guardedFetch.mock.calls[1][1] as { body: string }).body);
    expect(body.methodCalls[0][0]).toBe('Identity/get');
    expect(body.methodCalls[0][1]).toEqual({ accountId: 'c', ids: null });
    expect(body.using).toContain(SUBMISSION);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a Bearer claim that neither Session.username nor any identity confirms', async () => {
    fetchSpy
      .mockResolvedValueOnce(json({
        apiUrl: 'https://mail.internal/jmap/',
        username: 'mallory@example.org',
        primaryAccounts: { 'urn:ietf:params:jmap:mail': 'c' },
        accounts: {},
      }))
      .mockResolvedValueOnce(json({
        methodResponses: [['Identity/get', { accountId: 'c', list: [{ id: 'i0', email: 'mallory@example.org' }] }, '0']],
      }));
    await expect(
      verifyJmapIdentity('https://mail.internal', 'Bearer tok', 'alice@example.org', { trusted: true }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('rejects a Bearer claim when the session has no primary mail account to look identities up on', async () => {
    fetchSpy.mockResolvedValueOnce(json({ apiUrl: 'https://mail.internal/jmap/', username: 'mallory', accounts: {} }));
    await expect(
      verifyJmapIdentity('https://mail.internal', 'Bearer tok', 'alice@example.org', { trusted: true }),
    ).rejects.toMatchObject({ status: 403 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('accepts an identity of the account and rejects any other address, on a server that requires the submission capability', async () => {
    // An OIDC login registers under the primary identity's e-mail, which may
    // be an alias of the canonical login (#1643).
    const session = {
      apiUrl: 'https://mail.internal/jmap/',
      username: 'owner@example.org',
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'c' },
      accounts: {},
    };
    fetchSpy.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => (
      String(url).endsWith('/.well-known/jmap')
        ? json(session)
        : identityResponse(init, 'c', ['owner@example.org', 'alias@example.org'])
    ));
    await expect(verifyJmapIdentity('https://mail.internal', 'Bearer tok', 'alias@example.org', { trusted: true }))
      .resolves.toBe('https://mail.internal');
    await expect(verifyJmapIdentity('https://mail.internal', 'Bearer tok', 'mallory@example.org', { trusted: true }))
      .rejects.toMatchObject({ status: 403 });
    await expect(verifyJmapIdentity('https://mail.internal', 'Bearer tok', 'owner@example.org', { trusted: true }))
      .resolves.toBe('https://mail.internal');
  });

  it('treats a malformed Identity/get response as a failure, not as a match', async () => {
    fetchSpy
      .mockResolvedValueOnce(json({
        apiUrl: 'https://mail.internal/jmap/',
        username: 'mallory',
        primaryAccounts: { 'urn:ietf:params:jmap:mail': 'c' },
        accounts: {},
      }))
      .mockResolvedValueOnce(new Response('not json', { status: 200 }));
    await expect(
      verifyJmapIdentity('https://mail.internal', 'Bearer tok', 'alice@example.org', { trusted: true }),
    ).rejects.toMatchObject({ status: 502 });
  });
});

describe('resolveJmapIdentity account name', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it('keys a bare Bearer claim on the canonical login, so john@b cannot become john', async () => {
    fetchSpy.mockResolvedValueOnce(json({ apiUrl: 'https://mail.internal/jmap/', username: 'john@b.example', accounts: {} }));
    await expect(resolveJmapIdentity('https://mail.internal', 'Bearer tok', 'john', { trusted: true }))
      .resolves.toEqual({ serverUrl: 'https://mail.internal', accountName: 'john@b.example', address: 'john@b.example' });
  });

  it('keeps a fully-qualified Bearer claim as it is', async () => {
    fetchSpy.mockResolvedValueOnce(json({ apiUrl: 'https://mail.internal/jmap/', username: 'john@b.example', accounts: {} }));
    await expect(resolveJmapIdentity('https://mail.internal', 'Bearer tok', 'John@B.example', { trusted: true }))
      .resolves.toEqual({ serverUrl: 'https://mail.internal', accountName: 'John@B.example', address: 'john@b.example' });
  });

  it('does not key a bare login on an address of another domain', async () => {
    // `info` (info@a.example) claiming info@b.example, another account's
    // login, would read and write that account's synced settings.
    const session = {
      apiUrl: 'https://mail.internal/jmap/',
      username: 'info',
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'c' },
      accounts: {},
    };
    const identities = { methodResponses: [['Identity/get', { accountId: 'c', list: [{ id: 'i0', email: 'info@a.example' }] }, '0']] };
    fetchSpy.mockImplementation(async (url: RequestInfo | URL) => json(String(url).endsWith('/.well-known/jmap') ? session : identities));
    await expect(resolveJmapIdentity('https://mail.internal', 'Bearer tok', 'info@b.example', { trusted: true }))
      .rejects.toMatchObject({ status: 403 });
    await expect(resolveJmapIdentity('https://mail.internal', 'Bearer tok', 'info@a.example', { trusted: true }))
      .resolves.toEqual({ serverUrl: 'https://mail.internal', accountName: 'info@a.example', address: '' });
  });

  it('keeps a Basic claim as it is: the server accepted exactly that login', async () => {
    fetchSpy.mockResolvedValueOnce(json({ apiUrl: 'https://mail.internal/jmap/', username: 'john@a.example', accounts: {} }));
    await expect(resolveJmapIdentity('https://mail.internal', basic('john', 'pw'), 'john', { trusted: true }))
      .resolves.toEqual({ serverUrl: 'https://mail.internal', accountName: 'john', address: 'john@a.example' });
  });
});
