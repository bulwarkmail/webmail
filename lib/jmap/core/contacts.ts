/**
 * Contacts (RFC 9610): address books and the JSContact cards in them
 * (RFC 9553). A card is read and written as the server holds it; turning it
 * into the app's shape is the caller's business.
 */
import { answerAt, resultOf, type ErrorPolicy, type GetResult, type SetResult } from './calls';
import { jmapError } from './errors';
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

export interface JmapNameComponent {
  kind: 'given' | 'surname' | 'prefix' | 'suffix' | 'additional' | 'separator' | 'credential' | 'title' | 'middle' | 'given2' | 'surname2' | 'generation';
  value: string;
}

// RFC 9553 JmapAddressComponent
export interface JmapAddressComponent {
  kind: 'room' | 'apartment' | 'floor' | 'building' | 'number' | 'name' | 'block' | 'subDistrict' | 'district' | 'locality' | 'region' | 'postcode' | 'country' | 'direction' | 'landmark' | 'postOfficeBox' | 'separator' | string;
  value: string;
  phonetic?: string;
}

// RFC 9553 JmapPartialDate
export interface JmapPartialDate {
  '@type'?: 'PartialDate';
  year?: number;
  month?: number;
  day?: number;
  calendarScale?: string;
}

// RFC 9553 JmapTimestamp
export interface JmapTimestamp {
  '@type': 'Timestamp';
  utc: string;
}

export type JmapAnniversaryDate = string | JmapPartialDate | JmapTimestamp;

/** A JSContact card (RFC 9553) with the address books it is in (RFC 9610). */
export interface JmapContactCardProperties {
  id: string;
  uid?: string;
  addressBookIds?: Record<string, boolean>;
  kind?: 'individual' | 'group' | 'org' | 'location' | 'device' | 'application';
  language?: string;
  name?: JmapContactName;
  nicknames?: Record<string, JmapContactNickname>;
  emails?: Record<string, JmapContactEmail>;
  phones?: Record<string, JmapContactPhone>;
  onlineServices?: Record<string, JmapContactOnlineService>;
  preferredLanguages?: Record<string, JmapContactLanguagePref>;
  organizations?: Record<string, JmapContactOrganization>;
  titles?: Record<string, JmapContactTitle>;
  addresses?: Record<string, JmapContactAddress>;
  anniversaries?: Record<string, JmapContactAnniversary>;
  personalInfo?: Record<string, JmapContactPersonalInfo>;
  notes?: Record<string, JmapContactNote>;
  media?: Record<string, JmapContactMedia>;
  cryptoKeys?: Record<string, JmapContactCryptoKey>;
  directories?: Record<string, JmapContactDirectory>;
  links?: Record<string, JmapContactLink>;
  relatedTo?: Record<string, JmapContactRelation>;
  keywords?: Record<string, boolean>;
  members?: Record<string, boolean>;
  speakToAs?: {
    grammaticalGender?: string;
    pronouns?: Record<string, { pronouns: string; pref?: number; contexts?: Record<string, boolean> }>;
  };
  calendars?: Record<string, { uri: string; kind?: 'calendar' | 'freeBusy'; mediaType?: string; contexts?: Record<string, boolean> }>;
  schedulingAddresses?: Record<string, { uri: string; contexts?: Record<string, boolean>; pref?: number }>;
  prodId?: string;
  created?: string;
  updated?: string;
}

/** A card as the server sends it: the typed properties, and any others it carries. */
export interface JmapContactCard extends JmapContactCardProperties {
  [property: string]: unknown;
}

export interface JmapContactName {
  components?: JmapNameComponent[];
  isOrdered?: boolean;
  full?: string;
  defaultSeparator?: string;
}

export interface JmapContactEmail {
  address: string;
  contexts?: Record<string, boolean>;
  label?: string;
  pref?: number;
}

export interface JmapContactPhone {
  number: string;
  contexts?: Record<string, boolean>;
  features?: Record<string, boolean>;
  label?: string;
  pref?: number;
}

export interface JmapContactOnlineService {
  service?: string;
  uri: string;
  user?: string;
  contexts?: Record<string, boolean>;
  label?: string;
  pref?: number;
}

export interface JmapContactLanguagePref {
  language: string;
  contexts?: Record<string, boolean>;
  pref?: number;
}

export interface JmapContactOrganization {
  name?: string;
  units?: Array<{ name: string }>;
  sortAs?: string;
}

export interface JmapContactTitle {
  name: string;
  kind?: 'title' | 'role';
  organizationId?: string;
}

export interface JmapContactAddress {
  // RFC 9553 format
  components?: JmapAddressComponent[];
  full?: string;
  isOrdered?: boolean;
  defaultSeparator?: string;
  // Legacy flat fields (from vCard import)
  street?: string;
  locality?: string;
  region?: string;
  postcode?: string;
  country?: string;
  countryCode?: string;
  fullAddress?: string;
  coordinates?: string;
  timeZone?: string;
  contexts?: Record<string, boolean>;
  label?: string;
  pref?: number;
}

export interface JmapContactNickname {
  name: string;
  contexts?: Record<string, boolean>;
}

