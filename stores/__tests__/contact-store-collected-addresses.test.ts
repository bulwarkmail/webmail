import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useContactStore } from '../contact-store';
import { useSettingsStore } from '../settings-store';
import { useIdentityStore } from '../identity-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { AddressBook, ContactCard, Identity } from '@/lib/jmap/types';

// After a send, its recipients are suggested at once, and those in no
// address book are kept in a "Collected Addresses" book on the server
// (setting collectRecipientAddresses), like Thunderbird's collected addresses.

const card = (id: string, bookId: string, name: string, email: string): ContactCard => ({
  id,
  addressBookIds: { [bookId]: true },
  name: { full: name },
  emails: { e0: { address: email } },
} as unknown as ContactCard);

function serverWith(books: AddressBook[], cards: ContactCard[] = []) {
  const created: Array<Partial<ContactCard>> = [];
  const client = {
    supportsContacts: () => true,
    getAddressBooks: vi.fn(async () => books),
    createAddressBook: vi.fn(async (name: string) => ({ id: 'new-book', name }) as AddressBook),
    getContacts: vi.fn(async () => cards),
    createContact: vi.fn(async (contact: Partial<ContactCard>) => {
      created.push(contact);
      return { id: `card-${created.length}`, ...contact } as ContactCard;
    }),
  } as unknown as IJMAPClient;
  return { client, created };
}

const collectedBook = { id: 'collected', name: 'Collected Addresses' } as AddressBook;

beforeEach(() => {
  useContactStore.getState().clearContacts();
  useContactStore.setState({ contacts: [], contactsLoaded: true, addressBooks: [], directoryPrincipals: [], recentRecipients: [] });
  useSettingsStore.setState({ collectRecipientAddresses: true });
  useIdentityStore.setState({ identities: [{ id: 'me', name: 'Me', email: 'me@home.example' } as Identity] });
});

