import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { JMAPClient } from '../jmap/client';

// Creating, changing and deleting folders through Mailbox/set: what goes over
// the wire and how each refusal comes back.

// Every block sets up its own stubs; none outlives its test.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('createMailbox', () => {
  type MethodResponse = [string, Record<string, unknown>, string];

  function client() {
    const c = new JMAPClient('https://mail.example.test', 'a@example.test', 'fake');
    Object.assign(c, {
      apiUrl: 'https://mail.example.test/jmap', accountId: 'own',
      accounts: { own: { name: 'Personal' }, shared: { name: 'Team' } },
    });
    return c;
  }

  // Keep the real create/request/HTTP parsing path; only the transport is mocked.
  function mockReply(responses: (createId: string) => MethodResponse[]) {
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const { methodCalls } = JSON.parse(init!.body as string);
      const createId = Object.keys(methodCalls[0][1].create)[0];
      return new Response(JSON.stringify({ sessionState: 'session-1', methodResponses: responses(createId) }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    });
  }

  afterEach(() => vi.restoreAllMocks());

  describe('createMailbox preserves refusal diagnostics', () => {
    it('selects the refused call by ID instead of an earlier successful response', async () => {
      mockReply(id => [
        ['Mailbox/set', { created: { [id]: { id: 'unrelated-folder' } } }, 'other-call'],
        ['error', { type: 'forbidden', description: 'Creation refused' }, '0'],
      ]);
      await expect(client().createMailbox('New')).rejects.toMatchObject({
        message: 'Create mailbox failed: Creation refused', jmapType: 'forbidden',
      });
    });

    it('selects the successful call by ID instead of an earlier unrelated error', async () => {
      mockReply(id => [
        ['error', { type: 'forbidden', description: 'Unrelated refusal' }, 'other-call'],
        ['Mailbox/set', { created: { [id]: { id: 'created-folder' } } }, '0'],
      ]);
      await expect(client().createMailbox('New')).resolves.toMatchObject({ id: 'created-folder', name: 'New' });
    });

    it('rejects a missing call response instead of accepting an unrelated created ID', async () => {
      mockReply(id => [['Mailbox/set', { created: { [id]: { id: 'unrelated-folder' } } }, 'other-call']]);
      await expect(client().createMailbox('New')).rejects.toThrow('Create mailbox failed: no response');
    });

    it('reports a per-record refusal in the words of the server, with its JMAP type and properties', async () => {
      mockReply(id => [['Mailbox/set', { notCreated: { [id]: {
        type: 'invalidProperties', properties: ['name', 'parentId'], description: 'This parent cannot contain that name',
      } } }, '0']]);
      await expect(client().createMailbox('New', 'parent', 'shared')).rejects.toMatchObject({
        message: 'This parent cannot contain that name', jmapType: 'invalidProperties', jmapProperties: ['name', 'parentId'],
      });
    });

    it('keeps the existing fallback for an untyped per-record refusal', async () => {
      mockReply(id => [['Mailbox/set', { notCreated: { [id]: {} } }, '0']]);
      await expect(client().createMailbox('New')).rejects.toThrow('Failed to create mailbox: unknown error');
    });

    it('creates a subscribed personal root and returns its confirmed metadata', async () => {
      const fetch = mockReply(id => [['Mailbox/set', { created: { [id]: { id: 'created-folder' } } }, '0']]);
      await expect(client().createMailbox('New')).resolves.toMatchObject({
        id: 'created-folder', name: 'New', parentId: undefined, role: undefined,
        isSubscribed: true, accountId: 'own', accountName: 'Personal', isShared: false,
        totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0][0]).toBe('https://mail.example.test/jmap');
      const calls = JSON.parse(fetch.mock.calls[0][1]!.body as string).methodCalls;
      expect(calls).toEqual([['Mailbox/set', { accountId: 'own', create: {
        [Object.keys(calls[0][1].create)[0]]: { name: 'New', isSubscribed: true },
      } }, '0']]);
    });

    it('preserves an explicit owner account, parent and optional role', async () => {
      const fetch = mockReply(id => [['Mailbox/set', { created: { [id]: { id: 'shared-child' } } }, '0']]);
      await expect(client().createMailbox('Archive', 'parent', 'shared', { role: 'archive' })).resolves.toMatchObject({
        id: 'shared-child', name: 'Archive', parentId: 'parent', role: 'archive',
        isSubscribed: true, accountId: 'shared', accountName: 'Team', isShared: true,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      const calls = JSON.parse(fetch.mock.calls[0][1]!.body as string).methodCalls;
      expect(calls[0][1].accountId).toBe('shared');
      expect(Object.values(calls[0][1].create)).toEqual([
        { name: 'Archive', isSubscribed: true, parentId: 'parent', role: 'archive' },
      ]);
    });

    it.each([false, true])('keeps the missing-created-ID guard (record present: %s)', async recordPresent => {
      mockReply(id => [['Mailbox/set', recordPresent ? { created: { [id]: {} } } : {}, '0']]);
      await expect(client().createMailbox('New')).rejects.toThrow('Failed to create mailbox: no ID returned');
    });
  });
});

