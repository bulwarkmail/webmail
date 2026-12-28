import { completeCardName } from '@/lib/contacts/card-name';
import type { ContactCard, AddressBook } from '@/lib/jmap/types';
import { generateDemoId } from './demo-utils';
import { DemoDomain } from './demo-domain';

export class DemoAddressBooks extends DemoDomain {
  // ── Contacts ──────────────────────────────────────────────────

  getContactsAccountId(): string { return this.data.accountId; }

  async getAddressBooks(): Promise<AddressBook[]> { return [...this.data.addressBooks]; }
  async getAllAddressBooks(): Promise<AddressBook[]> { return [...this.data.addressBooks]; }

  async createAddressBook(name: string): Promise<AddressBook> {
    const book: AddressBook = { id: `demo-book-${Date.now()}`, name };
    this.data.addressBooks.push(book);
    return book;
  }

  async updateAddressBook(addressBookId: string, updates: Partial<AddressBook>): Promise<void> {
    const book = this.data.addressBooks.find(b => b.id === addressBookId);
    if (book) Object.assign(book, updates);
  }

  async setDefaultAddressBook(addressBookId: string): Promise<void> {
    for (const book of this.data.addressBooks) {
      book.isDefault = book.id === addressBookId;
    }
  }

  async deleteAddressBook(addressBookId: string): Promise<void> {
    this.data.addressBooks = this.data.addressBooks.filter(b => b.id !== addressBookId);
    this.data.contacts = this.data.contacts.filter(c => !c.addressBookIds?.[addressBookId]);
  }

  async getContacts(addressBookId?: string): Promise<ContactCard[]> {
    if (addressBookId) return this.data.contacts.filter(c => c.addressBookIds[addressBookId]);
    return [...this.data.contacts];
  }

  async getAllContacts(): Promise<ContactCard[]> { return [...this.data.contacts]; }

  async getContact(contactId: string): Promise<ContactCard | null> {
    return this.data.contacts.find(c => c.id === contactId) ?? null;
  }

  async getContactWithState(contactId: string): Promise<{ card: ContactCard | null; state: string | null }> {
    const card = this.data.contacts.find(c => c.id === contactId) ?? null;
    return { card: card ? structuredClone(card) : null, state: null };
  }
  async patchContact(contactId: string, patch: Record<string, unknown>): Promise<void> {
    const contact = this.data.contacts.find(c => c.id === contactId);
    if (!contact) return;
    for (const [key, value] of Object.entries(patch)) {
      if (!key.startsWith('media/')) { (contact as unknown as Record<string, unknown>)[key] = value === null ? undefined : value; continue; }
      const media = { ...(contact.media ?? {}) };
      if (value === null) delete media[key.slice(6)]; else media[key.slice(6)] = value as NonNullable<ContactCard['media']>[string];
      contact.media = Object.keys(media).length > 0 ? media : undefined;
    }
  }

  async createContact(contact: Partial<ContactCard>): Promise<ContactCard> {
    const full: ContactCard = {
      id: generateDemoId('contact'),
      addressBookIds: contact.addressBookIds ?? { [(this.data.addressBooks.find(b => b.isDefault) ?? this.data.addressBooks[0])?.id ?? 'demo-addressbook-personal']: true },
      ...contact,
      name: completeCardName(contact),
    } as ContactCard;
    this.data.contacts.push(full);
    return full;
  }

  async updateContact(contactId: string, updates: Partial<ContactCard>): Promise<void> {
    const contact = this.data.contacts.find(c => c.id === contactId);
    if (contact) Object.assign(contact, updates);
  }

  async deleteContact(contactId: string): Promise<void> {
    this.data.contacts = this.data.contacts.filter(c => c.id !== contactId);
  }

  async searchContacts(query: string): Promise<ContactCard[]> {
    const q = query.toLowerCase();
    return this.data.contacts.filter(c => {
      const nameStr = c.name?.components?.map(nc => nc.value).join(' ').toLowerCase() ?? '';
      const emailStr = Object.values(c.emails ?? {}).map(e => e.address).join(' ').toLowerCase();
      return nameStr.includes(q) || emailStr.includes(q);
    });
  }
}
