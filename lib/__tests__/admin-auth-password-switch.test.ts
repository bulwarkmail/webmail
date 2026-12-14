import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// /api/admin/auth and `adminPasswordLogin`: turned off, the shared admin
// password opens nothing, and the status tells the sign-in page what to offer.

vi.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init?: { status?: number }) => ({ json: async () => data, status: init?.status ?? 200 }),
  },
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() } }));

const state = { config: {} as Record<string, unknown>, adminPasswordConfigured: true };
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: vi.fn().mockResolvedValue(undefined),
    get: (key: string, defaultValue?: unknown) => (key in state.config ? state.config[key] : defaultValue),
  },
}));

const verifyAdminPassword = vi.fn(async (password: string) => password === 'right-password');
vi.mock('@/lib/admin/password', () => ({
  initAdminPassword: vi.fn().mockResolvedValue(true),
  isAdminEnabled: () => state.adminPasswordConfigured,
  verifyAdminPassword: (password: string) => verifyAdminPassword(password),
  updateLastLogin: vi.fn().mockResolvedValue(undefined),
  getAdminMeta: () => null,
}));

const setAdminSessionCookie = vi.fn();
vi.mock('@/lib/admin/session', () => ({
  setAdminSessionCookie: (...args: unknown[]) => setAdminSessionCookie(...args),
  clearAdminSessionCookie: vi.fn(),
  requireAdminAuth: async () => ({ error: 'unauthorized' }),
  getClientIP: () => '127.0.0.1',
  isSameOriginRequest: () => true,
  getAdminDeviceId: async () => null,
  setAdminDeviceCookie: vi.fn(),
  currentAdminActor: async () => undefined,
}));

const checkRateLimit = vi.fn(() => ({ allowed: true, retryAfterMs: 0 }));
vi.mock('@/lib/admin/rate-limit', () => ({
  checkRateLimit: () => checkRateLimit(),
  checkDeviceRateLimit: () => ({ allowed: true, retryAfterMs: 0 }),
  claimBlockedAuditLine: async () => true,
}));

const auditLog = vi.fn();
vi.mock('@/lib/admin/audit', () => ({ auditLog: (...args: unknown[]) => auditLog(...args) }));
vi.mock('@/lib/stalwart/credentials', () => ({ getStalwartCredentials: async () => null }));

type RouteResponse = { status: number; json: () => Promise<Record<string, unknown>> };
let route: typeof import('@/app/api/admin/auth/route');

async function signIn(password: string) {
  const request = { json: async () => ({ password }) } as Parameters<typeof route.POST>[0];
  const res = (await route.POST(request)) as unknown as RouteResponse;
  return { status: res.status, body: await res.json() };
}

async function status() {
  const res = (await route.GET({} as Parameters<typeof route.GET>[0])) as unknown as RouteResponse;
  return res.json();
}

describe('admin auth route - admin password sign-in turned off', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    state.config = { jmapServerUrl: 'https://mail.example.com' };
    state.adminPasswordConfigured = true;
    vi.resetModules();
    route = await import('@/app/api/admin/auth/route');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('signs in with the password while it is on (control)', async () => {
    expect((await signIn('right-password')).status).toBe(200);
    expect(setAdminSessionCookie).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith('admin.login', {}, '127.0.0.1', { via: 'password' });
  });

  it('refuses the right password once it is off, without trying it', async () => {
    state.config.adminPasswordLogin = false;
    const res = await signIn('right-password');
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/turned off/);
    expect(verifyAdminPassword).not.toHaveBeenCalled();
    expect(setAdminSessionCookie).not.toHaveBeenCalled();
    // Nothing was tried, so nothing counts against the limits or fills the log.
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('takes the password again with ADMIN_PASSWORD_LOGIN=true in the environment', async () => {
    state.config.adminPasswordLogin = false;
    vi.stubEnv('ADMIN_PASSWORD_LOGIN', 'true');
    expect((await signIn('right-password')).status).toBe(200);
  });

  it('tells the sign-in page what to offer', async () => {
    expect(await status()).toMatchObject({ passwordLogin: true, sso: false });

    state.config.oauthEnabled = true;
    state.config.adminPasswordLogin = false;
    expect(await status()).toMatchObject({ passwordLogin: false, sso: true });
  });

  it('offers no password form when no admin password is set', async () => {
    state.adminPasswordConfigured = false;
    state.config.oauthEnabled = true;
    expect(await status()).toMatchObject({ enabled: false, passwordLogin: false, sso: true });
  });
});