describe('deleteMailbox', () => {
  function client() {
    const c = new JMAPClient('https://mail.example.test', 'a@example.test', 'synthetic');
    Object.assign(c, { apiUrl: 'https://mail.example.test/jmap', accountId: 'own' });
    return c;
  }

  // Keep delete/request/HTTP parsing real, as in the creation regression tests.
  function mockReply(method: string, result: Record<string, unknown>) {
    return vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      sessionState: 'session-1', methodResponses: [[method, result, '0']],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
  }

  afterEach(() => vi.restoreAllMocks());

  describe('deleteMailbox refusal handling', () => {
    it('preserves per-record descriptions, types and properties', async () => {
      mockReply('Mailbox/set', { notDestroyed: { folder: {
        type: 'invalidProperties', description: 'Server record diagnostic', properties: ['id'],
      } } });
      await expect(client().deleteMailbox('folder')).rejects.toMatchObject({
        message: 'Server record diagnostic', jmapType: 'invalidProperties', jmapProperties: ['id'],
      });
    });

    it('preserves the untyped per-record fallback', async () => {
      mockReply('Mailbox/set', { notDestroyed: { folder: {} } });
      await expect(client().deleteMailbox('folder')).rejects.toThrow('Failed to delete mailbox: unknown error');
    });

    it.each([
      { accountId: undefined, options: undefined, expected: { accountId: 'own', destroy: ['folder'] } },
      { accountId: 'owner', options: undefined, expected: { accountId: 'owner', destroy: ['folder'] } },
      { accountId: 'owner', options: { removeEmails: true }, expected: { accountId: 'owner', destroy: ['folder'], onDestroyRemoveEmails: true } },
      { accountId: undefined, options: { removeEmails: false }, expected: { accountId: 'own', destroy: ['folder'] } },
    ])('preserves confirmed deletion arguments: $expected', async ({ accountId, options, expected }) => {
      // The option control checks serialization only; no real folder or contents.
      const fetch = mockReply('Mailbox/set', { accountId: expected.accountId, oldState: 's0', newState: 's1', destroyed: ['folder'] });
      await expect(client().deleteMailbox('folder', accountId, options)).resolves.toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0][0]).toBe('https://mail.example.test/jmap');
      expect(JSON.parse(fetch.mock.calls[0][1]!.body as string).methodCalls).toEqual([
        ['Mailbox/set', expected, '0'],
      ]);
    });
  });
});

