// @vitest-environment node
import { randomBytes } from 'node:crypto';
import { ResponseCookies } from 'next/dist/compiled/@edge-runtime/cookies';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE as endSession } from '@/app/api/auth/session/route';
import { DELETE, POST, PUT } from '@/app/api/auth/token/route';
import { encryptPayload } from '@/lib/auth/crypto';
import { writeProviderSignInCookies } from '@/lib/oauth/provider-sign-in-cookies';
import { resetRedemptionsForTests, storeRenewedTokens } from '@/lib/oauth/slot-renewal';
import {
  clearStalwartAuthContextInStore,
  makeRoomForTokens,
  readStalwartAuthContextFromStore,
  setStalwartAuthContextInStore,
  wopiSignInOf,
} from '@/lib/stalwart/auth-context';

vi.mock('@/lib/auth/session-secret', () => ({ getSessionSecret: () => 's'.repeat(64), hasSessionSecret: () => true }));
vi.mock('@/lib/logger', () => ({ logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: { ensureLoaded: async () => {}, getPolicy: () => ({}), get: (key: string, fallback: unknown) => (key === 'jmapServerUrl' ? 'https://mail.example.org' : fallback) },
}));
const provider = vi.hoisted(() => ({ tokens: {} as Record<string, unknown>, renew: () => new Response(null, { status: 503 }), asked: 0 }));
vi.mock('@/lib/oauth/token-exchange', async (original) => ({
  ...await original<object>(),
  getRequiredConfig: () => ({ clientId: 'webmail', serverUrl: 'https://mail.example.org', discoveryUrl: 'https://sso.example.org' }),
  getMetadata: async () => null,
  exchangeCodeForTokens: async () => provider.tokens,
  getTokenMetadata: async () => ({ token_endpoint: 'https://sso.example.org/token' }),
  defaultClientOptions: async () => ({}),
  buildOAuthRequest: (fields: Record<string, string>) => ({ headers: {}, body: new URLSearchParams(fields).toString(), clientAuth: 'none' }),
}));
vi.mock('@/lib/oauth/provider-fetch', () => ({ fetchProviderEndpoint: async () => { provider.asked += 1; return provider.renew(); } }));
vi.mock('next/headers', () => ({ cookies: async () => store }));

type Store = Parameters<typeof setStalwartAuthContextInStore>[0];

let headers: Headers;
let store: Store;
beforeEach(() => {
  headers = new Headers();
  store = new ResponseCookies(headers) as unknown as Store;
});

const token = (length: number) => randomBytes(length).toString('base64url').slice(0, length);
const NOW = () => Math.floor(Date.now() / 1000);
/** A JWT of this length for 300 seconds. */
const accessToken = (length: number) => {
  const start = `${token(20)}.${Buffer.from(JSON.stringify({ exp: NOW() + 300 })).toString('base64url')}.`;
  return start + token(length - start.length);
};
const contextFor = (access: string) => ({ serverUrl: 'https://mail.example.org', username: 'user@example.org', authHeader: `Bearer ${access}` });
const write = (slot: number, access: string) => setStalwartAuthContextInStore(store, slot, contextFor(access));
const cache = (slot: number, access: string) => store.set(slot ? `jmap_at_${slot}` : 'jmap_at', `${NOW() + 300}.${access}`);
const held = () => store.getAll().filter((cookie) => cookie.value).map((cookie) => cookie.name).sort();

