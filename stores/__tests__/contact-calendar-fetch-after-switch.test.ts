import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TRUSTED_SENDERS_BOOK_NAME, useContactStore } from '@/stores/contact-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { useAuthStore } from '@/stores/auth-store';
import { clearAllStores, getRegisteredAccountStore, restoreAccount, snapshotAccount } from '@/lib/account-state-manager';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

// An account switch empties the account-scoped stores and bumps the store
// epoch (lib/account-state-manager.ts). The mail and filter stores drop a
// fetch that started before the switch (store-fetch-after-switch.test.ts);
// the contact and calendar stores did not, so a slow answer for account A
// became account B's contacts, address books, directory, calendars and
// events: shown in B's views, offered in B's autocomplete, acted on with B's
// client and A's ids.

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const RANGE = ['2026-10-19T00:00:00', '2026-10-26T00:00:00'] as const;

beforeEach(() => {
  clearAllStores();
  useAuthStore.setState({ activeAccountId: 'acct-A' });
});

describe('contact and calendar fetches that outlive an account switch', () => {
  it('leave B its own contacts, address books and directory', async () => {
    const gate = deferred<void>();
    const clientA = {
      getAllContacts: async () => { await gate.promise; return [{ id: 'ca', name: { full: 'A Person' } }]; },
      getAllAddressBooks: async () => { await gate.promise; return [{ id: 'ab-a', name: 'A book', accountId: 'A' }]; },
      supportsPrincipals: () => true,
      getPrincipals: async () => { await gate.promise; return [{ id: 'pa', name: 'A Principal', type: 'individual', email: 'a@a.example' }]; },
    };
    const store = useContactStore.getState();
    const inFlight = [
      store.fetchContacts(clientA as never),
      store.fetchAddressBooks(clientA as never),
      store.fetchDirectory(clientA as never),
      store.fetchAllAccountsContacts([{ client: clientA, localAccountId: 'acct-A' }] as never),
      store.fetchAllAccountsAddressBooks([{ client: clientA, localAccountId: 'acct-A' }] as never),
    ];

    // The switch: stores cleared, then B's data in place.
    clearAllStores();
    useAuthStore.setState({ activeAccountId: 'acct-B' });
    useContactStore.setState({
      contacts: [{ id: 'cb', name: { full: 'B Person' } }],
      addressBooks: [{ id: 'ab-b', name: 'B book', accountId: 'B' }],
      directoryPrincipals: [],
    } as never);

    gate.resolve();
    await Promise.all(inFlight);
    const after = useContactStore.getState();
    expect(after.contacts.map((c) => c.id)).toEqual(['cb']);
    expect(after.addressBooks.map((b) => b.id)).toEqual(['ab-b']);
    expect(after.directoryPrincipals).toEqual([]);
  });

  it('leave B its own calendars and events', async () => {
    const gate = deferred<void>();
    const clientA = {
      getAllCalendarsWithFailures: async () => {
        await gate.promise;
        return { calendars: [{ id: 'cal-a', name: 'A cal', accountId: 'A', isVisible: true }], failedAccountIds: [] };
      },
      queryAllCalendarEvents: async () => {
        await gate.promise;
        return [{ id: 'ev-a', calendarIds: { 'cal-a': true }, title: 'A event', start: '2026-10-20T10:00:00', duration: 'PT1H' }];
      },
      getPrincipals: async () => [],
      supportsPrincipals: () => false,
      getCalendarAccounts: () => [],
      getAccountId: () => 'A',
      getParticipantIdentities: async () => [],
    };
    const store = useCalendarStore.getState();
    const inFlight = [
      store.fetchCalendars(clientA as never),
      store.fetchEvents(clientA as never, ...RANGE),
      store.fetchAllAccountsCalendars([{ client: clientA, localAccountId: 'acct-A' }] as never),
      store.fetchAllAccountsEvents([{ client: clientA, localAccountId: 'acct-A' }] as never, ...RANGE),
    ];

    clearAllStores();
    useAuthStore.setState({ activeAccountId: 'acct-B' });
    useCalendarStore.setState({
      calendars: [{ id: 'cal-b', name: 'B cal', accountId: 'B', isVisible: true }],
      events: [{ id: 'ev-b', calendarIds: { 'cal-b': true }, title: 'B event', start: '2026-10-21T10:00:00', duration: 'PT1H' }],
    } as never);

    gate.resolve();
    await Promise.all(inFlight);
    const after = useCalendarStore.getState();
    expect(after.calendars.map((c) => c.id)).toEqual(['cal-b']);
    expect(after.events.map((e) => e.id)).toEqual(['ev-b']);
  });

  it('still store the answer when no switch happened', async () => {
    const client = {
      getAllContacts: async () => [{ id: 'c1', name: { full: 'Person' } }],
      getAllAddressBooks: async () => [{ id: 'ab', name: 'Book', accountId: 'A' }],
      getAllCalendarsWithFailures: async () => ({ calendars: [{ id: 'cal', name: 'Cal', accountId: 'A', isVisible: true }], failedAccountIds: [] }),
      queryAllCalendarEvents: async () => [{ id: 'ev', calendarIds: { cal: true }, title: 'Event', start: '2026-10-20T10:00:00', duration: 'PT1H' }],
      getParticipantIdentities: async () => [],
    };
    await useContactStore.getState().fetchContacts(client as never);
    await useContactStore.getState().fetchAddressBooks(client as never);
    await useCalendarStore.getState().fetchCalendars(client as never);
    await useCalendarStore.getState().fetchEvents(client as never, ...RANGE);
    expect(useContactStore.getState().contacts.map((c) => c.id)).toEqual(['c1']);
    expect(useContactStore.getState().addressBooks.map((b) => b.id)).toEqual(['ab']);
    expect(useCalendarStore.getState().calendars.map((c) => c.id)).toEqual(['cal']);
    expect(useCalendarStore.getState().events.map((e) => e.id)).toEqual(['ev']);
  });
});