describe('updateMailbox', () => {
  // A single-folder update is shared by rename, role assignment, reordering
  // and moving a folder. Exercise its real HTTP-200 protocol path.

  function client() {
    const c = new JMAPClient('https://mail.example.test', 'a@example.test', 'fake');
    Object.assign(c, { apiUrl: 'https://mail.example.test/jmap', accountId: 'own' });
    return c;
  }
  function answer(method: string, result: Record<string, unknown>) {
    return new Response(JSON.stringify({ sessionState: 'session-1', methodResponses: [[method, result, '0']] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }
  afterEach(() => vi.restoreAllMocks());

  describe('updateMailbox confirms protocol success', () => {
    it('rejects a method refusal and retains its JMAP type', async () => {
      const patch = { parentId: 'parent' };
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(answer('error', { type: 'forbidden', description: 'Not allowed' }));
      await expect(client().updateMailbox('folder', patch, 'shared')).rejects.toMatchObject({ message: expect.stringContaining('Not allowed'), jmapType: 'forbidden' });
      expect(JSON.parse(fetch.mock.calls[0][1]!.body as string).methodCalls).toEqual([
        ['Mailbox/set', { accountId: 'shared', update: { folder: patch } }, '0'],
      ]);
    });
    it('resolves a confirmed update in the own account when no account is given', async () => {
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(answer('Mailbox/set', { accountId: 'own', oldState: 's0', newState: 's1', updated: { folder: null } }));
      await expect(client().updateMailbox('folder', { name: 'Renamed' })).resolves.toBeUndefined();
      expect(JSON.parse(fetch.mock.calls[0][1]!.body as string).methodCalls[0][1].accountId).toBe('own');
    });
  });
});

describe('updateMailboxes', () => {
  // #1173: moving many folders at once goes through one Mailbox/set per
  // maxObjectsInSet chunk, and a refused folder doesn't fail the others.

  function makeSession(maxObjectsInSet?: number) {
    return {
      capabilities: { 'urn:ietf:params:jmap:core': maxObjectsInSet ? { maxObjectsInSet } : {} },
      accounts: { 'acct-1': { name: 'test', isPersonal: true, accountCapabilities: {} } },
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'acct-1' },
      apiUrl: 'https://mail.example.com/jmap/api',
      downloadUrl: 'https://mail.example.com/jmap/download/{accountId}/{blobId}/{name}',
      uploadUrl: 'https://mail.example.com/jmap/upload/{accountId}/',
      eventSourceUrl: 'https://mail.example.com/jmap/eventsource',
    };
  }

  function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  describe('JMAPClient.updateMailboxes', () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      fetchSpy = vi.spyOn(globalThis, 'fetch');
    });

    afterEach(() => {
      fetchSpy.mockRestore();
    });

    async function connectedClient(maxObjectsInSet?: number): Promise<JMAPClient> {
      fetchSpy.mockResolvedValueOnce(jsonResponse(makeSession(maxObjectsInSet)));
      const client = JMAPClient.withBearer('https://mail.example.com', 'token123', 'user@test.com');
      await client.connect();
      fetchSpy.mockReset();
      return client;
    }

    const sentUpdates = (): Record<string, unknown>[] => fetchSpy.mock.calls.map((call: unknown[]) => {
      const init = call[1] as RequestInit;
      const [name, args] = JSON.parse(init.body as string).methodCalls[0];
      expect(name).toBe('Mailbox/set');
      return args.update as Record<string, unknown>;
    });

    it('sends every update in one Mailbox/set and returns the refused ids', async () => {
      const client = await connectedClient();
      fetchSpy.mockResolvedValueOnce(jsonResponse({
        methodResponses: [
          ['Mailbox/set', { updated: { a: null, c: null }, notUpdated: { b: { type: 'invalidProperties' } } }, '0'],
        ],
      }));

      const failed = await client.updateMailboxes({
        a: { parentId: 'old' },
        b: { parentId: 'old' },
        c: { parentId: 'old' },
      });

      expect(failed).toEqual({ b: 'invalidProperties' });
      expect(sentUpdates()).toEqual([
        { a: { parentId: 'old' }, b: { parentId: 'old' }, c: { parentId: 'old' } },
      ]);
    });

    it('splits the updates by maxObjectsInSet', async () => {
      const client = await connectedClient(2);
      fetchSpy.mockImplementation(async () => jsonResponse({
        methodResponses: [['Mailbox/set', { updated: {} }, '0']],
      }));

      const failed = await client.updateMailboxes({
        a: { parentId: null },
        b: { parentId: null },
        c: { parentId: null },
      });

      expect(failed).toEqual({});
      expect(sentUpdates().map(u => Object.keys(u))).toEqual([['a', 'b'], ['c']]);
    });
  });
});
