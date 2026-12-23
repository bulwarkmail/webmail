import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// /api/admin/auth with `adminGroups`: members of a group at the identity
// provider get what a Stalwart superuser gets, so admins are kept where the
// organisation keeps its users. The mocked Stalwart below refuses
// x:Tenant/query and nobody is in `adminAccounts`, so only a group can let
// anyone in.

vi.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init?: { status?: number }) => ({
      json: async () => data,
      status: init?.status ?? 200,
    }),
  },
}));

// The slot's cookies: none. The mail server is the provider here unless a test says otherwise.
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

const MAIL = 'https://mail.example.com';
const OTHER = 'https://other.example.com';

const state = {
  config: {} as Record<string, unknown>,
  adminPasswordConfigured: false,
};

vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: vi.fn().mockResolvedValue(undefined),
    get: (key: string, defaultValue?: unknown) =>
      key in state.config ? state.config[key] : defaultValue,
  },
}));

vi.mock('@/lib/admin/password', () => ({
  initAdminPassword: vi.fn().mockResolvedValue(true),
  isAdminEnabled: () => state.adminPasswordConfigured,
  verifyAdminPassword: vi.fn(),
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

vi.mock('@/lib/admin/rate-limit', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/admin/rate-limit')>(),
  checkRateLimit: () => ({ allowed: true, retryAfterMs: 0 }),
  checkDeviceRateLimit: () => ({ allowed: true, retryAfterMs: 0 }),
  claimBlockedAuditLine: async () => true,
}));

const auditLog = vi.fn();
vi.mock('@/lib/admin/audit', () => ({
  auditLog: (...args: unknown[]) => auditLog(...args),
}));

// The sign-in context: `username` is what the cookie claims.
const creds = { serverUrl: MAIL, username: 'alice@example.com', trusted: true, authHeader: 'Bearer alice' };
vi.mock('@/lib/stalwart/credentials', () => ({
  getStalwartCredentials: async () => ({
    serverUrl: creds.serverUrl,
    authHeader: creds.authHeader,
    username: creds.username,
    trusted: creds.trusted,
    slot: 0,
  }),
}));

// What the identity provider says about the token.
const provider = { claims: { sub: 'u1', groups: ['staff', 'mail-admins'] } as Record<string, unknown> | null };
const fetchUserinfo = vi.fn(async (_serverId: string | null, _authHeader: string) => provider.claims);
vi.mock('@/lib/oauth/userinfo', () => ({
  fetchUserinfo: (serverId: string | null, authHeader: string) => fetchUserinfo(serverId, authHeader),
}));

// What the mail server says about the credential.
const mail = { status: 200, username: 'alice@example.com' };
const fetchMock = vi.fn(async (url: string, init?: { body?: string }) => {
  if (url.endsWith('/.well-known/jmap')) {
    return {
      ok: mail.status === 200,
      status: mail.status,
      headers: { get: () => null },
      json: async () => ({
        username: mail.username,
        primaryAccounts: { 'urn:ietf:params:jmap:mail': 'm1', 'urn:stalwart:jmap': 'm1' },
        accounts: { m1: { name: 'alice@example.com' } },
      }),
    };
  }
  const [method] = JSON.parse(init?.body ?? '{}').methodCalls[0];
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({
      methodResponses: [['error', { type: 'forbidden', description: `Not allowed: ${method}` }, '0']],
    }),
  };
});

type RouteResponse = { status: number; json: () => Promise<Record<string, unknown>> };
let route: typeof import('@/app/api/admin/auth/route');

async function callGet() {
  const res = (await route.GET({} as Parameters<typeof route.GET>[0])) as unknown as RouteResponse;
  return { status: res.status, body: await res.json() };
}

async function callPost(body: Record<string, unknown>) {
  const request = { json: async () => body } as Parameters<typeof route.POST>[0];
  const res = (await route.POST(request)) as unknown as RouteResponse;
  return { status: res.status, body: await res.json() };
}

