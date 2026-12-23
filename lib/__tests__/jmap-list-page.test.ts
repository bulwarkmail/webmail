import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { JMAPClient } from '../jmap/client';

// What a folder page and a conversation bring along in the same request.

// Every block sets up its own stubs; none outlives its test.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('thread counts', () => {
  // A folder page brings its conversation sizes along: Thread/get rides on the
  // list request through a wildcard back-reference (/list/*/threadId), so the
  // list does not need a second round trip (and a second render) for them.

  type MethodCall = [string, Record<string, unknown>, string];

  const session = {
    capabilities: { 'urn:ietf:params:jmap:core': {} },
    accounts: { 'acct-1': { name: 'test', isPersonal: true, accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } } },
    primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1' },
    apiUrl: 'https://mail.example.com/jmap/api',
    downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
    uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
    eventSourceUrl: 'https://mail.example.com/jmap/eventsource',
  };

  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const page = [
    { id: 'e1', threadId: 't1', keywords: {}, receivedAt: '2026-01-02T00:00:00Z', mailboxIds: {}, size: 1, hasAttachment: false },
    { id: 'e2', threadId: 't2', keywords: {}, receivedAt: '2026-01-01T00:00:00Z', mailboxIds: {}, size: 1, hasAttachment: false },
  ];

  describe('JMAPClient.getEmails thread counts', () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;
    const sent: MethodCall[][] = [];

    beforeEach(() => {
      sent.length = 0;
      fetchSpy = vi.spyOn(globalThis, 'fetch');
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => vi.restoreAllMocks());

    async function client(threadAnswer: unknown) {
      fetchSpy.mockResolvedValueOnce(json(session));
      const c = JMAPClient.withBearer('https://mail.example.com', 'token', 'user@test.com');
      await c.connect();
      fetchSpy.mockReset();
      fetchSpy.mockImplementation((async (_url: string, init: RequestInit) => {
        const calls = JSON.parse(init.body as string).methodCalls as MethodCall[];
        sent.push(calls);
        if (calls[0][2] === 'asc') {
          return json({ methodResponses: [['Email/query', { ids: [] }, 'asc'], ['Email/query', { ids: [] }, 'desc'], ['Email/get', { list: [] }, 'get']] });
        }
        return json({ methodResponses: [['Email/query', { ids: ['e1', 'e2'], total: 2 }, '0'], ['Email/get', { state: 's1', list: page }, '1'], threadAnswer] });
      }) as never);
      return c;
    }

    it('asks for the threads of the page in the same request and returns their sizes', async () => {
      const c = await client(['Thread/get', { list: [{ id: 't1', emailIds: ['e1', 'x', 'y'] }, { id: 't2', emailIds: ['e2'] }] }, '2']);

      const result = await c.getEmails('inbox', undefined, 50, 0);

      const list = sent.find((calls) => calls[0][2] === '0')!;
      expect(list[2]).toEqual(['Thread/get', {
        accountId: 'acct-1',
        '#ids': { resultOf: '1', name: 'Email/get', path: '/list/*/threadId' },
      }, '2']);
      expect(result.threadCounts).toEqual({ t1: 3, t2: 1 });
    });

    it('returns no counts when the server could not answer the chained call', async () => {
      const c = await client(['error', { type: 'invalidResultReference' }, '2']);
      const result = await c.getEmails('inbox', undefined, 50, 0);
      expect(result.emails.map((e) => e.id)).toEqual(['e1', 'e2']);
      expect(result.threadCounts).toBeUndefined();
    });
  });
});

