import type { AddressBook, ContactCard } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { buildCrossAccountIdPrefix, resolveAccountClient, stripLocalAccountPrefix } from '@/lib/cross-account-ids';
import { scopedId, scopedKeys, splitScopedId } from '@/lib/jmap/scoped-ids';

// Namespaced per login as described in lib/cross-account-ids.ts.
export function prefixAddressBooksWithLocalAccount(
  books: AddressBook[],
  localAccountId: string,
): AddressBook[] {
  const prefix = buildCrossAccountIdPrefix(localAccountId);
  return books.map((b) => ({
    ...b,
    id: `${prefix}${b.id}`,
    originalId: b.originalId ?? b.id,
    localAccountId,
  }));
}

export function prefixContactsWithLocalAccount(
  contacts: ContactCard[],
  localAccountId: string,
): ContactCard[] {
  const prefix = buildCrossAccountIdPrefix(localAccountId);
  return contacts.map((c) => ({
    ...c,
    id: `${prefix}${c.id}`,
    originalId: c.originalId ?? c.id,
    localAccountId,
    addressBookIds: c.addressBookIds
      ? Object.fromEntries(
          Object.entries(c.addressBookIds).map(([bookId, v]) => [`${prefix}${bookId}`, v]),
        )
      : c.addressBookIds,
  }));
}

/**
 * A card created in a shared account, under the ids the listings give it
 * (scoped to that account, like its address books).
 */
export function sharedAccountCard(card: ContactCard, accountId: string, accountName: string | undefined): ContactCard {
  return {
    ...card,
    id: scopedId(accountId, card.id),
    originalId: card.id,
    accountId,
    accountName,
    isShared: true,
    addressBookIds: scopedKeys(card.addressBookIds ?? {}, accountId),
  };
}

/**
 * Where a change to a card, group or address book goes: the client of its
 * login, its raw server id and, for a shared account's, that account.
 * Resolving the client throws "Not connected" when its login is gone.
 */
export function serverRef(
  client: IJMAPClient,
  entity: Pick<ContactCard, 'originalId' | 'localAccountId' | 'isShared' | 'accountId'> | undefined,
  id: string,
): { client: IJMAPClient; id: string; accountId: string | undefined } {
  return {
    client: resolveAccountClient(client, entity?.localAccountId),
    id: entity?.originalId || stripLocalAccountPrefix(id, entity?.localAccountId),
    accountId: entity?.isShared ? entity.accountId : undefined,
  };
}

/**
 * Map the address-book ids the UI works with (namespaced per shared account
 * as `accountId:bookId`, and per local account as `local::bookId` in
 * multi-account Pro mode - possibly both) back to the raw server ids that
 * `ContactCard/set` accepts. Resolution goes through the loaded address-book
 * list first, since every book carries its `originalId`; ids that are not in
 * the list (stale state, tests) fall back to stripping the known prefixes.
 * Sending a namespaced id makes Stalwart reject the card with "Contact has
 * to belong to at least one address book" (#133, #1043).
 */
export function resolveRawAddressBookIds(
  addressBookIds: Record<string, boolean>,
  books: AddressBook[],
  owner?: { localAccountId?: string; accountId?: string; isShared?: boolean },
): { addressBookIds: Record<string, boolean>; sharedAccountId?: string; localAccountId?: string } {
  const raw: Record<string, boolean> = {};
  let sharedAccountId: string | undefined;
  let localAccountId = owner?.localAccountId;
  for (const [bookId, value] of Object.entries(addressBookIds)) {
    const book = books.find(b => b.id === bookId);
    if (book?.localAccountId) localAccountId = book.localAccountId;
    if (book?.isShared && book.accountId) sharedAccountId = book.accountId;
    if (book?.originalId) {
      raw[book.originalId] = value;
      continue;
    }
    let stripped = stripLocalAccountPrefix(bookId, localAccountId);
    const scoped = splitScopedId(stripped);
    if (owner?.isShared && owner.accountId && scoped?.accountId === owner.accountId) stripped = scoped.id;
    raw[stripped] = value;
  }
  return { addressBookIds: raw, sharedAccountId, localAccountId };
}
