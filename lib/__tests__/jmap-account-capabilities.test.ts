import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { JMAPClient } from '../jmap/client';

// What a session's account capabilities let the client do: the account's own
// list decides, a shared account that lists none falls back to the server's.

// Every block sets up its own stubs; none outlives its test.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('calendars', () => {
  // The server advertises Calendars globally while the per-account
  // accountCapabilities independently includes or omits it.
  function makeSession(accountCapabilities: Record<string, unknown>, isPersonal = true, serverAdvertises = true, sessionCapabilities: Record<string, unknown> = {}) {
    return {
      capabilities: {
        'urn:ietf:params:jmap:core': {},
        ...(serverAdvertises ? { 'urn:ietf:params:jmap:calendars': {} } : {}),
        ...sessionCapabilities,
      },
      accounts: {
        'acct-1': { name: 'test', isPersonal, accountCapabilities },
      },
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1' },
      apiUrl: 'https://mail.example.com/jmap/api',
      downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
      uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
      eventSourceUrl: 'https://mail.example.com/jmap/eventsource',
    };
  }

  function mockFetchResponse(status: number, body?: unknown): Response {
    return new Response(body ? JSON.stringify(body) : null, {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  async function connect(accountCapabilities: Record<string, unknown>, isPersonal = true, serverAdvertises = true, sessionCapabilities: Record<string, unknown> = {}): Promise<JMAPClient> {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(mockFetchResponse(200, makeSession(accountCapabilities, isPersonal, serverAdvertises, sessionCapabilities)));
    const client = new JMAPClient('https://mail.example.com', 'user@test.com', 'pass123');
    await client.connect();
    fetchSpy.mockReset();
    return client;
  }

  describe('JMAPClient.supportsCalendars (account-scoped capability)', () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      fetchSpy = vi.spyOn(globalThis, 'fetch');
    });

    afterEach(() => {
      fetchSpy.mockRestore();
    });

    it('returns true when the account advertises the calendars capability', async () => {
      const client = await connect({ 'urn:ietf:params:jmap:calendars': {} });
      expect(client.supportsCalendars()).toBe(true);
    });

    it('returns false when the server advertises calendars but the account does not', async () => {
      const client = await connect({ 'urn:ietf:params:jmap:mail': {} });
      expect(client.supportsCalendars()).toBe(false);
    });

    it('treats non-personal (shared/group) accounts as capable even without per-account advertisement', async () => {
      const client = await connect({}, /* isPersonal */ false);
      expect(client.supportsCalendars()).toBe(true);
    });

    it('returns false for a shared account when the server does not advertise calendars', async () => {
      const client = await connect({}, /* isPersonal */ false, /* serverAdvertises */ false);
      expect(client.supportsCalendars()).toBe(false);
    });
  });

  describe('calendarUsing (principals:owner declaration)', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    async function shareUsing(sessionCapabilities: Record<string, unknown>): Promise<string[]> {
      const client = await connect({ 'urn:ietf:params:jmap:calendars': {} }, true, true, sessionCapabilities);
      const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        mockFetchResponse(200, { methodResponses: [['Calendar/set', { updated: { 'cal-1': null } }, '0']] }),
      );
      await client.setCalendarShare('cal-1', 'principal-1', null);
      return JSON.parse((spy.mock.calls[0][1] as RequestInit).body as string).using;
    }

    it('omits principals:owner when the server advertises only base principals', async () => {
      const using = await shareUsing({ 'urn:ietf:params:jmap:principals': {} });
      expect(using).not.toContain('urn:ietf:params:jmap:principals:owner');
    });

    it('declares principals:owner when the server advertises it', async () => {
      const using = await shareUsing({
        'urn:ietf:params:jmap:principals': {},
        'urn:ietf:params:jmap:principals:owner': {},
      });
      expect(using).toContain('urn:ietf:params:jmap:principals:owner');
    });
  });
});

