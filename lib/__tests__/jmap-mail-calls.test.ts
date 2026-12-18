import { describe, it, expect, vi, afterEach } from 'vitest';
import { JMAPClient } from '../jmap/client';

// Single mail calls of the JMAP client, each against a stubbed request or fetch.

// Every block sets up its own stubs; none outlives its test.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('moving and copying between accounts', () => {
  type Call = [string, Record<string, unknown>, string];

  function clientWithCopyResult(copyResult: Record<string, unknown>, keywords: Record<string, boolean> = { $seen: true }) {
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    Object.assign(client, { accountId: 'me' });
    const calls: Call[] = [];
    vi.spyOn(client as unknown as { request: (c: Call[]) => Promise<unknown> }, 'request')
      .mockImplementation(async (reqCalls: Call[]) => {
        const [method, args, id] = reqCalls[0];
        calls.push(reqCalls[0]);
        if (method === 'Email/get') return { methodResponses: [['Email/get', { list: [{ id: 'm1', keywords }] }, id]] };
        if (method === 'Email/copy') return { methodResponses: [['Email/copy', copyResult, id]] };
        if (method === 'Email/set') return { methodResponses: [['Email/set', { destroyed: args.destroy }, id]] };
        throw new Error(`unexpected ${method}`);
      });
    return { client, calls };
  }

  describe('copyEmailAcrossAccounts', () => {
    it('destroys the source only after the copy was created', async () => {
      const { client, calls } = clientWithCopyResult({ created: { c: { id: 'new1' } } });
      await expect(client.copyEmailAcrossAccounts('m1', 'me', 'grp', 'inbox')).resolves.toBe('new1');

      const copy = calls.find(([m]) => m === 'Email/copy')![1];
      expect(copy).not.toHaveProperty('onSuccessDestroyOriginal');
      expect(calls.find(([m]) => m === 'Email/set')![1]).toEqual({ accountId: 'me', destroy: ['m1'] });
    });

    it('keeps the source when asked for a plain copy', async () => {
      const { client, calls } = clientWithCopyResult({ created: { c: { id: 'new1' } } });
      await expect(client.copyEmailAcrossAccounts('m1', 'me', 'grp', 'inbox', { keepOriginal: true })).resolves.toBe('new1');
      expect(calls.some(([m]) => m === 'Email/copy')).toBe(true);
      expect(calls.some(([m]) => m === 'Email/set')).toBe(false);
    });

    it('keeps the source when the copy fails', async () => {
      const { client, calls } = clientWithCopyResult({ notCreated: { c: { type: 'overQuota' } } });
      await expect(client.copyEmailAcrossAccounts('m1', 'me', 'grp', 'inbox')).rejects.toThrow('overQuota');
      expect(calls.some(([m]) => m === 'Email/set')).toBe(false);
    });

    // Stalwart 1.0 builds the copy's keywords, and from them its hasAttachment,
    // only from what the create sends.
    it('carries the attachment keyword over to the copy on Stalwart 1.0', async () => {
      const { client, calls } = clientWithCopyResult(
        { created: { c: { id: 'new1' } } },
        { $seen: true, '$label:work': true, $hasattachment: true },
      );
      await client.copyEmailAcrossAccounts('m1', 'me', 'grp', 'inbox');

      const create = (calls.find(([m]) => m === 'Email/copy')![1].create as Record<string, Record<string, unknown>>).c;
      expect(create.keywords).toEqual({ $seen: true, '$label:work': true, $hasattachment: true });
    });
  });

  describe('importRawEmail', () => {
    it('keeps the original date of a message carried over from another account', async () => {
      const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
      Object.assign(client, { accountId: 'me' });
      vi.spyOn(client, 'uploadBlob').mockResolvedValue({ blobId: 'b1' } as never);
      const request = vi.spyOn(client as unknown as { request: (c: Call[]) => Promise<unknown> }, 'request')
        .mockResolvedValue({ methodResponses: [['Email/import', { created: { 'smime-import': { id: 'n1' } } }, '0']] });

      await client.importRawEmail(new Blob(['raw']), { inbox: true }, { $seen: true }, undefined, '2024-03-01T10:00:00Z');
      const emails = (request.mock.calls[0][0][0][1] as { emails: Record<string, Record<string, unknown>> }).emails;
      expect(emails['smime-import'].receivedAt).toBe('2024-03-01T10:00:00Z');

      // Without a date the server stamps the import time, as before.
      await client.importRawEmail(new Blob(['raw']), { inbox: true });
      const plain = (request.mock.calls[1][0][0][1] as { emails: Record<string, Record<string, unknown>> }).emails;
      expect(plain['smime-import']).not.toHaveProperty('receivedAt');
    });
  });
});

