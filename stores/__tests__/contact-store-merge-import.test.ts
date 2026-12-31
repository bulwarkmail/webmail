import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { useContactStore } from '../contact-store';
import { setClientLookup } from '../client-registry';
import { planMerge } from '@/lib/contacts/merge';
import type { AddressBook, ContactCard } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { jmapError } from '@/lib/jmap/core/errors';
import { PartialAccountsError } from '@/lib/jmap/partial-accounts';
import { useOfflineStore } from '@/lib/offline/state';

const books: AddressBook[] = [
  { id: 'ab-1', name: 'Personal', isDefault: true } as AddressBook,
  { id: 'ab-2', name: 'Work' } as AddressBook,
  { id: 'team:ab-9', originalId: 'ab-9', name: 'Team', isShared: true, accountId: 'team', accountName: 'Team' } as AddressBook,
];

function makeClient() {
  let n = 0;
  return {
    getContactsAccountId: vi.fn(() => 'acct'),
    createContact: vi.fn(async (c: Partial<ContactCard>) => ({ ...c, id: `new-${++n}` } as ContactCard)),
    updateContact: vi.fn().mockResolvedValue(undefined),
    deleteContact: vi.fn().mockResolvedValue(undefined),
  };
}

const incoming: ContactCard = {
  id: 'import-1',
  addressBookIds: {},
  name: { components: [{ kind: 'given', value: 'Ada' }], isOrdered: true },
};

beforeEach(() => {
  useContactStore.setState({ contacts: [], addressBooks: books, supportsSync: true, selectedContactIds: new Set() });
});

describe('importContacts into a chosen address book', () => {
  it('files the cards in the book picked, not the default one', async () => {
    const client = makeClient();
    const count = await useContactStore.getState().importContacts(client as unknown as IJMAPClient, [incoming], 'ab-2');
    expect(count).toBe(1);
    expect(client.createContact).toHaveBeenCalledWith(expect.objectContaining({ addressBookIds: { 'ab-2': true } }), undefined);
    expect(client.createContact.mock.calls[0][0]).not.toHaveProperty('id');
  });

  it('writes to the sharing account for a shared book, and lists the card under its namespaced ids', async () => {
    const client = makeClient();
    await useContactStore.getState().importContacts(client as unknown as IJMAPClient, [incoming], 'team:ab-9');
    expect(client.createContact).toHaveBeenCalledWith(expect.objectContaining({ addressBookIds: { 'ab-9': true } }), 'team');
    const [card] = useContactStore.getState().contacts;
    expect(card).toMatchObject({ id: 'team:new-1', originalId: 'new-1', isShared: true, accountId: 'team', addressBookIds: { 'team:ab-9': true } });
  });

  it('without a book, leaves the choice to the server as before', async () => {
    const client = makeClient();
    await useContactStore.getState().importContacts(client as unknown as IJMAPClient, [incoming]);
    expect(client.createContact).toHaveBeenCalledWith(expect.objectContaining({ addressBookIds: {} }));
  });

  it('puts local cards in the book too', async () => {
    useContactStore.setState({ supportsSync: false });
    await useContactStore.getState().importContacts(null, [incoming], 'ab-2');
    expect(useContactStore.getState().contacts[0].addressBookIds).toEqual({ 'ab-2': true });
  });

  // The book was another login's and left the list while the import dialog
  // was open (that login was signed out). The cards are not filed in the
  // active login's default book instead.
  it('refuses a chosen book that is no longer listed, and creates nothing', async () => {
    const client = makeClient();
    await expect(useContactStore.getState().importContacts(client as unknown as IJMAPClient, [incoming], 'login-b::ab-1'))
      .rejects.toThrow('Address book not found');
    expect(client.createContact).not.toHaveBeenCalled();
    expect(useContactStore.getState().contacts).toEqual([]);
  });
});

