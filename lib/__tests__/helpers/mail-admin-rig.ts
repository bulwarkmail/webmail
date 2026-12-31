import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { vi } from 'vitest';

/**
 * A webmail with one mail server and one identity provider behind a stubbed
 * fetch, for tests about admins who open the dashboard with their mail
 * account. Everything between the routes and the network is the real code.
 */

export const MAIL = 'https://mail.example.org';
export const IDP = 'https://idp.example.org';
export const ORIGIN = 'https://webmail.example.org';
export const ADMIN_COOKIE = 'admin_session';

export const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A cookie jar as next/headers hands it out. */
export function cookieJar(jar: Map<string, string>) {
  return {
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    has: (name: string) => jar.has(name),
    set: (name: string, value: string, options?: { maxAge?: number }) => { if (options?.maxAge === 0) jar.delete(name); else jar.set(name, value); },
    delete: (arg: string | { name: string }) => { jar.delete(typeof arg === 'string' ? arg : arg.name); },
  };
}

export interface MailAccount { name: string; superuser?: boolean }

export class World {
  /** Authorization header -> the account it signs in to. */
  accounts = new Map<string, MailAccount>();
  /** What the mail server does: answer, answer every request with a status, or not answer. */
  mail: 'up' | 'down' | 'silent' | number = 'up';
  /** The groups the provider names for a token; null refuses it. */
  groups: string[] | null = [];
  provider: 'up' | 'down' = 'up';
  /** Requests as "host path", with the Authorization header. */
  seen: Array<{ url: string; auth: string; xff: string | null }> = [];

  asked(prefix: string) {
    return this.seen.filter((r) => r.url.startsWith(prefix)).length;
  }

  fetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const auth = headers.get('authorization') ?? '';
    this.seen.push({ url, auth, xff: headers.get('x-forwarded-for') });
    if (url.startsWith(IDP)) {
      if (this.provider === 'down') throw new TypeError('fetch failed');
      if (url.includes('/.well-known/')) {
        return json({ issuer: IDP, authorization_endpoint: `${IDP}/authorize`, token_endpoint: `${IDP}/token`, userinfo_endpoint: `${IDP}/userinfo` });
      }
      if (url === `${IDP}/userinfo`) return this.groups ? json({ sub: 'u1', groups: this.groups }) : json({}, 401);
      return json({}, 404);
    }
    if (this.mail === 'down') throw new TypeError('fetch failed');
    if (this.mail === 'silent') return new Promise(() => {});
    if (typeof this.mail === 'number') return json({}, this.mail);
    const account = this.accounts.get(auth);
    if (!account) return json({}, 401);
    if ((init?.method ?? 'GET') === 'GET') {
      return json({
        username: account.name, apiUrl: `${MAIL}/jmap/`, capabilities: {},
        primaryAccounts: { 'urn:ietf:params:jmap:mail': 'm', 'urn:stalwart:jmap': 'm' },
        accounts: { m: { name: account.name, isPersonal: true } },
      });
    }
    const [method, args] = JSON.parse(String(init?.body)).methodCalls[0];
    if (method === 'x:Tenant/query' && !account.superuser) return json({ methodResponses: [['error', { type: 'forbidden' }, '0']] });
    return json({ methodResponses: [[method, args?.destroy ? { destroyed: args.destroy } : { ids: [], list: [] }, '0']] });
  };
}

export interface Rig { dir: string; world: World; configure(config: Record<string, unknown>): Promise<void>; end(): void }

const SHARED_STATE = [
  'bulwark.admin.configManager', 'bulwark.admin.password', 'bulwark.storedCredentialBudget',
];

/** Fresh modules, data dirs and network. */
export function mailAdminRig(jar: Map<string, string>): Rig {
  vi.resetModules();
  // The routes don't wait for the count of sign-ins, so it would still write while end() clears the folder.
  vi.doMock('@/lib/telemetry/login-tracker', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/lib/telemetry/login-tracker')>(),
    recordLogin: async () => {},
  }));
  jar.clear();
  for (const key of SHARED_STATE) delete (globalThis as Record<symbol, unknown>)[Symbol.for(key)];
  const dir = mkdtempSync(path.join(tmpdir(), 'bw-mail-admin-'));
  vi.stubEnv('SESSION_SECRET', 'a'.repeat(64));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
  vi.stubEnv('TELEMETRY_DATA_DIR', path.join(dir, 'telemetry'));
  vi.stubEnv('SETTINGS_DATA_DIR', path.join(dir, 'settings'));
  const world = new World();
  vi.stubGlobal('fetch', world.fetch);
  return {
    dir,
    world,
    async configure(config) {
      writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ setupComplete: true, jmapServerUrl: MAIL, ...config }));
      const { configManager } = await import('@/lib/admin/config-manager');
      await configManager.load();
    },
    end() {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Provider settings: single sign-on with `admins` as the admin group. */
export const SSO_CONFIG = { oauthEnabled: true, oauthClientId: 'webmail', oauthIssuerUrl: IDP, oauthAllowPrivateEndpoints: true, adminGroups: ['admins'] };

export function apiRequest(pathname: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`${ORIGIN}${pathname}`, {
    method,
    headers: { origin: ORIGIN, host: 'webmail.example.org', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.7', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** What signing in to the webmail leaves in the slot, without the sign-in's own requests. */
export async function mailLogin(jar: Map<string, string>, slot: number, username: string, authHeader: string, serverUrl = MAIL): Promise<void> {
  const { setStalwartAuthContextInStore } = await import('@/lib/stalwart/auth-context');
  setStalwartAuthContextInStore(cookieJar(jar) as never, slot, { serverUrl, username, authHeader });
}

/** A provider sign-in in the slot: its refresh token with the sealed stamp, and the context of its access token. */
export async function providerLogin(jar: Map<string, string>, slot: number, username: string, accessToken: string): Promise<void> {
  const { writeProviderSignInCookies } = await import('@/lib/oauth/provider-sign-in-cookies');
  writeProviderSignInCookies(cookieJar(jar) as never, slot, {
    accessToken, refreshToken: `refresh-${accessToken}`, idToken: undefined, serverId: null, signedInAt: Date.now(), remember: true,
  }, '');
  await mailLogin(jar, slot, username, `Bearer ${accessToken}`);
}

/** The dashboard's automatic sign-in from the login in `slot`. */
export async function openDashboard(slot = 0): Promise<number> {
  const { POST } = await import('@/app/api/admin/auth/route');
  return (await POST(apiRequest('/api/admin/auth', 'POST', { stalwartAuth: true }, { 'x-jmap-cookie-slot': String(slot) }))).status;
}

/** The status an admin API request gets with the cookies in the jar. */
export async function adminApi(): Promise<number> {
  const { GET } = await import('@/app/api/admin/config/route');
  return (await GET(apiRequest('/api/admin/config'))).status;
}

export async function adminStatus(): Promise<Record<string, unknown>> {
  const { GET } = await import('@/app/api/admin/auth/route');
  return (await GET(apiRequest('/api/admin/auth'))).json();
}

export async function auditLines(): Promise<Array<{ action: string; detail: Record<string, unknown>; actor?: unknown; ip: string }>> {
  const { readAuditLog } = await import('@/lib/admin/audit');
  return (await readAuditLog(1, 100)).entries;
}
