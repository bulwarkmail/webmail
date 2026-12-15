import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { AddressBook, ContactCard } from '@/lib/jmap/types';
import { collectContactEmails } from '@/lib/contacts/trusted-senders-book';

export const COLLECTED_ADDRESSES_BOOK_NAME = 'Collected Addresses';

/**
 * The app's own "Collected Addresses" book: people the user wrote to who
 * were in no other book (the setting collectRecipientAddresses).
 */
export function isCollectedAddressesBook(book: AddressBook): boolean {
  return !book.isShared && book.name === COLLECTED_ADDRESSES_BOOK_NAME;
}

/** The card sits in these books and no other. */
export function isOnlyInBooks(contact: ContactCard, bookIds: ReadonlySet<string>): boolean {
  const books = Object.keys(contact.addressBookIds ?? {}).filter((id) => contact.addressBookIds?.[id]);
  return books.length > 0 && books.every((id) => bookIds.has(id));
}

export interface CollectedAddressesBook {
  id: string;
  /** Lowercased addresses the book holds, including those being filed now. */
  addresses: Set<string>;
}

// Each login keeps its own book: a message is collected into the account
// of the login it was sent through.
const collectedAddressesBookByClient = new WeakMap<IJMAPClient, Promise<CollectedAddressesBook>>();

/** The login's "Collected Addresses" book, created on first use. */
export function collectedAddressesBookOf(client: IJMAPClient): Promise<CollectedAddressesBook> {
  let pending = collectedAddressesBookByClient.get(client);
  if (!pending) {
    pending = (async () => {
      // Must throw rather than yield [] on failure, or a hiccup would create
      // a second book (as with the trusted senders book, #730).
      const books = await client.getAddressBooks({ throwOnError: true });
      // Sorted so every client picks the same book when duplicates exist.
      const existing = books.filter(isCollectedAddressesBook).sort((a, b) => a.id.localeCompare(b.id))[0];
      const book = existing ?? await client.createAddressBook(COLLECTED_ADDRESSES_BOOK_NAME);
      const cards = existing ? await client.getContacts(book.id, { throwOnError: true }) : [];
      return { id: book.id, addresses: new Set(collectContactEmails(cards)) };
    })();
    // A failed lookup is retried on the next send instead of sticking.
    pending.catch(() => forgetCollectedAddressesBook(client));
    collectedAddressesBookByClient.set(client, pending);
  }
  return pending;
}

/**
 * Look the book up again on the next send: a card it refused may mean the
 * book was deleted in another client.
 */
export function forgetCollectedAddressesBook(client: IJMAPClient): void {
  collectedAddressesBookByClient.delete(client);
}
