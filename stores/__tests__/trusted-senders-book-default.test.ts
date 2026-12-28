import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrateSettings } from '../settings-migrations';
import { useAccountStore } from '../account-store';
import { useAuthStore } from '../auth-store';
import { settleSettingsLoad, writeSettingsOwner } from '../settings-owner';
import { useSettingsStore } from '../settings-store';
import { TRUSTED_SENDERS_BOOK_NAME, useContactStore } from '../contact-store';
import type { ContactCard } from '@/lib/jmap/types';

// "Keep the list in your address book" is on by default. Existing users who
// never chose get it on; an Off they chose stays. Turning it on files the
// list kept on the device into the book, once, and a server without address
// books keeps the list on the device without complaint.

const migrate = (state: Record<string, unknown>, version: number) =>
  migrateSettings(state, version) as unknown as Record<string, unknown>;

const card = (id: string, address: string, books: Record<string, boolean> = { book: true }): ContactCard =>
  ({ id, addressBookIds: books, emails: { e0: { address } } }) as unknown as ContactCard;

/** A JMAP server with one trusted senders book whose cards are kept in memory. */
function makeServer(initial: ContactCard[] = [], overrides: Record<string, unknown> = {}) {
  let cards = [...initial];
  let next = 0;
  const client = {
    supportsContacts: () => true,
    getAddressBooks: vi.fn(async () => [{ id: 'book', name: TRUSTED_SENDERS_BOOK_NAME }]),
    createAddressBook: vi.fn(),
    getContacts: vi.fn(async () => cards.map((c) => ({ ...c }))),
    createContact: vi.fn(async (c: Partial<ContactCard>) => {
      const created = { ...c, id: `new-${next++}` } as ContactCard;
      cards.push(created);
      return created;
    }),
    updateContact: vi.fn(),
    deleteContact: vi.fn(async (id: string) => {
      cards = cards.filter((c) => c.id !== id);
    }),
    deleteAddressBook: vi.fn(),
    ...overrides,
  };
  return { client, cards: () => cards };
}

function addressesIn(cards: ContactCard[]): string[] {
  return cards.flatMap((c) => Object.values(c.emails ?? {}).map((e) => e.address)).sort();
}

const resetBookCache = () =>
  useContactStore.setState({
    trustedSenderEmails: [],
    trustedSendersBookId: null,
    trustedSendersLoaded: false,
    trustedSendersLoading: false,
    trustedSendersBookUnavailable: false,
  });

beforeEach(() => {
  useSettingsStore.getState().resetToDefaults();
  resetBookCache();
});

describe('default and migration', () => {
  it('turns on for an existing store that never chose', () => {
    // Off was the default before July 2026, "not decided" (null) since.
    expect(migrate({ trustedSendersAddressBook: false, explicitSettings: [] }, 13).trustedSendersAddressBook).toBe(true);
    expect(migrate({ trustedSendersAddressBook: null, explicitSettings: [] }, 13).trustedSendersAddressBook).toBe(true);
    const old = migrate({ trustedSendersAddressBook: false }, 7);
    expect(old.trustedSendersAddressBook).toBe(true);
    expect(old.explicitSettings).not.toContain('trustedSendersAddressBook');
  });

  it('keeps Off that the user chose', () => {
    const out = migrate({ trustedSendersAddressBook: false, explicitSettings: ['trustedSendersAddressBook'] }, 13);
    expect(out.trustedSendersAddressBook).toBe(false);

    // The switch records the choice, so the stored state keeps it.
    useSettingsStore.getState().updateSetting('trustedSendersAddressBook', false);
    const stored = JSON.parse(JSON.stringify(useSettingsStore.getState())) as Record<string, unknown>;
    expect(migrate(stored, 13).trustedSendersAddressBook).toBe(false);
  });

  it("doesn't let an older device's server copy switch it back off", () => {
    const store = useSettingsStore.getState();
    expect(store.importSettings(JSON.stringify({ trustedSendersAddressBook: false, explicitSettings: [] }))).toBe(true);
    expect(useSettingsStore.getState().trustedSendersAddressBook).toBe(true);

    expect(store.importSettings(JSON.stringify({ trustedSendersAddressBook: false, explicitSettings: ['trustedSendersAddressBook'] }))).toBe(true);
    expect(useSettingsStore.getState().trustedSendersAddressBook).toBe(false);
  });

});

