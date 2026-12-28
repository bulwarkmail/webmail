import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  auditLog, callGet, callPost, configManagerModule, nextServer, noRateLimit,
  passwordModule, refusingStalwart, sessionModule, setAdminSessionCookie, state,
} from './helpers/admin-auth-route';

// /api/admin/auth with accounts listed in `adminAccounts`: mail accounts
// that get what a Stalwart superuser gets, without an admin role in
// Stalwart, each on one configured server. The mocked Stalwart below
// refuses x:Tenant/query, so only the list can let anyone in.

vi.mock('next/server', () => nextServer());

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

const MAIL = 'https://mail.example.com';
const OTHER = 'https://other.example.com';

vi.mock('@/lib/admin/config-manager', () => configManagerModule());

vi.mock('@/lib/admin/password', () => passwordModule());

vi.mock('@/lib/admin/session', () => sessionModule());

vi.mock('@/lib/admin/rate-limit', () => noRateLimit());

vi.mock('@/lib/admin/audit', () => ({ auditLog }));

// The sign-in context: `username` is what the cookie claims.
const creds = { serverUrl: MAIL, username: 'alice@example.com', trusted: true };
vi.mock('@/lib/stalwart/credentials', () => ({
  getStalwartCredentials: async () => ({
    serverUrl: creds.serverUrl,
    authHeader: 'Bearer alice',
    username: creds.username,
    trusted: creds.trusted,
  }),
}));

// What the mail server says about the credential.
const session = { status: 200, username: 'alice@example.com', accountName: 'alice@example.com' };
const fetchMock = refusingStalwart(session);

describe('admin auth route - listed admin accounts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.config = {
      jmapServerUrl: MAIL,
      jmapServers: [{ id: 'other', label: 'Other', url: OTHER }],
      adminAccounts: [{ serverUrl: MAIL, account: 'alice@example.com' }],
    };
    state.adminPasswordConfigured = false;
    Object.assign(creds, { serverUrl: MAIL, username: 'alice@example.com', trusted: true });
    Object.assign(session, { username: 'alice@example.com', accountName: 'alice@example.com' });
    vi.stubGlobal('fetch', fetchMock);
    // A fresh module per test, so its check cache starts empty.
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is not an admin when not listed (the server refuses the superuser probe)', async () => {
    state.config.adminAccounts = [];
    const { body } = await callGet();
    expect(body).toMatchObject({ stalwartAdmin: false, stalwartAutoLogin: false });
    expect(fetchMock).toHaveBeenCalled();
  });

  it('auto: shows the shield and signs in without the password, even with none configured', async () => {
    const { body } = await callGet();
    expect(body).toMatchObject({ enabled: false, stalwartAdmin: true, stalwartAutoLogin: true });

    const login = await callPost({ stalwartAuth: true });
    expect(login.status).toBe(200);
    expect(setAdminSessionCookie).toHaveBeenCalledTimes(1);
    const admin = { via: 'account_list', name: 'alice@example.com' };
    expect(setAdminSessionCookie.mock.calls[0][1]).toMatchObject(admin);
    expect(auditLog).toHaveBeenCalledWith('admin.login', { method: 'stalwart', via: 'account_list' }, '127.0.0.1', admin);
  });

  it('ties an entry to its server: the same account on another configured server does not match', async () => {
    creds.serverUrl = OTHER;
    const { body } = await callGet();
    expect(body).toMatchObject({ stalwartAdmin: false });

    const login = await callPost({ stalwartAuth: true });
    expect(login.status).toBe(403);
    expect(setAdminSessionCookie).not.toHaveBeenCalled();
  });

  it('matches the account name and server URL regardless of case', async () => {
    state.config.adminAccounts = [{ serverUrl: MAIL, account: 'Alice@Example.COM' }];
    creds.serverUrl = 'https://MAIL.example.com/';
    const { body } = await callGet();
    expect(body).toMatchObject({ stalwartAdmin: true, stalwartAutoLogin: true });
  });

  it('folds only ASCII case: a Kelvin sign does not pass for a listed "k"', async () => {
    state.config.adminAccounts = [{ serverUrl: MAIL, account: 'kim@example.com' }];
    // U+212A lower-cases to a plain "k" with toLowerCase().
    Object.assign(session, { username: 'Kim@example.com', accountName: 'Kim@example.com' });
    const { body } = await callGet();
    expect(body).toMatchObject({ stalwartAdmin: false, stalwartAutoLogin: false });

    const login = await callPost({ stalwartAuth: true });
    expect(login.status).toBe(403);
    expect(setAdminSessionCookie).not.toHaveBeenCalled();
  });

  it('matches the name of the primary mail account', async () => {
    session.username = 'alice';
    state.config.adminAccounts = [{ serverUrl: MAIL, account: 'alice@example.com' }];
    const { body } = await callGet();
    expect(body).toMatchObject({ stalwartAdmin: true });
  });

  it('names the session after what the mail server reports, not what the cookie claims', async () => {
    creds.username = 'boss@example.com';
    const login = await callPost({ stalwartAuth: true });
    expect(login.status).toBe(200);
    expect(setAdminSessionCookie.mock.calls[0][1]).toMatchObject({ name: 'alice@example.com' });
    expect(auditLog.mock.calls[0][3]).toMatchObject({ name: 'alice@example.com' });
  });

  it('does not trust the username the cookie claims', async () => {
    state.config.adminAccounts = [{ serverUrl: MAIL, account: 'boss@example.com' }];
    creds.username = 'boss@example.com';
    const { body } = await callGet();
    expect(body).toMatchObject({ stalwartAdmin: false, stalwartAutoLogin: false });

    const login = await callPost({ stalwartAuth: true });
    expect(login.status).toBe(403);
    expect(setAdminSessionCookie).not.toHaveBeenCalled();
  });

  it('does not match while custom JMAP endpoints are allowed', async () => {
    state.config.allowCustomJmapEndpoint = true;
    const { body } = await callGet();
    expect(body).toMatchObject({ stalwartAdmin: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ignores an entry whose server is no longer configured', async () => {
    state.config.jmapServers = [];
    state.config.adminAccounts = [{ serverUrl: OTHER, account: 'alice@example.com' }];
    creds.serverUrl = OTHER;
    const { body } = await callGet();
    expect(body).toMatchObject({ stalwartAdmin: false });
  });

  it('applies a list change at once, despite the cached answer', async () => {
    expect((await callGet()).body).toMatchObject({ stalwartAdmin: true });

    state.config.adminAccounts = [];
    expect((await callGet()).body).toMatchObject({ stalwartAdmin: false });

    state.config.adminAccounts = [{ serverUrl: MAIL, account: 'alice@example.com' }];
    expect((await callGet()).body).toMatchObject({ stalwartAdmin: true });

    // One session fetch and one probe served all three.
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/.well-known/jmap'))).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('asks the mail server again after a request it did not answer', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect((await callGet()).body).toMatchObject({ stalwartAdmin: false });
    expect((await callGet()).body).toMatchObject({ stalwartAdmin: true });
  });
});
