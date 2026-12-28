// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// What the password + code route answers when the login fails: every failure
// ends there, and none reaches the success path with its cookie.

vi.mock('@/lib/logger', () => ({
  logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
}));
const written: string[] = [];
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => undefined,
    set: (name: string) => { written.push(name); },
    delete: () => {},
  }),
}));
vi.mock('@/lib/telemetry/login-tracker', () => ({ recordLogin: () => {} }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => (key === 'jmapServerUrl' ? 'https://mail.example.org' : fallback),
  },
}));
const stalwartPasswordLogin = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth/stalwart-password-login', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/stalwart-password-login')>()),
  stalwartPasswordLogin,
}));

function login() {
  return new NextRequest('https://webmail.example/api/auth/totp-token-exchange', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify({ serverUrl: 'https://mail.example.org', username: 'u', password: 'p', totp: '123456' }),
  });
}

beforeEach(() => {
  written.length = 0;
  stalwartPasswordLogin.mockReset();
});

describe('totp-token-exchange failures', () => {
  it('answers a Stalwart older than 1.0.3 with 409 server_too_old', async () => {
    stalwartPasswordLogin.mockResolvedValue({ ok: false, error: 'server_too_old' });
    const { POST } = await import('@/app/api/auth/totp-token-exchange/route');
    const res = await POST(login());
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'server_too_old' });
    expect(written).toEqual([]);
  });

  it('passes on a 429 of the mail server with its Retry-After', async () => {
    stalwartPasswordLogin.mockResolvedValue({ ok: false, error: 'login_rejected', status: 429, retryAfter: '900' });
    const { POST } = await import('@/app/api/auth/totp-token-exchange/route');
    const res = await POST(login());
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('900');
    expect(await res.json()).toEqual({ error: 'too_many_attempts' });
    expect(written).toEqual([]);
  });

  it('fails closed on an error it has no answer of its own for', async () => {
    stalwartPasswordLogin.mockResolvedValue({ ok: false, error: 'something_new' });
    const { POST } = await import('@/app/api/auth/totp-token-exchange/route');
    const res = await POST(login());
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'login_failed' });
    expect(written).toEqual([]);
  });
});