export interface JmapContactNote {
  note: string;
  created?: string;
  author?: { name?: string; uri?: string };
}

export interface JmapContactMedia {
  kind: 'photo' | 'sound' | 'logo';
  uri?: string;
  blobId?: string;
  mediaType?: string;
  label?: string;
  pref?: number;
  contexts?: Record<string, boolean>;
}

export interface JmapContactAnniversary {
  '@type'?: 'Anniversary';
  kind: 'birth' | 'death' | 'wedding' | 'other';
  date: JmapAnniversaryDate;
  place?: JmapContactAddress;
}

export interface JmapContactPersonalInfo {
  kind: 'expertise' | 'hobby' | 'interest' | 'other';
  value: string;
  level?: 'high' | 'medium' | 'low';
}

export interface JmapContactCryptoKey {
  uri: string;
  mediaType?: string;
  contexts?: Record<string, boolean>;
}

export interface JmapContactDirectory {
  uri: string;
  kind?: 'directory' | 'entry';
  mediaType?: string;
}

export interface JmapContactLink {
  uri: string;
  kind?: 'contact' | 'generic';
  mediaType?: string;
  contexts?: Record<string, boolean>;
  label?: string;
  pref?: number;
}

export interface JmapContactRelation {
  relation?: Record<string, boolean>;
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
 * Whether a query's page ends the list after `read` ids. A server may answer
 * with fewer ids than asked for (RFC 8620 §5.5), so a short page is the end
 * only when no total says more is left.
 */
function isLastPage(ids: string[], total: unknown, read: number, asked: number): boolean {
  return ids.length === 0 || (typeof total === "number" ? read >= total : ids.length < asked);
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
    const queryArgs: Record<string, unknown> = { accountId, position, limit: batchSize, calculateTotal: true };
    if (filter) queryArgs.filter = filter;
    const response = await t.request([["ContactCard/query", queryArgs, "q"]], contactsUsing(t));
    const answer = answerAt(response);
    if (answer?.[0] === "error") throw jmapError(answer[1]?.description || answer[1]?.type || "ContactCard/query failed", answer[1]);
    if (answer?.[0] !== "ContactCard/query") break;

    const ids: string[] = answer[1].ids || [];
    allIds.push(...ids);
    position += ids.length;
    if (isLastPage(ids, answer[1].total, position, batchSize)) break;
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
    if (answer?.[0] === "error") throw jmapError(answer[1]?.description || answer[1]?.type || "ContactCard/get failed", answer[1]);
    if (answer?.[0] === "ContactCard/get") cards.push(...((answer[1].list || []) as JmapContactCard[]));
  }
  return cards;
}

/**
 * Fetches every card matching `filter`, combining the first `ContactCard/query`
 * and `ContactCard/get` via a `#ids` back-reference into a single round trip
 * when all cards fit in one `maxObjectsInGet` page.
 */
export async function queryAndGetContactCards(t: JmapTransport, accountId: string, filter?: Record<string, unknown>): Promise<JmapContactCard[]> {
  const batchSize = t.limits().maxObjectsInGet;
  const queryArgs: Record<string, unknown> = { accountId, position: 0, limit: batchSize, calculateTotal: true };
  if (filter) queryArgs.filter = filter;
  const response = await t.request([
    ["ContactCard/query", queryArgs, "q"],
    ["ContactCard/get", {
      accountId,
      "#ids": { resultOf: "q", name: "ContactCard/query", path: "/ids" },
    }, "g"],
  ], contactsUsing(t));
  const qAnswer = answerAt(response, 0);
  if (qAnswer?.[0] === "error") throw jmapError(qAnswer[1]?.description || qAnswer[1]?.type || "ContactCard/query failed", qAnswer[1]);
  const gAnswer = answerAt(response, 1);
  if (gAnswer?.[0] === "error") throw jmapError(gAnswer[1]?.description || gAnswer[1]?.type || "ContactCard/get failed", gAnswer[1]);
  const cards: JmapContactCard[] = gAnswer?.[0] === "ContactCard/get" ? ((gAnswer[1].list || []) as JmapContactCard[]) : [];
  if (qAnswer?.[0] !== "ContactCard/query") return cards;
  const firstIds: string[] = qAnswer[1].ids || [];
  if (isLastPage(firstIds, qAnswer[1].total, firstIds.length, batchSize)) return cards;

  const restIds: string[] = [];
  let position = firstIds.length;
  for (;;) {
    const nextArgs: Record<string, unknown> = { accountId, position, limit: batchSize, calculateTotal: true };
    if (filter) nextArgs.filter = filter;
    const nextResp = await t.request([["ContactCard/query", nextArgs, "q"]], contactsUsing(t));
    const answer = answerAt(nextResp);
    if (answer?.[0] === "error") throw jmapError(answer[1]?.description || answer[1]?.type || "ContactCard/query failed", answer[1]);
    if (answer?.[0] !== "ContactCard/query") break;
    const ids: string[] = answer[1].ids || [];
    restIds.push(...ids);
    position += ids.length;
    if (isLastPage(ids, answer[1].total, position, batchSize)) break;
  }
  if (restIds.length > 0) cards.push(...await getContactCards(t, accountId, restIds));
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