describe('filing the list kept on the device', () => {
  it('moves it into the book once, without duplicates', async () => {
    useSettingsStore.setState({ trustedSenders: ['a@example.org', 'b@example.org', 'c@example.org'] });
    const server = makeServer([card('c1', 'b@example.org')]);

    await useContactStore.getState().loadTrustedSendersBook(server.client as never);

    expect(server.client.createContact).toHaveBeenCalledTimes(2);
    expect(addressesIn(server.cards())).toEqual(['a@example.org', 'b@example.org', 'c@example.org']);
    expect(useContactStore.getState().trustedSenderEmails.sort()).toEqual(['a@example.org', 'b@example.org', 'c@example.org']);
    expect(useSettingsStore.getState().trustedSenders).toEqual([]);

    // The next start, or another device whose list synced before it was
    // cleared, finds nothing to file.
    resetBookCache();
    useSettingsStore.setState({ trustedSenders: ['a@example.org', 'c@example.org'] });
    await useContactStore.getState().loadTrustedSendersBook(server.client as never);
    expect(server.client.createContact).toHaveBeenCalledTimes(2);
    expect(addressesIn(server.cards())).toEqual(['a@example.org', 'b@example.org', 'c@example.org']);
    expect(useSettingsStore.getState().trustedSenders).toEqual([]);
  });

  it('removes the second card two devices filed at the same moment, the same one everywhere', async () => {
    const server = makeServer([card('x2', 'a@example.org'), card('x1', 'a@example.org'), card('x3', 'a@example.org', { book: true, personal: true })]);

    await useContactStore.getState().loadTrustedSendersBook(server.client as never);

    expect(server.client.deleteContact).toHaveBeenCalledTimes(1);
    expect(server.client.deleteContact).toHaveBeenCalledWith('x2');
    expect(server.cards().map((c) => c.id).sort()).toEqual(['x1', 'x3']);
  });

  it('keeps a sender on the device when the server refuses its card', async () => {
    useSettingsStore.setState({ trustedSenders: ['a@example.org', 'b@example.org'] });
    const server = makeServer([]);
    server.client.createContact.mockImplementationOnce(async () => { throw new Error('forbidden'); });

    await useContactStore.getState().loadTrustedSendersBook(server.client as never);

    expect(useSettingsStore.getState().trustedSenders).toEqual(['a@example.org']);
  });

  it('leaves the list alone while the setting is off', async () => {
    useSettingsStore.setState({ trustedSendersAddressBook: false, trustedSenders: ['a@example.org'] });
    const server = makeServer([]);

    await useContactStore.getState().loadTrustedSendersBook(server.client as never);

    expect(server.client.createContact).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().trustedSenders).toEqual(['a@example.org']);
  });
});

