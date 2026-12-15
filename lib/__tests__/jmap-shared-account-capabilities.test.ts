import { describe, it, expect, vi, afterEach } from 'vitest';
import { JMAPClient } from '../jmap/client';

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
  // calendar and a mail folder, then refuses the account for them: 0.16 with
  // `forbidden`, 1.0 with `accountNotSupportedByMethod`.
  const SERVERS = [
    ['Stalwart 0.16', { type: 'forbidden', description: 'You do not have access to account d' }],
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
