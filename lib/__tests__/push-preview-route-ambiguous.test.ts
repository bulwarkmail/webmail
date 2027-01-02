import { beforeAll, describe, it, expect, vi, beforeEach } from 'vitest';

// The push names only the JMAP account id, and ids repeat: Stalwart numbers
// accounts alike on every install, and a group account is listed in the
// session of each member. When two signed-in logins could be the one the
// push is for, the preview must not pick one of them.

vi.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init?: { status?: number }) => ({
      json: async () => data,
      status: init?.status ?? 200,
    }),
  },
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
}));

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

vi.mock('@/lib/account-utils', () => ({ MAX_ACCOUNT_SLOTS: 3 }));

// slot 0: alice on one.example, slot 1: bob on two.example, slot 2: carol on one.example
const LOGINS = [
  { serverUrl: 'https://one.example', authHeader: 'Basic alice', username: 'alice@one.example' },
  { serverUrl: 'https://two.example', authHeader: 'Basic bob', username: 'bob@two.example' },
  { serverUrl: 'https://one.example', authHeader: 'Basic carol', username: 'carol@one.example' },
];
const ORIGINAL_LOGINS = [...LOGINS];
const remembered = vi.hoisted(() => ({ value: null as null | { serverUrl: string; authHeader: string; username: string } }));
vi.mock('@/lib/stalwart/push-auth-context', () => ({
  readPushAuthContext: async (_store: unknown, slot: number) => LOGINS[slot] ?? (slot === 0 ? remembered.value : null),
}));

vi.mock('@/lib/stalwart/credentials', () => ({
  getStalwartCredentials: vi.fn(),
}));

const session = (server: string, own: string, others: string[] = []) => ({
  apiUrl: `${server}/jmap/`,
  primaryAccounts: { 'urn:ietf:params:jmap:mail': own },
  accounts: Object.fromEntries([own, ...others].map((id) => [id, { name: id }])),
});
let SESSIONS: Record<string, unknown> = {};

const fetchJmapServer = vi.fn(async (url: string, init?: { headers?: Record<string, string>; body?: string }) => {
  const auth = init?.headers?.Authorization ?? '';
  const json = (data: unknown) => ({ ok: true, json: async () => data });
  if (url.endsWith('/.well-known/jmap')) return json(SESSIONS[auth]);
  const calls = (JSON.parse(init?.body ?? '{}') as { methodCalls: [string, Record<string, unknown>, string][] }).methodCalls;
  return json({
    methodResponses: calls.map(([name, , id]) => {
      if (name === 'Mailbox/query') return [name, { ids: ['inbox'] }, id];
      if (name === 'Email/query') return [name, { ids: ['e1'], total: 1 }, id];
      return [name, { list: [{ id: 'e1', threadId: 't1', subject: `mail of ${auth}` }] }, id];
    }),
  });
});
vi.mock('@/lib/stalwart/server-fetch', () => ({
  fetchJmapServer: (...args: Parameters<typeof fetchJmapServer>) => fetchJmapServer(...args),
  isTrustedJmapServerUrl: async () => true,
}));

vi.mock('@/lib/security/url-guard', () => ({
  DisallowedUrlError: class DisallowedUrlError extends Error {},
}));

// The route reads the device policy (Organisation > Devices); none is set here.
vi.mock('@/lib/admin/config-manager', async () => {
  const { DEFAULT_POLICY } = await import('@/lib/admin/types');
  return { configManager: { ensureLoaded: async () => {}, getPolicy: () => DEFAULT_POLICY } };
});

async function callRoute(accountId: string, login?: string, scope?: string) {
  const { GET } = await import('@/app/api/push/preview/route');
  const request = {
    nextUrl: {
      searchParams: {
        get: (k: string) => (
          k === 'accountId' ? accountId
            : k === 'emailId' ? 'e1'
              : k === 'login' ? login ?? null
                : k === 'scope' ? scope ?? null
                  : null
        ),
      },
    },
    headers: new Headers(),
  };
  const res = (await GET(request as unknown as Parameters<typeof GET>[0])) as unknown as {
    status: number;
    json: () => Promise<Record<string, unknown>>;
  };
  return { status: res.status, body: await res.json() };
}

const mailCalls = () => fetchJmapServer.mock.calls.filter(([url]) => !url.endsWith('/.well-known/jmap'));

// The route's first import can take longer than a test's limit on a busy machine,
// and a test that times out keeps running into the next one's state.
beforeAll(async () => {
  await import('@/app/api/push/preview/route');
}, 60_000);