describe('draft conversations', () => {
  // #1798: a folder page brings the conversations of the account's drafts
  // along, for the rows' "Draft" marker: one keyword query chained onto the
  // list request, not a request per row.

  type MethodCall = [string, Record<string, unknown>, string];

  const session = {
    capabilities: { 'urn:ietf:params:jmap:core': {} },
    accounts: { 'acct-1': { name: 'test', isPersonal: true, accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } } },
    primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1' },
    apiUrl: 'https://mail.example.com/jmap/api',
    downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
    uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
    eventSourceUrl: 'https://mail.example.com/jmap/eventsource',
  };

  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const page = [
    { id: 'e1', threadId: 't1', keywords: {}, receivedAt: '2026-01-02T00:00:00Z', mailboxIds: {}, size: 1, hasAttachment: false },
  ];

  describe('JMAPClient draft conversations (#1798)', () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;
    const sent: MethodCall[][] = [];

    beforeEach(() => {
      sent.length = 0;
      fetchSpy = vi.spyOn(globalThis, 'fetch');
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => vi.restoreAllMocks());

    async function client(draftAnswer: unknown, trashAnswer: unknown = ['Mailbox/query', { ids: [] }, 'draftTrash']) {
      fetchSpy.mockResolvedValueOnce(json(session));
      const c = JMAPClient.withBearer('https://mail.example.com', 'token', 'user@test.com');
      await c.connect();
      fetchSpy.mockReset();
      fetchSpy.mockImplementation((async (_url: string, init: RequestInit) => {
        const calls = JSON.parse(init.body as string).methodCalls as MethodCall[];
        sent.push(calls);
        if (calls[0][2] === 'asc') {
          return json({ methodResponses: [['Email/query', { ids: [] }, 'asc'], ['Email/query', { ids: [] }, 'desc'], ['Email/get', { list: [] }, 'get']] });
        }
        if (calls[0][2] === 'draftIds') {
          return json({ methodResponses: [['Email/query', { ids: ['d1'] }, 'draftIds'], draftAnswer, trashAnswer] });
        }
        return json({ methodResponses: [
          ['Email/query', { ids: ['e1'], total: 1 }, '0'],
          ['Email/get', { state: 's1', list: page }, '1'],
          ['Thread/get', { list: [{ id: 't1', emailIds: ['e1', 'd1'] }] }, '2'],
          ['Email/query', { ids: ['d1', 'd2'] }, 'draftIds'],
          draftAnswer,
          trashAnswer,
        ] });
      }) as never);
      return c;
    }

    it('keeps the legacy proxy folder page independent of the account-wide draft scan', async () => {
      const c = await client(['Email/get', { list: [] }, 'draftThreads']);
      (c as unknown as { capabilities: Record<string, unknown> }).capabilities['urn:bulwark:params:jmap:sieve'] = {};
      await c.getEmails('inbox', undefined, 25, 0);
      expect(sent.find(calls => calls[0][2] === '0')!.map(call => call[2])).toEqual(['0', '1', '2']);
      await Promise.all([c.getDraftThreads(), c.getDraftThreads('acct-1'), c.getDraftThreads('other')]);
      const scans = sent.filter(calls => calls[0][2] === 'draftIds');
      expect(scans.map(calls => calls[0][1].accountId)).toEqual(['acct-1', 'other']);
      expect(scans[0].map(call => call[2])).toEqual(['draftIds', 'draftThreads', 'draftTrash']);
      await c.getDraftThreads();
      expect(sent.filter(calls => calls[0][2] === 'draftIds')).toHaveLength(3);
    });

    it('reads the drafts and their conversations in the same request as the page', async () => {
      const c = await client(['Email/get', { list: [{ id: 'd1', threadId: 't1' }, { id: 'd2', threadId: 't9' }] }, 'draftThreads']);

      const result = await c.getEmails('inbox', undefined, 50, 0);

      expect(sent.filter((calls) => calls[0][2] === '0')).toHaveLength(1);
      const list = sent.find((calls) => calls[0][2] === '0')!;
      expect(list).toContainEqual(['Email/query', {
        accountId: 'acct-1',
        filter: { hasKeyword: '$draft' },
        sort: [{ property: 'receivedAt', isAscending: false }],
        limit: 200,
      }, 'draftIds']);
      expect(list).toContainEqual(['Email/get', {
        accountId: 'acct-1',
        '#ids': { resultOf: 'draftIds', name: 'Email/query', path: '/ids' },
        properties: ['id', 'threadId', 'mailboxIds'],
      }, 'draftThreads']);
      expect(list).toContainEqual(['Mailbox/query', { accountId: 'acct-1', filter: { role: 'trash' } }, 'draftTrash']);
      expect(result.draftThreads).toEqual({ d1: 't1', d2: 't9' });
      // The page itself is unchanged.
      expect(result.emails.map((e) => e.id)).toEqual(['e1']);
      expect(result.threadCounts).toEqual({ t1: 2 });
    });

    it('leaves out a draft thrown away into Trash, which keeps $draft there (#1950)', async () => {
      const c = await client(['Email/get', { list: [
        { id: 'd1', threadId: 't1', mailboxIds: { trash: true } },
        { id: 'd2', threadId: 't9', mailboxIds: { drafts: true } },
      ] }, 'draftThreads'], ['Mailbox/query', { ids: ['trash'] }, 'draftTrash']);
      expect((await c.getEmails('inbox', undefined, 50, 0)).draftThreads).toEqual({ d2: 't9' });
      await expect(c.getDraftThreads()).resolves.toEqual({ d2: 't9' });
    });

    it('keeps every draft where the server cannot name its Trash', async () => {
      const c = await client(['Email/get', { list: [{ id: 'd1', threadId: 't1', mailboxIds: { trash: true } }] }, 'draftThreads'],
        ['error', { type: 'unsupportedFilter' }, 'draftTrash']);
      expect((await c.getEmails('inbox', undefined, 50, 0)).draftThreads).toEqual({ d1: 't1' });
    });

    it('returns none when the server could not answer, and still the page', async () => {
      const c = await client(['error', { type: 'unsupportedFilter' }, 'draftThreads']);
      const result = await c.getEmails('inbox', undefined, 50, 0);
      expect(result.emails.map((e) => e.id)).toEqual(['e1']);
      expect(result.draftThreads).toBeUndefined();
    });

    it('leaves them out where the server takes too few calls in one request', async () => {
      const c = await client(['Email/get', { list: [] }, 'draftThreads']);
      (c as unknown as { capabilities: Record<string, unknown> }).capabilities['urn:ietf:params:jmap:core'] = { maxCallsInRequest: 4 };
      await c.getEmails('inbox', undefined, 50, 0);
      const list = sent.find((calls) => calls[0][2] === '0')!;
      expect(list.map((call) => call[2])).toEqual(['0', '1', '2']);
    });

    it('reads them on their own for a list shown without a page', async () => {
      const c = await client(['Email/get', { list: [{ id: 'd1', threadId: 't1' }] }, 'draftThreads']);
      await expect(c.getDraftThreads()).resolves.toEqual({ d1: 't1' });
      expect(sent.at(-1)!.map((call) => call[2])).toEqual(['draftIds', 'draftThreads', 'draftTrash']);
    });
  });
});

