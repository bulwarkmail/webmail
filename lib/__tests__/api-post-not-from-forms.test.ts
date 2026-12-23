// @vitest-environment node
// The app's API routes take state-changing requests from script, not from a
// submitted form. The proxy decides it for every route it runs for.
import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: vi.fn(async () => {}),
    get: vi.fn((_key: string, fallback: unknown) => fallback),
    getPolicy: vi.fn(() => ({ features: { pluginsEnabled: false } })),
  },
}));
vi.mock('@/lib/setup/state', () => ({ detectSetupState: vi.fn(() => 'configured') }));
vi.mock('@/lib/admin/csp-frame-origins', () => ({ getEnabledPluginFrameOrigins: vi.fn(async () => []) }));
vi.mock('next-intl/middleware', async () => {
  const { NextResponse } = await import('next/server');
  return { default: () => () => NextResponse.next() };
});

import { proxy } from '@/proxy';

const HOST = 'mail.example';
const ORIGIN = `https://${HOST}`;
const SCRIPT = { origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' };
const FORM = { origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };

async function send(path: string, headers: Record<string, string>, method = 'POST'): Promise<number> {
  const body = method === 'GET' ? undefined : '{"a":"="}';
  return (await proxy(new NextRequest(`${ORIGIN}${path}`, { method, headers: { host: HOST, ...headers }, body }))).status;
}

const ROUTES = [
  '/api/account/stalwart/jmap', '/api/settings', '/api/admin/auth', '/api/admin/config', '/api/admin/policy/file',
  '/api/caldav/discover', '/api/fetch-ical', '/api/auth/verify', '/api/auth/handoff/create', '/api/push/action',
  '/api/wopi/launch', '/api/plugin-secrets', '/api/%73ettings',
];

describe('a submitted form', () => {
  it.each(ROUTES)('is refused at %s, from the own origin too', async (path) => {
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/json']) {
      expect(await send(path, { ...FORM, 'content-type': type }), type).toBe(403);
    }
    expect(await send(path, { ...FORM, 'sec-fetch-dest': 'iframe', 'content-type': 'text/plain' })).toBe(403);
  });

  it.each(ROUTES)('is refused at %s from a browser that does not say how the request was made', async (path) => {
    expect(await send(path, { origin: ORIGIN, 'content-type': 'text/plain;charset=UTF-8' })).toBe(415);
    expect(await send(path, { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' })).toBe(415);
  });

  it('is refused where files are uploaded', async () => {
    expect(await send('/api/admin/plugins', { ...FORM, 'content-type': 'multipart/form-data; boundary=x' })).toBe(403);
  });
});

describe('what keeps working', () => {
  it.each(ROUTES)('script on the own pages at %s', async (path) => {
    expect(await send(path, { ...SCRIPT, 'content-type': 'application/json' })).toBe(200);
    expect(await send(path, { origin: ORIGIN, 'content-type': 'application/json' })).toBe(200);
    // No body: PUT to renew, DELETE to sign out.
    expect(await send(path, SCRIPT, 'DELETE')).toBe(200);
  });

  it.each([
    '/api/admin/branding', '/api/admin/plugins', '/api/admin/themes', '/api/setup/branding', '/api/plugin-approval-status',
  ])('a file upload by script to %s', async (path) => {
    const status = await send(path, { ...SCRIPT, 'content-type': 'multipart/form-data; boundary=x' });
    // The wizard's upload is gone once setup is over; it isn't refused for its type.
    expect(status).toBe(path.startsWith('/api/setup/') ? 404 : 200);
  });

  it('clients that are no browser: the mobile app, the office editor, a script with curl', async () => {
    expect(await send('/api/auth/pair/redeem', { 'content-type': 'application/json' })).toBe(200);
    expect(await send('/api/auth/pair/token', { 'content-type': 'application/x-www-form-urlencoded' })).toBe(200);
    expect(await send('/api/admin/config', { 'content-type': 'application/x-www-form-urlencoded', cookie: 'admin_session=x' }, 'PUT')).toBe(200);
    expect(await send('/api/wopi/files/abc', { 'x-wopi-override': 'LOCK', 'content-type': 'text/plain' })).toBe(200);
  });

  it('a link or a download opened as a page', async () => {
    for (const path of ['/api/og-image', '/api/admin/audit?format=csv', '/api/config', '/api/settings']) {
      expect(await send(path, FORM, 'GET'), path).toBe(200);
    }
  });
});

describe('the routes the proxy does not run for', () => {
  it.each(['@/app/api/plugin-proxy/route', '@/app/api/webdav/route'])('%s refuse a form themselves', async (route) => {
    const { POST } = await import(/* @vite-ignore */ route) as { POST: (request: NextRequest) => Promise<Response> };
    const request = new NextRequest(`${ORIGIN}/api/x`, { method: 'POST', headers: { host: HOST, ...FORM, 'content-type': 'text/plain' }, body: 'a=b' });
    expect((await POST(request)).status).toBe(403);
  });
});
