import type { ContactCard } from '@/lib/jmap/types';
import { cardNameFromText, standInCardName } from '@/lib/contacts/card-name';
import { generateUUID } from '@/lib/uuid';
import { useAuthStore } from '@/stores/auth-store';
import { useContactStore } from '@/stores/contact-store';

/**
 * Saves an address from a message as a new contact: on the server when the
 * account syncs contacts, in this browser otherwise. True when it was saved.
 */
export async function addAddressToContacts(address: string, name?: string): Promise<boolean> {
  const { createContact, addLocalContact, supportsSync } = useContactStore.getState();
  const client = useAuthStore.getState().client;
  const contactData: Partial<ContactCard> = {
    emails: { email: { address } },
    name: name?.trim() ? cardNameFromText(name) : standInCardName(address),
  };
  const created = client && supportsSync
    ? await createContact(client, contactData)
    : await addLocalContact({ id: `local-${generateUUID()}`, addressBookIds: {}, ...contactData } as ContactCard);
  return !!created;
}