describe('parseEmailBlob', () => {
  // An .eml opened from the desktop (desktop-p3-5) is uploaded and read with Email/parse.

  type Call = [string, Record<string, unknown>, string];

  function clientAnswering(answer: (args: Record<string, unknown>) => unknown) {
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    Object.assign(client, { accountId: 'me' });
    const calls: Call[] = [];
    vi.spyOn(client as unknown as { request: (c: Call[]) => Promise<unknown> }, 'request')
      .mockImplementation(async (reqCalls: Call[]) => {
        const [method, args, id] = reqCalls[0];
        calls.push(reqCalls[0]);
        return { methodResponses: [[method, answer(args), id]] };
      });
    return { client, calls };
  }

  describe('parseEmailBlob', () => {
    it('asks Email/parse for what the reader shows, bodies included', async () => {
      const { client, calls } = clientAnswering(() => ({ parsed: {} }));
      await client.parseEmailBlob('b1');
      const [method, args] = calls[0];
      expect(method).toBe('Email/parse');
      expect(args).toMatchObject({ accountId: 'me', blobIds: ['b1'], fetchAllBodyValues: true });
      expect(args.properties).toEqual(expect.arrayContaining(['subject', 'from', 'bodyValues', 'attachments', 'headers', 'htmlBody', 'textBody']));
      // What only a stored message has isn't asked for.
      expect(args.properties).not.toContain('mailboxIds');
    });

    it('gives a message in no folder, with the blob as its id and its date as received', async () => {
      const { client } = clientAnswering(() => ({
        parsed: { b1: { subject: 'Hi', sentAt: '2026-11-03T09:00:00Z', size: 12, hasAttachment: false, headers: [{ name: 'Subject', value: ' Hi' }] } },
      }));
      const email = await client.parseEmailBlob('b1');
      expect(email).toMatchObject({ id: 'b1', blobId: 'b1', subject: 'Hi', mailboxIds: {}, receivedAt: '2026-11-03T09:00:00Z' });
      expect(email?.keywords.$seen).toBe(true);
    });

    it('null when the blob is no message', async () => {
      const { client } = clientAnswering(() => ({ parsed: {}, notParsable: ['b1'] }));
      await expect(client.parseEmailBlob('b1')).resolves.toBeNull();
    });
  });
});

describe('deactivateSieveScript', () => {
  // Stalwart answers SieveScript/set with onSuccessActivateScript: null without
  // an error but leaves the active script active (checked on 0.16 and 1.0), so
  // undoing the first filter rule, which deletes the script it created, failed
  // with "scriptIsActive". RFC 9661 deactivates with onSuccessDeactivateScript.

  describe('JMAPClient.deactivateSieveScript', () => {
    it('asks the server to deactivate with onSuccessDeactivateScript', async () => {
      const client = new JMAPClient('https://mail.example.com', 'user@test.com', 'pw');
      const request = vi.fn(async () => ({ methodResponses: [['SieveScript/set', { accountId: 'a1' }, '0']] }));
      Object.assign(client as unknown as Record<string, unknown>, { request, sieveUsing: () => ['urn:ietf:params:jmap:sieve'] });
      await client.deactivateSieveScript('a1');
      const [[calls]] = request.mock.calls as unknown as [[[string, Record<string, unknown>, string][]]];
      expect(calls[0][1]).toEqual({ accountId: 'a1', onSuccessDeactivateScript: true });
    });
  });
});

