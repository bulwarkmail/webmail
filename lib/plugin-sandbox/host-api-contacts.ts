// api.contact and api.addressbook: the user's address books.

import { WRITE_RATES, type ApiMethods } from './api-method';
import type { ContactCard } from '../jmap/types';
import { sessionClient } from './host-api-input';

export const CONTACT_METHODS: ApiMethods = {
  'contact.get': { permission: 'contacts:read', run: (_plugin, args) => sessionClient('contact.get').getContact(args[0] as string) },
  'contact.update': { permission: 'contacts:write', rate: WRITE_RATES.contacts, run: (_plugin, args) => sessionClient('contact.update').updateContact(args[0] as string, args[1] as Partial<ContactCard>) },
  'contact.create': { permission: 'contacts:write', rate: WRITE_RATES.contacts, run: (_plugin, args) => sessionClient('contact.create').createContact(args[0] as ContactCard) },
  'contact.search': { permission: 'contacts:read', run: (_plugin, args) => sessionClient('contact.search').searchContacts(args[0] as string) },
  // The lists propagate failures: a plugin must not mistake an outage for an
  // empty address book (#730).
  'contact.list': { permission: 'contacts:read', run: (_plugin, args) => sessionClient('contact.list').getContacts(args[0] as string | undefined, { throwOnError: true }) },
  'contact.delete': { permission: 'contacts:write', rate: WRITE_RATES.contacts, run: (_plugin, args) => sessionClient('contact.delete').deleteContact(args[0] as string) },
  'addressbook.list': { permission: 'contacts:read', run: () => sessionClient('addressbook.list').getAddressBooks({ throwOnError: true }) },
  'addressbook.create': { permission: 'contacts:write', rate: WRITE_RATES.contacts, run: (_plugin, args) => sessionClient('addressbook.create').createAddressBook(args[0] as string) },
};