describe('switching away and back', () => {
  it('keeps the directory for the composer, and the contacts count as loaded', () => {
    const colleague = { id: 'p1', name: 'Carol', email: 'carol@a.example' };
    useContactStore.setState({
      supportsSync: true, contactsLoaded: true, directoryPrincipals: [colleague], directoryStatus: 'ready',
    } as never);
    snapshotAccount('acct-A');
    clearAllStores();

    restoreAccount('acct-A');

    expect(useContactStore.getState().getAutocomplete('car').map((r) => r.email)).toEqual(['carol@a.example']);
    expect(useContactStore.getState().contactsLoaded).toBe(true);
  });

  it('loads the directory again when it was still loading', async () => {
    useContactStore.setState({ supportsSync: true, contactsLoaded: true, directoryStatus: 'loading' });
    snapshotAccount('acct-A');
    clearAllStores();
    const client = {
      supportsContacts: () => true, supportsPrincipals: () => true, supportsCalendars: () => false,
      getAllContacts: vi.fn(async () => []), getAllAddressBooks: async () => [], getPrincipals: vi.fn(async () => []),
    };

    restoreAccount('acct-A', client as never);

    expect(client.getAllContacts).toHaveBeenCalled();
    expect(useContactStore.getState().directoryStatus).toBe('loading');
  });

  it('keeps the task lists the account hid', () => {
    useCalendarStore.setState({ hiddenTaskListIds: ['list-chores'] });
    snapshotAccount('acct-A');
    clearAllStores();
    expect(useCalendarStore.getState().hiddenTaskListIds).toEqual([]);

    restoreAccount('acct-A');

    expect(useCalendarStore.getState().hiddenTaskListIds).toEqual(['list-chores']);
  });
});