describe('markAllAsRead', () => {
  type Call = [string, Record<string, unknown>, string];

  // A tiny server: `unread` is the set of unread message ids, each in one
  // mailbox. Email/query {notKeyword: $seen} pages over it in id order.
  function fakeServer(mailboxOf: Record<string, string>, refuse = false) {
    const unread = new Set(Object.keys(mailboxOf));
    const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    Object.assign(client, { accountId: 'me', capabilities: { 'urn:ietf:params:jmap:core': { maxObjectsInGet: 2, maxObjectsInSet: 2 } } });
    const request = vi.spyOn(client as unknown as { request: (c: Call[]) => Promise<unknown> }, 'request')
      .mockImplementation(async (calls: Call[]) => {
        const responses: unknown[] = [];
        let lastIds: string[] = [];
        for (const [method, args, id] of calls) {
          if (method === 'Email/query') {
            const filter = args.filter as { conditions?: Array<{ inMailbox?: string }> };
            const inMailbox = filter.conditions?.find(c => c.inMailbox)?.inMailbox;
            const all = [...unread].sort().filter(m => !inMailbox || mailboxOf[m] === inMailbox);
            const position = (args.position as number) ?? 0;
            lastIds = all.slice(position, position + (args.limit as number));
            responses.push(['Email/query', { ids: lastIds }, id]);
          } else if (method === 'Email/get') {
            responses.push(['Email/get', { list: lastIds.map(m => ({ id: m, mailboxIds: { [mailboxOf[m]]: true } })) }, id]);
          } else if (method === 'Email/set') {
            const ids = Object.keys(args.update as object);
            if (refuse) {
              responses.push(['Email/set', { notUpdated: Object.fromEntries(ids.map(m => [m, { type: 'forbidden' }])) }, id]);
            } else {
              ids.forEach(m => unread.delete(m));
              responses.push(['Email/set', { updated: Object.fromEntries(ids.map(m => [m, null])) }, id]);
            }
          }
        }
        return { methodResponses: responses };
      });
    return { client, unread, request };
  }

  describe('mark as read paging', () => {
    it('marks every unread message, not every other page', async () => {
      const mailboxOf = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(m => [m, 'inbox']));
      const { client, unread } = fakeServer(mailboxOf);
      expect(await client.markAllAsRead()).toBe(7);
      expect(unread.size).toBe(0);
    });

    it('pages past messages left unread in excluded folders', async () => {
      const { client, unread } = fakeServer({ a: 'junk', b: 'inbox', c: 'junk', d: 'inbox', e: 'inbox' });
      expect(await client.markAllAsRead(['junk'])).toBe(3);
      expect([...unread].sort()).toEqual(['a', 'c']);
    });

    it('stops with an error when the server refuses instead of looping', async () => {
      const { client, request } = fakeServer({ a: 'inbox', b: 'inbox', c: 'inbox' }, true);
      await expect(client.markMailboxAsRead('inbox')).rejects.toThrow(/mark the folder as read/);
      expect(request).toHaveBeenCalledTimes(2);
    });
  });
});