describe('the sign-in context of a long access token', () => {
  it('leaves the token to the cookie that has it already', () => {
    const access = accessToken(3000);
    cache(1, access);
    expect(write(1, access)).toBe(true);
    expect(headers.getSetCookie().find((cookie) => cookie.startsWith('jmap_stalwart_ctx_1='))!.length).toBeLessThan(700);
    expect(readStalwartAuthContextFromStore(store, 1)).toMatchObject(contextFor(access));
  });

  it('counts only beside exactly that token', () => {
    const access = accessToken(3000);
    cache(0, access);
    write(0, access);
    cache(0, accessToken(3000));
    expect(readStalwartAuthContextFromStore(store, 0)).toBeNull();
    store.delete('jmap_at');
    expect(readStalwartAuthContextFromStore(store, 0)).toBeNull();
    cache(0, access);
    expect(readStalwartAuthContextFromStore(store, 0)).not.toBeNull();
  });

  // A sign-out clears the token first, or the page asks again after it did.
  it.each([500, 3000])('still names the sign-in whose editors end once its token of %i is gone or replaced', async (length) => {
    const access = accessToken(length);
    cache(0, access);
    write(0, access);
    const signIn = await wopiSignInOf(store, 0);
    expect(signIn?.username).toBe('user@example.org');
    cache(0, accessToken(length));
    expect(await wopiSignInOf(store, 0)).toEqual(signIn);
    store.delete('jmap_at');
    expect(await wopiSignInOf(store, 0)).toEqual(signIn);
    clearStalwartAuthContextInStore(store, 0);
    expect(await wopiSignInOf(store, 0)).toBeNull();
  });

  it('fits no other slot, not even with its token', () => {
    const access = accessToken(3000);
    cache(0, access);
    write(0, access);
    cache(1, access);
    store.set('jmap_stalwart_ctx_1', store.get('jmap_stalwart_ctx')!.value);
    expect(readStalwartAuthContextFromStore(store, 1)).toBeNull();
  });

  it('is read in the form that holds the token too, whatever is cached', () => {
    const access = accessToken(2100);
    store.set('jmap_stalwart_ctx', encryptPayload(contextFor(access), 'session-context'));
    cache(0, accessToken(3000));
    expect(readStalwartAuthContextFromStore(store, 0)).toMatchObject(contextFor(access));
  });

  it('holds a token of an ordinary length itself', () => {
    const access = accessToken(1000);
    cache(0, access);
    write(0, access);
    store.delete('jmap_at');
    expect(readStalwartAuthContextFromStore(store, 0)).toMatchObject(contextFor(access));
  });

  it('caches a token that was too long for the sign-in\'s answer, in the place of the id token', () => {
    const access = accessToken(3600);
    store.set('jmap_rt', token(100));
    expect(write(0, access)).toBe(true);
    expect(store.get('jmap_at')!.value).toBe(`${NOW() + 300}.${access}`);
    expect(readStalwartAuthContextFromStore(store, 0)).toMatchObject(contextFor(access));
    expect(headers.getSetCookie().find((cookie) => cookie.startsWith('jmap_idt='))).toMatch(/Path=\/api\/auth\/token;.*Max-Age=0/);
  });

  it.each(['jmap_session_2', 'jmap_aside_2', 'jmap_rt_2', 'jmap_signed_in_2'])('caches none beside another slot with a %s', (name) => {
    store.set('jmap_rt', token(100));
    store.set(name, 'x');
    expect(write(0, accessToken(3600))).toBe(false);
    expect(held()).toEqual(['jmap_rt', name].sort());
  });

  it('is not kept when it would take more than a proxy lets through', () => {
    const access = accessToken(3000);
    cache(0, access);
    store.set('jmap_rt', token(4000));
    expect(write(0, access)).toBe(false);
    expect(held()).toEqual(['jmap_at', 'jmap_rt']);
  });

  const signInBeside = (refresh: number) => writeProviderSignInCookies(store, 1,
    { accessToken: accessToken(500), refreshToken: token(refresh), idToken: undefined, serverId: null, signedInAt: Date.now(), remember: true }, '');

  it('stays for a sign-in in another slot while there is room', () => {
    const access = accessToken(3000);
    cache(0, access);
    write(0, access);
    signInBeside(3000);
    expect(readStalwartAuthContextFromStore(store, 0)).toMatchObject(contextFor(access));
  });

  it('ends for a sign-in in another slot that has no room beside it, together with a token cached for it alone', () => {
    store.set('jmap_rt', token(900));
    expect(write(0, accessToken(3600))).toBe(true);
    signInBeside(2900);
    expect(held()).toEqual(['jmap_rt', 'jmap_rt_1', 'jmap_signed_in_1']);
  });

  it('leaves shorter tokens out as well when another account fills the header', () => {
    const access = [accessToken(2000), accessToken(2000)];
    store.set('jmap_rt', token(100));
    cache(0, access[0]);
    write(0, access[0]);
    expect(store.get('jmap_stalwart_ctx')!.value.length).toBeGreaterThan(2000);
    store.set('jmap_rt_1', token(100));
    cache(1, access[1]);
    makeRoomForTokens(store, 1, [token(100), access[1]]);
    expect(store.get('jmap_stalwart_ctx')!.value.length).toBeLessThan(600);
    write(1, access[1]);
    expect(store.get('jmap_stalwart_ctx_1')!.value.length).toBeLessThan(600);
    for (const slot of [0, 1]) expect(readStalwartAuthContextFromStore(store, slot)).toMatchObject(contextFor(access[slot]));
  });

  it.each([[3300, 0], [1700, 1200]])('writes no other context where that could cost the answer with the tokens: %i bytes of them and an id token of %i', (tokens, id) => {
    const access = accessToken(2000);
    cache(0, access);
    write(0, access);
    const before = store.get('jmap_stalwart_ctx')!.value;
    store.set('jmap_rt_1', token(tokens));
    if (id) store.set('jmap_idt_1', token(id));
    makeRoomForTokens(store, 1, [token(tokens)]);
    expect(store.get('jmap_stalwart_ctx')!.value).toBe(before);
  });

  it('leaves a token out that would not fit an answer together with the slot\'s stamp', () => {
    const access = accessToken(2050);
    cache(0, access);
    write(0, access);
    expect(store.get('jmap_stalwart_ctx')!.value.length).toBeGreaterThan(2000);
    store.set('jmap_signed_in', token(280));
    write(0, access);
    expect(store.get('jmap_stalwart_ctx')!.value.length).toBeLessThan(600);
    expect(readStalwartAuthContextFromStore(store, 0)).toMatchObject(contextFor(access));
  });

  it('stays for a window that still has the token from before the last renewal, where there is no room for both', () => {
    const access = [accessToken(2000), accessToken(2000)];
    for (const slot of [0, 1]) {
      store.set(slot ? 'jmap_rt_1' : 'jmap_rt', token(100));
      cache(slot, access[slot]);
    }
    for (const slot of [0, 1]) write(slot, access[slot]);
    const before = store.get('jmap_stalwart_ctx_1')!.value;
    expect(before.length).toBeLessThan(600);
    expect(write(1, accessToken(2000))).toBe(true);
    expect(store.get('jmap_stalwart_ctx_1')!.value).toBe(before);
    // Not for another account that signs in to the slot, also when the page gives the same name for it.
    setStalwartAuthContextInStore(store, 1, { ...contextFor(accessToken(2000)), accountName: 'other@example.org' });
    expect(readStalwartAuthContextFromStore(store, 1)!.accountName).toBe('other@example.org');
  });

  it('is over when its token has expired, also while the cookie is still there', () => {
    const access = accessToken(3000);
    store.set('jmap_at', `${NOW() + 1}.${access}`);
    expect(write(0, access)).toBe(true);
    expect(readStalwartAuthContextFromStore(store, 0)).not.toBeNull();
    store.set('jmap_at', `${NOW()}.${access}`);
    expect(readStalwartAuthContextFromStore(store, 0)).toBeNull();
  });

  it('all of three accounts keep theirs behind a proxy with nginx\'s limits', () => {
    const access = [0, 1, 2].map(() => accessToken(1000));
    for (const slot of [0, 1, 2]) {
      store.set(slot ? `jmap_rt_${slot}` : 'jmap_rt', token(800));
      store.set(slot ? `jmap_signed_in_${slot}` : 'jmap_signed_in', token(280));
      cache(slot, access[slot]);
    }
    for (const round of [1, 2]) for (const slot of [0, 1, 2]) expect(write(slot, access[slot]), `round ${round}`).toBe(true);
    for (const slot of [0, 1, 2]) expect(readStalwartAuthContextFromStore(store, slot)).toMatchObject(contextFor(access[slot]));
  });

  it('stays where ending it would make no room', () => {
    const access = accessToken(3000);
    cache(0, access);
    write(0, access);
    store.set('other', 'x'.repeat(5000));
    signInBeside(3000);
    expect(readStalwartAuthContextFromStore(store, 0)).toMatchObject(contextFor(access));
  });
});

