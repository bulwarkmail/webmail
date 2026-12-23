// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { encodeRemoteUrl } from '../remote-content-proxy';
import { resetDelegateWarningForTests } from '../remote-content-delegate';

// /api/remote-content/<token> (#1021): fetches one remote picture of a
// message for a signed-in reader while the admin gate is on. A direct fetch
// goes through the rebinding-safe public fetch (redirects too); with
// REMOTE_CONTENT_PROXY_URL and a key, the operator's proxy is asked instead.
// Nothing of the reader goes along, and only raster pictures come back.

const state = vi.hoisted(() => ({
  gate: true,
  noThirdParty: false,
  signedIn: true,
  leaseOk: true,
  secret: true,
  upstream: [] as Array<Response | Error>,
  delegated: [] as Array<{ url: string; init: RequestInit & { headers?: Record<string, string> } }>,
  calls: [] as Array<{ url: string; init: { headers?: Record<string, string> } }>,
}));

vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    getPolicy: () => ({ features: { remoteContentProxyEnabled: state.gate } }),
  },
}));
vi.mock('@/lib/admin/third-party-mode', () => ({
  isNoThirdPartyTrafficOn: async () => state.noThirdParty,
  thirdPartyRefusal: () => NextResponse.json({ code: 'no-third-party-traffic' }, { status: 403 }),
}));
vi.mock('@/lib/sender-icon-access', () => ({
  NO_STORE: { 'Cache-Control': 'no-store' },
  senderIconAccess: async () => (state.signedIn
    ? { caller: { owners: ['o'], sessionless: false } }
    : { refusal: new NextResponse(null, { status: 401 }) }),
  lookupLease: () => ({ take: async () => state.leaseOk, release: async () => {} }),
}));
vi.mock('@/lib/auth/session-secret', () => ({ hasSessionSecret: () => state.secret }));
vi.mock('@/lib/security/url-guard', async (original) => ({
  ...(await original<typeof import('@/lib/security/url-guard')>()),
  fetchPublicUrl: async (url: string, init: { headers?: Record<string, string> }) => {
    state.calls.push({ url, init });
    const next = state.upstream.shift();
    if (!next) throw new Error('no upstream answer queued');
    if (next instanceof Error) throw next;
    return next;
  },
}));

const { GET } = await import('@/app/api/remote-content/[token]/route');

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const GIF_PLACEHOLDER = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

async function get(url: string, token = encodeRemoteUrl(url)) {
  const req = new NextRequest(`https://mail.example.com/api/remote-content/${token}`, {
    headers: { cookie: 'jmap_session=secret; other=1', 'sec-fetch-site': 'same-origin', 'user-agent': 'Reader Browser/1.0', referer: 'https://mail.example.com/en/mail' },
  });
  const res = await GET(req, { params: Promise.resolve({ token }) });
  const body = Buffer.from(await res.arrayBuffer());
  return { res, body };
}