describe('an import that not every card gets through (#2566)', () => {
  const cards = ['Ada', 'Ben', 'Cleo'].map((value) => ({ ...incoming, id: value, name: { components: [{ kind: 'given', value }], isOrdered: true } }) as ContactCard);

  it('says how many are missing after the connection broke, with no reason of the server', async () => {
    const client = makeClient();
    client.createContact.mockImplementationOnce(async (c) => ({ ...c, id: 'new-1' }) as ContactCard).mockRejectedValue(new TypeError('Failed to fetch'));
    const left = vi.fn();
    expect(await useContactStore.getState().importContacts(client as unknown as IJMAPClient, cards, 'ab-1', left)).toBe(1);
    expect(left).toHaveBeenCalledExactlyOnceWith({ count: 2 });
  });

  it('passes on why the server refused one', async () => {
    const client = makeClient();
    client.createContact.mockRejectedValueOnce(jmapError('The address book is full', { type: 'overQuota' }));
    const left = vi.fn();
    expect(await useContactStore.getState().importContacts(client as unknown as IJMAPClient, cards, 'ab-1', left)).toBe(2);
    expect(left).toHaveBeenCalledExactlyOnceWith({ count: 1, reason: 'The address book is full' });
  });

  it('loads the contacts again before the next import, for a card whose answer never came', async () => {
    const all = cards.map((card) => ({ ...card, addressBookIds: { 'ab-1': true } }));
    const getAllContacts = vi.fn(async () => all);
    const client = { ...makeClient(), getAllContacts };
    useContactStore.setState({ contactsLoaded: true, error: null });
    client.createContact.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await useContactStore.getState().importContacts(client as unknown as IJMAPClient, cards, 'ab-1');
    expect((await useContactStore.getState().contactsBeforeImport(client as unknown as IJMAPClient)).contacts).toEqual(all);
    await useContactStore.getState().contactsBeforeImport(client as unknown as IJMAPClient);
    expect(getAllContacts).toHaveBeenCalledTimes(1);
  });
});