// The sizes a provider such as Keycloak issues, in a browser that sends each
// cookie to the paths it was set for: id tokens go to the token route only, so
// the other routes write theirs without seeing them.
describe('provider sign-ins and their cookies', () => {
  const TOKEN_ROUTE = '/api/auth/token';
  let cookies: Map<string, { name: string; value: string; path: string; maxAge: number | undefined }>;
  /** What nginx lets through by default. */
  let headerLimit = 8192;
  beforeEach(() => { cookies = new Map(); headerLimit = 8192; });

  const sentTo = (route: string) => [...cookies.values()].filter(({ path }) => route.startsWith(path));
  const headerBytes = (route: string) => `Cookie: ${sentTo(route).map(({ name, value }) => `${name}=${value}`).join('; ')}`.length;
  const names = () => [...cookies.values()].map(({ name }) => name).sort();
  const cached = (slot: number) => cookies.get(`${slot ? `jmap_at_${slot}` : 'jmap_at'} /`)?.value;
  const idTokens = () => names().filter((name) => name.startsWith('jmap_idt'));

  /** One request with what the browser has for the route now, and its answer to be taken later. */
  async function send<T>(route: string, run: () => T | Promise<T>): Promise<{ result: T; bytes: number; take: () => void }> {
    expect(headerBytes(route), `the request to ${route}`).toBeLessThanOrEqual(headerLimit);
    const answer = new Headers();
    store = new ResponseCookies(answer) as unknown as Store;
    for (const { name, value } of sentTo(route)) store.set(name, decodeURIComponent(value));
    const sent = new Set(answer.getSetCookie());
    const result = await run();
    const set = answer.getSetCookie().filter((line) => !sent.has(line));
    return { result, bytes: set.reduce((sum, line) => sum + `Set-Cookie: ${line}\r\n`.length, 0), take: () => {
      for (const line of set) {
        const [pair, ...attributes] = line.split('; ');
        const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
        const path = attributes.find((attribute) => attribute.startsWith('Path='))!.slice('Path='.length);
        const maxAge = attributes.find((attribute) => attribute.startsWith('Max-Age='))?.slice('Max-Age='.length);
        if (maxAge === '0') cookies.delete(`${name} ${path}`);
        else cookies.set(`${name} ${path}`, { name, value, path, maxAge: maxAge === undefined ? undefined : Number(maxAge) });
      }
      for (const each of ['/', '/api/auth/stalwart-context', TOKEN_ROUTE]) expect(headerBytes(each), `the header for ${each}`).toBeLessThanOrEqual(headerLimit);
    } };
  }
  async function request<T>(route: string, run: () => T | Promise<T>): Promise<T> {
    const { result, take } = await send(route, run);
    take();
    return result;
  }
  const restartBrowser = () => { for (const [key, { maxAge }] of cookies) if (maxAge === undefined) cookies.delete(key); };

  const ask = (method: string, path: string, body?: unknown) => new NextRequest(`https://webmail.example.org${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin: 'https://webmail.example.org', 'sec-fetch-site': 'same-origin' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const sendContext = (slot: number, access: string) => send('/api/auth/stalwart-context', () => setStalwartAuthContextInStore(store, slot,
    { serverUrl: 'https://mail.example.org', username: 'user@example.org', authHeader: `Bearer ${access}` }));
  async function keepContext(slot: number, access: string) {
    const { result, take } = await sendContext(slot, access);
    take();
    return result;
  }
  const contextOf = (slot: number) => request('/', () => readStalwartAuthContextFromStore(store, slot));

  interface Sizes { access: number; refresh?: number; id?: number }
  const issue = ({ access, refresh, id }: Sizes) => ({
    access_token: accessToken(access), refresh_token: refresh ? token(refresh) : undefined, id_token: id ? token(id) : undefined, expires_in: 300,
  });
  /** The two ways a provider's tokens get into the cookies. */
  const ROUTES = {
    'the token route': async (slot: number, tokens: ReturnType<typeof issue>) => {
      provider.tokens = tokens;
      const answer = await request(TOKEN_ROUTE, () => POST(ask('POST', TOKEN_ROUTE, { code: 'c', code_verifier: 'v', redirect_uri: 'https://webmail.example.org/en/auth/callback', slot })));
      expect(answer.status).toBe(200);
    },
    'a hand-off': (slot: number, tokens: ReturnType<typeof issue>) => request('/api/auth/handoff/web-app', () => writeProviderSignInCookies(store, slot,
      { accessToken: tokens.access_token, refreshToken: tokens.refresh_token, idToken: tokens.id_token, serverId: null, signedInAt: Date.now(), remember: true }, '')),
  };
  async function signIn(slot: number, sizes: Sizes, route: keyof typeof ROUTES = 'the token route') {
    const tokens = issue(sizes);
    await ROUTES[route](slot, tokens);
    const kept = await keepContext(slot, tokens.access_token);
    expect(!!await contextOf(slot)).toBe(kept);
    return kept;
  }

  /** Signing out sends both: neither may be refused, and nothing may stay. */
  async function signOutOfAll() {
    expect((await request('/api/auth/session', () => endSession(ask('DELETE', '/api/auth/session?all=true')))).status).toBe(200);
    expect((await request(TOKEN_ROUTE, () => DELETE(ask('DELETE', `${TOKEN_ROUTE}?all=true`)))).status).toBe(200);
    expect(names()).toEqual([]);
  }

  it.each([[2700, 100], [2700, 900], [3200, 100], [3200, 900]])('keeps the context of a token of %i characters with a refresh token of %i', async (access, refresh) => {
    expect(await signIn(0, { access, refresh, id: 2500 })).toBe(true);
    expect(names()).toEqual(expect.arrayContaining(['jmap_rt', 'jmap_stalwart_ctx', 'jmap_at']));
    expect(idTokens()).toEqual([]);
  });

  it.each([2900, 3200])('keeps the context of a token of %i characters without a refresh token', async (access) => {
    expect(await signIn(0, { access })).toBe(true);
    expect(names()).toContain('jmap_at');
  });

  const SIZES = [[100, 900], [100, 1500], [100, 2200], [600, 1500], [600, 2200]] as const;
  describe.each(Object.keys(ROUTES) as Array<keyof typeof ROUTES>)('of two accounts through %s', (route) => {
    it.each(SIZES)('keep the short context with the long one last, refresh tokens of %i and an id token of %i', async (refresh, id) => {
      expect(await signIn(1, { access: 500, refresh, id }, route)).toBe(true);
      await signIn(0, { access: 2900, refresh, id: 1500 }, route);
      expect(names()).toContain('jmap_stalwart_ctx_1');
      await signOutOfAll();
    });

    it.each(SIZES)('keep the short context with the long one first, refresh tokens of %i and an id token of %i', async (refresh, id) => {
      expect(await signIn(0, { access: 2900, refresh, id: 1500 }, route)).toBe(true);
      expect(await signIn(1, { access: 500, refresh, id }, route)).toBe(true);
      await signOutOfAll();
    });
  });

  it('keep the contexts of two accounts, and the one beside a token cached for it only while it is alone', async () => {
    expect(await signIn(0, { access: 2900, refresh: 100 })).toBe(true);
    expect(await signIn(1, { access: 2500, refresh: 100 })).toBe(true);
    for (const slot of [0, 1]) expect(await contextOf(slot)).not.toBeNull();
    await signOutOfAll();
    expect(await signIn(0, { access: 3600, refresh: 100 })).toBe(true);
    expect(await signIn(1, { access: 500, refresh: 100 })).toBe(true);
    expect(await contextOf(0)).toBeNull();
    expect(names()).not.toContain('jmap_at');
  });

  it.each([[2900, 100], [2900, 600], [3200, 900]])('get through after a restart that restores two long contexts at the same moment, tokens of %i and refresh tokens of %i', async (access, refresh) => {
    await signIn(0, { access, refresh, id: 1500 }, 'a hand-off');
    await signIn(1, { access, refresh, id: 1500 }, 'a hand-off');
    restartBrowser();
    const answers = [await sendContext(0, token(access)), await sendContext(1, token(access))];
    for (const { take } of answers) take();
    expect(answers.map(({ result }) => result)).toEqual([false, false]);
    await signOutOfAll();
  });

  it.each([[2700, 100, false], [3200, 100, false], [3200, 100, true], [3200, 900, true]])('get through while one tab renews and another writes the context, a token of %i, a refresh token of %i, the context last: %s', async (access, refresh, contextLast) => {
    await signIn(0, { access: 500, refresh, id: 1500 }, 'a hand-off');
    const renewed = issue({ access, refresh, id: 1500 });
    const answers = [
      await sendContext(0, token(access)),
      await send(TOKEN_ROUTE, () => storeRenewedTokens(store, 0, renewed, { remember: true, age: null, basePath: '', server: { serverId: null, upstream: null } })),
    ];
    for (const { take } of contextLast ? answers.reverse() : answers) take();
    // The page that renewed writes the context after it.
    expect(await keepContext(0, renewed.access_token)).toBe(true);
    expect(await contextOf(0)).not.toBeNull();
    expect(idTokens()).toEqual([]);
    await signOutOfAll();
  });

  // The page asks the token route for its token after each reload.
  describe('and a reload', () => {
    const START = 1_800_000_000_000;
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: START });
      resetRedemptionsForTests();
      provider.asked = 0;
    });
    afterEach(() => { vi.useRealTimers(); });

    const later = (seconds: number) => vi.setSystemTime(START + seconds * 1000);
    async function reload(slot: number, query = '') {
      const answer = await request(TOKEN_ROUTE, () => PUT(ask('PUT', `${TOKEN_ROUTE}?slot=${slot}${query}`)));
      return { status: answer.status, body: await answer.json() as Record<string, unknown> };
    }
    /** A provider that renews a token of 300 seconds only in its last minute. */
    const renewsLate = (access: number) => {
      const renewed = issue({ access, refresh: 100 });
      provider.renew = () => (Date.now() < START + 240_000
        ? Response.json({ error: 'invalid_request', error_description: 'Token is not valid yet' }, { status: 400 })
        : Response.json(renewed));
      return renewed.access_token;
    };
    async function signInWith(slot: number, access: number, refresh = 100) {
      const tokens = issue({ access, refresh });
      await ROUTES['the token route'](slot, tokens);
      await keepContext(slot, tokens.access_token);
      return tokens.access_token;
    }

    it.each([2500, 3200])('goes on with a token of %i characters without asking the provider', async (access) => {
      const current = await signInWith(0, access);
      expect(await contextOf(0)).not.toBeNull();
      for (const at of [0, 200]) {
        later(at);
        expect(await reload(0)).toMatchObject({ status: 200, body: { access_token: current, expires_in: 300 - at } });
      }
      expect(provider.asked).toBe(0);
      await signOutOfAll();
    });

    // The token route hands a token out down to its last 60 seconds, and the page writes the context right after.
    it.each([240, 241, 270])('two accounts get through a reload %i seconds into their tokens of 300', async (at) => {
      const tokens = [await signInWith(0, 2000), await signInWith(1, 2000)];
      later(at);
      for (const slot of [0, 1]) {
        expect(await keepContext(slot, tokens[slot])).toBe(true);
        expect(await contextOf(slot)).toMatchObject({ authHeader: `Bearer ${tokens[slot]}` });
      }
      await signOutOfAll();
    });

    it('renews in the last minute, with a provider that refuses until then', async () => {
      const renewed = renewsLate(2700);
      const current = await signInWith(0, 2700);
      expect((await reload(0)).body.access_token).toBe(current);
      later(250);
      expect((await reload(0)).body.access_token).toBe(renewed);
      expect(provider.asked).toBe(1);
    });

    it('goes on after a restart while such a provider takes no renewal', async () => {
      const renewed = renewsLate(2900);
      const current = await signInWith(0, 2900);
      restartBrowser();
      expect(await reload(0)).toMatchObject({ status: 200, body: { access_token: current } });
      expect(await keepContext(0, current)).toBe(true);
      expect(provider.asked).toBe(0);
      later(250);
      expect(await reload(0)).toMatchObject({ status: 200, body: { access_token: renewed } });
    });

    it('goes on with the token the context cached where the sign-in\'s answer had no room for it', async () => {
      const renewed = renewsLate(2900);
      const tokens = issue({ access: 2900, refresh: 650 });
      await ROUTES['the token route'](0, tokens);
      expect(cached(0)).toBeUndefined();
      expect(await keepContext(0, tokens.access_token)).toBe(true);
      expect((await reload(0)).body.access_token).toBe(tokens.access_token);
      later(250);
      expect(await reload(0)).toMatchObject({ status: 200, body: { access_token: renewed } });
    });

    it.each([2900, 3050])('goes on with a token of %i characters when the answer with the context is lost', async (access) => {
      renewsLate(access);
      const tokens = issue({ access, refresh: 100 });
      await ROUTES['the token route'](0, tokens);
      expect((await sendContext(0, tokens.access_token)).result).toBe(true);
      expect(await reload(0)).toMatchObject({ status: 200, body: { access_token: tokens.access_token } });
      expect(provider.asked).toBe(0);
    });

    it('goes on with the first account after a second one joined it', async () => {
      renewsLate(2900);
      const current = await signInWith(0, 2900);
      await signInWith(1, 500);
      later(100);
      expect(await reload(0)).toMatchObject({ status: 200, body: { access_token: current, expires_in: 200 } });
      expect(cookies.get('jmap_at /')!.maxAge).toBe(300);
      expect(provider.asked).toBe(0);
      await signOutOfAll();
    });

    it('goes on with two accounts whose cookies take between 7,000 bytes and what a proxy lets through', async () => {
      renewsLate(3000);
      // Any other cookie of the site counts as well.
      cookies.set('other /', { name: 'other', value: 'x'.repeat(300), path: '/', maxAge: undefined });
      const current = [await signInWith(0, 3000, 180), await signInWith(1, 3000, 180)];
      expect(headerBytes('/')).toBeGreaterThan(7000);
      for (const slot of [0, 1]) expect((await reload(slot)).body.access_token).toBe(current[slot]);
      expect(provider.asked).toBe(0);
      cookies.delete('other /');
      await signOutOfAll();
    });

    it('goes on with three accounts where the proxy has room for them', async () => {
      headerLimit = 16384;
      renewsLate(2900);
      const current = [];
      for (const slot of [0, 1, 2]) current.push(await signInWith(slot, 2900));
      restartBrowser();
      for (const slot of [0, 1, 2]) expect((await reload(slot)).body.access_token).toBe(current[slot]);
      expect(provider.asked).toBe(0);
    });

    it.each([[2900, 100], [3000, 180]])('goes on with a renewal that saw no context and answers after it, a token of %i, a refresh token of %i', async (access, refresh) => {
      const tokens = issue({ access, refresh });
      await ROUTES['the token route'](0, tokens);
      const renewed = token(access);
      const renewal = await sendRenewal(0, renewed, refresh);
      expect(await keepContext(0, tokens.access_token)).toBe(true);
      renewal.take();
      expect(await reload(0)).toMatchObject({ status: 200, body: { access_token: renewed } });
      expect(provider.asked).toBe(0);
      expect(await keepContext(0, renewed)).toBe(true);
      await signOutOfAll();
    });

    it('goes on after a renewal that came with the context, which the page then writes again', async () => {
      renewsLate(2900);
      await signInWith(0, 2900);
      later(250);
      const renewed = (await reload(0)).body.access_token as string;
      expect(await contextOf(0)).toBeFalsy();
      expect((await reload(0)).body.access_token).toBe(renewed);
      expect(await keepContext(0, renewed)).toBe(true);
      expect((await contextOf(0))?.authHeader).toBe(`Bearer ${renewed}`);
      await signOutOfAll();
    });

    // An answer nginx refuses takes a rotated refresh token with it, and the old one is used up.
    it('leaves the context out of the answer of a renewal, which has to fit nginx\'s 4 KB', async () => {
      await signInWith(0, 2900);
      const { bytes } = await sendRenewal(0, token(2900), 100);
      expect(bytes).toBeLessThan(4096 - 300);
    });

    it.each([
      ['invalid_grant while the token is valid', 'invalid_grant', 10],
      ['interaction_required while the token is valid', 'interaction_required', 10],
      ['login_required while the token is valid', 'login_required', 10],
      ['consent_required while the token is valid', 'consent_required', 10],
      ['any refusal once it has expired', 'invalid_request', 301],
    ])('ends the sign-in on %s', async (_when, error, at) => {
      await signInWith(0, 2700);
      provider.renew = () => Response.json({ error }, { status: 400 });
      later(at);
      expect((await reload(0, '&force=true')).status).toBe(401);
      expect(names()).not.toContain('jmap_rt');
    });

    it('keeps the last token issued when a context with another one comes', async () => {
      const current = await signInWith(0, 2900);
      expect(await keepContext(0, token(2900))).toBe(true);
      expect(await contextOf(0)).toMatchObject({ authHeader: `Bearer ${current}` });
      expect((await reload(0)).body.access_token).toBe(current);
      expect(provider.asked).toBe(0);
    });
  });

  /** A renewal's answer, to be taken later. Without `refresh` the provider leaves the refresh token as it is. */
  const sendRenewal = (slot: number, access: string, refresh?: number) => send(TOKEN_ROUTE, () => storeRenewedTokens(store, slot,
    { access_token: access, refresh_token: refresh ? token(refresh) : undefined, expires_in: 300 },
    { remember: true, age: null, basePath: '', server: { serverId: null, upstream: null } }));

  it.each([[3040, true], [3200, false]])('get through when a renewal that saw another account answers after that one left, a token of %i, a new refresh token: %s', async (access, rotates) => {
    await signIn(1, { access: 500, refresh: 100 });
    const tokens = issue({ access, refresh: 120 });
    await ROUTES['the token route'](0, tokens);
    const renewed = token(access);
    const renewal = await sendRenewal(0, renewed, rotates ? 120 : undefined);
    await request(TOKEN_ROUTE, () => DELETE(ask('DELETE', `${TOKEN_ROUTE}?slot=1`)));
    await request('/api/auth/session', () => clearStalwartAuthContextInStore(store, 1));
    expect(await keepContext(0, tokens.access_token)).toBe(true);
    renewal.take();
    await signOutOfAll();
  });
});
