// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { noStore } from '@/lib/api/no-store';

// A proxy in front that caches answers without instructions must not hand
// one user's answer, or a refusal, to the next: every answer of a route that
// depends on who is asking says no-store.

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => { jar.set(name, value); },
    delete: (name: string | { name: string }) => { jar.delete(typeof name === 'string' ? name : name.name); },
  }),
}));
vi.mock('@/lib/logger', () => ({ logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} }, configureLogger: () => {} }));

const MAIL = 'https://mail.example.org';
const USER = 'user@example.org';
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'no-store-'));
  for (const name of ['ADMIN_CONFIG_DIR', 'ADMIN_STATE_DIR', 'TELEMETRY_DATA_DIR', 'SETTINGS_DATA_DIR']) vi.stubEnv(name, dir);
  vi.stubEnv('SESSION_SECRET', 's'.repeat(64));
  vi.stubEnv('SETTINGS_SYNC_ENABLED', 'true');
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ setupComplete: true, jmapServerUrl: MAIL, stalwartJmapPassthroughEnabled: true }));
  writeFileSync(path.join(dir, 'policy.json'), JSON.stringify({ features: { pluginsEnabled: true } }));
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => (init?.method === 'POST'
    ? Response.json({ methodResponses: [] })
    : Response.json({
      username: USER, apiUrl: `${MAIL}/jmap/`, capabilities: {},
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'a' }, accounts: { a: { name: USER } },
    }))));
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => jar.clear());

type Handler = (request: NextRequest, context: { params: Promise<never> }) => Promise<Response>;
interface Route { load: () => Promise<unknown>; query?: string; params?: Record<string, string>; body?: unknown }
const settingsHeaders = { 'x-settings-username': USER, 'x-settings-server': MAIL };

const GETS: Record<string, Route> = {
  settings: { load: () => import('@/app/api/settings/route') },
  'wopi/status': { load: () => import('@/app/api/wopi/status/route') },
  'wopi/template': { load: () => import('@/app/api/wopi/template/route'), query: '?ext=docx' },
  'wopi/files/[fileId]': { load: () => import('@/app/api/wopi/files/[fileId]/route'), params: { fileId: 'x' } },
  'wopi/files/[fileId]/contents': { load: () => import('@/app/api/wopi/files/[fileId]/contents/route'), params: { fileId: 'x' } },
  'plugin-secrets': { load: () => import('@/app/api/plugin-secrets/route'), query: '?plugin=../x' },
  'plugin-approval-status': { load: () => import('@/app/api/plugin-approval-status/route'), query: '?pluginId=' },
  'admin/plugins/[id]/config': { load: () => import('@/app/api/admin/plugins/[id]/config/route'), params: { id: 'missing' } },
  'admin/oauth/setup': { load: () => import('@/app/api/admin/oauth/setup/route') },
  'admin/config': { load: () => import('@/app/api/admin/config/route') },
  translate: { load: () => import('@/app/api/translate/route') },
  plugins: { load: () => import('@/app/api/plugins/route') },
  'plugins/revisions': { load: () => import('@/app/api/plugins/revisions/route') },
  'auth/session': { load: () => import('@/app/api/auth/session/route'), query: '?slot=0' },
};
const POSTS: Record<string, Route> = {
  settings: { load: () => import('@/app/api/settings/route'), body: { username: USER, serverUrl: MAIL, settings: { a: 1 } } },
  'account/stalwart/jmap': { load: () => import('@/app/api/account/stalwart/jmap/route'), body: { using: [], methodCalls: [] } },
  'account/stalwart/turn-off-two-step': { load: () => import('@/app/api/account/stalwart/turn-off-two-step/route'), body: {} },
  'fetch-ical': { load: () => import('@/app/api/fetch-ical/route'), body: { feedId: 'none' } },
  'caldav/discover': { load: () => import('@/app/api/caldav/discover/route'), body: {} },
  'wopi/launch': { load: () => import('@/app/api/wopi/launch/route'), body: {} },
};

async function call(name: string, route: Route, method: string): Promise<Response> {
  const handler = ((await route.load()) as Record<string, Handler>)[method];
  return handler(new NextRequest(`https://webmail.example.org/api/${name}${route.query ?? ''}`, {
    method,
    headers: { origin: 'https://webmail.example.org', host: 'webmail.example.org', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', ...settingsHeaders },
    ...(method === 'POST' ? { body: JSON.stringify(route.body) } : {}),
  }), { params: Promise.resolve((route.params ?? {}) as never) });
}

async function signIn() {
  const { setStalwartAuthContext } = await import('@/lib/stalwart/auth-context');
  await setStalwartAuthContext(0, { serverUrl: MAIL, username: USER, authHeader: 'Basic x', address: USER });
}

describe.each([['GET', GETS], ['POST', POSTS]] as const)('a %s answer that depends on who is asking', (method, routes) => {
  it.each(Object.keys(routes))('is not kept by a cache, signed in or not: %s', async (name) => {
    const refused = await call(name, routes[name], method);
    expect([400, 401, 403, 404]).toContain(refused.status);
    expect(refused.headers.get('cache-control')).toMatch(/no-store/);
    await signIn();
    const answer = await call(name, routes[name], method);
    expect(answer.status).toBeLessThan(500);
    expect(answer.headers.get('cache-control')).toMatch(/no-store|no-cache/);
  });
});

describe('noStore', () => {
  it('leaves an answer that says how it may be cached alone', async () => {
    const own = noStore(() => new Response('x', { headers: { 'cache-control': 'public, max-age=60' } }));
    expect((await own()).headers.get('cache-control')).toBe('public, max-age=60');
  });

  it('marks an answer passed on from another server, with its status and body', async () => {
    const sealed = new Response('body', { status: 207, headers: { etag: '"1"' } });
    vi.spyOn(sealed.headers, 'set').mockImplementation(() => { throw new TypeError('immutable'); });
    const answer = await noStore(() => sealed)();
    expect([answer.status, answer.headers.get('cache-control'), answer.headers.get('etag'), await answer.text()]).toEqual([207, 'no-store', '"1"', 'body']);
  });
});
