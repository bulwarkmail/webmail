// api.contact and api.addressbook: the user's address books.

import { WRITE_RATES, type ApiMethods } from './api-method';
import type { AddressBook, ContactCard } from '../jmap/types';
import { sessionClient } from './host-api-input';

async function doContactSearch(query: string): Promise<ContactCard[]> {
  const client = sessionClient('contact.search');
  return await client.searchContacts(query);
}

async function doContactGet(contactId: string): Promise<ContactCard | null> {
  const client = sessionClient('contact.get');
  return await client.getContact(contactId);
}

async function doContactUpdate(id: string, contact: Partial<ContactCard>): Promise<void> {
  const client = sessionClient('contact.update');
  await client.updateContact(id, contact);
}

async function doContactCreate(contact: ContactCard): Promise<ContactCard> {
  const client = sessionClient('contact.create');
  return await client.createContact(contact);
}

async function doContactList(addressBookId?: string): Promise<ContactCard[]> {
  const client = sessionClient('contact.list');
  // Propagate failures: a plugin must not mistake an outage for an empty
  // address book.
  return await client.getContacts(addressBookId, { throwOnError: true });
}

async function doContactDelete(contactId: string): Promise<void> {
  const client = sessionClient('contact.delete');
  await client.deleteContact(contactId);
}

async function doAddressBookList(): Promise<AddressBook[]> {
  const client = sessionClient('addressbook.list');
  // Propagate failures so plugins can tell "no books" from a failed fetch
  // (see #730).
  return await client.getAddressBooks({ throwOnError: true });
}

async function doAddressBookCreate(name: string): Promise<AddressBook> {
  const client = sessionClient('addressbook.create');
  return await client.createAddressBook(name);
}

export const CONTACT_METHODS: ApiMethods = {
  'contact.get': { permission: 'contacts:read', run: (_plugin, args) => doContactGet(args[0] as string) },
  'contact.update': { permission: 'contacts:write', rate: WRITE_RATES.contacts, run: (_plugin, args) => doContactUpdate(args[0] as string, args[1] as Partial<ContactCard>) },
  'contact.create': { permission: 'contacts:write', rate: WRITE_RATES.contacts, run: (_plugin, args) => doContactCreate(args[0] as ContactCard) },
  'contact.search': { permission: 'contacts:read', run: (_plugin, args) => doContactSearch(args[0] as string) },
  'contact.list': { permission: 'contacts:read', run: (_plugin, args) => doContactList(args[0] as string | undefined) },
  'contact.delete': { permission: 'contacts:write', rate: WRITE_RATES.contacts, run: (_plugin, args) => doContactDelete(args[0] as string) },
  'addressbook.list': { permission: 'contacts:read', run: () => doAddressBookList() },
  'addressbook.create': { permission: 'contacts:write', rate: WRITE_RATES.contacts, run: (_plugin, args) => doAddressBookCreate(args[0] as string) },
};
