// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// Sender icons come from one upstream service. DuckDuckGo is the default, but
// a deployment that cannot reach it can point the route at another one.

vi.mock('@/lib/auth/instance-details', () => ({ canSeeInstanceDetails: vi.fn(async () => true) }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  delete process.env.FAVICON_UPSTREAM_URL;
});

async function favicon(domain: string) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(new Uint8Array(64), {
    headers: { 'content-type': 'image/png' },
  }));
  vi.stubGlobal('fetch', fetchMock);
  const { GET } = await import('@/app/api/favicon/route');
  const res = await GET(new NextRequest(`https://webmail.example/api/favicon?domain=${domain}`));
  return { res, fetchMock };
}

describe('the favicon upstream', () => {
  it('uses the configured template', async () => {
    process.env.FAVICON_UPSTREAM_URL = 'https://api.xinac.net/icon/?url=https://{domain}';
    const { res, fetchMock } = await favicon('example.org');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.xinac.net/icon/?url=https://example.org');
    expect(res.headers.get('content-type')).toBe('image/png');
  });

  it('puts the root domain in the template, as the cache is keyed by it', async () => {
    process.env.FAVICON_UPSTREAM_URL = 'https://api.xinac.net/icon/?url=https://{domain}';
    const { fetchMock } = await favicon('mail.example.org');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.xinac.net/icon/?url=https://example.org');
  });

  it('keeps DuckDuckGo by default', async () => {
    const { fetchMock } = await favicon('example.org');
    expect(fetchMock.mock.calls[0][0]).toBe('https://icons.duckduckgo.com/ip3/example.org.ico');
  });
});