beforeEach(() => {
  Object.assign(state, { gate: true, noThirdParty: false, signedIn: true, leaseOk: true, secret: true, upstream: [], calls: [], delegated: [] });
  resetDelegateWarningForTests();
  for (const name of ['REMOTE_CONTENT_PROXY_URL', 'REMOTE_CONTENT_PROXY_KEY', 'REMOTE_CONTENT_PROXY_KEY_FILE']) vi.stubEnv(name, '');
  vi.stubGlobal('fetch', async (url: string, init: RequestInit & { headers?: Record<string, string> }) => {
    state.delegated.push({ url, init });
    const next = state.upstream.shift();
    if (!next) throw new Error('no proxy answer queued');
    if (next instanceof Error) throw next;
    return next;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('GET /api/remote-content/<token>', () => {
  it('serves a remote PNG with headers that keep it a picture of this origin', async () => {
    state.upstream.push(new Response(PNG, { headers: { 'content-type': 'text/html', 'set-cookie': 'track=1', etag: '"u42"' } }));
    const { res, body } = await get('https://t.example/p.png');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(body.equals(Buffer.from(PNG))).toBe(true);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(res.headers.get('cache-control')).toBe('private, max-age=86400');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('etag')).toBeNull();
  });

  it('sends nothing of the reader to the sender', async () => {
    state.upstream.push(new Response(PNG));
    await get('https://t.example/p.png');
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0].url).toBe('https://t.example/p.png');
    const headers = Object.fromEntries(Object.entries(state.calls[0].init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    expect(Object.keys(headers).sort()).toEqual(['accept', 'user-agent']);
    expect(headers['user-agent']).not.toContain('Reader Browser');
  });

  it('follows a redirect through the guarded fetch again', async () => {
    state.upstream.push(new Response(null, { status: 302, headers: { location: '/moved.png' } }), new Response(PNG));
    const { res } = await get('https://t.example/p.png');
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(state.calls.map((c) => c.url)).toEqual(['https://t.example/p.png', 'https://t.example/moved.png']);
  });

  it('stops after five redirects', async () => {
    for (let i = 0; i < 6; i++) state.upstream.push(new Response(null, { status: 302, headers: { location: `/r${i}` } }));
    const { body } = await get('https://t.example/p.png');
    expect(body.toString('base64')).toBe(GIF_PLACEHOLDER);
    expect(state.calls).toHaveLength(6);
  });

  it.each([
    ['an SVG, whatever its type says', new Response('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', { headers: { 'content-type': 'image/png' } })],
    ['a page', new Response('<!doctype html><p>hi</p>', { headers: { 'content-type': 'text/html' } })],
    ['an error status', new Response(PNG, { status: 404 })],
    ['more than 10 MB', new Response(PNG, { headers: { 'content-length': String(11 * 1024 * 1024) } })],
    ['a private address the guard refused', new Error('URL is not allowed')],
  ])('answers the transparent pixel for %s', async (_what, upstream) => {
    state.upstream.push(upstream);
    const { res, body } = await get('https://t.example/p.png');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/gif');
    expect(body.toString('base64')).toBe(GIF_PLACEHOLDER);
    expect(res.headers.get('cache-control')).toBe('private, max-age=300');
  });

  it('is not there while the admin gate is off', async () => {
    state.gate = false;
    const { res } = await get('https://t.example/p.png');
    expect(res.status).toBe(404);
    expect(state.calls).toHaveLength(0);
  });

  it('is off without a session secret, where anyone would pass as signed in', async () => {
    state.secret = false;
    const { res } = await get('https://t.example/p.png');
    expect(res.status).toBe(404);
    expect(state.calls).toHaveLength(0);
  });

  it('refuses without a session', async () => {
    state.signedIn = false;
    const { res } = await get('https://t.example/p.png');
    expect(res.status).toBe(401);
    expect(state.calls).toHaveLength(0);
  });

  it('fetches nothing with no third-party traffic', async () => {
    state.noThirdParty = true;
    const { res } = await get('https://t.example/p.png');
    expect(res.status).toBe(403);
    expect(state.calls).toHaveLength(0);
  });

  it.each([
    ['not a token', '%%%'],
    ['a file address', encodeRemoteUrl('file:///etc/passwd')],
  ])('refuses %s', async (_what, token) => {
    const { res } = await get('https://t.example/p.png', token);
    expect(res.status).toBe(400);
    expect(state.calls).toHaveLength(0);
  });

  it('answers the pixel without fetching once the reader used up the minute', async () => {
    state.leaseOk = false;
    const { res, body } = await get('https://t.example/p.png');
    expect(body.toString('base64')).toBe(GIF_PLACEHOLDER);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(state.calls).toHaveLength(0);
  });
});

describe('many pictures at once', () => {
  const MB = 1024 * 1024;
  const picture = (size: number) => new Response(Buffer.concat([PNG, Buffer.alloc(size)]));
  const ask = (i: number) => {
    const token = encodeRemoteUrl(`https://t.example/${i}.png`);
    return GET(new NextRequest(`https://mail.example.com/api/remote-content/${token}`, { headers: { 'sec-fetch-site': 'same-origin' } }), { params: Promise.resolve({ token }) });
  };

  it('holds so many megabytes of them, and serves the others as an empty pixel until there is room', async () => {
    state.upstream.push(...Array.from({ length: 24 }, () => picture(9 * MB)));
    const answers = await Promise.all(Array.from({ length: 24 }, (_, i) => ask(i)));
    const pictures = answers.filter((res) => res.headers.get('content-type') === 'image/png');
    const refused = answers.filter((res) => res.headers.get('content-type') === 'image/gif');
    expect(pictures.length).toBeGreaterThan(0);
    expect(pictures.length).toBeLessThanOrEqual(5);
    expect(refused.length).toBe(24 - pictures.length);
    expect(refused.every((res) => res.headers.get('cache-control') === 'no-store')).toBe(true);
    expect((await pictures[0].arrayBuffer()).byteLength).toBe(PNG.length + 9 * MB);
    await Promise.all(pictures.slice(1).map((res) => res.body?.cancel()));

    state.upstream.push(picture(9 * MB));
    const next = await ask(99);
    expect(next.headers.get('content-type')).toBe('image/png');
    await next.body?.cancel();
  });

  it('serves a newsletter with a hundred pictures', async () => {
    state.upstream.push(...Array.from({ length: 100 }, () => picture(200 * 1024)));
    const answers = await Promise.all(Array.from({ length: 100 }, (_, i) => ask(i)));
    expect(answers.every((res) => res.headers.get('content-type') === 'image/png')).toBe(true);
    await Promise.all(answers.map((res) => res.arrayBuffer()));
  });

  it('never runs more fetches at once than its limit, however many start together', async () => {
    let end = () => {};
    const ended = new Promise<void>((resolve) => { end = resolve; });
    state.upstream.push(...Array.from({ length: 300 }, () => new Response(new ReadableStream({
      async pull(c) { await ended; c.enqueue(PNG); c.close(); },
    }, { highWaterMark: 0 }))));
    const all = Promise.all(Array.from({ length: 300 }, (_, i) => ask(i)));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(state.calls.length).toBe(128);
    end();
    await all;
  });
});

describe('GET /api/remote-content/<token> through a dedicated proxy', () => {
  beforeEach(() => {
    vi.stubEnv('REMOTE_CONTENT_PROXY_URL', 'https://rcp.internal:8443/');
    vi.stubEnv('REMOTE_CONTENT_PROXY_KEY', 'k3y');
  });

  it('asks the proxy for the picture and never the sender', async () => {
    state.upstream.push(new Response(PNG, { headers: { 'content-type': 'application/octet-stream' } }));
    const url = 'https://t.example/p.png?u=42';
    const { res, body } = await get(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(body.equals(Buffer.from(PNG))).toBe(true);
    expect(state.calls).toHaveLength(0);
    expect(state.delegated).toHaveLength(1);
    expect(state.delegated[0].url).toBe(`https://rcp.internal:8443/i/${encodeRemoteUrl(url)}`);
    expect(state.delegated[0].init.redirect).toBe('manual');
    expect(state.delegated[0].init.signal).toBeInstanceOf(AbortSignal);
    const sent = state.delegated[0].init.headers ?? {};
    expect(sent.Authorization).toBe('Bearer k3y');
    expect(Object.keys(sent).map((h) => h.toLowerCase()).sort()).toEqual(['accept', 'authorization', 'user-agent']);
    expect(sent['User-Agent']).not.toContain('Reader Browser');
  });

  it.each(['http://169.254.169.254/latest/meta-data/', 'http://localhost:9000/x.png', 'https://10.0.0.5/a.png', 'http://nas.internal/a.png'])(
    'does not ask the proxy for %s', async (url) => {
      const { body } = await get(url);
      expect(body.toString('base64')).toBe(GIF_PLACEHOLDER);
      expect(state.delegated).toHaveLength(0);
    });

  it('asks for a picture under one token, whichever form of it the page used', async () => {
    const url = 'https://t.example/p.png';
    // The last character's low bits carry nothing: these decode to the same address.
    for (const token of ['aHR0cHM6Ly90LmV4YW1wbGUvcC5wbmc', 'aHR0cHM6Ly90LmV4YW1wbGUvcC5wbmd', 'aHR0cHM6Ly90LmV4YW1wbGUvcC5wbmf']) {
      state.upstream.push(new Response(PNG));
      await get(url, token);
    }
    expect(new Set(state.delegated.map((d) => d.url))).toEqual(new Set([`https://rcp.internal:8443/i/${encodeRemoteUrl(url)}`]));
  });

  it('keeps the path of a proxy mounted under one', async () => {
    vi.stubEnv('REMOTE_CONTENT_PROXY_URL', ' https://edge.example/rcp/ ');
    vi.stubEnv('REMOTE_CONTENT_PROXY_KEY', ' k3y\n');
    state.upstream.push(new Response(PNG));
    await get('https://t.example/p.png');
    expect(state.delegated[0].url).toBe(`https://edge.example/rcp/i/${encodeRemoteUrl('https://t.example/p.png')}`);
    expect(state.delegated[0].init.headers?.Authorization).toBe('Bearer k3y');
  });

  it('reads the key from REMOTE_CONTENT_PROXY_KEY_FILE', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rcp-key-'));
    try {
      fs.writeFileSync(path.join(dir, 'key'), 'from-file\n');
      vi.stubEnv('REMOTE_CONTENT_PROXY_KEY', '');
      vi.stubEnv('REMOTE_CONTENT_PROXY_KEY_FILE', path.join(dir, 'key'));
      state.upstream.push(new Response(PNG));
      await get('https://t.example/p.png');
      expect(state.delegated[0].init.headers?.Authorization).toBe('Bearer from-file');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['refuses', new Response(null, { status: 400 })],
    ['redirects', new Response(null, { status: 302, headers: { location: 'https://evil.example/' } })],
    ['cannot be reached', new Error('ECONNREFUSED')],
    ['answers an SVG', new Response('<svg xmlns="http://www.w3.org/2000/svg"/>', { headers: { 'content-type': 'image/svg+xml' } })],
    ['answers more than 10 MB', new Response(PNG, { headers: { 'content-length': String(11 * 1024 * 1024) } })],
  ])('answers the pixel when the proxy %s', async (_what, answer) => {
    state.upstream.push(answer);
    const { res, body } = await get('https://t.example/p.png');
    expect(res.headers.get('content-type')).toBe('image/gif');
    expect(body.toString('base64')).toBe(GIF_PLACEHOLDER);
    expect(state.delegated).toHaveLength(1);
    expect(state.calls).toHaveLength(0);
  });

  it('gives up on a proxy that never answers', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (url: string, init: RequestInit & { headers?: Record<string, string> }) => {
      state.delegated.push({ url, init });
      return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    });
    const pending = get('https://t.example/p.png');
    await vi.advanceTimersByTimeAsync(10_000);
    const { body } = await pending;
    expect(body.toString('base64')).toBe(GIF_PLACEHOLDER);
    expect(state.delegated).toHaveLength(1);
  });

  it.each([
    ['the admin gate is off', () => { state.gate = false; }, 404],
    ['there is no session secret', () => { state.secret = false; }, 404],
    ['there is no session', () => { state.signedIn = false; }, 401],
    ['third-party traffic is off', () => { state.noThirdParty = true; }, 403],
  ])('asks nothing of the proxy while %s', async (_what, setup, status) => {
    setup();
    const { res } = await get('https://t.example/p.png');
    expect(res.status).toBe(status);
    expect(state.delegated).toHaveLength(0);
  });

  it('asks nothing of the proxy for a token the route refuses', async () => {
    const { res } = await get('https://t.example/p.png', encodeRemoteUrl('file:///etc/passwd'));
    expect(res.status).toBe(400);
    expect(state.delegated).toHaveLength(0);
  });

  it.each([
    ['a URL and no key', 'https://rcp.internal', ''],
    ['a key and no URL', '', 'k3y'],
    ['a URL that is not one', 'rcp.internal:8443', 'k3y'],
    ['a URL with a query', 'https://rcp.internal/?a=1', 'k3y'],
    ['a URL with credentials', 'https://u:p@rcp.internal', 'k3y'],
    ['another scheme', 'ftp://rcp.internal', 'k3y'],
  ])('fetches by itself, and says why, with %s', async (_what, url, key) => {
    vi.stubEnv('REMOTE_CONTENT_PROXY_URL', url);
    vi.stubEnv('REMOTE_CONTENT_PROXY_KEY', key);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    state.upstream.push(new Response(PNG));
    await get('https://t.example/p.png');
    expect(state.delegated).toHaveLength(0);
    expect(state.calls).toHaveLength(1);
    expect(warn.mock.calls.flat().join(' ')).toMatch(/REMOTE_CONTENT_PROXY_URL/);
  });

  it('says it once, not on every picture', async () => {
    vi.stubEnv('REMOTE_CONTENT_PROXY_KEY', '');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    state.upstream.push(new Response(PNG), new Response(PNG));
    await get('https://t.example/a.png');
    await get('https://t.example/b.png');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
