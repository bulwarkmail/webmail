/**
 * Contacts (RFC 9610): address books and the JSContact cards in them
 * (RFC 9553). A card is read and written as the server holds it; turning it
 * into the app's shape is the caller's business.
 */
import { answerAt, resultOf, type ErrorPolicy, type GetResult, type SetResult } from './calls';
import { getObjects, setObjects } from './methods';
import { CONTACTS_CAPABILITY, PRINCIPALS_OWNER_CAPABILITY, usingCapabilities } from './protocol';
import type { JmapTransport } from './transport';

export interface JmapAddressBookRights {
  mayRead: boolean;
  mayWrite: boolean;
  mayShare?: boolean;
  mayDelete: boolean;
}

export interface JmapAddressBook {
  id: string;
  name: string;
  description?: string | null;
  sortOrder?: number;
  isDefault?: boolean;
  isSubscribed?: boolean;
  myRights?: JmapAddressBookRights;
  shareWith?: Record<string, JmapAddressBookRights> | null;
}

/** A JSContact card as the server sends it: the properties are the card's own. */
export interface JmapContactCard {
  id: string;
  uid?: string;
  addressBookIds?: Record<string, boolean>;
  [property: string]: unknown;
}

// A server's default property list for AddressBook/get may leave shareWith
// out (Stalwart's does), and existing shares would be invisible.
export const ADDRESS_BOOK_PROPERTIES = [
  "id",
  "name",
  "description",
  "sortOrder",
  "isDefault",
  "isSubscribed",
  "shareWith",
  "myRights",
] as const;

/** `using` for contact calls, with principals:owner where the session advertises it. */
export function contactsUsing(t: JmapTransport): string[] {
  const using = usingCapabilities(CONTACTS_CAPABILITY);
  if (t.hasCapability(PRINCIPALS_OWNER_CAPABILITY)) using.push(PRINCIPALS_OWNER_CAPABILITY);
  return using;
}

export function getAddressBooks<E = GetResult<JmapAddressBook>>(
  t: JmapTransport,
  accountId: string,
  policy: ErrorPolicy<GetResult<JmapAddressBook> | E>,
): Promise<GetResult<JmapAddressBook> | E> {
  return getObjects<JmapAddressBook, E>(t, "AddressBook", { accountId, properties: ADDRESS_BOOK_PROPERTIES }, contactsUsing(t), policy);
}

/** AddressBook/set of `args` (create, update, destroy, onDestroyRemoveContents ...). */
export function setAddressBooks<E = SetResult<JmapAddressBook>>(
  t: JmapTransport,
  accountId: string,
  args: Record<string, unknown>,
  policy: ErrorPolicy<SetResult<JmapAddressBook> | E>,
): Promise<SetResult<JmapAddressBook> | E> {
  return setObjects<JmapAddressBook, E>(t, "AddressBook", { accountId, ...args }, contactsUsing(t), policy);
}

/**
 * Every card id `filter` matches, paged by maxObjectsInGet. A refused query
 * throws: it isn't an empty address book. A missing answer ends the listing.
 */
export async function queryContactCardIds(t: JmapTransport, accountId: string, filter?: Record<string, unknown>): Promise<string[]> {
  const batchSize = t.limits().maxObjectsInGet;
  const allIds: string[] = [];
  let position = 0;
  for (;;) {
    const queryArgs: Record<string, unknown> = { accountId, position, limit: batchSize };
    if (filter) queryArgs.filter = filter;
    const response = await t.request([["ContactCard/query", queryArgs, "q"]], contactsUsing(t));
    const answer = answerAt(response);
    if (answer?.[0] === "error") throw new Error(answer[1]?.description || answer[1]?.type || "ContactCard/query failed");
    if (answer?.[0] !== "ContactCard/query") break;

    const ids: string[] = answer[1].ids || [];
    allIds.push(...ids);
    const total: number = answer[1].total ?? -1;
    if (ids.length < batchSize || (total > 0 && allIds.length >= total)) break;
    position += ids.length;
  }
  return allIds;
}

/**
 * The cards of `ids`, maxObjectsInGet to a request. A refused request throws;
 * one left unanswered adds nothing.
 */
export async function getContactCards(t: JmapTransport, accountId: string, ids: string[]): Promise<JmapContactCard[]> {
  const batchSize = t.limits().maxObjectsInGet;
  const cards: JmapContactCard[] = [];
  for (let i = 0; i < ids.length; i += batchSize) {
    const response = await t.request([["ContactCard/get", { accountId, ids: ids.slice(i, i + batchSize) }, "g"]], contactsUsing(t));
    const answer = answerAt(response);
    if (answer?.[0] === "error") throw new Error(answer[1]?.description || answer[1]?.type || "ContactCard/get failed");
    if (answer?.[0] === "ContactCard/get") cards.push(...((answer[1].list || []) as JmapContactCard[]));
  }
  return cards;
}

/** One card; `policy` covers a refused call. */
export function getContactCard<E = GetResult<JmapContactCard>>(
  t: JmapTransport,
  accountId: string,
  id: string,
  policy: ErrorPolicy<GetResult<JmapContactCard> | E>,
): Promise<GetResult<JmapContactCard> | E> {
  return getObjects<JmapContactCard, E>(t, "ContactCard", { accountId, ids: [id] }, contactsUsing(t), policy);
}

/** ContactCard/set of `args` (create, update, destroy). */
export function setContactCards<E = SetResult<JmapContactCard>>(
  t: JmapTransport,
  accountId: string,
  args: Record<string, unknown>,
  policy: ErrorPolicy<SetResult<JmapContactCard> | E>,
): Promise<SetResult<JmapContactCard> | E> {
  return setObjects<JmapContactCard, E>(t, "ContactCard", { accountId, ...args }, contactsUsing(t), policy);
}

/** The first `limit` cards `filter` matches, in one request; null when the server didn't give them. */
export async function searchContactCards(t: JmapTransport, accountId: string, filter: Record<string, unknown>, limit: number): Promise<JmapContactCard[] | null> {
  const response = await t.request([
    ["ContactCard/query", { accountId, filter, limit }, "0"],
    ["ContactCard/get", {
      accountId,
      "#ids": { resultOf: "0", name: "ContactCard/query", path: "/ids" },
    }, "1"],
  ], contactsUsing(t));
  const result = resultOf(answerAt(response, 1), "ContactCard/get");
  return result ? (result.list || []) as JmapContactCard[] : null;
}
