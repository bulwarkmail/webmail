import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { JMAPClient } from '../jmap/client';

// Signing in: how connect() reads the session.

// Every block sets up its own stubs; none outlives its test.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a redirected session request', () => {
  const WELL_KNOWN = 'https://mail.example.com/.well-known/jmap';
  const SESSION_URL = 'https://proxy/jmap/session';

  function makeSession() {
    return {
      capabilities: { 'urn:ietf:params:jmap:core': {} },
      accounts: { 'acct-1': { name: 'test', isPersonal: true, accountCapabilities: {} } },
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1' },
      username: 'test@example.com',
      apiUrl: 'https://mail.example.com/jmap/api',
      downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
      uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
      eventSourceUrl: 'https://mail.example.com/jmap/eventsource',
    };
  }

  function response(status: number, body: unknown, extra?: { redirected?: boolean; url?: string }): Response {
    const res = new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
    Object.defineProperty(res, 'redirected', { value: extra?.redirected ?? false });
    Object.defineProperty(res, 'url', { value: extra?.url ?? '' });
    return res;
  }

  describe('JMAP session fetch when a redirect drops the Authorization header (#892)', () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      fetchSpy = vi.spyOn(globalThis, 'fetch');
    });

    afterEach(() => {
      fetchSpy.mockRestore();
    });

    it('re-fetches the redirected session URL with credentials after a 401', async () => {
      fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === WELL_KNOWN) {
          // The proxy rejected the header-less redirected request.
          return response(401, { title: 'Unauthorized' }, { redirected: true, url: SESSION_URL });
        }
        if (url === SESSION_URL) {
          return response(200, makeSession());
        }
        throw new Error(`unexpected fetch: ${url}`);
      });

      const client = new JMAPClient('https://mail.example.com', 'test@example.com', 'secret');
      await expect(client.connect()).resolves.toBeUndefined();

      const sessionCall = fetchSpy.mock.calls.find(([input]: unknown[]) => String(input) === SESSION_URL);
      expect(sessionCall).toBeDefined();
      const headers = (sessionCall![1] as RequestInit).headers as Record<string, string>;
      expect(headers.Authorization).toMatch(/^Basic /);
    });

    it('gives up when the direct request gets no answer', async () => {
      vi.useFakeTimers();
      try {
        fetchSpy.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => String(input) === WELL_KNOWN
          ? Promise.resolve(response(401, {}, { redirected: true, url: SESSION_URL }))
          : new Promise((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)); }));
        const failed = expect(new JMAPClient('https://mail.example.com', 'test@example.com', 'secret').connect()).rejects.toThrow();
        await vi.advanceTimersByTimeAsync(120_000);
        await failed;
      } finally {
        vi.useRealTimers();
      }
    });

    it('still fails when the direct request is rejected as well', async () => {
      fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === WELL_KNOWN) {
          return response(401, { title: 'Unauthorized' }, { redirected: true, url: SESSION_URL });
        }
        return response(401, { title: 'Unauthorized' });
      });

      const client = new JMAPClient('https://mail.example.com', 'test@example.com', 'wrong');
      await expect(client.connect()).rejects.toThrow(/Invalid username or password/);
    });

    it('does not retry a plain 401 that was not redirected', async () => {
      fetchSpy.mockImplementation(async () => response(401, { title: 'Unauthorized' }));

      const client = new JMAPClient('https://mail.example.com', 'test@example.com', 'wrong');
      await expect(client.connect()).rejects.toThrow(/Invalid username or password/);
      expect(fetchSpy.mock.calls.every(([input]: unknown[]) => String(input) === WELL_KNOWN)).toBe(true);
    });
  });
});

describe('the session object', () => {
  // A session object with the wrong types was taken as a sign-in: the app showed
  // the mail view with an account id of "0" and an empty list instead of an error.

  const SERVER = 'https://mail.example.com';
  const minimal = {
    capabilities: { 'urn:ietf:params:jmap:core': {}, 'urn:ietf:params:jmap:mail': {} },
    accounts: { 'acct-1': { name: 'alice', isPersonal: true, accountCapabilities: {} } },
    primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1' },
    apiUrl: `${SERVER}/jmap/api`,
    downloadUrl: `${SERVER}/jmap/download/{accountId}/{blobId}/{name}`,
  };

  function serve(session: unknown) {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(session), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })));
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('signing in with a session of the wrong shape', () => {
    it.each([
      ['accounts that are not an object', { ...minimal, accounts: 'x' }],
      ['an API URL that is not a string', { ...minimal, apiUrl: 7 }],
      ['no download URL', { ...minimal, downloadUrl: undefined }],
      ['accounts as a list', { ...minimal, accounts: [] }],
      ['no session object', null],
    ])('is refused for %s', async (_, session) => {
      serve(session);
      const client = new JMAPClient(SERVER, 'alice', 'pw');
      await expect(client.connect()).rejects.toThrow('No mail account found in session');
      client.disconnect();
    });

    it('accepts a minimal well-formed session', async () => {
      serve(minimal);
      const client = new JMAPClient(SERVER, 'alice', 'pw');
      await expect(client.connect()).resolves.toBeUndefined();
      expect(client.getAccountId()).toBe('acct-1');
      client.disconnect();
    });
  });
});