describe('admin auth route - admin groups', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    state.config = {
      jmapServerUrl: MAIL,
      jmapServers: [{ id: 'other', label: 'Other', url: OTHER }],
      oauthClientId: 'webmail',
      adminGroups: ['mail-admins'],
    };
    state.adminPasswordConfigured = false;
    Object.assign(creds, { serverUrl: MAIL, username: 'alice@example.com', trusted: true, authHeader: 'Bearer alice' });
    provider.claims = { sub: 'u1', groups: ['staff', 'mail-admins'] };
    mail.status = 200;
    mail.username = 'alice@example.com';
    vi.stubGlobal('fetch', fetchMock);
    // A fresh module per test, so the check caches start empty.
    vi.resetModules();
    route = await import('@/app/api/admin/auth/route');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('signs a member of an admin group in without the password, under their own name', async () => {
    const { body } = await callGet();
    expect(body).toMatchObject({ enabled: false, stalwartAdmin: true, stalwartAutoLogin: true });

    const login = await callPost({ stalwartAuth: true });
    expect(login.status).toBe(200);
    const admin = { via: 'group', name: 'alice@example.com' };
    expect(setAdminSessionCookie.mock.calls[0][1]).toMatchObject({ slot: 0, ...admin });
    expect(auditLog).toHaveBeenCalledWith('admin.login', { method: 'stalwart', via: 'group', group: 'mail-admins' }, '127.0.0.1', admin);
  });

  it('only binds a verified case identity for full administrators when enabled', async () => {
    vi.stubEnv('ADMIN_DISCOVERY_CASES', 'false');
    creds.username = 'unverified';
    await callPost({ stalwartAuth: true });
    expect(setAdminSessionCookie.mock.calls[0][1].caseIdentity).toBeUndefined();
    vi.stubEnv('ADMIN_DISCOVERY_CASES', 'true');
    await callPost({ stalwartAuth: true });
    expect(setAdminSessionCookie.mock.calls[1][1].caseIdentity).toEqual({ issuer: MAIL, account: 'alice@example.com' });
  });

  it('reports scheduled group decisions on sign-in only and never gives delegates case access', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'admin-window-'));
    try {
      vi.stubEnv('ADMIN_CONFIG_DIR', dir);
      vi.stubEnv('ADMIN_DELEGATION', 'true');
      vi.stubEnv('ADMIN_DISCOVERY_CASES', 'true');
      vi.useFakeTimers({toFake:['Date']});
      vi.setSystemTime(new Date('2026-11-02T18:00:00Z'));
      state.config.adminGroups = [];
      const save = (mode:string, mixed = false) => writeFile(path.join(dir,'delegation.json'), JSON.stringify({
        roles: [], assignments: [{id:'ops', kind:'idp', issuer:MAIL, principal:'staff', scope:{}, role:'auditor',
          window:{mode,days:[1],start:540,end:1020}},
          ...(mixed ? [{id:'other',kind:'idp',issuer:MAIL,principal:'staff',scope:{},role:'security'}] : [])],
      }));
      await save('report');
      expect((await callGet()).body.stalwartAdmin).toBe(true);
      expect(auditLog).not.toHaveBeenCalled();
      expect((await callPost({stalwartAuth:true})).status).toBe(200);
      expect(setAdminSessionCookie.mock.calls[0][1].caseIdentity).toBeUndefined();
      expect(auditLog).toHaveBeenCalledWith('admin.access_window',{denied:0,wouldDeny:1},'127.0.0.1',
        {via:'group',delegated:true,name:'alice@example.com'}, {outcome:'success'});
      await save('enforce', true);
      expect((await callPost({stalwartAuth:true})).status).toBe(200);
      expect(auditLog).toHaveBeenCalledWith('admin.access_window',{denied:1,wouldDeny:0},'127.0.0.1',
        {via:'group',delegated:true,name:'alice@example.com'}, {outcome:'success'});
      await save('enforce');
      expect((await callPost({stalwartAuth:true})).status).toBe(403);
      expect(setAdminSessionCookie).toHaveBeenCalledTimes(2);
      expect(auditLog).toHaveBeenLastCalledWith('admin.access_window',{denied:1,wouldDeny:0},'127.0.0.1',
        {via:'group',delegated:true,name:'alice@example.com'}, {outcome:'denied'});
      auditLog.mockClear();
      expect((await callPost({stalwartAuth:true})).status).toBe(403);
      expect(auditLog).not.toHaveBeenCalled();
      mail.username = 'bob@example.com';
      creds.authHeader = 'Bearer bob';
      expect((await callPost({stalwartAuth:true})).status).toBe(403);
      expect(auditLog).toHaveBeenCalledWith('admin.access_window',{denied:1,wouldDeny:0},'127.0.0.1',
        {via:'group',delegated:true,name:'bob@example.com'}, {outcome:'denied'});
    } finally { await rm(dir,{recursive:true,force:true}); }
  });

  it('asks the provider with the credential the mail server accepted', async () => {
    await callGet();
    expect(fetchUserinfo).toHaveBeenCalledWith(null, 'Bearer alice');
  });

  it('is not an admin outside the groups', async () => {
    provider.claims = { sub: 'u1', groups: ['staff'] };
    const { body } = await callGet();
    expect(body).toMatchObject({ stalwartAdmin: false, stalwartAutoLogin: false });

    const login = await callPost({ stalwartAuth: true });
    expect(login.status).toBe(403);
    expect(setAdminSessionCookie).not.toHaveBeenCalled();
  });

  it('is not an admin when the provider gives no answer', async () => {
    provider.claims = null;
    const login = await callPost({ stalwartAuth: true });
    expect(login.status).toBe(403);
    expect(setAdminSessionCookie).not.toHaveBeenCalled();
  });

  it('does not ask the provider while no group is set', async () => {
    state.config.adminGroups = [];
    const { body } = await callGet();
    expect(body).toMatchObject({ stalwartAdmin: false });
    expect(fetchUserinfo).not.toHaveBeenCalled();
  });

  it('reads a broken list as no groups', async () => {
    state.config.adminGroups = 'mail-admins';
    const login = await callPost({ stalwartAuth: true });
    expect(login.status).toBe(403);
    expect(fetchUserinfo).not.toHaveBeenCalled();
  });

  it('does not send the token anywhere when the mail server refused it', async () => {
    mail.status = 401;
    const login = await callPost({ stalwartAuth: true });
    expect(login.status).toBe(403);
    expect(fetchUserinfo).not.toHaveBeenCalled();
    expect(setAdminSessionCookie).not.toHaveBeenCalled();
  });

  it('counts only where a superuser would: not on a listed server someone else may run', async () => {
    creds.serverUrl = OTHER;
    const login = await callPost({ stalwartAuth: true });
    expect(login.status).toBe(403);
    expect(fetchUserinfo).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('counts on a listed server marked adminAccess, asked at that server\'s provider', async () => {
    state.config.jmapServers = [{ id: 'other', label: 'Other', url: OTHER, adminAccess: true }];
    creds.serverUrl = OTHER;
    const login = await callPost({ stalwartAuth: true });
    expect(login.status).toBe(200);
    expect(fetchUserinfo).toHaveBeenCalledWith('other', 'Bearer alice');
  });

  it('never counts for a server the user typed', async () => {
    creds.trusted = false;
    const login = await callPost({ stalwartAuth: true });
    expect(login.status).toBe(403);
    expect(fetchUserinfo).not.toHaveBeenCalled();
  });

  it('never counts while users may sign in to servers they type', async () => {
    state.config.allowCustomJmapEndpoint = true;
    const login = await callPost({ stalwartAuth: true });
    expect(login.status).toBe(403);
    expect(fetchUserinfo).not.toHaveBeenCalled();
  });

  it('password: shows the shield but refuses the password-free sign-in', async () => {
    state.config.stalwartAdminAccess = 'password';
    state.adminPasswordConfigured = true;
    const { body } = await callGet();
    expect(body).toMatchObject({ enabled: true, stalwartAdmin: true, stalwartAutoLogin: false });

    const login = await callPost({ stalwartAuth: true });
    expect(login.status).toBe(403);
    expect(setAdminSessionCookie).not.toHaveBeenCalled();
  });

  it('off: ignores the groups', async () => {
    state.config.stalwartAdminAccess = 'off';
    state.adminPasswordConfigured = true;
    const { body } = await callGet();
    expect(body).toMatchObject({ stalwartAdmin: false, stalwartAutoLogin: false });
    expect(fetchUserinfo).not.toHaveBeenCalled();
  });

  it('reads the claim the admin named', async () => {
    state.config.adminGroupsClaim = 'realm_access.roles';
    provider.claims = { sub: 'u1', groups: ['mail-admins'], realm_access: { roles: ['user'] } };
    expect((await callPost({ stalwartAuth: true })).status).toBe(403);
  });

  it('asks the provider once for the checks of one navigation', async () => {
    await callGet();
    await callGet();
    await callPost({ stalwartAuth: true });
    expect(fetchUserinfo).toHaveBeenCalledTimes(1);
  });
});