describe('push preview after the browser was closed', () => {
  it('reads the login from the remembered session when the context cookie is gone', async () => {
    remembered.value = { serverUrl: 'https://one.example', authHeader: 'Basic remembered', username: 'alice@one.example' };
    LOGINS.length = 0;
    try {
      SESSIONS = { 'Basic remembered': session('https://one.example', 'a') };
      const { status, body } = await callRoute('a');
      expect(status).toBe(200);
      expect((body.email as { subject: string }).subject).toBe('mail of Basic remembered');
    } finally {
      remembered.value = null;
      LOGINS.push(...ORIGINAL_LOGINS);
    }
  });
});

describe('push preview when the account id is in more than one login', () => {
  beforeEach(() => {
    fetchJmapServer.mockClear();
  });

  it('does not go by the name when two servers use the same id without per-login records', async () => {
    SESSIONS = {
      'Basic alice': session('https://one.example', 'a'),
      'Basic bob': session('https://two.example', 'z'),
      'Basic carol': session('https://one.example', 'z'),
    };
    const { status, body } = await callRoute('z', 'BOB@two.example');
    expect(status).toBe(409);
    expect(body.slot).toBeUndefined();
  });

  it('picks the named login across servers when the browser keeps one relay record per login', async () => {
    SESSIONS = {
      'Basic alice': session('https://one.example', 'a'),
      'Basic bob': session('https://two.example', 'z'),
      'Basic carol': session('https://one.example', 'z'),
    };
    const { status, body } = await callRoute('z', 'BOB@two.example', 'login');
    expect(status).toBe(200);
    expect(body.slot).toBe(1);
    expect((body.email as { subject: string }).subject).toBe('mail of Basic bob');
  });

  it('stays ambiguous across servers even with per-login records when both logins share the same username', async () => {
    const prev = LOGINS[2];
    LOGINS[2] = { serverUrl: 'https://one.example', authHeader: 'Basic carol', username: 'bob@two.example' };
    try {
      SESSIONS = {
        'Basic alice': session('https://one.example', 'a'),
        'Basic bob': session('https://two.example', 'z'),
        'Basic carol': session('https://one.example', 'z'),
      };
      const { status, body } = await callRoute('z', 'bob@two.example', 'login');
      expect(status).toBe(409);
      expect(body.slot).toBeUndefined();
    } finally {
      LOGINS[2] = prev;
    }
  });

  it('does not answer for another login when the one the push names is gone', async () => {
    SESSIONS = {
      'Basic alice': session('https://one.example', 'a'),
      'Basic bob': session('https://two.example', 'z'),
      'Basic carol': session('https://one.example', 'c'),
    };
    const { status } = await callRoute('z', 'somebody-gone@two.example');
    expect(status).toBe(409);
  });

  it('takes the one login with the account when the push names it', async () => {
    SESSIONS = {
      'Basic alice': session('https://one.example', 'a'),
      'Basic bob': session('https://two.example', 'z'),
      'Basic carol': session('https://one.example', 'c'),
    };
    const { status, body } = await callRoute('z', 'bob@two.example');
    expect(status).toBe(200);
    expect(body.slot).toBe(1);
  });

  it('takes the login the push names for a group two logins belong to', async () => {
    SESSIONS = {
      'Basic alice': session('https://one.example', 'a', ['team']),
      'Basic bob': session('https://two.example', 'b'),
      'Basic carol': session('https://one.example', 'c', ['team']),
    };
    const { status, body } = await callRoute('team', 'carol@one.example');
    expect(status).toBe(200);
    expect(body.slot).toBe(2);
  });

  it('does not take a login that does not have the account', async () => {
    SESSIONS = {
      'Basic alice': session('https://one.example', 'a', ['team']),
      'Basic bob': session('https://two.example', 'b'),
      'Basic carol': session('https://one.example', 'c', ['team']),
    };
    const { status } = await callRoute('team', 'bob@two.example');
    expect(status).toBe(409);
  });

  it('shows no preview and names no login when two servers use the same id', async () => {
    SESSIONS = {
      'Basic alice': session('https://one.example', 'a'),
      'Basic bob': session('https://two.example', 'z'),
      'Basic carol': session('https://one.example', 'z'),
    };
    const { status, body } = await callRoute('z');

    // A non-2xx answer: the service worker shows its generic "New mail" and a
    // click opens the app in the login that is active, without switching.
    expect(status).toBeGreaterThanOrEqual(400);
    expect(body.email).toBeUndefined();
    expect(body.slot).toBeUndefined();
    expect(mailCalls()).toHaveLength(0);
  });

  it('shows no preview for a group account two signed-in members share', async () => {
    SESSIONS = {
      'Basic alice': session('https://one.example', 'a', ['g']),
      'Basic bob': session('https://two.example', 'b'),
      'Basic carol': session('https://one.example', 'c', ['g']),
    };
    const { status, body } = await callRoute('g');

    expect(status).toBeGreaterThanOrEqual(400);
    expect(body.slot).toBeUndefined();
    expect(mailCalls()).toHaveLength(0);
  });

  it('takes the one login whose own account it is over logins it is shared into', async () => {
    SESSIONS = {
      'Basic alice': session('https://one.example', 'a', ['c']),
      'Basic bob': session('https://two.example', 'b'),
      'Basic carol': session('https://one.example', 'c'),
    };
    const { status, body } = await callRoute('c');

    expect(status).toBe(200);
    expect(body.slot).toBe(2);
    expect(body.email).toMatchObject({ subject: 'mail of Basic carol' });
  });

  it('takes the only login that lists the account', async () => {
    SESSIONS = {
      'Basic alice': session('https://one.example', 'a', ['g']),
      'Basic bob': session('https://two.example', 'b'),
      'Basic carol': session('https://one.example', 'c'),
    };
    const { status, body } = await callRoute('g');

    expect(status).toBe(200);
    expect(body.slot).toBe(0);
  });

  it('returns 409 without probing when two servers share the same username and one fails or lacks the account id', async () => {
    const prev = LOGINS[2];
    LOGINS[2] = { serverUrl: 'https://one.example', authHeader: 'Basic carol', username: 'bob@two.example' };
    try {
      SESSIONS = {
        'Basic alice': session('https://one.example', 'a'),
        'Basic bob': session('https://two.example', 'z'),
        'Basic carol': session('https://one.example', 'other'),
      };
      const resA = await callRoute('z', 'bob@two.example', 'login');
      expect(resA.status).toBe(409);
      expect(resA.body.slot).toBeUndefined();
      expect(fetchJmapServer).not.toHaveBeenCalled();

      const resB = await callRoute('z', 'bob@two.example');
      expect(resB.status).toBe(409);
      expect(resB.body.slot).toBeUndefined();
      expect(fetchJmapServer).not.toHaveBeenCalled();
    } finally {
      LOGINS[2] = prev;
    }
  });

  it('probes only the matching server for scope=login so an unrelated down server never stalls it', async () => {
    SESSIONS = {
      'Basic alice': session('https://one.example', 'a'),
      'Basic bob': session('https://two.example', 'z'),
      'Basic carol': session('https://one.example', 'z'),
    };
    const origImpl = fetchJmapServer.getMockImplementation()!;
    const probedUrls: string[] = [];
    fetchJmapServer.mockImplementation(async (url: string, init?: { headers?: Record<string, string>; body?: string }) => {
      probedUrls.push(url);
      if (url.startsWith('https://one.example')) {
        return new Promise(() => {}) as never;
      }
      return origImpl(url, init);
    });
    try {
      const { status, body } = await callRoute('z', 'bob@two.example', 'login');
      expect(status).toBe(200);
      expect(body.slot).toBe(1);
      expect(probedUrls.every((u) => u.startsWith('https://two.example'))).toBe(true);
    } finally {
      fetchJmapServer.mockImplementation(origImpl);
    }
  });

  it('returns 409 instead of the first answering server when another possible server fails without scope=login', async () => {
    SESSIONS = {
      'Basic alice': session('https://one.example', 'a'),
      'Basic bob': session('https://two.example', 'z'),
      'Basic carol': session('https://one.example', 'c'),
    };
    const origImpl = fetchJmapServer.getMockImplementation()!;
    fetchJmapServer.mockImplementation(async (url: string, init?: { headers?: Record<string, string>; body?: string }) => {
      if (url.startsWith('https://one.example')) {
        return { ok: false, status: 500, json: async () => ({}) } as never;
      }
      return origImpl(url, init);
    });
    try {
      const withLogin = await callRoute('z', 'bob@two.example');
      expect(withLogin.status).toBe(409);
      expect(withLogin.body.slot).toBeUndefined();

      const noLogin = await callRoute('z');
      expect(noLogin.status).toBe(409);
      expect(noLogin.body.slot).toBeUndefined();
    } finally {
      fetchJmapServer.mockImplementation(origImpl);
    }
  });
});
