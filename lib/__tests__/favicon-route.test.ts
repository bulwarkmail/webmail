// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// The session check /api/plugins uses: the mail view's requests are signed in.
vi.mock('@/lib/auth/instance-details', () => ({ canSeeInstanceDetails: vi.fn(async () => true) }));

// Each test loads the route afresh: its cache and its count of open
// connections start empty.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

// /api/favicon answers on the webmail origin and used to pass the upstream
// Content-Type through: an SVG or HTML "favicon" opened on its own would run
// script as the webmail.
describe('favicon route', () => {
  async function favicon(domain: string, upstream: Response) {
    vi.stubGlobal('fetch', vi.fn(async () => upstream));
    const { GET } = await import('@/app/api/favicon/route');
    return GET(new NextRequest(`https://webmail.example/api/favicon?domain=${domain}`));
  }

  it('serves a raster favicon inert: nosniff and a sandboxing CSP', async () => {
    const res = await favicon('example.org', new Response(new Uint8Array(64), { headers: { 'content-type': 'image/png' } }));
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
  });

  it('asks for the icon of the domain below the public suffix, not of the suffix', async () => {
    for (const [host, domain] of [['news.brand.com.bd', 'brand.com.bd'], ['brand.oslo.no', 'brand.oslo.no']]) {
      await favicon(host, new Response(new Uint8Array(64), { headers: { 'content-type': 'image/png' } }));
      expect(vi.mocked(fetch).mock.calls[0][0]).toBe(`https://icons.duckduckgo.com/ip3/${domain}.ico`);
    }
  });

  it.each(['printer.lan', 'nas.home', 'app.localhost', 'wiki.internal'])('asks nobody outside about %s, a name of the local network', async (host) => {
    const res = await favicon(host, new Response(new Uint8Array(64), { headers: { 'content-type': 'image/png' } }));
    expect(res.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['image/svg+xml', 'text/html; charset=utf-8'])('does not pass %s through', async (type) => {
    const res = await favicon('example.com', new Response('<svg><script>alert(1)</script></svg>'.padEnd(64), { headers: { 'content-type': type } }));
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-bulwark-favicon')).toBe('missing');
  });
});

// The favicon route is keyed by domain, so without a ceiling its callers
// could have this instance open one upstream connection per made-up domain
// name.
describe('favicon route upstream concurrency', () => {
  let pending: Array<() => void>;
  const fetchMock = vi.fn(
    () => new Promise<Response>((resolve) => {
      pending.push(() => resolve(new Response(new Uint8Array(64).fill(1), { headers: { 'content-type': 'image/png' } })));
    }),
  );

  beforeEach(() => {
    pending = [];
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
  });

  it('stops opening upstream connections past the ceiling and answers with the blank icon', async () => {
    const { GET } = await import('@/app/api/favicon/route');
    const inFlight = Array.from({ length: 16 }, (_, i) =>
      GET(new NextRequest(`https://webmail.example/api/favicon?domain=site${i}.example`)),
    );
    // The route reads the no-third-party switch from config first (#903).
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(16));

    const over = await GET(new NextRequest('https://webmail.example/api/favicon?domain=site99.example'));
    expect(fetchMock).toHaveBeenCalledTimes(16);
    expect(over.status).toBe(200);
    expect(over.headers.get('content-type')).toBe('image/png');

    // Once the others finish, new domains are fetched again.
    for (const release of pending.splice(0)) release();
    await Promise.all(inFlight);
    const later = GET(new NextRequest('https://webmail.example/api/favicon?domain=site100.example'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(17));
    for (const release of pending.splice(0)) release();
    expect((await later).status).toBe(200);
  });
});

// #960: the route caches a domain's favicon for two weeks. A sender who
// replaced their icon kept showing the old one; a ?v=<ms> refresh stamp newer
// than the cached copy must fetch it again.
describe('favicon route refresh', () => {
  const T0 = Date.UTC(2026, 9, 1);
  let now = T0;
  let icon = 1;
  const fetchMock = vi.fn<() => Promise<Response>>();

  beforeEach(() => {
    now = T0;
    icon = 1;
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => new Response(new Uint8Array(64).fill(icon), { headers: { 'content-type': 'image/png' } }));
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.stubGlobal('fetch', fetchMock);
  });

  async function get(query: string) {
    const { GET } = await import('@/app/api/favicon/route');
    const res = await GET(new NextRequest(`https://webmail.example/api/favicon?${query}`));
    return new Uint8Array(await res.arrayBuffer())[0];
  }

  it('serves the cached icon until a newer refresh stamp arrives', async () => {
    expect(await get('domain=example.cz')).toBe(1);

    icon = 2; // the sender replaces their favicon
    now = T0 + 60 * 60 * 1000;
    expect(await get('domain=example.cz')).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    expect(await get(`domain=example.cz&v=${now}`)).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // The fresh copy is cached again: same stamp, plain request, no refetch.
    expect(await get(`domain=example.cz&v=${now}`)).toBe(2);
    expect(await get('domain=example.cz')).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('refetches a domain at most once a minute, even with future stamps', async () => {
    expect(await get('domain=example.cz')).toBe(1);
    icon = 2;
    now = T0 + 30 * 1000;
    expect(await get(`domain=example.cz&v=${now + 10 ** 9}`)).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the cached icon when the refresh cannot reach upstream', async () => {
    expect(await get('domain=example.cz')).toBe(1);
    now = T0 + 60 * 60 * 1000;
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    expect(await get(`domain=example.cz&v=${now}`)).toBe(1);
  });

  it.each([429, 503])('keeps a cached icon through a %i, and asks again soon for one it has not', async (status) => {
    expect(await get('domain=example.cz')).toBe(1);
    now = T0 + 60 * 60 * 1000;
    fetchMock.mockImplementation(async () => new Response(null, { status }));
    expect(await get(`domain=example.cz&v=${now}`)).toBe(1);

    const { GET } = await import('@/app/api/favicon/route');
    const other = () => GET(new NextRequest('https://webmail.example/api/favicon?domain=other.example'));
    expect((await other()).headers.get('cache-control')).toBe('private, max-age=300');
    fetchMock.mockImplementation(async () => new Response(new Uint8Array(64).fill(7), { headers: { 'content-type': 'image/png' } }));
    expect(new Uint8Array(await (await other()).arrayBuffer())[0]).toBe(7);
  });

  it('remembers for a day that a domain has no icon', async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 404 }));
    await get('domain=example.cz');
    await get('domain=example.cz');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
