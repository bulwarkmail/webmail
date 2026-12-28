import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Which mail server the unauthenticated sign-in routes talk to. An
 * unauthenticated caller must not point them at internal hosts: they use a
 * configured server (`jmapServerUrl`, its environment fallbacks, or a
 * `jmapServers` entry), and the URL the caller sent only with
 * `allowCustomJmapEndpoint` on and when it is a public address.
 */

vi.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init?: { status?: number }) => ({
      json: async () => data,
      status: init?.status ?? 200,
      headers: new Headers(),
    }),
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined, set: vi.fn(), delete: vi.fn(), getAll: () => [] }),
}));

const config: Record<string, unknown> = {};
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => (key in config ? config[key] : fallback),
  },
}));

vi.mock('@/lib/auth/crypto', () => ({
  encryptSession: () => 'encrypted-session',
  decryptSession: () => null,
  decryptPayload: () => null,
  encryptPayload: () => 'encrypted',
}));

vi.mock('@/lib/stalwart/auth-context', () => ({
  setStalwartAuthContext: vi.fn(),
  setStalwartAuthContextInStore: vi.fn(),
  clearStalwartAuthContextInStore: vi.fn(),
  readStalwartAuthContextFromStore: () => null,
}));

vi.mock('@/lib/telemetry/login-tracker', () => ({ recordLogin: vi.fn() }));

// Only addresses under 10/8 count as private here, so no DNS is asked.
vi.mock('@/lib/security/url-guard', async (original) => ({
  ...(await original<object>()),
  isPublicHttpUrl: async (url: string) => !new URL(url).hostname.startsWith('10.'),
}));

const resolveJmapIdentity = vi.hoisted(() => vi.fn());
const verifyJmapAuth = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth/verify-jmap-auth', async (original) => ({
  ...(await original<object>()),
  resolveJmapIdentity,
  verifyJmapAuth,
}));

vi.mock('@/lib/auth/verify-budget', async (original) => ({
  ...(await original<object>()),
  reserveLoginAttempt: async () => ({ refund: async () => {}, fail: async () => {} }),
  reserveVerifyProbe: async () => ({ refund: async () => {}, fail: async () => {} }),
}));

// The route's first import compiles a good part of the app.
vi.setConfig({ testTimeout: 60_000 });

const CONFIGURED = 'https://mail.example.org';
const LISTED = 'https://other.example.org';
const PUBLIC_TYPED = 'https://own.example.net';
const PRIVATE_TYPED = 'http://10.0.0.5:8080';

type Route = 'session' | 'stalwart-context' | 'verify';

function request(body: Record<string, unknown>): unknown {
  const headers = new Headers({ 'sec-fetch-site': 'same-origin', host: 'webmail.example', 'content-type': 'application/json' });
  return {
    method: 'POST',
    headers,
    nextUrl: { searchParams: new URLSearchParams(), basePath: '' },
    json: async () => body,
  };
}

const BODIES: Record<Route, (serverUrl: string) => Record<string, unknown>> = {
  session: (serverUrl) => ({ serverUrl, username: 'alice@example.org', password: 'pw' }),
  'stalwart-context': (serverUrl) => ({ serverUrl, username: 'alice@example.org', authHeader: 'Basic YWxpY2U6cHc=' }),
  verify: (serverUrl) => ({ serverUrl, username: 'alice@example.org', password: 'pw' }),
};

async function post(route: Route, serverUrl: string) {
  vi.resetModules();
  const { POST } = await import(`@/app/api/auth/${route}/route`);
  const res = (await POST(request(BODIES[route](serverUrl)))) as { status: number; json: () => Promise<Record<string, unknown>> };
  return { status: res.status, body: await res.json() };
}

/** The server the route asked, and whether it counted as configured. */
function upstream(): { url: string; trusted: boolean } | null {
  const identity = resolveJmapIdentity.mock.calls[0];
  if (identity) return { url: identity[0], trusted: identity[3].trusted };
  const verify = verifyJmapAuth.mock.calls[0];
  if (verify) return { url: verify[0], trusted: verify[2].trusted };
  return null;
}

beforeEach(() => {
  for (const key of Object.keys(config)) delete config[key];
  resolveJmapIdentity.mockReset();
  resolveJmapIdentity.mockImplementation(async (url: string) => ({ serverUrl: url, accountName: 'alice@example.org' }));
  verifyJmapAuth.mockReset();
  verifyJmapAuth.mockImplementation(async (url: string) => ({ serverUrl: url, session: { apiUrl: `${url}/jmap/`, accounts: {} } }));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(['session', 'stalwart-context', 'verify'] as const)('POST /api/auth/%s', (route) => {
  it('asks the configured server, as configured', async () => {
    config.jmapServerUrl = CONFIGURED;
    const { status } = await post(route, `${CONFIGURED}/`);
    expect(status).toBe(200);
    expect(upstream()).toEqual({ url: CONFIGURED, trusted: true });
  });

  it('takes the configured server from JMAP_SERVER_URL when the admin set none', async () => {
    vi.stubEnv('JMAP_SERVER_URL', CONFIGURED);
    await post(route, CONFIGURED);
    expect(upstream()).toEqual({ url: CONFIGURED, trusted: true });
  });

  it('asks a listed server', async () => {
    config.jmapServerUrl = CONFIGURED;
    config.jmapServers = [{ id: 'other', url: LISTED }];
    await post(route, LISTED);
    expect(upstream()).toEqual({ url: LISTED, trusted: true });
  });

  it('asks a typed public server, untrusted, only with custom endpoints on', async () => {
    config.jmapServerUrl = CONFIGURED;
    config.allowCustomJmapEndpoint = true;
    await post(route, PUBLIC_TYPED);
    expect(upstream()).toEqual({ url: PUBLIC_TYPED, trusted: false });
  });

  it('asks nobody for a typed private server', async () => {
    config.allowCustomJmapEndpoint = true;
    const { status, body } = await post(route, PRIVATE_TYPED);
    expect(upstream()).toBeNull();
    if (route === 'verify') {
      expect(body).toEqual({ result: 'inconclusive' });
    } else {
      expect(status).toBe(400);
      expect(body).toEqual({ error: 'Server URL is not allowed' });
    }
  });

  it('asks nobody for a typed server with custom endpoints off', async () => {
    config.jmapServerUrl = CONFIGURED;
    const { status, body } = await post(route, PUBLIC_TYPED);
    expect(upstream()).toBeNull();
    if (route === 'verify') {
      expect(body).toEqual({ result: 'inconclusive' });
    } else {
      expect(status).toBe(500);
      expect(body).toEqual({ error: 'JMAP server not configured' });
    }
  });
});