describe('files', () => {
  // Session where the SERVER advertises FileNode (session.capabilities) but the
  // per-account accountCapabilities can independently include or omit it. This
  // models the #563 scenario: a Stalwart role that revokes jmap-file-node-*
  // permissions drops the capability from the account while the server still
  // advertises it globally.
  function makeSession(accountCapabilities: Record<string, unknown>) {
    return {
      capabilities: {
        'urn:ietf:params:jmap:core': {},
        'urn:ietf:params:jmap:filenode': {},
      },
      accounts: {
        'acct-1': { name: 'test', isPersonal: true, accountCapabilities },
      },
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1' },
      apiUrl: 'https://mail.example.com/jmap/api',
      downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
      uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
      eventSourceUrl: 'https://mail.example.com/jmap/eventsource',
    };
  }

  function mockFetchResponse(status: number, body?: unknown): Response {
    return new Response(body ? JSON.stringify(body) : null, {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  async function connect(accountCapabilities: Record<string, unknown>): Promise<JMAPClient> {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(mockFetchResponse(200, makeSession(accountCapabilities)));
    const client = new JMAPClient('https://mail.example.com', 'user@test.com', 'pass123');
    await client.connect();
    fetchSpy.mockReset();
    return client;
  }

  describe('JMAPClient.supportsFiles (#563 - account-scoped capability)', () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      fetchSpy = vi.spyOn(globalThis, 'fetch');
    });

    afterEach(() => {
      fetchSpy.mockRestore();
    });

    it('returns false when the server advertises filenode but the account does not (#563)', async () => {
      // The revoked-permission case: server-wide capability present, account omits it.
      const client = await connect({ 'urn:ietf:params:jmap:mail': {} });
      expect(client.supportsFiles()).toBe(false);
    });

    it('probeFileNodeSupport does not probe (no network call) when the account is explicitly denied', async () => {
      const client = await connect({ 'urn:ietf:params:jmap:mail': {} });
      fetchSpy.mockClear();
      await expect(client.probeFileNodeSupport()).resolves.toBe(false);
      // Explicit per-account denial must short-circuit before any FileNode/query probe.
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });
});

describe('vacation response', () => {
  const VACATION = 'urn:ietf:params:jmap:vacationresponse';

  // Stalwart lists vacationresponse in the session capabilities for everyone,
  // and in the account's own only when the user may read the reply (#1488).
  async function connect(accountCapabilities: Record<string, unknown>): Promise<JMAPClient> {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      capabilities: {
        'urn:ietf:params:jmap:core': {},
        'urn:ietf:params:jmap:mail': {},
        [VACATION]: {},
      },
      accounts: {
        'acct-1': { name: 'user@test.com', isPersonal: true, accountCapabilities },
      },
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1' },
      apiUrl: 'https://mail.example.com/jmap/api',
      downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
      uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
      eventSourceUrl: 'https://mail.example.com/jmap/eventsource',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const client = new JMAPClient('https://mail.example.com', 'user@test.com', 'pass123');
    await client.connect();
    return client;
  }

  describe('JMAPClient.supportsVacationResponse', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('is true when the account lists the capability', async () => {
      const client = await connect({ 'urn:ietf:params:jmap:mail': {}, [VACATION]: {} });
      expect(client.supportsVacationResponse()).toBe(true);
    });

    it('is false when only the session lists it (permission revoked)', async () => {
      const client = await connect({ 'urn:ietf:params:jmap:mail': {} });
      expect(client.supportsVacationResponse()).toBe(false);
    });
  });
});

describe('shared accounts', () => {
  const MAIL = 'urn:ietf:params:jmap:mail';
  const SIEVE = 'urn:ietf:params:jmap:sieve';
  const CALENDARS = 'urn:ietf:params:jmap:calendars';
  const CONTACTS = 'urn:ietf:params:jmap:contacts';
  const FILENODE = 'urn:ietf:params:jmap:filenode';

  type Account = { name: string; isPersonal?: boolean; accountCapabilities?: Record<string, unknown> };

  function mockFetchResponse(status: number, body?: unknown): Response {
    return new Response(body ? JSON.stringify(body) : null, {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  async function connect(serverCaps: string[], accounts: Record<string, Account>): Promise<JMAPClient> {
    const capabilities: Record<string, unknown> = { 'urn:ietf:params:jmap:core': {} };
    for (const cap of serverCaps) capabilities[cap] = {};
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(mockFetchResponse(200, {
      capabilities,
      accounts,
      primaryAccounts: { [MAIL]: 'me' },
      apiUrl: 'https://mail.example.com/jmap/api',
      downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
      uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
      eventSourceUrl: 'https://mail.example.com/jmap/eventsource',
    }));
    const client = new JMAPClient('https://mail.example.com', 'me@example.com', 'pass');
    await client.connect();
    fetchSpy.mockReset();
    return client;
  }

  function capsOf(client: JMAPClient, id: string) {
    return client.getSharedAccounts().find((a) => a.id === id)?.capabilities;
  }

  describe('shared-account capabilities (#1239)', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('offers only mail for a shared account on a mail-only server', async () => {
      const client = await connect([MAIL, 'urn:ietf:params:jmap:submission'], {
        me: { name: 'me', isPersonal: true, accountCapabilities: { [MAIL]: {} } },
        team: { name: 'team', isPersonal: false, accountCapabilities: { [MAIL]: {} } },
      });
      expect(capsOf(client, 'team')).toEqual({
        mail: true, sieve: false, calendars: false, contacts: false, filenode: false,
      });
      expect(client.supportsFiles('team')).toBe(false);
    });

    it('trusts a non-empty accountCapabilities over the server-wide capability', async () => {
      const client = await connect([MAIL, SIEVE, CALENDARS, CONTACTS, FILENODE], {
        me: { name: 'me', isPersonal: true, accountCapabilities: { [MAIL]: {}, [SIEVE]: {} } },
        managed: { name: 'managed', isPersonal: false, accountCapabilities: { [MAIL]: {}, [SIEVE]: {} } },
        readonly: { name: 'readonly', isPersonal: false, accountCapabilities: { [MAIL]: {} } },
      });
      expect(capsOf(client, 'managed')?.sieve).toBe(true);
      expect(capsOf(client, 'readonly')).toEqual({
        mail: true, sieve: false, calendars: false, contacts: false, filenode: false,
      });
      expect(client.getSieveAccounts().map((a) => a.id)).toEqual(['me', 'managed']);
      expect(client.supportsContacts('readonly')).toBe(false);
      expect(client.supportsCalendars('readonly')).toBe(false);
      expect(client.supportsFiles('readonly')).toBe(false);
    });

    it('falls back to the server capability for a shared account that lists none', async () => {
      const client = await connect([MAIL, CONTACTS], {
        me: { name: 'me', isPersonal: true, accountCapabilities: { [MAIL]: {}, [CONTACTS]: {} } },
        group: { name: 'group', isPersonal: false, accountCapabilities: {} },
      });
      expect(capsOf(client, 'group')).toEqual({
        mail: true, sieve: false, calendars: false, contacts: true, filenode: false,
      });
    });

    it('does not treat a missing isPersonal as shared', async () => {
      const client = await connect([MAIL, CONTACTS], {
        me: { name: 'me', isPersonal: true, accountCapabilities: { [MAIL]: {} } },
        other: { name: 'other' },
      });
      expect(client.getSharedAccounts().map((a) => a.id)).toEqual(['me']);
      expect(client.supportsContacts('other')).toBe(false);
    });

    it('does not send AddressBook/get to a shared account without contacts', async () => {
      const client = await connect([MAIL, CONTACTS], {
        me: { name: 'me', isPersonal: true, accountCapabilities: { [MAIL]: {}, [CONTACTS]: {} } },
        team: { name: 'team', isPersonal: false, accountCapabilities: { [MAIL]: {} } },
      });
      const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
        mockFetchResponse(200, { methodResponses: [['AddressBook/get', { list: [] }, '0']] }),
      );
      await client.getAllAddressBooks();
      const accountIds = spy.mock.calls.map(
        ([, init]) => JSON.parse((init as RequestInit).body as string).methodCalls[0][1].accountId,
      );
      expect(accountIds).toEqual(['me']);
    });
  });

  describe('a shared account whose shares hold no contacts or files', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    // Stalwart lists contacts and files on an account that shared only a
    // calendar and a mail folder, then refuses the account for them with
    // `accountNotSupportedByMethod`.
    const SERVERS = [
      ['Stalwart 1.0', { type: 'accountNotSupportedByMethod', description: 'The accountId given corresponds to a valid account, but the account does not support this method or data type.' }],
    ] as const;
    let refusal: { type: string; description: string } = SERVERS[0][1];
    const refusing = (accountId: string, method: string, own: unknown) => vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const [[name, args, id]] = JSON.parse((init as RequestInit).body as string).methodCalls;
      if (args.accountId === accountId) {
        return mockFetchResponse(200, { methodResponses: [['error', refusal, id]] });
      }
      if (name === method) return mockFetchResponse(200, { methodResponses: [[name, own, id]] });
      return mockFetchResponse(200, { methodResponses: [[name, { ids: [], list: [] }, id]] });
    });

    async function client() {
      return connect([MAIL, CONTACTS, CALENDARS, FILENODE], {
        me: { name: 'me', isPersonal: true, accountCapabilities: { [MAIL]: {}, [CONTACTS]: {}, [CALENDARS]: {}, [FILENODE]: {} } },
        d: { name: 'userd', isPersonal: false, accountCapabilities: { [MAIL]: {}, [CONTACTS]: {}, [CALENDARS]: {}, [FILENODE]: {} } },
      });
    }

    it.each(SERVERS)('lists the own address books and contacts without an error on %s', async (_server, answer) => {
      refusal = answer;
      const jmap = await client();
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      refusing('d', 'AddressBook/get', { list: [{ id: 'b1', name: 'Personal' }] });
      await expect(jmap.getAllAddressBooks()).resolves.toMatchObject([{ id: 'b1' }]);
      await expect(jmap.getAllContacts()).resolves.toEqual([]);
      await expect(jmap.searchContacts('ann')).resolves.toEqual([]);
      expect(logged).not.toHaveBeenCalled();
    });

    it.each(SERVERS)('lists the own files without an error on %s', async (_server, answer) => {
      refusal = answer;
      const jmap = await client();
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      refusing('d', 'FileNode/query', { ids: [] });
      await expect(jmap.listAllFileNodesAcrossAccounts()).resolves.toEqual([]);
      expect(logged).not.toHaveBeenCalled();
    });
  });
});
