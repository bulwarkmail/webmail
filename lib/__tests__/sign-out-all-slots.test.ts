// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestWith, setCookieHeaders } from './helpers/next-cookies';

/**
 * Signing out of every slot, with as many accounts as there are slots. A proxy
 * takes 4 KB of answer headers (lib/oauth/set-cookie-budget.ts), so an answer
 * deletes what fits and says `more`. Next's own cookie store builds the headers.
 */

vi.mock('@/lib/auth/session-secret', () => ({ getSessionSecret: () => 's'.repeat(64), hasSessionSecret: () => true }));
vi.mock('@/lib/logger', () => ({ logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } }));
vi.mock('next/headers', async () => (await import('./helpers/next-cookies')).nextHeaders());
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => (key === 'jmapServerUrl' ? 'https://mail.example.org' : key === 'cookieSameSite' ? 'none' : fallback),
    getPolicy: () => ({}),
  },
}));
vi.mock('@/lib/oauth/token-exchange', () => ({
  getMetadata: async () => ({ revocation_endpoint: 'https://id.example.org/revoke', end_session_endpoint: 'https://id.example.org/logout' }),
  getRequiredConfig: () => ({ clientId: 'webmail', serverUrl: 'https://mail.example.org', discoveryUrl: 'https://id.example.org' }),
  getTokenEndpoint: async () => 'https://id.example.org/token',
  getTokenMetadata: async () => ({ token_endpoint: 'https://id.example.org/token' }),
  buildOAuthRequest: (fields: Record<string, string>) => ({ headers: {}, body: new URLSearchParams(fields).toString(), clientAuth: 'none' }),
  defaultClientOptions: async () => ({}),
  DEFAULT_CLIENT_ID: 'bulwark-webmail',
}));
const revoked: string[] = [];
vi.mock('@/lib/oauth/provider-fetch', () => ({
  fetchProviderEndpoint: async (_url: string, init: { body: string }) => {
    revoked.push(new URLSearchParams(init.body).get('token')!);
    return new Response(null, { status: 200 });
  },
}));

const stateDir = mkdtempSync(path.join(tmpdir(), 'bw-sign-out-all-'));
process.env.ADMIN_STATE_DIR = stateDir;
afterAll(() => rmSync(stateDir, { recursive: true, force: true }));

const { encryptPayload, encryptSession } = await import('@/lib/auth/crypto');
const { refreshTokenHash } = await import('@/lib/auth/session-age');
const { DELETE: dropSessions } = await import('@/app/api/auth/session/route');
const { DELETE: dropTokens } = await import('@/app/api/auth/token/route');

const SERVER = 'https://mail.example.org';
const LIMIT = 3500;
const named = (base: string, slot: number) => (slot === 0 ? base : `${base}_${slot}`);

/** A sign-in at the provider, kept beside a remembered session: five cookies of the token route's and two of the session route's. */
function cookiesOf(slot: number): Record<string, string> {
  const user = `user${slot}@example.org`;
  const signedInAt = Date.now();
  return {
    [named('jmap_session', slot)]: encryptSession(SERVER, user, 'pw', signedInAt, user, true, user),
    [named('jmap_stalwart_ctx', slot)]: encryptPayload({ serverUrl: SERVER, username: user, authHeader: 'Basic eA==', signedInAt }, 'session-context'),
    [named('jmap_rt', slot)]: `refresh-${slot}`,
    [named('jmap_at', slot)]: `${Math.floor(Date.now() / 1000) + 300}.access-${slot}`,
    [named('jmap_idt', slot)]: `id-${slot}`,
    [named('jmap_signed_in', slot)]: encryptPayload({ signedInAt, tokenHash: refreshTokenHash(`refresh-${slot}`), account: user, remember: true }, 'session-age'),
    [named('jmap_rtu', slot)]: 'sealed',
  };
}
const signedInTo = (count: number) => Object.assign({ jmap_impersonation: 'g', jmap_impersonation_restore: 'r', bulwark_wopi: 'browser' }, ...Array.from({ length: count }, (_, slot) => cookiesOf(slot))) as Record<string, string>;

interface Round { bytes: number; gone: string[]; left: string[]; body: Record<string, unknown> }

