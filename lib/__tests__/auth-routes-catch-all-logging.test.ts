// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// What the catch-all of a sign-in, session, hand-off or pairing route logs:
// the error's message, except a JSON parser's. A parser quotes the text it
// read, here a stored record with tokens or the admin config, so the log
// gets a fixed message instead. (A request body that isn't JSON never gets
// that far: those routes answer it with 400.)

const SECRET = 'TOKEN-SECRET';
const hoisted = vi.hoisted(() => ({
  logged: [] as unknown[][],
  /** A parser's error over a record that holds a token. */
  garbled: () => new SyntaxError('Unexpected token \'T\', "{"t":TOKEN-SECRET}" is not valid JSON'),
  /** Reading these cookies fails like a garbled record. */
  explode: false,
  /** Settings a case turns on. */
  config: {} as Record<string, unknown>,
  /** Reading the admin config fails like a garbled config.json. */
  configGarbled: false,
}));

vi.mock('@/lib/logger', () => {
  const record = (...args: unknown[]) => { hoisted.logged.push(args); };
  return { logger: { warn: record, error: record, debug: record, info: record } };
});
vi.mock('@/lib/auth/session-secret', () => ({ getSessionSecret: () => 's'.repeat(64), hasSessionSecret: () => true }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => { if (hoisted.configGarbled) throw hoisted.garbled(); },
    get: (key: string, fallback?: unknown) => {
      if (hoisted.configGarbled) throw hoisted.garbled();
      return key in hoisted.config ? hoisted.config[key] : key === 'jmapServerUrl' ? 'https://mail.example' : fallback;
    },
    getPolicy: () => ({}),
  },
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => { if (hoisted.explode) throw hoisted.garbled(); return undefined; },
    set: () => {},
    delete: () => {},
    getAll: () => [],
  }),
}));
// The stores and lookups the hand-off and pairing routes read records through.
vi.mock('@/lib/auth/handoff-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/handoff-store')>()),
  reserveHandoffCreate: async () => { throw hoisted.garbled(); },
  confirmHandoff: async () => { throw hoisted.garbled(); },
  reserveHandoffRedeem: async () => { throw hoisted.garbled(); },
  discardDesktopHandoff: async () => { throw hoisted.garbled(); },
}));
vi.mock('@/lib/auth/pairing-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/pairing-store')>()),
  redeemPairingCode: async () => { throw hoisted.garbled(); },
  getPairingStatus: async () => { throw hoisted.garbled(); },
}));
vi.mock('@/lib/auth/desktop-handoff-server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/desktop-handoff-server')>()),
  desktopHandoffEnabled: () => true,
  resolveDesktopHandoffServer: async () => { throw hoisted.garbled(); },
}));
vi.mock('@/lib/auth/pair-bundle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/pair-bundle')>()),
  openPhoneRefreshToken: () => ({ refreshToken: 'rt', clientId: 'app', tokenEndpoint: 'https://idp.example/token', trusted: false, serverId: null }),
}));
vi.mock('@/lib/security/url-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/security/url-guard')>()),
  fetchPublicUrl: async () => { throw hoisted.garbled(); },
}));

const SAME_ORIGIN = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', 'content-type': 'application/json', origin: 'https://webmail.example' };
const SIGN_IN = { serverUrl: 'https://mail.example', username: 'u', password: 'p' };
const CHALLENGE = 'c'.repeat(43);
const CODE = 'a'.repeat(64);

