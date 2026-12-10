// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// A body that isn't JSON is the client's mistake, so these routes answer 400.
// They destructured `await request.json()` and answered a malformed body
// with a 500 (the SSO completions with their 401), logging the parser's
// message, which quotes the body: the passwords sent to the admin password
// change among them.

vi.mock('@/lib/admin/session', async (original) => ({
  ...(await original<object>()),
  requireAdminAuth: async () => ({ payload: { role: 'admin', sid: 's', gen: 0, iat: 0, exp: 0 } }),
  isSameOriginRequest: () => true,
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: async () => {} }));
vi.mock('@/lib/setup/state', () => ({ detectSetupState: () => 'bootstrap' }));
vi.mock('@/lib/setup/session', () => ({ authenticateWizardRequest: async () => true, wizardSessionRefusal: async () => null }));
const jar = new Map<string, string>();
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => { jar.set(name, value); },
    delete: (name: string | { name: string }) => { jar.delete(typeof name === 'string' ? name : name.name); },
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    has: (name: string) => jar.has(name),
  }),
  headers: async () => new Headers(),
}));

// The routes' first import compiles a good part of the app.
vi.setConfig({ testTimeout: 60_000 });

type Handler = (request: NextRequest, context?: unknown) => Promise<Response>;

const ROUTES: Array<[string, string, () => Promise<Record<string, unknown>>]> = [
  ['/api/admin/auth', 'POST', () => import('@/app/api/admin/auth/route')],
  ['/api/admin/change-password', 'POST', () => import('@/app/api/admin/change-password/route')],
  ['/api/admin/config', 'PATCH', () => import('@/app/api/admin/config/route')],
  ['/api/admin/config', 'DELETE', () => import('@/app/api/admin/config/route')],
  ['/api/admin/marketplace', 'POST', () => import('@/app/api/admin/marketplace/route')],
  ['/api/admin/oauth/setup', 'POST', () => import('@/app/api/admin/oauth/setup/route')],
  ['/api/admin/plugins', 'PATCH', () => import('@/app/api/admin/plugins/route')],
  ['/api/admin/plugins', 'DELETE', () => import('@/app/api/admin/plugins/route')],
  ['/api/admin/policy', 'PUT', () => import('@/app/api/admin/policy/route')],
  ['/api/admin/themes', 'PATCH', () => import('@/app/api/admin/themes/route')],
  ['/api/admin/themes', 'DELETE', () => import('@/app/api/admin/themes/route')],
  ['/api/auth/session', 'POST', () => import('@/app/api/auth/session/route')],
  ['/api/auth/stalwart-context', 'POST', () => import('@/app/api/auth/stalwart-context/route')],
  ['/api/auth/token', 'POST', () => import('@/app/api/auth/token/route')],
  ['/api/auth/totp-token-exchange', 'POST', () => import('@/app/api/auth/totp-token-exchange/route')],
  ['/api/auth/sso/start', 'POST', () => import('@/app/api/auth/sso/start/route')],
  ['/api/auth/sso/complete', 'POST', () => import('@/app/api/auth/sso/complete/route')],
  ['/api/auth/reauth/sso/complete', 'POST', () => import('@/app/api/auth/reauth/sso/complete/route')],
  ['/api/settings', 'DELETE', () => import('@/app/api/settings/route')],
  ['/api/setup/branding', 'DELETE', () => import('@/app/api/setup/branding/route')],
];

beforeEach(() => {
  jar.clear();
  vi.stubEnv('SESSION_SECRET', 'x'.repeat(64));
  vi.stubEnv('SETTINGS_SYNC_ENABLED', 'true');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function malformed(path: string, method: string): NextRequest {
  return new NextRequest(`https://webmail.example${path}`, {
    method,
    body: '{"not json',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', host: 'webmail.example' },
  });
}

describe('a body that is not JSON', () => {
  it.each(ROUTES)('%s %s answers 400', async (path, method, load) => {
    const handler = (await load())[method] as Handler;
    const res = await handler(malformed(path, method));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid request body' });
  });

  it.each([
    ['/api/auth/sso/complete', () => import('@/app/api/auth/sso/complete/route')],
    ['/api/auth/reauth/sso/complete', () => import('@/app/api/auth/reauth/sso/complete/route')],
  ] as const)('%s keeps the pending sign-in', async (path, load) => {
    jar.set('sso_pending', 'sealed-pending-sign-in');
    await (await load()).POST(malformed(path, 'POST'));
    expect(jar.get('sso_pending')).toBe('sealed-pending-sign-in');
  });

  it('POST /api/auth/desktop-oauth answers 400 in the desktop build', async () => {
    vi.stubEnv('NEXT_PUBLIC_BULWARK_DESKTOP', '1');
    vi.resetModules();
    try {
      const res = await (await import('@/app/api/auth/desktop-oauth/route')).POST(malformed('/api/auth/desktop-oauth', 'POST'));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'Invalid request body' });
    } finally {
      vi.resetModules();
    }
  });
});