describe('newest messages of a thread', () => {
  // getThreadEmails with `newest`: Thread/get first, then Email/get only for
  // the newest messages, so a thread of thousands never loads all its bodies.

  function mockFetchResponse(status: number, body?: unknown): Response {
    return new Response(body ? JSON.stringify(body) : null, { status, headers: { 'Content-Type': 'application/json' } });
  }

  const session = {
    capabilities: { 'urn:ietf:params:jmap:core': {} },
    accounts: { 'acct-1': { name: 'test', isPersonal: true, accountCapabilities: {} } },
    primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1' },
    apiUrl: 'https://mail.example.com/jmap/api',
    downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
    uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
    eventSourceUrl: 'https://mail.example.com/jmap/eventsource',
  };

  describe('JMAPClient.getThreadEmails newest', () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;
    beforeEach(() => { fetchSpy = vi.spyOn(globalThis, 'fetch'); });
    afterEach(() => { fetchSpy.mockRestore(); });

    async function threadOf(ids: string[], options?: { newest?: number }): Promise<string[][]> {
      fetchSpy.mockResolvedValueOnce(mockFetchResponse(200, session));
      const client = new JMAPClient('https://mail.example.com', 'user@test.com', 'pass123');
      await client.connect();
      fetchSpy.mockReset();
      const asked: string[][] = [];
      fetchSpy.mockImplementation(async (_input: unknown, init?: RequestInit) => {
        const [name, args] = JSON.parse((init as RequestInit).body as string).methodCalls[0];
        if (name === 'Thread/get') return mockFetchResponse(200, { methodResponses: [['Thread/get', { list: [{ id: 't', emailIds: ids }] }, '0']] });
        asked.push(args.ids);
        return mockFetchResponse(200, { methodResponses: [['Email/get', { list: [] }, '0']] });
      });
      await client.getThreadEmails('t', undefined, options);
      return asked;
    }

    it('fetches only the newest messages of the thread', async () => {
      const ids = Array.from({ length: 80 }, (_, i) => `e${i}`);
      expect((await threadOf(ids, { newest: 50 })).flat()).toEqual(ids.slice(30));
    });

    it('fetches every message without it, as before', async () => {
      expect((await threadOf(['a', 'b', 'c'])).flat()).toEqual(['a', 'b', 'c']);
    });
  });
});