describe('before an import is repeated', () => {
  const lost = new TypeError('Failed to fetch');
  const interrupt = async (getAllContacts: ReturnType<typeof vi.fn>) => {
    const client = { ...makeClient(), getAllContacts };
    client.createContact.mockRejectedValueOnce(lost);
    useContactStore.setState({ contactsLoaded: true, error: null, accountClients: null });
    await useContactStore.getState().importContacts(client as unknown as IJMAPClient, [incoming], 'ab-1');
    return client as unknown as IJMAPClient;
  };
  const before = (client: IJMAPClient) => useContactStore.getState().contactsBeforeImport(client);

  it('stops while the contacts can\'t be loaded again, until they came', async () => {
    const getAllContacts = vi.fn().mockRejectedValueOnce(lost).mockRejectedValueOnce(lost).mockResolvedValue([{ ...incoming, id: 'there' }]);
    const client = await interrupt(getAllContacts);
    expect((await before(client)).answered('ab-1')).toBe(false);
    expect((await before(client)).answered('ab-1')).toBe(false);
    const now = await before(client);
    expect(now.contacts.map((c) => c.id)).toEqual(['there']);
    expect([now.answered('ab-1'), now.answered()]).toEqual([true, true]);
    await before(client);
    expect(getAllContacts).toHaveBeenCalledTimes(3);
  });

  it('needs only the account the import goes to, of its shared ones', async () => {
    const own = { ...incoming, id: 'own' };
    const client = await interrupt(vi.fn().mockRejectedValue(new PartialAccountsError([own], ['team'], 'me', lost)));
    const now = await before(client);
    expect(now.contacts.map((c) => c.id)).toEqual(['own']);
    expect(now.complete).toBe(false);
    expect([now.answered(), now.answered('ab-1'), now.answered('team:ab-9')]).toEqual([true, true, false]);
  });

  it('needs the user\'s own account for their own books, whatever else answered', async () => {
    const client = await interrupt(vi.fn().mockRejectedValue(new PartialAccountsError<ContactCard>([], ['me'], 'me', lost)));
    const now = await before(client);
    expect([now.answered(), now.answered('ab-1'), now.answered('team:ab-9')]).toEqual([false, false, true]);
  });

  it.each([['alone', false], ['among several logins', true]])('goes by the last load, not by one before it that worked, for a login %s', async (_name, merged) => {
    const client = { ...makeClient(), getAllContacts: vi.fn().mockResolvedValueOnce([]).mockRejectedValue(lost) } as unknown as IJMAPClient;
    useContactStore.setState({ accountClients: merged ? [{ localAccountId: 'a', client }] : null });
    await useContactStore.getState().fetchContacts(client);
    expect((await before(client)).answered()).toBe(true);
    await useContactStore.getState().fetchContacts(client);
    expect((await before(client)).answered()).toBe(false);
    useContactStore.setState({ accountClients: null });
  });

  it('isn\'t sure any more of an account where an import broke off', async () => {
    const client = { ...makeClient(), getAllContacts: vi.fn().mockResolvedValue([]) };
    const now = await before(client as unknown as IJMAPClient);
    expect([now.answered('ab-1'), now.answered('team:ab-9')]).toEqual([true, true]);
    client.createContact.mockRejectedValueOnce(lost);
    await useContactStore.getState().importContacts(client as unknown as IJMAPClient, [incoming], 'team:ab-9');
    expect([now.answered('ab-1'), now.answered('team:ab-9')]).toEqual([true, false]);
  });

  const offline = (state: { browserOffline?: boolean; downServers?: string[] }) => useOfflineStore.setState({ browserOffline: false, downServers: [], ...state });

  it('isn\'t sure without a connection either, so the next try with one looks', async () => {
    onTestFinished(() => offline({}));
    const getAllContacts = vi.fn().mockResolvedValue([{ ...incoming, id: 'there' }]);
    const client = await interrupt(getAllContacts);
    offline({ browserOffline: true });
    const now = await before(client);
    expect([now.answered('ab-1'), now.isOffline('ab-1'), getAllContacts.mock.calls.length]).toEqual([false, true, 0]);
    offline({});
    expect(now.answered('ab-1')).toBe(false);
    const again = await before(client);
    expect([again.answered('ab-1'), again.contacts.map((c) => c.id)]).toEqual([true, ['there']]);
  });

  it('looks after an interrupted import also while another login\'s server is down', async () => {
    onTestFinished(() => { offline({}); useContactStore.setState({ accountClients: null }); });
    const client = await interrupt(vi.fn().mockResolvedValue([{ ...incoming, id: 'there' }]));
    Object.assign(client, { getServerUrl: () => 'https://up.example' });
    const other = { getServerUrl: () => 'https://down.example', getAllContacts: vi.fn().mockRejectedValue(lost) } as unknown as IJMAPClient;
    useContactStore.setState({ accountClients: [{ localAccountId: 'a', client }, { localAccountId: 'b', client: other }] });
    offline({ downServers: ['https://down.example'] });
    const now = await before(client);
    expect(now.contacts.map((c) => c.originalId ?? c.id)).toContain('there');
    expect([now.answered(), now.complete, now.isOffline()]).toEqual([true, false, false]);
  });

  it('doesn\'t take a load that lands later for the contacts it handed out', async () => {
    let land = (_cards: ContactCard[]) => {};
    const getAllContacts = vi.fn().mockResolvedValueOnce([]).mockImplementationOnce(() => new Promise((resolve) => { land = resolve; }));
    const client = { ...makeClient(), getAllContacts } as unknown as IJMAPClient;
    useContactStore.setState({ contacts: [], contactsLoaded: false, accountClients: null });
    const asked = before(client);
    const newer = useContactStore.getState().fetchContacts(client, { changed: true });
    const now = await asked;
    expect(now.contacts).toEqual([]);
    land([{ ...incoming, id: 'there' }]);
    await newer;
    expect(useContactStore.getState().contacts).toHaveLength(1);
    expect(now.answered()).toBe(false);
    expect((await before(client)).answered()).toBe(true);
  });

  it('looks again for a login that came back after the look, as its contacts aren\'t in it', async () => {
    const books = useContactStore.getState().addressBooks;
    onTestFinished(() => { useContactStore.setState({ accountClients: null, addressBooks: books }); setClientLookup(() => undefined); });
    const client = { ...makeClient(), getAllContacts: vi.fn().mockResolvedValue([]) } as unknown as IJMAPClient;
    const other = { getAllContacts: vi.fn().mockRejectedValueOnce(lost).mockResolvedValue([{ ...incoming, id: 'there' }]) } as unknown as IJMAPClient;
    const theirs = { id: 'b::ab-7', originalId: 'ab-7', name: 'Theirs', localAccountId: 'b' } as unknown as AddressBook;
    useContactStore.setState({ contactsLoaded: false, addressBooks: [...books, theirs], accountClients: [{ localAccountId: 'a', client }, { localAccountId: 'b', client: other }] });
    setClientLookup((id) => (id === 'b' ? other : client));
    const now = await before(client);
    expect([now.answered('ab-1'), now.answered(theirs.id)]).toEqual([true, false]);
    await useContactStore.getState().fetchContacts(client);
    expect(useContactStore.getState().contacts).toHaveLength(1);
    expect([now.answered('ab-1'), now.answered(theirs.id), now.contacts.length]).toEqual([true, false, 0]);
    const again = await before(client);
    expect([again.answered(theirs.id), again.contacts.length]).toEqual([true, 1]);
    // Signed out while the dialog is open.
    setClientLookup(() => undefined);
    expect([again.answered(theirs.id), again.isOffline(theirs.id)]).toEqual([false, false]);
  });

  it('needs only the login the import goes to', async () => {
    const client = await interrupt(vi.fn().mockResolvedValue([]));
    const other = { getAllContacts: vi.fn().mockRejectedValueOnce(lost).mockResolvedValue([]) } as unknown as IJMAPClient;
    useContactStore.setState({ accountClients: [{ localAccountId: 'a', client }, { localAccountId: 'b', client: other }] });
    const down = await before(client);
    expect([down.complete, down.answered()]).toEqual([false, true]);
    const up = await before(client);
    expect(up.complete).toBe(true);
    useContactStore.setState({ accountClients: null });
  });

  it('loads them when the load at sign-in failed', async () => {
    const client = { ...makeClient(), getAllContacts: vi.fn().mockRejectedValueOnce(lost).mockResolvedValue([{ ...incoming, id: 'there' }]) } as unknown as IJMAPClient;
    await useContactStore.getState().fetchContacts(client);
    expect((await before(client)).contacts.map((c) => c.id)).toEqual(['there']);
  });

  it('clears the interrupted-import mark even when a concurrent fetchContacts joins the reload', async () => {
    let finish!: (cards: ContactCard[]) => void;
    const getAllContacts = vi.fn(() => new Promise<ContactCard[]>((resolve) => { finish = resolve; }));
    const client = await interrupt(getAllContacts);
    const pending = before(client);
    const concurrent = useContactStore.getState().fetchContacts(client);
    finish([{ ...incoming, id: 'there' }]);
    const [now] = await Promise.all([pending, concurrent]);
    expect(now.contacts.map((c) => c.id)).toEqual(['there']);
    expect(now.answered('ab-1')).toBe(true);
    expect(getAllContacts).toHaveBeenCalledTimes(1);
  });
});