// The trusted senders decide whose remote content loads, and the recent
// recipients who is suggested: both belong to one login.
describe('trusted senders and recent recipients across an account switch', () => {
  const card = (email: string) => ({ id: `card-${email}`, emails: { e: { address: email } } });
  const loginClient = (name: string, gate: Promise<void> = Promise.resolve()) => ({
    supportsContacts: () => true,
    supportsPrincipals: () => false,
    getAllContacts: async () => [],
    getAllAddressBooks: async () => [],
    getAddressBooks: vi.fn(async () => { await gate; return [{ id: `book-${name}`, name: TRUSTED_SENDERS_BOOK_NAME }]; }),
    getContacts: vi.fn(async () => [card(`trusted@${name}.example`)]),
    createContact: vi.fn(async () => { await gate; return {}; }),
    getSentRecipients: vi.fn(async () => { await gate; return [{ to: [{ name, email: `friend@${name}.example` }], cc: [] }]; }),
  });
  const load = (client: ReturnType<typeof loginClient>) => [
    useContactStore.getState().loadTrustedSendersBook(client as never),
    useContactStore.getState().loadRecentRecipients(client as never, 'sent'),
  ];
  const held = () => {
    const s = useContactStore.getState();
    return { trusted: s.trustedSenderEmails, book: s.trustedSendersBookId, recent: s.recentRecipients.map((r) => r.email) };
  };
  const ofB = { trusted: ['trusted@b.example'], book: 'book-b', recent: ['friend@b.example'] };

  it('are emptied by the switch and loaded for the next login', async () => {
    await Promise.all(load(loginClient('a')));
    expect(held().trusted).toEqual(['trusted@a.example']);
    clearAllStores();
    expect(held()).toEqual({ trusted: [], book: null, recent: [] });
    expect(useContactStore.getState()).toMatchObject({ trustedSendersLoaded: false, trustedSendersBookUnavailable: false, recentRecipientsLoaded: false });
    await Promise.all(load(loginClient('b')));
    expect(held()).toEqual(ofB);
  });

  it.each([
    ['trusted senders', (client: never) => useContactStore.getState().loadTrustedSendersBook(client), () => held().trusted, ofB.trusted],
    ['recent recipients', (client: never) => useContactStore.getState().loadRecentRecipients(client, 'sent'), () => held().recent, ofB.recent],
  ])('drop an answer for the previous login while the next one loads its own: %s', async (_name, loadOne, shown, expected) => {
    const gate = deferred<void>();
    const inFlight = loadOne(loginClient('a', gate.promise) as never);
    clearAllStores();
    await loadOne(loginClient('b') as never);
    expect(shown()).toEqual(expected);
    gate.resolve();
    await inFlight;
    expect(shown()).toEqual(expected);
  });

  it('do not keep what the previous login loaded while the next one was still signing in', async () => {
    const a = loginClient('a');
    clearAllStores();
    await Promise.all(load(a));
    getRegisteredAccountStore('contact')!.initFeature!(loginClient('b') as never, false);
    expect(held()).toEqual({ trusted: [], book: null, recent: [] });
    expect(useContactStore.getState().trustedSendersLoaded).toBe(false);
  });

  it('do not take in a sender trusted in the previous login', async () => {
    const gate = deferred<void>();
    const a = loginClient('a');
    await Promise.all(load(a));
    a.createContact.mockImplementation(async () => { await gate.promise; return {}; });
    const adding = useContactStore.getState().addToTrustedSendersBook(a as never, 'new@a.example');
    clearAllStores();
    await Promise.all(load(loginClient('b')));
    gate.resolve();
    await adding;
    expect(held()).toEqual(ofB);
  });

  // A composer opened in the first login stays open in its own tab.
  describe('with a composer of the previous login still open', () => {
    const switched = async () => {
      const a = loginClient('a');
      const b = loginClient('b');
      clearAllStores();
      useAuthStore.setState({ activeAccountId: 'acct-B', client: b as never });
      useContactStore.setState({ sentMailboxId: null });
      return { a, b };
    };
    afterEach(() => useAuthStore.setState({ client: null }));

    it('suggest only the people the login on screen wrote to', async () => {
      const { a, b } = await switched();
      const store = useContactStore.getState();
      await store.loadRecentRecipients(a as never, 'sent-b');
      await store.loadSharedRecentRecipients(a as never, [{ accountId: 'team-b', mailboxId: 'sent-team' }]);
      expect(held().recent).toEqual([]);
      expect(useContactStore.getState()).toMatchObject({ recentRecipientsLoaded: false, sentMailboxId: null });
      expect(a.getSentRecipients).not.toHaveBeenCalled();
      await store.loadRecentRecipients(b as never, 'sent-b');
      expect(held().recent).toEqual(['friend@b.example']);
      await store.collectSentRecipients(a as never, [{ name: 'New', email: 'new@a.example' }] as never);
      expect(held().recent).toEqual(['friend@b.example']);
    });

    it('file a sender trusted there in its own book, once', async () => {
      const { a, b } = await switched();
      await Promise.all(load(b));
      const add = (email: string) => useContactStore.getState().addToTrustedSendersBook(a as never, email);
      await Promise.all([add('New <new@a.example>'), add('trusted@a.example'), add('new@a.example')]);
      expect(a.createContact).toHaveBeenCalledTimes(1);
      expect(a.createContact).toHaveBeenCalledWith({
        addressBookIds: { 'book-a': true }, name: { components: [{ kind: 'given', value: 'New' }], isOrdered: true, full: 'New' }, emails: { email: { address: 'new@a.example' } },
      });
      expect(b.createContact).not.toHaveBeenCalled();
      expect(held()).toEqual(ofB);
    });

    it('make one book there for several senders, and show none of them here', async () => {
      const { a } = await switched();
      const createAddressBook = vi.fn(async () => ({ id: 'made', name: TRUSTED_SENDERS_BOOK_NAME }));
      Object.assign(a, { getAddressBooks: vi.fn(async () => []), createAddressBook });
      const add = (email: string) => useContactStore.getState().addToTrustedSendersBook(a as never, email);
      await Promise.all([add('one@a.example'), add('two@a.example')]);
      expect(createAddressBook).toHaveBeenCalledTimes(1);
      expect(a.createContact).toHaveBeenCalledTimes(2);
      expect(held()).toEqual({ trusted: [], book: null, recent: [] });
      expect(useContactStore.getState().trustedSendersLoaded).toBe(false);
    });
  });
});
