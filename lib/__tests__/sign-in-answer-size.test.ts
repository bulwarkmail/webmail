// @vitest-environment node
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * How much of a mail server's or provider's answer a sign-in reads: a cap on
 * the unpacked bytes, applied while they arrive, and a deadline on each
 * request. Counted in bytes handed out, not in memory or time.
 */

vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/auth/session-secret', () => ({ hasSessionSecret: () => true, getSessionSecret: () => 's'.repeat(64) }));
const CONFIG: Record<string, unknown> = { jmapServerUrl: 'https://mail.example', oauthClientId: 'webmail' };
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: { ensureLoaded: async () => {}, get: (key: string, fallback: unknown) => (key in CONFIG ? CONFIG[key] : fallback) },
}));

const asked: { url: string; signal: unknown }[] = [];
let answer: (url: string) => Response;
const upstream = async (url: string | URL, init?: { signal?: unknown }) => {
  asked.push({ url: String(url), signal: init?.signal });
  return answer(String(url));
};
vi.mock('@/lib/security/url-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/security/url-guard')>()),
  isPublicHttpUrl: async () => true,
  fetchPublicUrl: (url: string, init: { signal?: unknown }) => upstream(url, init),
}));

const MB = 1024 * 1024;
/** What a body offers at most: far above every cap. */
const OFFERED = 64 * MB;
let handedOut = 0;

/** An answer that goes on for as long as it is read. */
function endless(status = 200): Response {
  let sent = 0;
  const chunk = new Uint8Array(64 * 1024).fill(0x20);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= OFFERED) return controller.close();
      sent += chunk.length;
      handedOut += chunk.length;
      controller.enqueue(chunk);
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'application/json' } });
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const document = (origin: string) => ({
  issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, userinfo_endpoint: `${origin}/userinfo`,
});

const login = { serverUrl: 'https://own.example', username: 'a', password: 'b', clientId: 'c', redirectUri: 'https://webmail.example/cb', trusted: false };
/** Discovery documents as they should be, and `rest` for everything they name. */
const discoveryThen = (rest: () => Response) => (url: string) => (url.includes('/.well-known/') ? json(document(new URL(url).origin)) : rest());

