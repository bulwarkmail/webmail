import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { AddressBook, ContactCard } from '@/lib/jmap/types';
import { standInCardName } from '@/lib/contacts/card-name';
import { debug } from '@/lib/debug';

/** Every e-mail address held by the given contacts, lowercased and de-duplicated. */
export function collectContactEmails(contacts: ContactCard[]): string[] {
  const seen = new Set<string>();
  for (const contact of contacts) {
    if (!contact.emails) continue;
    for (const entry of Object.values(contact.emails)) {
      const address = entry.address?.toLowerCase().trim();
      if (address) seen.add(address);
    }
  }
  return Array.from(seen);
}

/** What a card the trusted senders list made can hold: a name and one address. */
const TRUST_CARD_FIELDS = new Set([
  '@type', 'version', 'id', 'uid', 'addressBookIds', 'kind', 'name', 'emails', 'created', 'updated', 'prodId', 'language',
]);

/** Whether a card is only an entry of the trusted senders list, with nothing else to lose. */
export function isBareTrustCard(card: ContactCard): boolean {
  if (card.kind && card.kind !== 'individual') return false;
  if (Object.keys(card.emails ?? {}).length !== 1 || collectContactEmails([card]).length !== 1) return false;
  return Object.entries(card).every(([key, value]) => TRUST_CARD_FIELDS.has(key) || value == null
    || (typeof value === 'object' && Object.keys(value).length === 0));
}

/**
 * Fold duplicate "Trusted Senders" books into the canonical one and delete the
 * emptied leftovers (#730).  Contacts that already exist in the canonical book
 * are dropped rather than copied, so merging never produces two cards for the
 * same address, except a card that holds more than the address: it moves.  A duplicate is only destroyed once every one of its contacts
 * has been moved or removed - if any step fails the book is left untouched so
 * no trusted sender is lost.
 */
export async function consolidateTrustedSenderBooks(
  client: IJMAPClient,
  canonicalBookId: string,
  duplicates: AddressBook[],
  knownEmails: string[]
): Promise<string[]> {
  const emails = new Set(knownEmails);

  for (const duplicate of duplicates) {
    try {
      const contacts = await client.getContacts(duplicate.id, { throwOnError: true });
      for (const contact of contacts) {
        const addresses = collectContactEmails([contact]);
        // Cards filed in other books too must never be destroyed - only unfiled
        // from the duplicate.
        const otherBookIds = Object.keys(contact.addressBookIds || {}).filter(id => id !== duplicate.id);
        const addressBookIds: Record<string, boolean> = {};
        for (const id of otherBookIds) addressBookIds[id] = true;

        const onlyCopy = otherBookIds.length === 0 && !isBareTrustCard(contact);
        if (onlyCopy || addresses.some(address => !emails.has(address))) {
          addressBookIds[canonicalBookId] = true;
          await client.updateContact(contact.id, { addressBookIds });
          addresses.forEach(address => emails.add(address));
        } else if (otherBookIds.length > 0) {
          await client.updateContact(contact.id, { addressBookIds });
        } else {
          await client.deleteContact(contact.id);
        }
      }
      await client.deleteAddressBook(duplicate.id);
      debug.log('contacts', 'Merged duplicate trusted senders book:', duplicate.id);
    } catch (error) {
      debug.error('Failed to merge duplicate trusted senders book:', duplicate.id, error);
    }
  }

  return Array.from(emails);
}

/**
 * Moves the trusted senders kept on this device into the trusted senders
 * book: an address the book lacks becomes a card there. Runs on every load
 * while the book is in use, so turning the book on (by the user, by
 * default or by the v14 settings migration) files the device's list once
 * and a later run finds nothing to do. Two devices filing the same list at
 * the same moment can both create a card for one address; the next load
 * deletes the copy with the later id, the same one on every device, unless
 * that card is filed in another book too or holds more than the address. `known` holds addresses already
 * in the book that `contacts` doesn't list (moved there from a duplicate
 * book). Returns the book's addresses and the device's addresses that could
 * not be filed (kept on the device).
 */
export async function mergeLocalTrustedSenders(
  client: IJMAPClient,
  bookId: string,
  contacts: ContactCard[],
  known: string[],
  local: string[],
): Promise<{ emails: string[]; unfiled: string[] }> {
  const emails = new Set<string>();
  for (const contact of [...contacts].sort((a, b) => a.id.localeCompare(b.id))) {
    const addresses = collectContactEmails([contact]);
    const onlyHere = Object.keys(contact.addressBookIds || {}).every((id) => id === bookId);
    if (addresses.length > 0 && onlyHere && isBareTrustCard(contact) && addresses.every((address) => emails.has(address))) {
      try {
        await client.deleteContact(contact.id);
        debug.log('contacts', 'Removed a second trusted sender card for', addresses.join(', '));
      } catch (error) {
        debug.error('Failed to remove a duplicate trusted sender card:', contact.id, error);
      }
      continue;
    }
    addresses.forEach((address) => emails.add(address));
  }
  known.forEach((address) => emails.add(address));

  const unfiled: string[] = [];
  for (const entry of local) {
    const address = entry.toLowerCase().trim();
    if (!address || emails.has(address)) continue;
    // Domain-wide trust (@company.example) has no contact card: it stays in
    // the device's settings list (#2328).
    if (address.startsWith('@')) {
      unfiled.push(address);
      continue;
    }
    try {
      await client.createContact({
        addressBookIds: { [bookId]: true },
        name: standInCardName(address),
        emails: { email: { address } },
      });
      emails.add(address);
    } catch (error) {
      debug.error('Failed to file a trusted sender in the address book:', address, error);
      unfiled.push(address);
    }
  }
  return { emails: Array.from(emails), unfiled };
}
