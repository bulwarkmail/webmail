// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// A body that isn't JSON is the client's mistake, so these routes answer 400.
// They destructured `await request.json()` and answered a malformed body
// with a 500, logging the parser's message, which quotes the body: the
// passwords sent to the admin password change among them.

vi.mock('@/lib/admin/session', async (original) => ({
  ...(await original<object>()),
  requireAdminAuth: async () => ({ payload: { role: 'admin', sid: 's', gen: 0, iat: 0, exp: 0 } }),
  isSameOriginRequest: () => true,
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: async () => {} }));
vi.mock('@/lib/setup/state', () => ({ detectSetupState: () => 'bootstrap' }));
vi.mock('@/lib/setup/session', () => ({ authenticateWizardRequest: async () => true, wizardSessionRefusal: async () => null }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined, set: vi.fn(), delete: vi.fn(), getAll: () => [], has: () => false }),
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
  ['/api/settings', 'DELETE', () => import('@/app/api/settings/route')],
  ['/api/setup/branding', 'DELETE', () => import('@/app/api/setup/branding/route')],
];

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'x'.repeat(64));
  vi.stubEnv('SETTINGS_SYNC_ENABLED', 'true');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('a body that is not JSON', () => {
  it.each(ROUTES)('%s %s answers 400', async (path, method, load) => {
    const handler = (await load())[method] as Handler;
    const res = await handler(new NextRequest(`https://webmail.example${path}`, {
      method,
      body: '{"not json',
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', host: 'webmail.example' },
    }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid request body' });
  });
});
