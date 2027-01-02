// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * How the client secret reaches the provider (lib/oauth/client-auth.ts, #2727):
 * in the Authorization header or in the form body, by what the provider
 * announces or the admin's setting, and the same from every request that
 * carries it.
 */

const logged = vi.hoisted(() => [] as unknown[][]);
vi.mock('@/lib/logger', () => {
  const record = (...args: unknown[]) => { logged.push(args); };
  return { logger: { warn: record, error: record, debug: record, info: record } };
});
vi.mock('@/lib/auth/session-secret', () => ({ hasSessionSecret: () => true, getSessionSecret: () => 's'.repeat(64) }));

let config: Record<string, unknown> = {};
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => (key in config ? config[key] : fallback),
    getPolicy: () => ({ features: {} }),
  },
}));

const jar = new Map<string, string>();
const cookieStore = {
  get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
  set: (name: string, value: string) => { jar.set(name, value); },
  delete: (name: string) => { jar.delete(name); },
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
};
vi.mock('next/headers', () => ({ cookies: async () => cookieStore }));

interface Sent { url: string; init: RequestInit }
let sent: Sent[] = [];
/** The provider's `token_endpoint_auth_methods_supported`, and how it answers a form request. */
let announced: string[] | undefined;
/** Its `revocation_endpoint_auth_methods_supported`. */
let announcedForRevocation: string[] | undefined;
let answer: () => Response;