describe('mergeContacts', () => {
  const older: ContactCard = {
    id: 'c-old', uid: 'urn:uuid:old', addressBookIds: { 'ab-1': true }, updated: '2026-01-01T00:00:00Z',
    name: { components: [{ kind: 'given', value: 'Anna' }, { kind: 'surname', value: 'Example' }], isOrdered: true },
    emails: { e0: { address: 'anna@home.example.net' } },
    phones: { p0: { number: '+49 30 550000' } },
  };
  const newer: ContactCard = {
    id: 'c-new', uid: 'urn:uuid:new', addressBookIds: { 'ab-1': true }, updated: '2026-06-01T00:00:00Z',
    name: { components: [{ kind: 'given', value: 'Anna' }, { kind: 'surname', value: 'Example' }], isOrdered: true },
    emails: { e0: { address: 'anna@example.net' } },
  };
  const team: ContactCard = { id: 'g-team', kind: 'group', addressBookIds: { 'ab-1': true }, members: { 'urn:uuid:old': true, 'urn:uuid:x': true } };

  it('writes the kept card, moves the group membership, deletes the other card, and Undo puts it all back', async () => {
    useContactStore.setState({ contacts: [older, newer, team] });
    const client = makeClient();
    const store = useContactStore.getState();
    const plan = planMerge([older, newer]);

    const undo = await store.mergeContacts(client as unknown as IJMAPClient, plan);
    expect(undo).not.toBeNull();
    expect(client.updateContact).toHaveBeenCalledWith('c-new', {
      emails: { e0: { address: 'anna@example.net' }, e0m1: { address: 'anna@home.example.net' } },
      phones: { p0: { number: '+49 30 550000' } },
    }, undefined);
    expect(client.updateContact).toHaveBeenCalledWith('g-team', { members: { 'urn:uuid:x': true, 'urn:uuid:new': true } }, undefined);
    expect(client.deleteContact).toHaveBeenCalledWith('c-old', undefined);
    let contacts = useContactStore.getState().contacts;
    expect(contacts.map((c) => c.id)).toEqual(['c-new', 'g-team']);
    expect(contacts[1].members).toEqual({ 'urn:uuid:x': true, 'urn:uuid:new': true });
    expect(Object.keys(contacts[0].emails ?? {})).toEqual(['e0', 'e0m1']);

    client.updateContact.mockClear();
    expect(await useContactStore.getState().undoMergeContacts(client as unknown as IJMAPClient, undo!)).toBe(true);
    // The other card comes back under its own uid, so the group finds it again.
    expect(client.createContact).toHaveBeenCalledWith(expect.objectContaining({ uid: 'urn:uuid:old', emails: older.emails }), undefined);
    expect(client.createContact.mock.calls[0][0]).not.toHaveProperty('id');
    expect(client.updateContact).toHaveBeenCalledWith('g-team', { members: team.members }, undefined);
    // What the kept card didn't have is cleared again (undefined goes out as null).
    const keptCall = client.updateContact.mock.calls.find((call) => call[0] === 'c-new');
    expect(keptCall?.[1]).toEqual({ emails: newer.emails });
    expect(keptCall?.[1]).toHaveProperty('phones', undefined);
    contacts = useContactStore.getState().contacts;
    expect(contacts.find((c) => c.id === 'g-team')?.members).toEqual(team.members);
    expect(contacts.find((c) => c.uid === 'urn:uuid:old')).toBeTruthy();
  });

  // A delete the server refused left the card in place while the toast said
  // merged, and Undo then created it a second time.
  it('says when a card could not be deleted, and Undo does not create it again', async () => {
    useContactStore.setState({ contacts: [older, newer, team] });
    const client = makeClient();
    client.deleteContact.mockRejectedValueOnce(new Error('server said no'));
    const undo = await useContactStore.getState().mergeContacts(client as unknown as IJMAPClient, planMerge([older, newer]));
    expect(undo?.incomplete).toBe(true);
    expect(undo?.others).toEqual([]);
    expect(useContactStore.getState().contacts.some((c) => c.id === 'c-old')).toBe(true);
    await useContactStore.getState().undoMergeContacts(client as unknown as IJMAPClient, undo!);
    expect(client.createContact).not.toHaveBeenCalled();
  });

  it('deletes nothing and still hands back Undo when moving a group member fails', async () => {
    useContactStore.setState({ contacts: [older, newer, team] });
    const client = makeClient();
    client.updateContact.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('group write failed'));
    const undo = await useContactStore.getState().mergeContacts(client as unknown as IJMAPClient, planMerge([older, newer]));
    expect(undo).toMatchObject({ keepId: 'c-new', incomplete: true, others: [] });
    expect(client.deleteContact).not.toHaveBeenCalled();
  });

  it('deletes nothing when the kept card cannot be written', async () => {
    useContactStore.setState({ contacts: [older, newer, team] });
    const client = makeClient();
    client.updateContact.mockRejectedValueOnce(new Error('server said no'));
    await expect(useContactStore.getState().mergeContacts(client as unknown as IJMAPClient, planMerge([older, newer]))).rejects.toThrow();
    expect(client.deleteContact).not.toHaveBeenCalled();
    expect(useContactStore.getState().contacts).toHaveLength(3);
  });
});