const post = (path: string, body: unknown, headers: Record<string, string> = SAME_ORIGIN) => new NextRequest(`https://webmail.example${path}`, {
  method: 'POST',
  headers,
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const get = (path: string, method = 'GET') => new NextRequest(`https://webmail.example${path}`, { method, headers: SAME_ORIGIN });

const cases: Array<[string, () => Promise<Response>]> = [
  ['password sign-in, the config garbled', async () => { hoisted.configGarbled = true; return (await import('@/app/api/auth/session/route')).POST(post('/api/auth/session', SIGN_IN)); }],
  ['two-factor sign-in, the config garbled', async () => { hoisted.configGarbled = true; return (await import('@/app/api/auth/totp-token-exchange/route')).POST(post('/api/auth/totp-token-exchange', SIGN_IN)); }],
  ['session restore', async () => { hoisted.explode = true; return (await import('@/app/api/auth/session/route')).GET(get('/api/auth/session')); }],
  ['session credentials', async () => { hoisted.explode = true; return (await import('@/app/api/auth/session/route')).PUT(get('/api/auth/session', 'PUT')); }],
  ['sign-out', async () => { hoisted.explode = true; return (await import('@/app/api/auth/session/route')).DELETE(get('/api/auth/session', 'DELETE')); }],
  ['mobile hand-off create', async () => (await import('@/app/api/auth/handoff/create/route')).POST(post('/api/auth/handoff/create', { code_challenge: CHALLENGE, state: 's', server_url: 'https://mail.example', username: 'u', password: 'p' }))],
  ['mobile hand-off confirm', async () => (await import('@/app/api/auth/handoff/confirm/route')).POST(post('/api/auth/handoff/confirm', { code: CODE }))],
  ['mobile hand-off redeem', async () => (await import('@/app/api/auth/handoff/redeem/route')).POST(post('/api/auth/handoff/redeem', { code: CODE, code_verifier: 'v'.repeat(43) }))],
  ['desktop hand-off check', async () => (await import('@/app/api/auth/desktop-handoff/check/route')).POST(post('/api/auth/desktop-handoff/check', { server_url: 'https://mail.example', username: 'u', password: 'p' }))],
  ['desktop hand-off discard', async () => (await import('@/app/api/auth/desktop-handoff/discard/route')).POST(post('/api/auth/desktop-handoff/discard', { code: CODE }))],
  ['desktop hand-off redeem', async () => (await import('@/app/api/auth/desktop-handoff/redeem/route')).POST(post('/api/auth/desktop-handoff/redeem', { code: CODE, code_verifier: 'v'.repeat(43) }))],
  ['desktop hand-off park', async () => (await import('@/app/api/auth/desktop-handoff/park/route')).POST(post('/api/auth/desktop-handoff/park', { code_challenge: CHALLENGE, state: 's', server_url: 'https://mail.example', username: 'u', password: 'p' }))],
  ['pairing create', async () => { hoisted.explode = true; return (await import('@/app/api/auth/pair/create/route')).POST(post('/api/auth/pair/create', { webmail_base: 'https://webmail.example' })); }],
  ['pairing redeem', async () => (await import('@/app/api/auth/pair/redeem/route')).POST(post('/api/auth/pair/redeem', { pairing_code: CODE }))],
  ['pairing status', async () => (await import('@/app/api/auth/pair/status/route')).GET(get(`/api/auth/pair/status?id=${'b'.repeat(32)}`))],
  ['pairing token proxy', async () => (await import('@/app/api/auth/pair/token/route')).POST(post('/api/auth/pair/token', 'grant_type=refresh_token&refresh_token=sealed', { ...SAME_ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }))],
  ['auth context, the config garbled', async () => { hoisted.configGarbled = true; return (await import('@/app/api/auth/stalwart-context/route')).POST(post('/api/auth/stalwart-context', { serverUrl: 'https://mail.example', username: 'u', authHeader: 'Basic dTpw' })); }],
  ['SSO start, the config garbled', async () => { hoisted.configGarbled = true; return (await import('@/app/api/auth/sso/start/route')).POST(post('/api/auth/sso/start', { redirect_uri: 'https://webmail.example/auth/callback' })); }],
];

/** Routes that answer without a 5xx and still log the error. */
const answeringCases: Array<[string, () => Promise<Response>]> = [
  ['sign-in pre-check, the mail server answer garbled', async () => (await import('@/app/api/auth/verify/route')).POST(post('/api/auth/verify', { serverUrl: 'https://mail.example', username: 'u', password: 'p' }))],
  ['mail server lookup for an address, an answer garbled', async () => {
    hoisted.config = { allowCustomJmapEndpoint: true };
    return (await import('@/app/api/auth/discover-server/route')).POST(post('/api/auth/discover-server', { email: 'u@lookup.example' }));
  }],
];

// The mail server's answer to the pre-check, and the domain's to the lookup, come garbled.
vi.mock('@/lib/auth/verify-jmap-auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/verify-jmap-auth')>()),
  verifyJmapAuth: async () => { throw hoisted.garbled(); },
}));
vi.mock('@/lib/auth/discover-mail-server', () => ({
  discoverMailServer: async () => { throw hoisted.garbled(); },
}));

// Every route is loaded once, on first use.
vi.setConfig({ testTimeout: 30_000 });

function expectFixedMessage() {
  const text = JSON.stringify(hoisted.logged);
  expect(hoisted.logged.length).toBeGreaterThan(0);
  expect(text).not.toContain(SECRET);
  expect(text).toContain('Not valid JSON');
}

describe('what a sign-in, session, hand-off or pairing route logs of a garbled body or record', () => {
  beforeEach(() => {
    hoisted.logged.length = 0;
    hoisted.explode = false;
    hoisted.config = {};
    hoisted.configGarbled = false;
  });

  it.each(cases)('%s: a fixed message, nothing of the text', async (_name, call) => {
    const res = await call();
    expect(res.status).toBeGreaterThanOrEqual(500);
    expectFixedMessage();
  });

  it.each(answeringCases)('%s: a fixed message, nothing of the text', async (_name, call) => {
    await call();
    expectFixedMessage();
  });

  it("the desktop app's discovery, the config garbled: a fixed message, nothing of the text", async () => {
    vi.stubEnv('NEXT_PUBLIC_BULWARK_DESKTOP', '1');
    vi.resetModules();
    try {
      hoisted.configGarbled = true;
      const res = await (await import('@/app/api/auth/desktop-oauth/route')).POST(post('/api/auth/desktop-oauth', { serverUrl: 'https://mail.example', redirectUri: 'http://127.0.0.1:53682/bulwark-desktop/callback' }));
      expect(res.status).toBe(503);
      expectFixedMessage();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