function provider(input: string | URL, init: RequestInit = {}): Response {
  const { origin, pathname } = new URL(String(input));
  if (pathname.includes('/.well-known/')) {
    return Response.json({
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/token`,
      revocation_endpoint: `${origin}/revoke`,
      ...(announced ? { token_endpoint_auth_methods_supported: announced } : {}),
      ...(announcedForRevocation ? { revocation_endpoint_auth_methods_supported: announcedForRevocation } : {}),
    });
  }
  sent.push({ url: String(input), init });
  return answer();
}

vi.mock('@/lib/security/url-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/security/url-guard')>()),
  isPublicHttpUrl: async () => true,
  fetchPublicUrl: async (url: string, init: RequestInit) => provider(url, init),
}));

const IDP = 'https://idp.example';
const CLIENT = 'web mail:1';
const SECRET = 'p+ss/wörd:%=&';
const encode = (value: string) => new URLSearchParams({ v: value }).toString().slice(2);

async function signedInSlot(serverId: string | null = null, customServer?: string) {
  const { writeSignInStamp } = await import('@/lib/auth/session-age');
  jar.set('jmap_rt', 'RT-1');
  writeSignInStamp(cookieStore as never, 0, { signedInAt: Date.now(), refreshToken: 'RT-1', serverId, ...(customServer ? { customServer } : {}) } as never, {} as never);
  if (customServer) {
    const { writeCustomUpstream } = await import('@/lib/oauth/custom-upstream');
    writeCustomUpstream(cookieStore as never, 0, { serverUrl: customServer, clientId: 'typed-client' }, true);
  }
}

async function tokenRoute(method: 'PUT' | 'DELETE') {
  const route = await import('@/app/api/auth/token/route');
  return route[method](new NextRequest('https://webmail.example/api/auth/token?slot=0&force=true', { method, headers: { 'sec-fetch-site': 'same-origin' } }));
}

async function renew(serverId: string | null = null) {
  await signedInSlot(serverId);
  await tokenRoute('PUT');
}

const SENDERS: [string, () => Promise<unknown>][] = [
  ['the code exchange', async () => {
    const { exchangeCodeForTokens } = await import('@/lib/oauth/token-exchange');
    await exchangeCodeForTokens('CODE', 'VERIFIER', 'https://webmail.example/cb').catch(() => {});
  }],
  ['a renewal', () => renew()],
  ['a sign-out', async () => {
    await signedInSlot();
    await tokenRoute('DELETE');
  }],
  ['a declined desktop sign-in', async () => {
    const { revokeParkedTokens } = await import('@/lib/auth/desktop-handoff-revoke');
    await revokeParkedTokens({
      flow: 'desktop-tokens', server_url: 'https://mail.example', server_id: null, custom: false,
      access_token: 'AT', refresh_token: 'RT-1', expires_in: 300, signed_in_at: Date.now(),
    });
  }],
  ["a phone's renewal", async () => {
    const { sealPhoneRefreshToken } = await import('@/lib/auth/pair-bundle');
    const { POST } = await import('@/app/api/auth/pair/token/route');
    await POST(new NextRequest('https://webmail.example/api/auth/pair/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: sealPhoneRefreshToken({ refreshToken: 'RT-1', serverId: null, clientId: CLIENT, tokenEndpoint: `${IDP}/token`, trusted: true }),
      }).toString(),
    }));
  }],
];

/** What the one form request carried. */
function theRequest() {
  expect(sent).toHaveLength(1);
  const [{ url, init }] = sent;
  return { url, init, authorization: new Headers(init.headers).get('authorization'), body: new URLSearchParams(String(init.body)) };
}

function expectHeader(id: string, secret: string) {
  const { authorization, body } = theRequest();
  expect(authorization).toBe(`Basic ${Buffer.from(`${encode(id)}:${encode(secret)}`).toString('base64')}`);
  expect(body.has('client_id')).toBe(false);
  expect(body.has('client_secret')).toBe(false);
}

function expectBody(id: string, secret: string | null) {
  const { authorization, body } = theRequest();
  expect(authorization).toBeNull();
  expect(body.get('client_id')).toBe(id);
  expect(body.get('client_secret')).toBe(secret);
}

beforeEach(() => {
  vi.resetModules();
  jar.clear();
  sent = [];
  logged.length = 0;
  announced = ['client_secret_basic'];
  announcedForRevocation = undefined;
  answer = () => Response.json({ access_token: 'AT', refresh_token: 'RT-2', expires_in: 300 });
  config = { jmapServerUrl: 'https://mail.example', oauthIssuerUrl: IDP, oauthClientId: CLIENT, oauthClientSecret: SECRET };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => provider(url, init)));
});
afterEach(() => vi.unstubAllGlobals());

vi.setConfig({ testTimeout: 30_000 });

describe.each(SENDERS)('%s', (_name, send) => {
  it('takes the secret in the header where the provider announces only that', async () => {
    await send();
    expectHeader(CLIENT, SECRET);
    expect(theRequest().init.redirect).toBe('error');
  });

  it('takes it in the body where the provider announces nothing', async () => {
    announced = undefined;
    await send();
    expectBody(CLIENT, SECRET);
  });

  it('takes it in the header when the setting says so', async () => {
    announced = ['client_secret_post', 'client_secret_basic'];
    config.oauthTokenAuthMethod = 'client_secret_basic';
    await send();
    expectHeader(CLIENT, SECRET);
  });

  it('sends the client id alone without a secret', async () => {
    delete config.oauthClientSecret;
    config.oauthTokenAuthMethod = 'client_secret_basic';
    await send();
    expectBody(CLIENT, null);
  });

  it('names the way in the log when the client is refused, asks once and logs no secret', async () => {
    answer = () => Response.json({ error: 'invalid_client', error_description: `${SECRET} is wrong` }, { status: 401 });
    await send();
    expect(sent).toHaveLength(1);
    expect(logged).toContainEqual([expect.any(String), expect.objectContaining({
      status: 401, error: 'invalid_client', clientAuth: 'client_secret_basic', providerSupports: ['client_secret_basic'],
    })]);
    const text = JSON.stringify(logged);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(theRequest().authorization!.slice(6));
  });
});

it.each(SENDERS.filter(([name]) => name === 'a sign-out' || name === 'a declined desktop sign-in'))('%s goes by the list for revocation where the provider has one, and by the setting before it', async (_name, send) => {
  announced = ['client_secret_post'];
  announcedForRevocation = ['client_secret_basic'];
  await send();
  expect(theRequest().url).toBe(`${IDP}/revoke`);
  expectHeader(CLIENT, SECRET);

  sent = [];
  config.oauthTokenAuthMethod = 'client_secret_post';
  await send();
  expectBody(CLIENT, SECRET);
});

describe('the way of the client secret', () => {
  it.each([
    ['both', 'auto', ['client_secret_basic', 'client_secret_post'], 'body'],
    ['neither', 'auto', ['private_key_jwt'], 'body'],
    ['an empty list', 'auto', [], 'body'],
    ['only the header, with the body set', 'client_secret_post', ['client_secret_basic'], 'body'],
    ['only the header, with a value nobody knows set', 'basic', ['client_secret_basic'], 'header'],
  ])('a provider that announces %s', async (_name, setting, methods, way) => {
    announced = methods;
    config.oauthTokenAuthMethod = setting;
    await renew();
    if (way === 'header') expectHeader(CLIENT, SECRET);
    else expectBody(CLIENT, SECRET);
  });

  it('is not logged for a grant that is over', async () => {
    answer = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
    await renew();
    expect(JSON.stringify(logged)).toContain('invalid_grant');
    expect(JSON.stringify(logged)).not.toContain('clientAuth');
  });
});

describe('a server of the list', () => {
  const entry = (oauth: Record<string, unknown>) => {
    config.jmapServers = [{ id: 'b', label: 'B', url: 'https://mail.b.example', oauth: { clientId: 'client-b', issuerUrl: 'https://idp.b.example', ...oauth } }];
  };
  beforeEach(() => { announced = ['client_secret_basic', 'client_secret_post']; });

  it("doesn't take over the configured provider's setting for a secret of its own", async () => {
    config.oauthTokenAuthMethod = 'client_secret_basic';
    entry({ clientSecret: 'secret-b' });
    await renew('b');
    expectBody('client-b', 'secret-b');
  });

  it('goes by its own setting', async () => {
    config.oauthTokenAuthMethod = 'client_secret_post';
    entry({ clientSecret: 'secret-b', tokenAuthMethod: 'client_secret_basic' });
    await renew('b');
    expectHeader('client-b', 'secret-b');
  });

  it('gets the configured secret the way that one is sent when it names no client of its own', async () => {
    config.oauthTokenAuthMethod = 'client_secret_basic';
    entry({ clientId: undefined, issuerUrl: undefined });
    await renew('b');
    expectHeader(CLIENT, SECRET);
  });
});

it('never sends the secret to a server the user typed', async () => {
  config.allowCustomJmapEndpoint = true;
  config.oauthTokenAuthMethod = 'client_secret_basic';
  await signedInSlot(null, 'https://own.example');
  await tokenRoute('PUT');
  expect(theRequest().url).toBe('https://own.example/token');
  expectBody('typed-client', null);
});