describe('mail transfer', () => {
  type Call = [string, Record<string, unknown>, string];

  function client() {
    const c = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    Object.assign(c, { accountId: 'me', downloadUrl: 'https://jmap.example.com/download/{accountId}/{blobId}/{name}?accept={type}' });
    return c;
  }

  afterEach(() => vi.unstubAllGlobals());

  describe('importUploadedEmails', () => {
    it('imports several uploaded messages in one Email/import into the given account, one result each', async () => {
      const c = client();
      const calls: Call[][] = [];
      vi.spyOn(c as unknown as { request: (c: Call[]) => Promise<unknown> }, 'request').mockImplementation(async (req: Call[]) => {
        calls.push(req);
        return { methodResponses: [['Email/import', { created: { imp0: { id: 'e1' } }, notCreated: { imp1: { type: 'invalidEmail', description: 'Blob does not contain a valid RFC 5322 message.' } } }, '0']] };
      });
      const results = await c.importUploadedEmails([
        { blobId: 'b1', mailboxIds: { inbox: true }, keywords: { $seen: true }, receivedAt: '2020-01-02T03:04:05Z' },
        { blobId: 'b2', mailboxIds: { inbox: true }, keywords: {} },
      ], 'shared');
      expect(calls).toHaveLength(1);
      expect(calls[0][0][0]).toBe('Email/import');
      expect(calls[0][0][1]).toEqual({
        accountId: 'shared',
        emails: {
          imp0: { blobId: 'b1', mailboxIds: { inbox: true }, keywords: { $seen: true }, receivedAt: '2020-01-02T03:04:05Z' },
          imp1: { blobId: 'b2', mailboxIds: { inbox: true }, keywords: {} },
        },
      });
      expect(results).toEqual([{ id: 'e1' }, { error: 'Blob does not contain a valid RFC 5322 message.', type: 'invalidEmail' }]);
    });
  });

  describe('the transfer\'s own JMAP requests', () => {
    const entry = { blobId: 'b1', mailboxIds: { inbox: true }, keywords: {} };

    it('throw RateLimitError on a 429 without pausing the rest of the client', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('slow down', { status: 429, headers: { 'Retry-After': '20' } })));
      const c = client();
      Object.assign(c, { apiUrl: 'https://jmap.example.com/jmap/' });
      await expect(c.importUploadedEmails([entry])).rejects.toMatchObject({ name: 'RateLimitError', retryAfterMs: 20_000 });
      expect((c as unknown as { isRateLimited(): boolean }).isRateLimited()).toBe(false);
    });

    it('still go out while the client waits out a 429 of its own', async () => {
      const fetch = vi.fn(async () => new Response(JSON.stringify({ methodResponses: [['Email/import', { created: { imp0: { id: 'e1' } } }, '0']] })));
      vi.stubGlobal('fetch', fetch);
      const c = client();
      Object.assign(c, { apiUrl: 'https://jmap.example.com/jmap/' });
      (c as unknown as { setRateLimited(ms: number): void }).setRateLimited(60_000);
      await expect(c.importUploadedEmails([entry])).resolves.toEqual([{ id: 'e1' }]);
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('fetchBlobForTransfer', () => {
    it('downloads with the account in the URL', async () => {
      const fetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
      vi.stubGlobal('fetch', fetch);
      const bytes = await client().fetchBlobForTransfer('blob1', 'shared');
      expect(Array.from(bytes)).toEqual([1, 2, 3]);
      expect(String((fetch.mock.calls[0] as unknown[])[0])).toContain('/download/shared/blob1/');
    });

    it('reports a 429 to the export without pausing the rest of the client', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('slow down', { status: 429, headers: { 'Retry-After': '30' } })));
      const c = client();
      await expect(c.fetchBlobForTransfer('blob1', undefined)).rejects.toMatchObject({ name: 'RateLimitError', retryAfterMs: 30_000 });
      expect((c as unknown as { isRateLimited(): boolean }).isRateLimited()).toBe(false);
    });
  });
});

describe('Blob/copy', () => {
  // Blob/copy (RFC 8620 §6.3): Save to Files puts an attachment of a shared
  // mailbox into the user's own Files account without a download.

  function createClient(): JMAPClient {
    const client = new JMAPClient('https://jmap.example.com', 'user', 'pass');
    Object.assign(client, {
      apiUrl: 'https://jmap.example.com/jmap/',
      accountId: 'a',
      session: {
        primaryAccounts: { 'urn:ietf:params:jmap:mail': 'a' },
        accounts: { a: { name: 'me', isPersonal: true, accountCapabilities: {} }, b: { name: 'team', isPersonal: false, accountCapabilities: {} } },
      },
    });
    return client;
  }

  function answer(result: object) {
    const calls: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      calls.push(JSON.parse(String(init?.body)).methodCalls[0]);
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        text: () => Promise.resolve(JSON.stringify({ methodResponses: [['Blob/copy', result, 'bc0']] })),
        json: () => Promise.resolve({ methodResponses: [['Blob/copy', result, 'bc0']] }),
      } as Response;
    });
    return calls;
  }

  afterEach(() => vi.restoreAllMocks());

  describe('copyBlobs', () => {
    it('asks the server to copy the blob into the other account and returns its new id', async () => {
      const calls = answer({ fromAccountId: 'b', accountId: 'a', copied: { Gteam1: 'Gmine1' }, notCopied: null });
      const copied = await createClient().copyBlobs('b', ['Gteam1'], 'a');
      expect(calls).toEqual([['Blob/copy', { fromAccountId: 'b', accountId: 'a', blobIds: ['Gteam1'] }, 'bc0']]);
      expect(copied).toEqual({ Gteam1: 'Gmine1' });
    });

    it('fails when the server did not copy it', async () => {
      answer({ fromAccountId: 'b', accountId: 'a', copied: null, notCopied: { Gteam1: { type: 'blobNotFound' } } });
      await expect(createClient().copyBlobs('b', ['Gteam1'], 'a')).rejects.toThrow('blobNotFound');
    });

    it('copies nothing within one account', async () => {
      const calls = answer({});
      expect(await createClient().copyBlobs('a', ['G1'], 'a')).toEqual({ G1: 'G1' });
      expect(calls).toEqual([]);
    });
  });
});