/** The page's side: asks until nothing is left, with a browser that applies each answer to its cookies. */
async function signOut(route: typeof dropSessions, address: string, jar: Record<string, string>, basePath = ''): Promise<Round[]> {
  const rounds: Round[] = [];
  for (let first = true; first || rounds.at(-1)!.body.more === true; first = false) {
    expect(rounds.length, 'comes to an end').toBeLessThan(20);
    requestWith(jar);
    const url = `https://webmail.example${basePath}${first ? address : address.replace(/&.*/, '')}`;
    const answer = await route(new NextRequest(url, { method: 'DELETE', headers: { 'sec-fetch-site': 'same-origin' }, ...(basePath ? { nextConfig: { basePath } } : {}) }));
    expect(answer.status).toBe(200);
    const headers = setCookieHeaders(answer);
    const gone = headers.map((header) => header.slice(0, header.indexOf('=')));
    for (const name of gone) delete jar[name];
    rounds.push({ bytes: headers.reduce((sum, header) => sum + `Set-Cookie: ${header}\r\n`.length, 0), gone, left: Object.keys(jar), body: await answer.json() });
  }
  return rounds;
}

beforeEach(() => { revoked.length = 0; });
afterEach(() => vi.unstubAllEnvs());

describe('signing out of 50 slots', () => {
  it.each(['', '/a/longer/mount/path/webmail'])('keeps every answer small enough for a proxy and leaves no cookie (base path "%s")', async (basePath) => {
    const jar = signedInTo(50);
    const sessions = await signOut(dropSessions, '/api/auth/session?all=true', jar, basePath);
    const tokens = await signOut(dropTokens, '/api/auth/token?all=true', jar, basePath);
    for (const { bytes } of [...sessions, ...tokens]) expect(bytes).toBeLessThanOrEqual(LIMIT);
    expect(Object.keys(jar)).toEqual([]);
    expect(sessions.length).toBeGreaterThan(1);
    expect(tokens.length).toBeGreaterThan(1);
  });

  it('deletes what signs somebody in before anything else', async () => {
    const jar = signedInTo(50);
    /** No answer deletes one of `then` while the browser goes on with one of `before`. */
    const inOrder = (rounds: Round[], before: RegExp, then: RegExp) => {
      const early = rounds.filter(({ gone, left }) => gone.some((name) => then.test(name)) && left.some((name) => before.test(name)));
      expect(early.map(({ gone }) => gone)).toEqual([]);
    };
    const sessions = await signOut(dropSessions, '/api/auth/session?all=true', jar);
    const tokens = await signOut(dropTokens, '/api/auth/token?all=true', jar);
    inOrder(sessions, /^jmap_session/, /^jmap_stalwart_ctx/);
    inOrder(tokens, /^jmap_rt(_|$)/, /^jmap_(at|idt|rtu|signed_in)/);
    inOrder(tokens, /^jmap_at/, /^jmap_(idt|rtu|signed_in)/);
    inOrder(tokens, /^jmap_idt/, /^jmap_(rtu|signed_in)/);
  });

  it('revokes each refresh token once, in the request that deletes it', async () => {
    const jar = signedInTo(50);
    const before = Array.from({ length: 50 }, (_, slot) => `refresh-${slot}`);
    requestWith(jar);
    const answer = await dropTokens(new NextRequest('https://webmail.example/api/auth/token?all=true', { method: 'DELETE', headers: { 'sec-fetch-site': 'same-origin' } }));
    const gone = setCookieHeaders(answer).map((header) => header.slice(0, header.indexOf('='))).filter((name) => /^jmap_rt(_|$)/.test(name));
    expect(gone.length).toBeLessThan(50);
    expect([...revoked].sort()).toEqual(gone.map((name) => `refresh-${name.split('_')[2] ?? 0}`).sort());
    for (const header of setCookieHeaders(answer)) delete jar[header.slice(0, header.indexOf('='))];
    await signOut(dropTokens, '/api/auth/token?all=true', jar);
    expect([...revoked].sort()).toEqual([...before].sort());
  });

  it('names the provider\'s sign-out address in the first answer, also of the last slot', async () => {
    const [first, ...others] = await signOut(dropTokens, '/api/auth/token?all=true&end_session_slot=49', signedInTo(50));
    expect(first.body.end_session_url).toBe('https://id.example.org/logout?client_id=webmail&id_token_hint=id-49');
    expect(others.every(({ body }) => body.end_session_url === undefined)).toBe(true);
  });
});
