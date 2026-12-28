import { describe, it, expect, vi, beforeEach } from 'vitest';
import { JMAPClient } from '../jmap/client';
import { jmapErrorProperties, jmapErrorType } from '../jmap/core/errors';
import { mockFetch, mockFetchOnce } from './helpers/jmap-server';
import { skipNetworkRetryPause } from './helpers/network-retry';

skipNetworkRetryPause();

const mockContact = {
  id: 'contact-1',
  addressBookIds: { 'ab-1': true },
  name: { components: [{ kind: 'given' as const, value: 'John' }, { kind: 'surname' as const, value: 'Doe' }], isOrdered: true },
  emails: { e0: { address: 'john@example.com' } },
};

const mockAddressBook = {
  id: 'ab-1',
  name: 'Default',
  isDefault: true,
};

function createClient(): JMAPClient {
  const client = new JMAPClient('https://jmap.example.com', 'user', 'pass');
  Object.assign(client, {
    apiUrl: 'https://jmap.example.com/api',
    accountId: 'account-1',
  });
  return client;
}

describe('JMAPClient contact methods', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('supportsContacts', () => {
    it('should return false when no session has been loaded', () => {
      const client = createClient();
      Object.assign(client, { capabilities: undefined, accounts: {} });
      expect(client.supportsContacts()).toBe(false);
    });
  });

  it('requires a state for a contact read used to edit the card', async () => {
    const client = createClient();
    mockFetch({ methodResponses: [['ContactCard/get', { list: [mockContact] }, '0']] });
    await expect(client.getContactWithState(mockContact.id)).rejects.toThrow();
  });

  describe('getAddressBooks', () => {
    it('should return empty array when list is missing', async () => {
      const client = createClient();
      mockFetch({
        methodResponses: [['AddressBook/get', {}, '0']],
      });

      const result = await client.getAddressBooks();
      expect(result).toEqual([]);
    });

    it('should throw on network error when throwOnError is set', async () => {
      const client = createClient();
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network error'));

      await expect(client.getAddressBooks({ throwOnError: true })).rejects.toThrow('Network error');
    });

    it('should throw on a JMAP method error when throwOnError is set', async () => {
      const client = createClient();
      mockFetch({
        methodResponses: [['error', { type: 'serverFail', description: 'Too many requests' }, '0']],
      });

      await expect(client.getAddressBooks({ throwOnError: true })).rejects.toThrow('Too many requests');
    });

    it('should still resolve to an empty list for a genuinely empty account', async () => {
      const client = createClient();
      mockFetch({
        methodResponses: [['AddressBook/get', { list: [] }, '0']],
      });

      await expect(client.getAddressBooks({ throwOnError: true })).resolves.toEqual([]);
    });
  });

  describe('setDefaultAddressBook', () => {
    it('should target a shared account when one is given', async () => {
      const client = createClient();
      const spy = mockFetch({
        methodResponses: [['AddressBook/set', { updated: null }, '0']],
      });

      await client.setDefaultAddressBook('ab-2', 'account-2');

      const body = JSON.parse((spy.mock.calls[0][1] as RequestInit).body as string);
      expect(body.methodCalls[0][1].accountId).toBe('account-2');
    });
  });

  describe('updateAddressBook', () => {
    it('should drop isDefault, which AddressBook/set rejects as read-only', async () => {
      const client = createClient();
      const spy = mockFetch({
        methodResponses: [['AddressBook/set', { updated: { 'ab-1': null } }, '0']],
      });

      await client.updateAddressBook('ab-1', { name: 'Work', isDefault: true });

      const body = JSON.parse((spy.mock.calls[0][1] as RequestInit).body as string);
      expect(body.methodCalls[0][1].update['ab-1']).toEqual({ name: 'Work' });
    });
  });

  describe('getContacts', () => {
    it('should not include filter when no addressBookId', async () => {
      const client = createClient();
      const fetchSpy = mockFetch({
        methodResponses: [
          ['ContactCard/query', { ids: [] }, '0'],
          ['ContactCard/get', { list: [] }, '1'],
        ],
      });

      await client.getContacts();

      const body = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string);
      expect(body.methodCalls[0][1].filter).toBeUndefined();
    });

    it('should return empty array for unexpected response to the card request', async () => {
      const client = createClient();
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      mockFetchOnce(fetchSpy, { methodResponses: [['ContactCard/query', { ids: ['contact-1'] }, '0']] });
      mockFetchOnce(fetchSpy, { methodResponses: [['SomethingElse', { list: [mockContact] }, '0']] });

      await expect(client.getContacts(undefined, { throwOnError: true })).resolves.toEqual([]);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
  });

  // A server may answer with fewer ids than asked for (RFC 8620 5.5).
  describe.each([true, false])('getContacts from a server with small query pages (batch: %s)', (batch) => {
    it('goes on until it has every card', async () => {
      const client = createClient();
      const all = ['c1', 'c2', 'c3', 'c4', 'c5'];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        let page: string[] = [];
        const { methodCalls } = JSON.parse((init as RequestInit).body as string) as { methodCalls: [string, { position?: number; ids?: string[]; calculateTotal?: boolean }, string][] };
        const methodResponses = methodCalls.map(([name, args, id]) => {
          if (name === 'ContactCard/get') return [name, { list: (args.ids ?? page).map((card) => ({ id: card })) }, id];
          page = all.slice(args.position ?? 0, (args.position ?? 0) + 2);
          return [name, { ids: page, ...(args.calculateTotal ? { total: all.length } : {}) }, id];
        });
        return new Response(JSON.stringify({ methodResponses }), { status: 200 });
      });

      const cards = await client.getContacts(undefined, { throwOnError: true, batch });

      expect(cards.map((c) => c.id)).toEqual(all);
    });
  });

  describe('getContact', () => {
    it('should return null when contact not found', async () => {
      const client = createClient();
      mockFetch({
        methodResponses: [['ContactCard/get', { list: [] }, '0']],
      });

      const result = await client.getContact('nonexistent');
      expect(result).toBeNull();
    });
  });

  describe('createContact', () => {
    it('returns the sent card under its new id when it cannot be read back', async () => {
      const client = createClient();
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      mockFetchOnce(fetchSpy, {
        methodResponses: [['ContactCard/set', { created: { 'new-contact': { id: 'new-id' } } }, '0']],
      });
      fetchSpy.mockRejectedValue(new TypeError('Failed to fetch'));

      const result = await client.createContact({ uid: 'urn:uuid:1', name: mockContact.name, addressBookIds: { 'ab-1': true } });
      expect(result).toMatchObject({ id: 'new-id', uid: 'urn:uuid:1', name: mockContact.name, addressBookIds: { 'ab-1': true } });
    });

    it('should skip getAddressBooks when addressBookIds provided', async () => {
      const client = createClient();
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      // 1: ContactCard/set (no getAddressBooks needed)
      mockFetchOnce(fetchSpy, {
        methodResponses: [['ContactCard/set', { created: { 'new-contact': { id: 'new-id' } } }, '0']],
      });
      // 2: getContact refetch
      mockFetchOnce(fetchSpy, {
        methodResponses: [['ContactCard/get', { list: [{ ...mockContact, id: 'new-id' }] }, '0']],
      });

      const result = await client.createContact({
        name: mockContact.name,
        addressBookIds: { 'ab-1': true },
      });
      expect(result.id).toBe('new-id');
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it('names the type and version of the card, which a strict server requires (#2484)', async () => {
      const client = createClient();
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      mockFetchOnce(fetchSpy, {
        methodResponses: [['ContactCard/set', { created: { 'new-contact': { id: 'new-id' } } }, '0']],
      });
      mockFetchOnce(fetchSpy, {
        methodResponses: [['ContactCard/get', { list: [{ ...mockContact, id: 'new-id' }] }, '0']],
      });

      await client.createContact({ name: mockContact.name, addressBookIds: { 'ab-1': true } });

      const setBody = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string);
      expect(setBody.methodCalls[0][1].create['new-contact']).toMatchObject({ '@type': 'Card', version: '1.0' });
    });

    it('should generate a urn:uuid uid when none is provided (#644)', async () => {
      const client = createClient();
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      mockFetchOnce(fetchSpy, {
        methodResponses: [['ContactCard/set', { created: { 'new-contact': { id: 'new-id' } } }, '0']],
      });
      mockFetchOnce(fetchSpy, {
        methodResponses: [['ContactCard/get', { list: [{ ...mockContact, id: 'new-id' }] }, '0']],
      });

      await client.createContact({
        emails: { email: { address: 'trusted@example.com' } },
        addressBookIds: { 'ab-1': true },
      });

      const setBody = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string);
      const created = setBody.methodCalls[0][1].create['new-contact'];
      expect(created.uid).toMatch(/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    });

    it('should preserve a caller-provided uid', async () => {
      const client = createClient();
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      mockFetchOnce(fetchSpy, {
        methodResponses: [['ContactCard/set', { created: { 'new-contact': { id: 'new-id' } } }, '0']],
      });
      mockFetchOnce(fetchSpy, {
        methodResponses: [['ContactCard/get', { list: [{ ...mockContact, id: 'new-id' }] }, '0']],
      });

      await client.createContact({
        uid: 'urn:uuid:12345678-1234-1234-1234-123456789abc',
        addressBookIds: { 'ab-1': true },
      });

      const setBody = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string);
      const created = setBody.methodCalls[0][1].create['new-contact'];
      expect(created.uid).toBe('urn:uuid:12345678-1234-1234-1234-123456789abc');
    });

    it('should throw when created id is missing', async () => {
      const client = createClient();
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      mockFetchOnce(fetchSpy, {
        methodResponses: [['AddressBook/get', { list: [mockAddressBook] }, '0']],
      });
      mockFetchOnce(fetchSpy, {
        methodResponses: [['ContactCard/set', { created: {} }, '0']],
      });

      await expect(client.createContact({ name: mockContact.name }))
        .rejects.toThrow('Failed to create contact');
    });
  });

  describe('updateContact', () => {
    it.each(['1.0', '0.16'] as const)('leaves a cleared id, uid and addressBookIds out of the update on Stalwart %s', async (version) => {
      const client = createClient();
      // What ContactCard/set answers to those keys set to null (1.0 contact/set.rs:
      // 229-249, 602-607, 669-671; 0.16.23 set.rs:187-199, 524-529, 591-593).
      const answer = (update: Record<string, unknown>) => {
        const refuse = (property: string, description: string) =>
          ({ notUpdated: { 'contact-1': { type: 'invalidProperties', properties: [property], description } } });
        if ('id' in update) return refuse('id', 'The id property is immutable.');
        if (update.addressBookIds === null) return refuse('addressBookIds', 'Invalid patch operation for addressBookIds.');
        // 0.16 takes a null uid and drops the card's UID without a word.
        if (update.uid === null && version === '1.0') return refuse('uid', 'You cannot change the UID of a contact.');
        return { updated: { 'contact-1': null } };
      };
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        const update = JSON.parse(String(init?.body)).methodCalls[0][1].update['contact-1'];
        const body = { methodResponses: [['ContactCard/set', answer(update), '0']] };
        return { ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(body)) } as Response;
      });

      // A plugin passes the card back with the keys it did not set.
      await client.updateContact('contact-1', {
        id: undefined, uid: undefined, addressBookIds: undefined, name: mockContact.name,
      } as never);

      const sent = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string).methodCalls[0][1].update['contact-1'];
      expect(sent).toEqual({ name: mockContact.name });
    });

    it('passes a Stalwart 1.0 blob photo through unchanged', async () => {
      const client = createClient();
      const fetchSpy = mockFetch({
        methodResponses: [['ContactCard/set', { updated: { 'contact-1': null } }, '0']],
      });
      const media = {
        photo: { kind: 'photo' as const, blobId: 'dbcX', mediaType: 'image/jpeg' },
        logo: { kind: 'logo' as const, blobId: 'dbcLogo', mediaType: 'image/png' },
      };

      await client.updateContact('contact-1', { media });

      const body = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string);
      expect(body.methodCalls[0][1].update['contact-1'].media).toEqual(media);
    });

    it('keeps the error type and properties when 0.16 refuses a blobId in media', async () => {
      const client = createClient();
      mockFetch({
        methodResponses: [['ContactCard/set', {
          notUpdated: { 'contact-1': { type: 'invalidProperties', properties: ['media'], description: 'blobIds in media is not supported.' } },
        }, '0']],
      });

      const error = await client.updateContact('contact-1', {
        media: { photo: { kind: 'photo', blobId: 'Gupload1', mediaType: 'image/jpeg' } },
      }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe('blobIds in media is not supported.');
      expect(jmapErrorType(error)).toBe('invalidProperties');
      expect(jmapErrorProperties(error)).toEqual(['media']);
    });
  });

  describe('supportsContactBlobMedia', () => {
    function withBlobCapability(client: JMAPClient, supportedTypeNames?: string[]) {
      Object.assign(client, {
        session: {
          primaryAccounts: { 'urn:ietf:params:jmap:contacts': 'account-1' },
          accounts: {
            'account-1': {
              name: 'test',
              isPersonal: true,
              accountCapabilities: supportedTypeNames
                ? { 'urn:ietf:params:jmap:blob': { supportedTypeNames, supportedDigestAlgorithms: ['sha'] } }
                : {},
            },
          },
        },
      });
    }

    it('is true on Stalwart 1.0, whose blob capability lists ContactCard', () => {
      const client = createClient();
      withBlobCapability(client, ['Email', 'Thread', 'SieveScript', 'CalendarEvent', 'ContactCard']);
      expect(client.supportsContactBlobMedia()).toBe(true);
      expect(client.supportsContactBlobMedia('account-1')).toBe(true);
    });

    it('is false on Stalwart 0.16, which lists only Email, Thread and SieveScript', () => {
      const client = createClient();
      withBlobCapability(client, ['Email', 'Thread', 'SieveScript']);
      expect(client.supportsContactBlobMedia()).toBe(false);
    });

    it('is false without the blob capability or for an unknown account', () => {
      const client = createClient();
      withBlobCapability(client);
      expect(client.supportsContactBlobMedia()).toBe(false);
      withBlobCapability(client, ['ContactCard']);
      expect(client.supportsContactBlobMedia('other')).toBe(false);
    });

    it('is false for an account that refused a blobId, for the rest of the session', () => {
      const client = createClient();
      withBlobCapability(client, ['ContactCard']);
      client.rejectContactBlobMedia('account-1');
      expect(client.supportsContactBlobMedia()).toBe(false);
    });
  });

  describe('searchContacts', () => {
    it('should AND quoted phrases and prefixes as separate text conditions', async () => {
      const client = createClient();
      const fetchSpy = mockFetch({
        methodResponses: [
          ['ContactCard/query', { ids: [] }, '0'],
          ['ContactCard/get', { list: [] }, '1'],
        ],
      });

      await client.searchContacts('"Anna Muster" firm*');

      const body = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string);
      expect(body.methodCalls[0][1].filter).toEqual({
        operator: 'AND',
        conditions: [{ text: '"Anna Muster"' }, { text: 'firm*' }],
      });
    });
  });
});