beforeEach(() => {
  vi.resetModules();
  handedOut = 0;
  asked.length = 0;
  vi.stubGlobal('fetch', upstream);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('an answer without end', () => {
  const cases: [string, number, () => Promise<void>][] = [
    ['finding the mail server of an address', 1, async () => {
      answer = () => endless();
      const { discoverMailServer } = await import('@/lib/auth/discover-mail-server');
      const { fetchPublicUrl } = await import('@/lib/security/url-guard');
      expect(await discoverMailServer('a@own.example', { fetch: fetchPublicUrl, resolveSrv: async () => [] })).toBeNull();
    }],
    ['the session document that checks a sign-in', 0.5, async () => {
      answer = () => endless();
      const { verifyJmapAuth } = await import('@/lib/auth/verify-jmap-auth');
      await expect(verifyJmapAuth('https://own.example', 'Basic YTpi', { trusted: false })).rejects.toMatchObject({ status: 502 });
    }],
    ['the identities that name a token\'s account', 0.5, async () => {
      answer = (url) => (url.includes('/.well-known/')
        ? json({ apiUrl: 'https://own.example/jmap/', accounts: { a: {} }, username: 'x', primaryAccounts: { 'urn:ietf:params:jmap:mail': 'a' } })
        : endless());
      const { resolveJmapIdentity } = await import('@/lib/auth/verify-jmap-auth');
      await expect(resolveJmapIdentity('https://own.example', 'Bearer t', 'a@own.example', { trusted: false })).rejects.toMatchObject({ status: 502 });
    }],
    ['the login of the password sign-in', 1, async () => {
      answer = () => endless();
      const { stalwartPasswordLogin } = await import('@/lib/auth/stalwart-password-login');
      expect(await stalwartPasswordLogin(login)).toMatchObject({ ok: false, error: 'login_unreachable' });
    }],
    ['the client registration of the password sign-in', 1, async () => {
      answer = (url) => (url.includes('/api/auth/client') ? json({ error: 'invalid_client' }) : endless());
      const { stalwartDefaultClientId } = await import('@/lib/auth/stalwart-password-login');
      expect(await stalwartDefaultClientId('https://own.example', 'bulwark-webmail', false)).toBe('bulwark-webmail');
    }],
    ['a discovery document', 4, async () => {
      // Two documents, each asked for twice.
      answer = () => endless();
      const { discoverOAuth } = await import('@/lib/oauth/discovery');
      expect(await discoverOAuth('https://own.example')).toBeNull();
    }],
    ['a discovery document of a server the user typed', 2, async () => {
      answer = () => endless();
      const { discoverOAuth } = await import('@/lib/oauth/discovery');
      const { discoveryFetch } = await import('@/lib/oauth/provider-fetch');
      expect(await discoverOAuth('https://own.example', { request: discoveryFetch({ trusted: false }) })).toBeNull();
    }],
    ['the session document of a later request', 1, async () => {
      // Two addresses for the document.
      answer = () => endless();
      const { fetchJmapSession } = await import('@/lib/stalwart/jmap-api');
      expect(await fetchJmapSession('https://own.example', 'Basic YTpi', { trusted: false })).toBeNull();
    }],
    ['the tokens of a renewal', 1, async () => {
      answer = discoveryThen(() => endless());
      const { redeemRefreshToken } = await import('@/lib/oauth/slot-renewal');
      await expect(redeemRefreshToken('RT', null, { serverUrl: 'https://own.example', clientId: 'c', trusted: false })).rejects.toThrow('not readable JSON');
    }],
    ['the refusal of a renewal', 1, async () => {
      answer = discoveryThen(() => endless(400));
      const { redeemRefreshToken } = await import('@/lib/oauth/slot-renewal');
      expect(await redeemRefreshToken('RT', null, { serverUrl: 'https://own.example', clientId: 'c', trusted: false })).toEqual({ kind: 'refused', status: 400, error: null });
    }],
    ['the tokens of a code exchange', 1, async () => {
      answer = discoveryThen(() => endless());
      const { exchangeCodeForTokens } = await import('@/lib/oauth/token-exchange');
      await expect(exchangeCodeForTokens('code', 'verifier', 'https://webmail.example/cb')).rejects.toThrow('Invalid token response');
    }],
    ['the claims of a token', 1, async () => {
      answer = discoveryThen(() => endless());
      const { fetchUserinfo } = await import('@/lib/oauth/userinfo');
      expect(await fetchUserinfo(null, 'Bearer AT')).toBeNull();
    }],
    ['the tokens of a paired phone', 1, async () => {
      answer = () => endless();
      const { sealPhoneRefreshToken } = await import('@/lib/auth/pair-bundle');
      const { POST } = await import('@/app/api/auth/pair/token/route');
      const refresh_token = sealPhoneRefreshToken({ refreshToken: 'RT', serverId: null, clientId: 'c', tokenEndpoint: 'https://own.example/token', trusted: false });
      const res = await POST(new NextRequest('https://webmail.example/api/auth/pair/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token }).toString(),
      }));
      expect(res.status).toBe(503);
    }],
  ];

  it.each(cases)('is read up to the cap only: %s', async (_name, capMb, run) => {
    await run();
    expect(handedOut).toBeGreaterThan(0);
    // A few chunks more may be on their way when the reader stops.
    expect(handedOut).toBeLessThanOrEqual(capMb * MB + capMb * 256 * 1024);
    for (const { signal } of asked) expect(signal).toBeInstanceOf(AbortSignal);
  });
});

describe('a session document', () => {
  const session = (padding: number) => ({ apiUrl: '/jmap/', username: 'a', accounts: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`a${i}`, { name: 'x'.repeat(padding / 200) }])) });

  async function verify(size: number) {
    const packed = gzipSync(JSON.stringify(session(size)));
    expect(packed.length).toBeLessThan(MB);
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip', connection: 'close' });
      res.end(packed);
    });
    const port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
    vi.unstubAllGlobals();
    const { verifyJmapAuth } = await import('@/lib/auth/verify-jmap-auth');
    return verifyJmapAuth(`http://127.0.0.1:${port}`, 'Basic YTpi', { trusted: true }).finally(() => server.close());
  }

  it('of an account with many shared mailboxes is read', async () => {
    await expect(verify(4 * MB)).resolves.toMatch(/^http:\/\/127\.0\.0\.1:/);
  });

  it('of a server the user typed is read when it is no larger than usual', async () => {
    answer = () => json(session(400 * 1024));
    const { verifyJmapAuth } = await import('@/lib/auth/verify-jmap-auth');
    await expect(verifyJmapAuth('https://own.example', 'Basic YTpi', { trusted: false })).resolves.toBe('https://own.example');
  });

  it('counts by its unpacked size', async () => {
    await expect(verify(6 * MB)).rejects.toMatchObject({ status: 502 });
  });
});

describe('the requests of a password sign-in', () => {
  it('each have a deadline', async () => {
    const { stalwartPasswordLogin } = await import('@/lib/auth/stalwart-password-login');
    const answers = vi.fn(async (url: string, init: { signal?: unknown; body?: string }) => {
      asked.push({ url, signal: init.signal });
      if (!url.endsWith('/api/auth')) return json({ access_token: 'AT', expires_in: 60 });
      const state = new URLSearchParams((JSON.parse(init.body!) as { query: string }).query).get('state');
      return json({ type: 'authenticated', location: `https://webmail.example/cb?code=CODE&state=${state}` });
    });
    vi.stubGlobal('fetch', answers);
    expect((await stalwartPasswordLogin({ ...login, trusted: true })).ok).toBe(true);
    expect(asked.map(({ url }) => new URL(url).pathname)).toEqual(['/api/auth', '/auth/token']);
    for (const { signal } of asked) expect(signal).toBeInstanceOf(AbortSignal);
  });
});