// Settings are one list per browser: with sync they are swapped for the
// account's own after a switch, without it every account shares them.
describe('filing the list with several accounts signed in', () => {
  const signedIn = (activeAccountId: string, ...ids: string[]) =>
    useAccountStore.setState({ activeAccountId, accounts: ids.map((id) => ({ id })) as never });
  const loadBook = (server: ReturnType<typeof makeServer>) => useContactStore.getState().loadTrustedSendersBook(server.client as never);

  beforeEach(() => {
    writeSettingsOwner(null);
    useSettingsStore.setState({ trustedSenders: ['both@example.org', 'mine@example.org'] });
  });
  afterEach(() => {
    useAuthStore.setState({ client: null });
    useAccountStore.setState({ activeAccountId: null, accounts: [] });
    writeSettingsOwner(null);
  });

  it('waits for the settings of the account on screen, then files its list', async () => {
    signedIn('sync-b', 'sync-a', 'sync-b');
    writeSettingsOwner('sync-a');
    const server = makeServer([card('c1', 'both@example.org')]);
    useAuthStore.setState({ client: server.client as never });
    await loadBook(server);
    expect(server.client.createContact).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().trustedSenders).toEqual(['both@example.org', 'mine@example.org']);

    writeSettingsOwner('sync-b');
    useSettingsStore.setState({ trustedSenders: ['b@example.org'] });
    settleSettingsLoad('sync-b', 'copy');
    await vi.waitFor(() => expect(useSettingsStore.getState().trustedSenders).toEqual([]));
    expect(addressesIn(server.cards())).toEqual(['b@example.org', 'both@example.org']);
  });

  it('leaves another account\'s settings alone, also when it was loaded before', async () => {
    signedIn('seen-b', 'seen-a', 'seen-b');
    settleSettingsLoad('seen-b', 'copy');
    writeSettingsOwner('seen-a');
    const server = makeServer();
    await loadBook(server);
    expect(server.client.createContact).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().trustedSenders).toHaveLength(2);
  });

  it('keeps a list that several accounts share on the device', async () => {
    signedIn('off-b', 'off-a', 'off-b');
    const server = makeServer([card('c1', 'both@example.org')]);
    await loadBook(server);
    expect(server.client.createContact).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().trustedSenders).toEqual(['both@example.org', 'mine@example.org']);

    signedIn('off-b', 'off-b');
    await loadBook(server);
    expect(addressesIn(server.cards())).toEqual(['both@example.org', 'mine@example.org']);
    expect(useSettingsStore.getState().trustedSenders).toEqual([]);
  });

  it('keeps a sender trusted from an open message of an account without address books', async () => {
    signedIn('off-b', 'off-a', 'off-b');
    useAuthStore.setState({ client: makeServer().client as never });
    const other = makeServer([], { supportsContacts: () => false });
    await useContactStore.getState().addToTrustedSendersBook(other.client as never, 'new@example.org');
    expect(useSettingsStore.getState().trustedSenders).toContain('new@example.org');

    writeSettingsOwner('off-b');
    await expect(useContactStore.getState().addToTrustedSendersBook(other.client as never, 'late@example.org')).rejects.toThrow(/Switch to it/);
    expect(useSettingsStore.getState().trustedSenders).not.toContain('late@example.org');
  });
});

// A card someone filled in or filed in the book holds more than the trust.
describe('cards that hold more than an address', () => {
  const full = (id: string, address: string, books: Record<string, boolean> = { book: true }) =>
    ({ ...card(id, address, books), phones: { p: { number: '+49 30 1' } } }) as ContactCard;
  const makeBooks = () => ({
    getAddressBooks: vi.fn(async () => [
      { id: 'book', name: TRUSTED_SENDERS_BOOK_NAME }, { id: 'other', name: 'Other' }, { id: 'home', name: 'Contacts', isDefault: true },
    ]),
  });
  const remove = (server: ReturnType<typeof makeServer>, email: string) =>
    useContactStore.getState().removeFromTrustedSendersBook(server.client as never, email);

  it('keeps one that shares its address with another card when the book loads', async () => {
    const server = makeServer([card('c1', 'a@example.org'), full('c2', 'a@example.org')]);
    await useContactStore.getState().loadTrustedSendersBook(server.client as never);
    expect(server.client.deleteContact).not.toHaveBeenCalled();
  });

  it('moves one out of a second trusted senders book', async () => {
    const books: Record<string, ContactCard[]> = { book: [card('c1', 'a@example.org')], book2: [full('c2', 'a@example.org', { book2: true })] };
    const server = makeServer([], {
      getAddressBooks: vi.fn(async () => Object.keys(books).map((id) => ({ id, name: TRUSTED_SENDERS_BOOK_NAME }))),
      getContacts: vi.fn(async (id: string) => books[id]),
    });
    await useContactStore.getState().loadTrustedSendersBook(server.client as never);
    expect(server.client.deleteContact).not.toHaveBeenCalled();
    expect(server.client.updateContact).toHaveBeenCalledWith('c2', { addressBookIds: { book: true } });
  });

  it('files it in the default or its other book when the sender is taken off the list', async () => {
    const server = makeServer([
      full('c1', 'a@example.org'), card('c2', 'a@example.org', { book: true, other: true }), card('c3', 'a@example.org'), card('c4', 'b@example.org'),
    ], makeBooks());
    useContactStore.setState({ trustedSendersBookId: 'book', trustedSenderEmails: ['a@example.org', 'b@example.org'] });

    await remove(server, 'a@example.org');

    expect(server.client.updateContact.mock.calls).toEqual([
      ['c1', { addressBookIds: { home: true } }], ['c2', { addressBookIds: { other: true } }],
    ]);
    expect(server.client.deleteContact.mock.calls).toEqual([['c3']]);
    expect(useContactStore.getState().trustedSenderEmails).toEqual(['b@example.org']);
  });

  it('files it among the collected addresses only when there is no other book', async () => {
    const collected = { id: 'collected', name: 'Collected Addresses' };
    const trusted = { id: 'book', name: TRUSTED_SENDERS_BOOK_NAME };
    for (const [books, home] of [[[collected, trusted, { id: 'work', name: 'Work' }], 'work'], [[collected, trusted], 'collected']] as const) {
      const server = makeServer([full('c1', 'a@example.org')], { getAddressBooks: vi.fn(async () => books) });
      useContactStore.setState({ trustedSendersBookId: 'book', trustedSenderEmails: ['a@example.org'] });
      await remove(server, 'a@example.org');
      expect(server.client.updateContact.mock.calls).toEqual([['c1', { addressBookIds: { [home]: true } }]]);
    }
  });

  it('moves a card without an address out of a second trusted senders book', async () => {
    const books: Record<string, ContactCard[]> = { book: [], book2: [{ id: 'c2', name: { full: 'Anna' }, addressBookIds: { book2: true } } as unknown as ContactCard] };
    const server = makeServer([], {
      getAddressBooks: vi.fn(async () => Object.keys(books).map((id) => ({ id, name: TRUSTED_SENDERS_BOOK_NAME }))),
      getContacts: vi.fn(async (id: string) => books[id]),
    });
    await useContactStore.getState().loadTrustedSendersBook(server.client as never);
    expect(server.client.deleteContact).not.toHaveBeenCalled();
    expect(server.client.updateContact).toHaveBeenCalledWith('c2', { addressBookIds: { book: true } });
  });

  it('keeps the sender on the list when the book cannot be read', async () => {
    const server = makeServer([], {
      getContacts: vi.fn(async (_id: string, options?: { throwOnError?: boolean }) => {
        if (options?.throwOnError) throw new Error('offline');
        return [];
      }),
    });
    useContactStore.setState({ trustedSendersBookId: 'book', trustedSenderEmails: ['a@example.org'] });
    await expect(remove(server, 'a@example.org')).rejects.toThrow('offline');
    expect(useContactStore.getState().trustedSenderEmails).toEqual(['a@example.org']);
  });
});

