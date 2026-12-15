/**
 * Address books and contacts in the Bulwark layer: books across the own and
 * shared accounts, contact media as blobs where the server takes them, and
 * contact search.
 */
import { generateUUID } from '@/lib/uuid';
import type { ContactCard, AddressBook } from "./types";
import { textFilter } from "./search-utils";
import { deniesAccountAccess, PartialAccountsError } from "./partial-accounts";
import { contactFromWire, contactToWire } from "./contact-wire";
import { jmapError } from "./core/errors";
import type { ClientHost } from "./client-host";
import * as contacts from "./core/contacts";
import { scopedId, scopedKeys } from "./scoped-ids";
import { CONTACTS_CAPABILITY } from "./core/protocol";

export class AddressBookSteps {
  constructor(private readonly c: ClientHost) {}

  // Accounts whose server refused a blobId in ContactCard media although the
  // capability suggested it takes one; see supportsContactBlobMedia.
  private contactBlobMediaRejected = new Set<string>();
  /**
   * Whether ContactCard/set in the account takes a `media` entry that carries
   * a blobId. Stalwart 1.0 embeds contact media as blobs and lists ContactCard
   * among the blob capability's supportedTypeNames (RFC 9404); 0.16 lists only
   * Email, Thread and SieveScript, and refuses such an entry with
   * invalidProperties ("blobIds in media is not supported."). A refusal seen
   * at runtime (rejectContactBlobMedia) wins for the rest of the session.
   */
  supportsContactBlobMedia(accountId?: string): boolean {
    const id = accountId || this.c.api.getContactsAccountId();
    if (this.contactBlobMediaRejected.has(id)) return false;
    const blob = this.c.api.getAccountCapability("urn:ietf:params:jmap:blob", id) as { supportedTypeNames?: unknown } | undefined;
    return Array.isArray(blob?.supportedTypeNames) && blob.supportedTypeNames.includes("ContactCard");
  }
  rejectContactBlobMedia(accountId?: string): void {
    this.contactBlobMediaRejected.add(accountId || this.c.api.getContactsAccountId());
  }
  #getContactCapableAccountIds(): string[] {
    return this.c.capableAccountIds(CONTACTS_CAPABILITY, this.c.api.getContactsAccountId());
  }
  async getAddressBooks(options?: { throwOnError?: boolean }): Promise<AddressBook[]> {
    try {
      const result = await contacts.getAddressBooks(this.c.transport, this.c.api.getContactsAccountId(), {
        onError: 'throw', message: "AddressBook/get failed", serverReason: true,
      });
      return (result.list || []) as AddressBook[];
    } catch (error) {
      console.error('Failed to get address books:', error);
      // Callers that would treat an empty list as "nothing exists yet" must be
      // able to tell a real empty account from a failed fetch (#730).
      if (options?.throwOnError) throw error;
      return [];
    }
  }
  /**
   * Throws PartialAccountsError when an account couldn't answer, with what the
   * others gave, so a failure doesn't read as that account having no books.
   */
  async getAllAddressBooks(options?: { background?: boolean }): Promise<AddressBook[]> {
    const transport = options?.background ? this.c.backgroundTransport : this.c.transport;
    const failed: string[] = [];
    let failure: unknown;
    const allBooks: AddressBook[] = [];
    const primaryId = this.c.api.getContactsAccountId();
    try {
      const accountIds = this.#getContactCapableAccountIds();

      for (const accountId of accountIds) {
        const isPrimary = accountId === primaryId;
        const account = this.c.accounts[accountId];

        try {
          // A refusal fails this account; no answer at all lists nothing for it.
          const result = await contacts.getAddressBooks(transport, accountId, {
            onError: 'throw', message: "AddressBook/get failed", serverReason: true, jmap: true, ifUnanswered: null,
          });
          if (result) {
            const books = ((result.list || []) as AddressBook[]).map((book) => ({
              ...book,
              id: isPrimary ? book.id : scopedId(accountId, book.id),
              originalId: book.id,
              accountId,
              accountName: account?.name || (isPrimary ? this.c.username : accountId),
              isShared: !isPrimary,
            }));
            allBooks.push(...books);
          }
        } catch (error) {
          // A shared account whose shares hold no contacts: nothing there.
          if (!isPrimary && deniesAccountAccess(error)) continue;
          console.error(`Failed to fetch address books for account ${accountId}:`, error);
          failed.push(accountId);
          failure ??= error;
        }
      }

      if (failed.length === 0) return allBooks;
    } catch (error) {
      console.error('Failed to fetch all address books:', error);
      return this.getAddressBooks();
    }
    throw new PartialAccountsError(allBooks, failed, primaryId, failure);
  }
  async createAddressBook(name: string): Promise<AddressBook> {
    const result = await contacts.setAddressBooks(this.c.transport, this.c.api.getContactsAccountId(), {
      create: { "new-book": { name } },
    }, { onError: 'throw', message: "Failed to create address book" });
    const created = result.created?.["new-book"];
    if (created) {
      // The server answers a create with the id and what it set by itself.
      return { id: created.id, name, ...(created as unknown as Record<string, unknown>) } as AddressBook;
    }
    const err = result.notCreated?.["new-book"];
    throw new Error(err?.description || "Failed to create address book");
  }
  async updateAddressBook(addressBookId: string, updates: Partial<AddressBook>, targetAccountId?: string): Promise<void> {
    const accountId = targetAccountId || this.c.api.getContactsAccountId();
    // Only forward server-settable properties. `isDefault` is deliberately not
    // among them: it is read-only in AddressBook/set and including it fails the
    // whole update with invalidProperties - use setDefaultAddressBook instead.
    const { name, description, sortOrder, color } = updates as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (name !== undefined) patch.name = name;
    if (description !== undefined) patch.description = description;
    if (sortOrder !== undefined) patch.sortOrder = sortOrder;
    if (color !== undefined) patch.color = color;

    const result = await contacts.setAddressBooks(this.c.transport, accountId, {
      update: { [addressBookId]: patch },
    }, { onError: 'throw', message: "Failed to update address book" });
    if (result.notUpdated?.[addressBookId]) {
      const error = result.notUpdated[addressBookId];
      throw new Error(error.description || "Failed to update address book");
    }
  }
  /**
   * Mark an address book as the account default. `isDefault` is read-only in
   * AddressBook/set - the default is changed via the `onSuccessSetIsDefault`
   * request argument instead (same shape as Calendar/set).
   */
  async setDefaultAddressBook(addressBookId: string, targetAccountId?: string): Promise<void> {
    const accountId = targetAccountId || this.c.api.getContactsAccountId();
    await this.c.setDefaultIn("AddressBook/set", accountId, addressBookId, contacts.contactsUsing(this.c.transport), "Failed to set default address book");
  }
  async deleteAddressBook(
    addressBookId: string,
    targetAccountId?: string,
    options?: { removeContents?: boolean },
  ): Promise<void> {
    const accountId = targetAccountId || this.c.api.getContactsAccountId();
    // Without onDestroyRemoveContents a book that still holds cards is
    // refused with `addressBookHasContents` (RFC 9610 §2.3).
    const result = await contacts.setAddressBooks(this.c.transport, accountId, {
      destroy: [addressBookId],
      ...(options?.removeContents ? { onDestroyRemoveContents: true } : {}),
    }, { onError: 'throw', message: "Failed to delete address book", serverReason: true });
    if (result.notDestroyed?.[addressBookId]) {
      const err = result.notDestroyed[addressBookId];
      throw new Error(err.description || "Failed to delete address book");
    }
  }
  async #fetchPaginatedContacts(
    accountId: string,
    filter?: Record<string, unknown>,
    transport = this.c.transport,
  ): Promise<ContactCard[]> {
    const ids = await contacts.queryContactCardIds(transport, accountId, filter);
    if (ids.length === 0) return [];
    const cards = await contacts.getContactCards(transport, accountId, ids);
    return cards.map((card) => contactFromWire(card as unknown as ContactCard));
  }
  async getContacts(addressBookId?: string, options?: { throwOnError?: boolean }): Promise<ContactCard[]> {
    try {
      const accountId = this.c.api.getContactsAccountId();
      const filter = addressBookId ? { inAddressBook: addressBookId } : undefined;
      return await this.#fetchPaginatedContacts(accountId, filter);
    } catch (error) {
      console.error('Failed to get contacts:', error);
      if (options?.throwOnError) throw error;
      return [];
    }
  }
  /**
   * Throws PartialAccountsError when an account couldn't answer, with what the
   * others gave, so a failure doesn't read as that account having no cards.
   */
  async getAllContacts(options?: { background?: boolean }): Promise<ContactCard[]> {
    const transport = options?.background ? this.c.backgroundTransport : this.c.transport;
    const failed: string[] = [];
    let failure: unknown;
    let allContacts: ContactCard[] = [];
    const primaryId = this.c.api.getContactsAccountId();
    try {
      allContacts = [];
      const accountIds = this.#getContactCapableAccountIds();

      for (const accountId of accountIds) {
        const isPrimary = accountId === primaryId;
        const account = this.c.accounts[accountId];

        try {
          const rawContacts = await this.#fetchPaginatedContacts(accountId, undefined, transport);
          const contacts = rawContacts.map((contact) => ({
            ...contact,
            id: isPrimary ? contact.id : scopedId(accountId, contact.id),
            originalId: contact.id,
            addressBookIds: isPrimary ? contact.addressBookIds : (contact.addressBookIds ? scopedKeys(contact.addressBookIds, accountId) : contact.addressBookIds),
            accountId,
            accountName: account?.name || (isPrimary ? this.c.username : accountId),
            isShared: !isPrimary,
          }));
          allContacts.push(...contacts);
        } catch (error) {
          if (!isPrimary && deniesAccountAccess(error)) continue;
          console.error(`Failed to fetch contacts for account ${accountId}:`, error);
          failed.push(accountId);
          failure ??= error;
        }
      }

      if (failed.length === 0) return allContacts;
    } catch (error) {
      console.error('Failed to fetch all contacts:', error);
      return this.getContacts();
    }
    throw new PartialAccountsError(allContacts, failed, primaryId, failure);
  }
  async getContact(contactId: string, accountId?: string): Promise<ContactCard | null> {
    try {
      const result = await contacts.getContactCard(this.c.transport, accountId || this.c.api.getContactsAccountId(), contactId, { onError: 'empty', empty: null });
      const card = result?.list?.[0];
      return card ? contactFromWire(card as unknown as ContactCard) : null;
    } catch (error) {
      console.error('Failed to get contact:', error);
      return null;
    }
  }
  async createContact(contact: Partial<ContactCard>, targetAccountId?: string): Promise<ContactCard> {
    const accountId = targetAccountId || this.c.api.getContactsAccountId();
    let addressBookIds = contact.addressBookIds;
    if (!addressBookIds || Object.keys(addressBookIds).length === 0) {
      const books = await this.getAddressBooks();
      const defaultBook = books.find(b => b.isDefault) || books[0];
      if (defaultBook) {
        addressBookIds = { [defaultBook.id]: true };
      }
    }

    const contactData = contactToWire(contact, 'create');

    const result = await contacts.setContactCards(this.c.transport, accountId, {
      create: {
        "new-contact": {
          ...contactData,
          //  Stalwart stores the card without one if omitted (#644)
          uid: contact.uid || `urn:uuid:${generateUUID()}`,
          addressBookIds,
        }
      }
    }, { onError: 'throw', message: "Failed to create contact" });

    if (result.notCreated?.["new-contact"]) {
      const error = result.notCreated["new-contact"];
      throw jmapError(error.description || "Failed to create contact", error);
    }

    const createdId = result.created?.["new-contact"]?.id;
    if (createdId) {
      const created = await this.getContact(createdId, accountId);
      if (created) return created;
    }
    throw new Error("Failed to create contact");
  }
  async updateContact(contactId: string, updates: Partial<ContactCard>, targetAccountId?: string): Promise<void> {
    const accountId = targetAccountId || this.c.api.getContactsAccountId();
    const result = await contacts.setContactCards(this.c.transport, accountId, {
      update: { [contactId]: contactToWire(updates, 'update') },
    }, { onError: 'throw', message: "Failed to update contact" });
    if (result.notUpdated?.[contactId]) {
      const error = result.notUpdated[contactId];
      throw jmapError(error.description || "Failed to update contact", error);
    }
  }
  async deleteContact(contactId: string, targetAccountId?: string): Promise<void> {
    const accountId = targetAccountId || this.c.api.getContactsAccountId();
    const result = await contacts.setContactCards(this.c.transport, accountId, {
      destroy: [contactId],
    }, { onError: 'throw', message: "Failed to delete contact" });
    if (result.notDestroyed?.[contactId]) {
      const error = result.notDestroyed[contactId];
      throw new Error(error.description || "Failed to delete contact");
    }
  }
  async searchContacts(query: string): Promise<ContactCard[]> {
    try {
      const allResults: ContactCard[] = [];
      const primaryId = this.c.api.getContactsAccountId();
      const accountIds = this.#getContactCapableAccountIds();

      for (const accountId of accountIds) {
        const isPrimary = accountId === primaryId;
        const account = this.c.accounts[accountId];

        try {
          // Same text rules as mail search (see splitSearchText).
          const rawContacts = await contacts.searchContactCards(this.c.transport, accountId, textFilter(query), 50);
          if (rawContacts) {
            const found = rawContacts.map((card) => contactFromWire(card as unknown as ContactCard)).map((contact) => ({
              ...contact,
              id: isPrimary ? contact.id : scopedId(accountId, contact.id),
              originalId: contact.id,
              accountId,
              accountName: account?.name || (isPrimary ? this.c.username : accountId),
              isShared: !isPrimary,
            }));
            allResults.push(...found);
          }
        } catch (error) {
          if (!isPrimary && deniesAccountAccess(error)) continue;
          console.error(`Failed to search contacts for account ${accountId}:`, error);
        }
      }

      return allResults;
    } catch (error) {
      console.error('Failed to search contacts:', error);
      return [];
    }
  }
}