describe('collectSentRecipients', () => {
  it('suggests the people of a sent message at once, Bcc included', async () => {
    const { client } = serverWith([collectedBook]);
    useSettingsStore.setState({ collectRecipientAddresses: false });

    await useContactStore.getState().collectSentRecipients(client, [
      { name: 'Nora Neu', email: 'nora@new.example' },
      { email: 'hidden@bcc.example' },
    ]);

    expect(useContactStore.getState().getAutocomplete('nora')).toEqual([{ name: 'Nora Neu', email: 'nora@new.example' }]);
    expect(useContactStore.getState().getAutocomplete('hidden')).toEqual([{ name: '', email: 'hidden@bcc.example' }]);
  });

  it('files only the addresses in no book, the directory or the own identities, with their name', async () => {
    const { client, created } = serverWith([collectedBook], [card('k1', 'collected', 'Old', 'old@collected.example')]);
    useContactStore.setState({
      contacts: [card('c1', 'main', 'Carol', 'carol@partner.example')],
      directoryPrincipals: [{ id: 'p1', name: 'Dave', email: 'dave@home.example' }] as never,
    });

    await useContactStore.getState().collectSentRecipients(client, [
      { name: 'Carol', email: 'Carol@Partner.example' },
      { name: 'Dave', email: 'dave@home.example' },
      { name: 'Me', email: 'me@home.example' },
      { name: 'Old', email: 'old@collected.example' },
      { name: 'Nora Neu', email: 'nora@new.example' },
    ]);

    expect(created).toEqual([{
      addressBookIds: { collected: true },
      name: { components: [{ kind: 'given', value: 'Nora' }, { kind: 'surname', value: 'Neu' }], isOrdered: true, full: 'Nora Neu' },
      emails: { email: { address: 'nora@new.example' } },
    }]);
  });

  it('names a card after the address when the recipient has no name (#2578)', async () => {
    const { client, created } = serverWith([collectedBook]);

    await useContactStore.getState().collectSentRecipients(client, [{ email: 'info@new.example' }]);

    expect(created[0].name).toEqual({ components: [{ kind: 'given', value: 'info@new.example' }], isOrdered: true, full: 'info@new.example' });
  });

  it('creates the book once, and files an address once, when two sends overlap', async () => {
    const { client, created } = serverWith([{ id: 'main', name: 'Contacts' } as AddressBook]);

    await Promise.all([
      useContactStore.getState().collectSentRecipients(client, [{ name: 'Nora', email: 'nora@new.example' }]),
      useContactStore.getState().collectSentRecipients(client, [{ name: 'Nora', email: 'nora@new.example' }]),
    ]);

    expect(client.createAddressBook).toHaveBeenCalledTimes(1);
    expect(client.createAddressBook).toHaveBeenCalledWith('Collected Addresses');
    expect(created).toHaveLength(1);
    expect(created[0].addressBookIds).toEqual({ 'new-book': true });
  });

  it('files nothing until the user turns the setting on', async () => {
    const { client, created } = serverWith([collectedBook]);
    useSettingsStore.getState().resetToDefaults();

    await useContactStore.getState().collectSentRecipients(client, [{ name: 'Nora', email: 'nora@new.example' }]);

    expect(useSettingsStore.getState().collectRecipientAddresses).toBe(false);
    expect(client.getAddressBooks).not.toHaveBeenCalled();
    expect(created).toEqual([]);
  });

  it('looks the book up again after it refused a card, so a deleted book is created anew', async () => {
    const { client, created } = serverWith([collectedBook]);
    vi.mocked(client.createContact).mockRejectedValueOnce(new Error('addressBook not found'));
    vi.mocked(client.getAddressBooks)
      .mockResolvedValueOnce([collectedBook])
      .mockResolvedValueOnce([]);

    await useContactStore.getState().collectSentRecipients(client, [{ name: 'Nora', email: 'nora@new.example' }]);
    await useContactStore.getState().collectSentRecipients(client, [{ name: 'Nora', email: 'nora@new.example' }]);

    expect(client.getAddressBooks).toHaveBeenCalledTimes(2);
    expect(created).toEqual([expect.objectContaining({ addressBookIds: { 'new-book': true } })]);
  });

  it('files nothing before the contacts are loaded, as a saved contact would look new', async () => {
    const { client, created } = serverWith([collectedBook]);
    useContactStore.setState({ contactsLoaded: false });

    await useContactStore.getState().collectSentRecipients(client, [{ name: 'Carol', email: 'carol@partner.example' }]);

    expect(created).toEqual([]);
    expect(useContactStore.getState().getAutocomplete('carol')).toEqual([{ name: 'Carol', email: 'carol@partner.example' }]);
  });

  it('tries again on the next send when the book could not be read', async () => {
    const { client, created } = serverWith([collectedBook]);
    vi.mocked(client.getAddressBooks).mockRejectedValueOnce(new Error('server busy'));

    await expect(useContactStore.getState().collectSentRecipients(client, [{ name: 'Nora', email: 'nora@new.example' }]))
      .rejects.toThrow('server busy');
    await useContactStore.getState().collectSentRecipients(client, [{ name: 'Nora', email: 'nora@new.example' }]);

    expect(client.createAddressBook).not.toHaveBeenCalled();
    expect(created).toHaveLength(1);
  });
});

describe('getAutocomplete with collected addresses', () => {
  it('suggests a saved contact before a collected address that matches as well', () => {
    useContactStore.setState({
      addressBooks: [{ id: 'main', name: 'Contacts' }, collectedBook] as AddressBook[],
      contacts: [
        card('k1', 'collected', 'Anna Collected', 'anna@collected.example'),
        card('c1', 'main', 'Anna Saved', 'anna@saved.example'),
      ],
    });

    expect(useContactStore.getState().getAutocomplete('anna').map((suggestion) => suggestion.email))
      .toEqual(['anna@saved.example', 'anna@collected.example']);
  });
});
