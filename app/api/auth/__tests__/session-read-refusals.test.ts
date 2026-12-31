// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { encryptSession } from '@/lib/auth/crypto';

// What GET and PUT /api/auth/session answer without a usable remembered
// session: no cookie, a cookie that doesn't open, or one holding the master
// password. A cookie that doesn't open is cleared with its context.

vi.mock('@/lib/auth/session-secret', () => ({ getSessionSecret: () => 's'.repeat(64), hasSessionSecret: () => true }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() } }));

const jar = new Map<string, string>();
const deleted: string[] = [];
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      if (options?.maxAge !== 0) return void jar.set(name, value);
      deleted.push(name);
      jar.delete(name);
    },
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    has: (name: string) => jar.has(name),
  }),
}));

vi.setConfig({ testTimeout: 60_000 });

const FETCH = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' };

async function call(method: 'GET' | 'PUT', headers: Record<string, string> = FETCH) {
  const route = await import('@/app/api/auth/session/route');
  const res = await route[method](new NextRequest('https://webmail.example/api/auth/session?slot=1', { method, headers }));
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  jar.clear();
  deleted.length = 0;
  vi.unstubAllEnvs();
});

describe.each(['GET', 'PUT'] as const)('%s /api/auth/session', (method) => {
  it('answers 401 without a session cookie', async () => {
    expect(await call(method)).toEqual({ status: 401, body: { error: 'No session' } });
    expect(deleted).toEqual([]);
  });

  it('clears a cookie that does not open, with its context', async () => {
    jar.set('jmap_session_1', 'not-a-sealed-session');
    jar.set('jmap_stalwart_ctx_1', 'its-context');
    expect(await call(method)).toEqual({ status: 401, body: { error: 'Invalid session' } });
    expect(deleted).toContain('jmap_session_1');
    expect(deleted).toContain('jmap_stalwart_ctx_1');
  });

  it('clears a cookie holding the impersonation master password', async () => {
    vi.stubEnv('BULWARK_JWT_AUTH_SECRET', 'j'.repeat(64));
    vi.stubEnv('BULWARK_STALWART_MASTER_USER', 'master');
    vi.stubEnv('BULWARK_STALWART_MASTER_PASSWORD', 'master-secret');
    jar.set('jmap_session_1', encryptSession('https://mail.example.org', 'alice@example.org', 'master-secret'));
    jar.set('jmap_stalwart_ctx_1', 'its-context');
    expect(await call(method)).toEqual({ status: 401, body: { error: 'Invalid session' } });
    expect(deleted).toContain('jmap_session_1');
    expect(deleted).toContain('jmap_stalwart_ctx_1');
  });
});

describe('PUT /api/auth/session', () => {
  it('answers 403 to anything but a same-origin fetch, before reading the cookie', async () => {
    jar.set('jmap_session_1', 'not-a-sealed-session');
    expect(await call('PUT', { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }))
      .toEqual({ status: 403, body: { error: 'Forbidden' } });
    expect(deleted).toEqual([]);
  });
});