it('makes no second card for a sender the book turns out to hold', async () => {
  const server = makeServer([card('c1', 'a@example.org')]);
  await useContactStore.getState().addToTrustedSendersBook(server.client as never, 'a@example.org');
  expect(server.client.createContact).not.toHaveBeenCalled();
});

describe('a server without address books', () => {
  it('keeps the list on the device without asking the server', async () => {
    useSettingsStore.setState({ trustedSenders: ['a@example.org'] });
    const server = makeServer([], { supportsContacts: () => false });

    await useContactStore.getState().loadTrustedSendersBook(server.client as never);
    await useContactStore.getState().addToTrustedSendersBook(server.client as never, 'New <b@example.org>');

    expect(server.client.getAddressBooks).not.toHaveBeenCalled();
    expect(useContactStore.getState().trustedSendersBookUnavailable).toBe(true);
    expect(useSettingsStore.getState().trustedSenders).toEqual(['a@example.org', 'b@example.org']);
  });

  it('keeps it on the device when the book cannot be created', async () => {
    const server = makeServer([], {
      getAddressBooks: vi.fn(async () => []),
      createAddressBook: vi.fn(async () => { throw new Error('forbidden'); }),
    });

    await expect(useContactStore.getState().addToTrustedSendersBook(server.client as never, 'b@example.org')).resolves.toBeUndefined();

    expect(useContactStore.getState().trustedSendersBookUnavailable).toBe(true);
    expect(useSettingsStore.getState().trustedSenders).toEqual(['b@example.org']);
  });

  it('takes a sender off the device list when there is no book', async () => {
    useSettingsStore.setState({ trustedSenders: ['a@example.org'] });
    useContactStore.setState({ trustedSendersBookUnavailable: true, trustedSendersLoaded: true });

    await useContactStore.getState().removeFromTrustedSendersBook(makeServer().client as never, 'a@example.org');

    expect(useSettingsStore.getState().trustedSenders).toEqual([]);
  });
});
