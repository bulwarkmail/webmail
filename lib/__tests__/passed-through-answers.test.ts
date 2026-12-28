// @vitest-environment node
// Answers another server wrote, passed on from the webmail's own address:
// none of them may act as a page of it. proxy.ts and next.config.ts add nosniff.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { NextRequest } from 'next/server';
import { inertContentType } from '@/lib/api/passed-through';

const login = { serverUrl: 'https://mail.example', authHeader: 'Basic x', username: 'ann', accountName: 'ann', slot: 0, trusted: true, confirmed: true };
vi.mock('@/lib/stalwart/credentials', () => ({ getStalwartCredentials: async () => login, getLiveStalwartCredentials: async () => login }));
const upstream = vi.fn<() => Response>();
vi.mock('@/lib/security/url-guard', async (original) => ({
  ...(await original<typeof import('@/lib/security/url-guard')>()),
  fetchPublicUrl: async () => upstream(),
}));
vi.mock('@/lib/stalwart/server-fetch', async (original) => ({
  ...(await original<typeof import('@/lib/stalwart/server-fetch')>()),
  fetchJmapServer: async () => upstream(),
}));
vi.mock('@/lib/stalwart/jmap-api', async (original) => ({
  ...(await original<typeof import('@/lib/stalwart/jmap-api')>()),
  postJmap: async () => upstream(),
}));
vi.mock('@/lib/admin/third-party-mode', async (original) => ({
  ...(await original<typeof import('@/lib/admin/third-party-mode')>()),
  isNoThirdPartyTrafficOn: async () => false,
}));
vi.mock('@/lib/plugin-secrets/known-plugins', () => ({ declaredUserCredential: async () => ({ label: 'x', scope: 'user', inject: { type: 'none' } }) }));
vi.mock('@/lib/admin/plugin-registry', () => ({ getPlugin: async () => null }));
let service = '';
vi.mock('@/lib/plugin-secrets/vault', () => ({
  takeOverCredentials: async () => {},
  userKey: () => 'k'.repeat(64), setUserCredentialSecret: async () => false,
  getUserCredential: async () => ({ origin: service, inject: { type: 'none' }, label: 'x' }),
}));

const POLICY = "default-src 'none'; sandbox";
const page = '<script>1</script>';
const post = (body: string, headers: Record<string, string> = {}) => new NextRequest('https://webmail.example/api/x', {
  method: 'POST', headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', ...headers }, body,
});

beforeEach(() => { upstream.mockReset(); });

describe('an answer passed on from another server', () => {
  it('is JSON from the JMAP passthrough, whatever the server called it', async () => {
    const { POST } = await import('@/app/api/account/stalwart/jmap/route');
    for (const type of ['text/html', 'image/svg+xml', 'application/json;charset=utf-8']) {
      upstream.mockReturnValue(new Response('{"methodResponses":[]}', { headers: { 'content-type': type } }));
      const res = await POST(post('{}'));
      expect(res.headers.get('content-type')).toBe('application/json');
      expect(res.headers.get('content-security-policy')).toBe(POLICY);
      expect(await res.json()).toEqual({ methodResponses: [] });
    }
    upstream.mockReturnValue(new Response(page, { status: 502, headers: { 'content-type': 'text/html' } }));
    const failed = await POST(post('{}'));
    expect([failed.status, failed.headers.get('content-type')]).toEqual([502, 'application/json']);
  });

  it('is a download from WebDAV, and never a document', async () => {
    const { POST } = await import('@/app/api/webdav/route');
    const get = async (type: string | null) => {
      upstream.mockReturnValue(new Response(new Blob([page]), { headers: type ? { 'content-type': type } : {} }));
      const res = await POST(post('', { 'x-webdav-method': 'GET', 'x-webdav-path': 'a' }));
      expect(res.headers.get('content-security-policy')).toBe(POLICY);
      expect(res.headers.get('content-disposition')).toBe('attachment');
      expect(await res.text()).toBe(page);
      return res.headers.get('content-type');
    };
    expect(await get('text/html; charset=utf-8')).toBe('application/octet-stream');
    expect(await get(null)).toBe('application/octet-stream');
    expect(await get('text/calendar; charset=utf-8')).toBe('text/calendar; charset=utf-8');

    upstream.mockReturnValue(new Response('<multistatus/>', { status: 207 }));
    const listing = await POST(post('<propfind/>', { 'x-webdav-method': 'PROPFIND' }));
    expect(listing.headers.get('content-security-policy')).toBe(POLICY);
  });

  it('is a calendar from a subscription, whatever its server called it', async () => {
    const { POST } = await import('@/app/api/fetch-ical/route');
    upstream.mockReturnValue(new Response(page, { headers: { 'content-type': 'text/html' } }));
    const res = await POST(post('{"url":"https://feeds.example/a.ics"}'));
    expect(res.headers.get('content-type')).toBe('text/calendar');
    expect(res.headers.get('content-security-policy')).toBe(POLICY);
  });

  it('is bytes from a key lookup', async () => {
    const { POST } = await import('@/app/api/wkd-lookup/route');
    upstream.mockReturnValue(new Response(page, { headers: { 'content-type': 'text/html' } }));
    const res = await POST(post(JSON.stringify({ domain: 'rcpt.example', hash: 'y'.repeat(32), localPart: 'a', variant: 0 })));
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-security-policy')).toBe(POLICY);
  });

  it('keeps its type from a plugin\'s service, which the plugin reads, and is sandboxed', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src *; script-src 'unsafe-inline'" });
      res.end(page);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    service = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    vi.stubEnv('PLUGIN_PROXY_PRIVATE_ORIGINS', service);
    try {
      const { proxyRequest } = await import('@/lib/plugin-secrets/proxy');
      const res = await proxyRequest({
        user: { username: 'ann', serverUrl: 's' }, pluginId: 'p', credentialId: 'c', url: `${service}/x`, method: 'GET', headers: new Headers(), body: null,
      });
      expect(res.headers.get('content-type')).toBe('text/html');
      expect(res.headers.get('content-security-policy')).toBe(POLICY);
      expect(await res.text()).toBe(page);
    } finally {
      vi.unstubAllEnvs();
      server.close();
    }
  });
});

it('tells documents from files by their type', () => {
  for (const type of ['TEXT/HTML', 'application/xhtml+xml', 'image/svg+xml;charset=utf-8', 'text/xml', 'application/rss+xml', 'multipart/x-mixed-replace']) {
    expect(inertContentType(type), type).toBe('application/octet-stream');
  }
  for (const type of ['image/png', 'application/pdf', 'text/plain', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']) {
    expect(inertContentType(type), type).toBe(type);
  }
});
