import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ContactCard, AddressBook, AddressBookRights, ContactName, ContactMedia } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { loadScopedPrincipalDirectory } from '@/lib/directory-scope';
import { generateUUID } from '@/lib/utils';
import { debug } from '@/lib/debug';
import { calendarHooks, contactHooks, settingsHooks } from '@/lib/plugin-hooks';
import { BIRTHDAY_CALENDAR_ID } from '@/lib/birthday-calendar';
import { useSettingsStore } from './settings-store';
import { useIdentityStore } from './identity-store';
import { getClientByLocalAccountId } from './client-registry';
import { usePolicyStore } from './policy-store';
import { sanitizeDisplayName, splitMailbox } from '@/lib/rfc5322-mailbox';
import { inlineContactMedia, writeContactWithNewPhoto, type ContactSaveOptions } from '@/lib/contact-media';
import { contactToView } from '@/lib/plugin-projection';
import { PrincipalsRequestError } from '@/lib/jmap/principals-error';
import { PartialAccountsError, partialAccounts, withFailedAccountsKept } from '@/lib/jmap/partial-accounts';
import type { Email, EmailAddress, Principal } from '@/lib/jmap/types';
import { currentStoreEpoch } from '@/lib/store-epoch';
import { membersOfGroup, planGroupMoves, type MergePlan } from '@/lib/contacts/merge';
import { planRelatedToCleanup } from '@/lib/contact-related';

/** What a merge changed, to put it back with Undo. */
export interface MergeUndo {
  keepId: string;
  /** The kept card's values before, for each property the merge changed (undefined: it had none). */
  before: Partial<ContactCard>;
  /** The merged cards as they were; their photos as data: URIs, since their blobs go with them. */
  others: ContactCard[];
  /** The groups' members before the merge. */
  groups: Array<{ groupId: string; members: Record<string, boolean> }>;
  /** Some step after the kept card's update failed or was stopped: not all cards are gone. */
  incomplete?: boolean;
}

/** A contact that is about to be created, projected for plugins (no id yet). */
function draftContactView(contact: Partial<ContactCard>) {
  return contactToView({ addressBookIds: {}, ...contact, id: contact.id ?? '' } as ContactCard);
}

function notifyBirthdayCalendarIfEnabled() {
  try {
    if (useSettingsStore.getState().showBirthdayCalendar) {
      void calendarHooks.onCalendarChange.emit({ calendarId: BIRTHDAY_CALENDAR_ID, change: 'updated' });
    }
  } catch {
    // Ignore when stores not initialized in unit tests
  }
}

function sameIdSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/** One compose-autocomplete suggestion: a person, or a contact group. */
type RecipientSuggestion = { name: string; email: string; group?: { id: string; memberCount: number } };

/** How many suggestions the compose autocomplete offers. */
const MAX_SUGGESTIONS = 10;

/**
 * How well `query` (lowercase) matches any of `texts`: 0 at the start of a
 * word ("an" in "Anna" or "an@x"), 1 inside a word ("an" in "Daniel"),
 * -1 not at all. Word starts come first in the suggestions.
 */
function matchRank(query: string, ...texts: (string | undefined)[]): number {
  let rank = -1;
  for (const text of texts) {
    if (!text) continue;
    const lower = text.toLowerCase();
    for (let at = lower.indexOf(query); at !== -1; at = lower.indexOf(query, at + 1)) {
      if (at === 0 || !/[\p{L}\p{N}]/u.test(lower[at - 1])) return 0;
      rank = 1;
    }
  }
  return rank;
}

/**
 * Reduces every suggestion to a clean display name plus a bare address and
 * collapses the ones that resolve to the same address.
 *
 * Contacts whose stored name is really a whole mailbox ("Jane <j@x.com>", the
 * usual result of a flattened vCard import) otherwise show up next to the
 * properly parsed card as a second, raw-looking suggestion, and picking that
 * one composes a malformed recipient the receiving server rejects (#672).
 * Groups carry no address and pass through untouched.
 */
function normalizeSuggestions(results: RecipientSuggestion[]): RecipientSuggestion[] {
  const out: RecipientSuggestion[] = [];
  const indexByEmail = new Map<string, number>();
  for (const r of results) {
    if (r.group) {
      out.push(r);
      continue;
    }
    const mailbox = splitMailbox(r.email);
    if (!mailbox.email) continue;
    // The name loses any address it carries; when that leaves nothing, the one
    // the address field itself carried ("Jane <j@x.com>" stored as the address)
    // stands in.
    const name = sanitizeDisplayName(r.name) || mailbox.name || '';
    const suggestion = { name: name === mailbox.email ? '' : name, email: mailbox.email };
    const key = mailbox.email.toLowerCase();
    const seenAt = indexByEmail.get(key);
    if (seenAt === undefined) {
      indexByEmail.set(key, out.length);
      out.push(suggestion);
    } else if (!out[seenAt].name && suggestion.name) {
      // Keep the first hit's position but take a display name it was missing.
      out[seenAt].name = suggestion.name;
    }
  }
  return out;
}

/** One connected JMAP account for contact multi-account aggregation. */
export interface ContactAccountClient {
  localAccountId: string;
  client: IJMAPClient;
}

// The newest list fetch of each kind, one login's or every login's; an older
// answer is dropped.
let contactsLoadSeq = 0;
let addressBooksLoadSeq = 0;

/**
 * Prefix used to namespace contact/address-book IDs when the Pro shell
 * aggregates across accounts. EVERY aggregated account is namespaced (including
 * the active one); single-account paths carry no localAccountId and stay raw.
 */
const CROSS_ACCOUNT_ID_DELIMITER = '::';

function buildCrossAccountIdPrefix(localAccountId: string): string {
  return `${localAccountId}${CROSS_ACCOUNT_ID_DELIMITER}`;
}

// EVERY aggregated account is namespaced, including the active one, so an id
// stably identifies (account, entity) regardless of which account is active -
// otherwise switching accounts flipped the id form and broke mutation routing /
// selection. Invariant: namespaced iff `localAccountId` is set; `originalId`
// holds the raw id. Mutations already resolve raw via `originalId ||
// stripLocalAccountPrefix`, so they keep working. Mirrors the calendar store.
function prefixAddressBooksWithLocalAccount(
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

function prefixContactsWithLocalAccount(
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
 * Route mutations back through the client that owns the target entity
 * when in multi-account Pro mode. See [[useProMultiAccountContacts]].
 *
 * Lookup goes through `client-registry` (not a direct auth-store import)
 * to avoid a top-level cycle: auth-store already imports this module to
 * bootstrap feature stores after login.
 *
 * Throws "Not connected" when that login has no client: card and address
 * book ids repeat across accounts, so through another login the same id is
 * another card.
 */
function resolveAccountClient<T extends IJMAPClient>(active: T, localAccountId?: string): T {
  if (!localAccountId) return active;
  const lookup = getClientByLocalAccountId(localAccountId) as T | undefined;
  if (!lookup) throw new Error('Not connected');
  return lookup;
}

/** A contact group would hold cards of two logins; it is not created. */
export class MixedGroupAccountsError extends Error {
  constructor() {
    super('Group members belong to different accounts');
    this.name = 'MixedGroupAccountsError';
  }
}

/**
 * A member picked for a group is no longer listed (deleted, or its login
 * signed out, while the form was open). Its id names no card here, so it
 * can't say which login the group goes to: nothing is written.
 */
export class GroupMemberGoneError extends Error {
  constructor() {
    super('A group member is no longer listed');
    this.name = 'GroupMemberGoneError';
  }
}

function stripLocalAccountPrefix(id: string, localAccountId?: string): string {
  if (!localAccountId) return id;
  const prefix = `${localAccountId}${CROSS_ACCOUNT_ID_DELIMITER}`;
  return id.startsWith(prefix) ? id.slice(prefix.length) : id;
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
function resolveRawAddressBookIds(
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
    if (owner?.isShared && owner.accountId && stripped.startsWith(`${owner.accountId}:`)) {
      stripped = stripped.slice(owner.accountId.length + 1);
    }
    raw[stripped] = value;
  }
  return { addressBookIds: raw, sharedAccountId, localAccountId };
}

export function getContactDisplayName(contact: ContactCard): string {
  if (contact.name) {
    // The card's own display name (RFC 9553 name.full, vCard FN) first: an
    // imported "Dr. Jürgen Müller" stays that, and this app's form keeps it
    // in step with the parts it writes.
    if (contact.name.full?.trim()) return contact.name.full.trim();
    if (contact.name.components && contact.name.components.length > 0) {
      const given = contact.name.components.find(c => c.kind === 'given')?.value || '';
      const surname = contact.name.components.find(c => c.kind === 'surname')?.value || '';
      const full = [given, surname].filter(Boolean).join(' ');
      if (full) return full;
    }
  }
  if (contact.nicknames) {
    const nick = Object.values(contact.nicknames)[0];
    if (nick?.name) return nick.name;
  }
  if (contact.organizations) {
    const org = Object.values(contact.organizations)[0];
    if (org?.name) return org.name;
  }
  if (contact.emails) {
    const email = Object.values(contact.emails)[0];
    if (email?.address) return email.address;
  }
  return '';
}

/**
 * The card an address belongs to, matched case-insensitively. A message
 * header that carries the address alone uses the card's name, as a desktop
 * mail app reading its address book does.
 */
export function findContactByAddress(contacts: ContactCard[] | null | undefined, address: string): ContactCard | null {
  const wanted = address.trim().toLowerCase();
  if (!wanted || !contacts) return null;
  return contacts.find((contact) =>
    !!contact.emails && Object.values(contact.emails).some((e) => e.address.toLowerCase() === wanted),
  ) ?? null;
}

/**
 * The card's name on its own, '' when the card carries none: the address
 * `getContactDisplayName` falls back to is not a name to show in a header.
 */
export function getContactNameOnly(contact: ContactCard): string {
  const shown = getContactDisplayName(contact);
  if (!shown) return '';
  const emails = contact.emails ? Object.values(contact.emails) : [];
  return emails.some((e) => e.address.toLowerCase() === shown.toLowerCase()) ? '' : shown;
}

// Name used to order (and letter-group) the contact list. With `byLastName`
// the surname leads ("Smith, Alice") so family members sit together (#963).
// Contacts without a structured surname fall back to the last word of
// `name.full`; everything else (nickname, org, email) keeps the display name.
export function getContactSortName(contact: ContactCard, byLastName: boolean): string {
  const display = getContactDisplayName(contact);
  if (!byLastName) return display;
  const components = contact.name?.components;
  if (components && components.length > 0) {
    const pick = (...kinds: string[]) =>
      components.filter(c => kinds.includes(c.kind) && c.value).map(c => c.value).join(' ');
    const surname = pick('surname', 'surname2');
    if (surname) {
      const rest = pick('given', 'given2', 'middle', 'additional');
      return rest ? `${surname}, ${rest}` : surname;
    }
  }
  const full = contact.name?.full;
  if (full && display === full) {
    const words = full.trim().split(/\s+/);
    if (words.length > 1) {
      const last = words[words.length - 1];
      return `${last}, ${words.slice(0, -1).join(' ')}`;
    }
  }
  return display;
}

export function getContactPrimaryEmail(contact: ContactCard): string {
  if (!contact.emails) return '';
  return Object.values(contact.emails)[0]?.address || '';
}

/**
 * The address a group member key names, when it is a mailto: URI rather than
 * a card's uid. Groups from CardDAV clients and migrated distribution lists
 * name members that way (RFC 6350 §6.6.5), and Stalwart keeps it verbatim.
 */
export function memberKeyAddress(key: string): string | null {
  if (!/^mailto:/i.test(key)) return null;
  let address = key.slice('mailto:'.length).split('?')[0];
  try {
    address = decodeURIComponent(address);
  } catch {
    // Not %-encoded as it should be: the address as written.
  }
  address = address.trim();
  return address.includes('@') ? address : null;
}

/** One recipient of a group: a card member's name and address, or a bare address. */
export interface GroupRecipient {
  name?: string;
  email: string;
}

// Some JMAP servers (notably Stalwart, see issue #307) emit photo data URIs
// without a mediatype, like `data:base64,...` or `data:;base64,...`. Per
// RFC 2397 the missing/empty mediatype defaults to `text/plain`, so browsers
// won't render the bytes as an image. Rewrite to include a mediatype.
export function normalizeContactPhotoUri(uri: string, mediaType?: string): string {
  const mime = mediaType && mediaType.includes('/') ? mediaType : 'image/jpeg';
  if (uri.startsWith('data:base64,')) {
    return `data:${mime};base64,${uri.slice('data:base64,'.length)}`;
  }
  if (uri.startsWith('data:;base64,')) {
    return `data:${mime};base64,${uri.slice('data:;base64,'.length)}`;
  }
  return uri;
}

/**
 * A contact photo as something to show: a URI (https, or a data: URI with
 * its media type fixed), or a blob that still has to be downloaded. Stalwart
 * 1.0 returns every embedded photo as a blob; 0.16 as a data: URI.
 */
export type ContactPhotoRef =
  | { uri: string }
  | { blobId: string; mediaType?: string; accountId?: string; localAccountId?: string };

/**
 * The card's photo entry and its key: the `media` entry of kind photo with
 * the lowest `pref` (RFC 9553: unset counts as least preferred), the first
 * one on a tie.
 */
export function findContactPhotoEntry(contact: Pick<ContactCard, 'media'>): [string, ContactMedia] | undefined {
  let found: [string, ContactMedia] | undefined;
  for (const [key, media] of Object.entries(contact.media ?? {})) {
    if (media?.kind !== 'photo' || !(media.uri || media.blobId)) continue;
    if (!found || (media.pref ?? Infinity) < (found[1].pref ?? Infinity)) found = [key, media];
  }
  return found;
}

export function getContactPhotoRef(contact: ContactCard): ContactPhotoRef | undefined {
  const media = findContactPhotoEntry(contact)?.[1];
  if (media?.uri) return { uri: normalizeContactPhotoUri(media.uri, media.mediaType) };
  if (media?.blobId) {
    return { blobId: media.blobId, mediaType: media.mediaType, accountId: contact.accountId, localAccountId: contact.localAccountId };
  }
  return undefined;
}

export function hasContactPhoto(contact: ContactCard): boolean {
  return !!findContactPhotoEntry(contact);
}

/** The photo URI, for callers that cannot download a blob photo. */
export function getContactPhotoUri(contact: ContactCard): string | undefined {
  const ref = getContactPhotoRef(contact);
  return ref && 'uri' in ref ? ref.uri : undefined;
}

const photoIndexes = new WeakMap<ContactCard[], Map<string, ContactPhotoRef>>();

/**
 * Lowercased address to the photo of the first contact that has both, built
 * once per contacts array. Every avatar looks its sender up here; scanning
 * all contacts per avatar was quadratic on the mail list.
 */
export function getContactPhotoIndex(contacts: ContactCard[]): Map<string, ContactPhotoRef> {
  let index = photoIndexes.get(contacts);
  if (!index) {
    index = new Map();
    for (const contact of contacts) {
      const photo = getContactPhotoRef(contact);
      if (!photo) continue;
      for (const entry of Object.values(contact.emails ?? {})) {
        const address = entry?.address?.toLowerCase();
        if (address && !index.has(address)) index.set(address, photo);
      }
    }
    photoIndexes.set(contacts, index);
  }
  return index;
}

export const TRUSTED_SENDERS_BOOK_NAME = 'Trusted Senders';

/** In-flight trusted senders load, shared by all callers to keep it single-flight. */
let trustedSendersLoadPromise: Promise<void> | null = null;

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

interface CollectedAddressesBook {
  id: string;
  /** Lowercased addresses the book holds, including those being filed now. */
  addresses: Set<string>;
}

// Each login keeps its own book: a message is collected into the account
// of the login it was sent through.
const collectedAddressesBookByClient = new WeakMap<IJMAPClient, Promise<CollectedAddressesBook>>();

function collectedAddressesBookOf(client: IJMAPClient): Promise<CollectedAddressesBook> {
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
    pending.catch(() => collectedAddressesBookByClient.delete(client));
    collectedAddressesBookByClient.set(client, pending);
  }
  return pending;
}

// The store's `sentMailboxId` is the Sent folder of the account in view, and
// `sentMailboxOwner` the client it came from. A message composed from another
// account's identity searches through that account's client, where the id
// means nothing (the Gmail bridge rejects it: "Invalid Gmail object id"), so
// such a client looks its own Sent folder up once.
let sentMailboxOwner: IJMAPClient | null = null;
const sentMailboxByClient = new WeakMap<IJMAPClient, Promise<string | null>>();

// A shared account's Sent folder, for a message sent from that account's
// address: the raw JMAP id, or null when it has none or can't be read.
const sharedSentMailboxByClient = new WeakMap<IJMAPClient, Map<string, Promise<string | null>>>();

function sharedSentMailboxOf(client: IJMAPClient, accountId: string): Promise<string | null> {
  let byAccount = sharedSentMailboxByClient.get(client);
  if (!byAccount) {
    byAccount = new Map();
    sharedSentMailboxByClient.set(client, byAccount);
  }
  let pending = byAccount.get(accountId);
  if (!pending) {
    pending = client.getMailboxes(accountId).then((mailboxes) => {
      const sent = mailboxes.find((m) => m.role === 'sent' && m.isShared && m.accountId === accountId);
      return sent ? sent.originalId || sent.id : null;
    });
    const cache = byAccount;
    pending.catch(() => cache.delete(accountId));
    byAccount.set(accountId, pending);
  }
  return pending;
}

/** The people written to in these messages (To and Cc), newest first, one per address. */
function recipientsOf(emails: Array<Pick<Email, 'to' | 'cc'>>) {
  // getEmails sorts receivedAt desc, so keeping the first occurrence per
  // address yields the most recent one plus its display name.
  const byEmail = new Map<string, { name: string; email: string }>();
  for (const email of emails) {
    for (const r of [...(email.to || []), ...(email.cc || [])]) {
      if (!r.email) continue;
      const key = r.email.toLowerCase().trim();
      if (!key || byEmail.has(key)) continue;
      byEmail.set(key, { name: (r.name || '').trim(), email: r.email });
    }
  }
  return Array.from(byEmail.values());
}

/**
 * Addresses compose suggests without collecting them: the loaded contacts
 * (the collected book's included), the directory and the user's identities.
 */
function knownRecipientAddresses(state: Pick<ContactStore, 'contacts' | 'directoryPrincipals'>): Set<string> {
  const known = new Set(collectContactEmails(state.contacts));
  for (const principal of state.directoryPrincipals) known.add(principal.email.toLowerCase().trim());
  for (const identity of useIdentityStore.getState().identities) known.add(identity.email.toLowerCase().trim());
  return known;
}

function sentMailboxOf(client: IJMAPClient): Promise<string | null> {
  let pending = sentMailboxByClient.get(client);
  if (!pending) {
    pending = client.getMailboxes().then(
      (mailboxes) => mailboxes.find((m) => m.role === 'sent' && !m.isShared)?.id ?? null,
    );
    // A failed lookup is retried on the next search instead of sticking.
    pending.catch(() => sentMailboxByClient.delete(client));
    sentMailboxByClient.set(client, pending);
  }
  return pending;
}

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

/**
 * Fold duplicate "Trusted Senders" books into the canonical one and delete the
 * emptied leftovers (#730).  Contacts that already exist in the canonical book
 * are dropped rather than copied, so merging never produces two cards for the
 * same address.  A duplicate is only destroyed once every one of its contacts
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

        if (addresses.some(address => !emails.has(address))) {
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
 * that card is filed in another book too. `known` holds addresses already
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
    if (addresses.length > 0 && onlyHere && addresses.every((address) => emails.has(address))) {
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
    try {
      await client.createContact({
        addressBookIds: { [bookId]: true },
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

/**
 * Whether trusted senders live in the address book right now: the setting
 * is on and the account can keep the book. Otherwise the list on the
 * device is the one to show and change.
 */
export function useTrustedSendersInBook(): boolean {
  const setting = useSettingsStore((s) => s.trustedSendersAddressBook);
  const unavailable = useContactStore((s) => s.trustedSendersBookUnavailable);
  return !!setting && !unavailable;
}

interface ContactStore {
  contacts: ContactCard[];
  addressBooks: AddressBook[];
  selectedContactId: string | null;
  searchQuery: string;
  isLoading: boolean;
  error: string | null;
  supportsSync: boolean;
  /** False until the first fetch from the server has finished (runtime only). */
  contactsLoaded: boolean;

  // Trusted senders address book cache (runtime only, not persisted)
  trustedSenderEmails: string[];
  trustedSendersBookId: string | null;
  trustedSendersLoaded: boolean;
  trustedSendersLoading: boolean;
  /**
   * The account can't keep the trusted senders book: no address book
   * capability, or the book couldn't be read or created (no rights, server
   * error). The list then stays on the device, and Settings shows the
   * switch as unavailable.
   */
  trustedSendersBookUnavailable: boolean;

  // Recent recipients (from the Sent folder) for compose autocomplete - runtime only
  recentRecipients: Array<{ name: string; email: string }>;
  recentRecipientsLoaded: boolean;
  sentMailboxId: string | null;
  /**
   * Recent recipients of each shared account's Sent folder, by JMAP account
   * id (the setting sharedSentRecipientSuggestions). Runtime only.
   */
  sharedRecentRecipients: Record<string, Array<{ name: string; email: string }>>;

  selectedContactIds: Set<string>;
  lastSelectedContactId: string | null;
  activeTab: 'all' | 'groups';

  // Directory (RFC 9670 principals) — other users/groups on the server, used to
  // augment recipient autocomplete and for the browsable company directory.
  // Runtime only, not persisted.
  directoryPrincipals: DirectoryEntry[];
  directoryLoaded: boolean;
  directoryStatus: DirectoryStatus;

  fetchContacts: (client: IJMAPClient) => Promise<void>;
  fetchDirectory: (client: IJMAPClient) => Promise<void>;
  fetchAddressBooks: (client: IJMAPClient) => Promise<void>;
  fetchAllAccountsContacts: (accounts: ContactAccountClient[]) => Promise<void>;
  fetchAllAccountsAddressBooks: (accounts: ContactAccountClient[]) => Promise<void>;
  /**
   * The logins the Pro shell lists together (hooks/use-pro-multi-account-contacts),
   * or null with one login shown. Runtime only. While set, fetchContacts and
   * fetchAddressBooks list every login, so a refresh keeps the others.
   */
  accountClients: ContactAccountClient[] | null;
  setAccountClients: (accounts: ContactAccountClient[] | null) => void;
  // The contact actions resolve to false when a plugin stopped them
  // (onBeforeContactCreate / Update / Delete); nothing changed then.
  createContact: (client: IJMAPClient, contact: Partial<ContactCard>, options?: ContactSaveOptions) => Promise<boolean>;
  updateContact: (client: IJMAPClient, id: string, updates: Partial<ContactCard>, options?: ContactSaveOptions) => Promise<boolean>;
  /** The card as its server has it now, or null when it can't be read. */
  fetchContactFromServer: (client: IJMAPClient, id: string) => Promise<ContactCard | null>;
  deleteContact: (client: IJMAPClient, id: string) => Promise<boolean>;

  addLocalContact: (contact: ContactCard) => Promise<boolean>;
  updateLocalContact: (id: string, updates: Partial<ContactCard>) => Promise<boolean>;
  deleteLocalContact: (id: string) => Promise<boolean>;

  setSelectedContact: (id: string | null) => void;
  setSearchQuery: (query: string) => void;
  setSupportsSync: (supports: boolean) => void;
  setActiveTab: (tab: 'all' | 'groups') => void;
  clearContacts: () => void;

  /**
   * `sendingAccountId`: the shared account the message is sent from; its
   * Sent folder's recipients are suggested too.
   */
  getAutocomplete: (query: string, options?: { sendingAccountId?: string }) => Array<{ name: string; email: string; group?: { id: string; memberCount: number } }>;

  getGroups: () => ContactCard[];
  getIndividuals: () => ContactCard[];
  getGroupMembers: (groupId: string) => ContactCard[];
  /**
   * Whom mail to the group reaches: its card members with an address, then
   * the members it names by a mailto: address only, deduplicated.
   */
  getGroupRecipients: (groupId: string) => GroupRecipient[];
  /** Addresses the group names by mailto: only, with no card member of that address. */
  getGroupAddressMembers: (groupId: string) => string[];
  /**
   * Created in the login of its members; members of two logins are refused
   * (MixedGroupAccountsError). `localAccountId`: the login for a group
   * without members, where the list holds several logins' cards.
   */
  createGroup: (client: IJMAPClient | null, name: string, memberIds: string[], localAccountId?: string) => Promise<void>;
  updateGroup: (client: IJMAPClient | null, groupId: string, name: string) => Promise<void>;
  addMembersToGroup: (client: IJMAPClient | null, groupId: string, memberIds: string[]) => Promise<void>;
  removeMembersFromGroup: (client: IJMAPClient | null, groupId: string, memberIds: string[]) => Promise<void>;
  deleteGroup: (client: IJMAPClient | null, groupId: string) => Promise<void>;

  toggleContactSelection: (id: string) => void;
  selectRangeContacts: (targetId: string, sortedIds: string[]) => void;
  selectAllContacts: (ids: string[]) => void;
  clearSelection: () => void;
  /** false when a plugin stopped it (the plugin tells the user why). */
  /** `replacementUid`: other cards' relations to the deleted cards move to this card (merging duplicates). */
  bulkDeleteContacts: (client: IJMAPClient | null, ids: string[], replacementUid?: string) => Promise<boolean>;
  bulkAddToGroup: (client: IJMAPClient | null, groupId: string, contactIds: string[]) => Promise<void>;
  moveContactToAddressBook: (client: IJMAPClient, contactIds: string[], addressBook: AddressBook) => Promise<void>;
  createAddressBook: (client: IJMAPClient, name: string) => Promise<AddressBook>;
  renameAddressBook: (client: IJMAPClient, addressBook: AddressBook, newName: string) => Promise<void>;
  setDefaultAddressBook: (client: IJMAPClient, addressBook: AddressBook) => Promise<void>;
  removeAddressBook: (client: IJMAPClient, addressBook: AddressBook) => Promise<void>;
  shareAddressBook: (client: IJMAPClient, addressBook: AddressBook, principalId: string, rights: AddressBookRights | null) => Promise<void>;
  renameKeyword: (client: IJMAPClient | null, oldKeyword: string, newKeyword: string) => Promise<void>;
  /** Take a category off every contact; returns the ids of the contacts that had it, for undo. */
  removeKeyword: (client: IJMAPClient | null, keyword: string) => Promise<string[]>;
  /** Put a category on contacts, e.g. to undo removing it. */
  addKeyword: (client: IJMAPClient | null, keyword: string, contactIds: string[]) => Promise<void>;

  /** Into `addressBookId` when given, else where the server files new cards. */
  importContacts: (client: IJMAPClient | null, contacts: ContactCard[], addressBookId?: string) => Promise<number>;
  /** Merges the plan's cards into its kept card (lib/contacts/merge.ts); null when a plugin stopped it. */
  mergeContacts: (client: IJMAPClient | null, plan: MergePlan) => Promise<MergeUndo | null>;
  /** Puts a merge back: the merged cards (with new ids), their groups, the kept card's old values. */
  undoMergeContacts: (client: IJMAPClient | null, undo: MergeUndo) => Promise<boolean>;

  // Trusted senders address book
  loadTrustedSendersBook: (client: IJMAPClient) => Promise<void>;
  addToTrustedSendersBook: (client: IJMAPClient, email: string) => Promise<void>;
  removeFromTrustedSendersBook: (client: IJMAPClient, email: string) => Promise<void>;
  isTrustedAddressBookSender: (email: string) => boolean;

  // Recent recipients (compose autocomplete, derived from the Sent folder)
  loadRecentRecipients: (client: IJMAPClient, sentMailboxId: string) => Promise<void>;
  /** Reads each shared Sent folder once per session, one after the other. */
  loadSharedRecentRecipients: (client: IJMAPClient, folders: Array<{ accountId: string; mailboxId: string }>) => Promise<void>;
  // On-demand "search the server" for recipients not in the recent cache;
  // `sendingAccountId`: a shared account whose Sent folder is searched too.
  searchRecipients: (client: IJMAPClient, query: string, sendingAccountId?: string) => Promise<Array<{ name: string; email: string }>>;
  /**
   * After a send: its recipients (To, Cc and Bcc) are suggested at once, and
   * with collectRecipientAddresses on, those in no address book are filed
   * in the "Collected Addresses" book of the login that sent the message.
   */
  collectSentRecipients: (client: IJMAPClient, recipients: EmailAddress[]) => Promise<void>;
}

/** One entry of the company directory: a principal that has an address. */
export interface DirectoryEntry {
  id?: string;
  /** Display name: the principal's description, else its name, else the address. */
  name: string;
  email: string;
  description?: string;
  type?: Principal['type'];
}

/**
 * Where the directory fetch stands. `unavailable`: the server has no
 * principals capability. `forbidden`: the server refused this account's
 * directory query. `error`: the request failed.
 */
export type DirectoryStatus = 'idle' | 'loading' | 'ready' | 'unavailable' | 'forbidden' | 'error';

export function principalsToDirectory(principals: Principal[]): DirectoryEntry[] {
  const entries: DirectoryEntry[] = [];
  const seen = new Set<string>();
  for (const p of principals) {
    // Stalwart reports a principal's account name in `email`; only those
    // with an address are usable as recipients.
    const email = p.email?.trim();
    if (!email || seen.has(email.toLowerCase())) continue;
    seen.add(email.toLowerCase());
    entries.push({
      id: p.id,
      name: p.description || p.name || email,
      email,
      description: p.description ?? undefined,
      type: p.type,
    });
  }
  return entries;
}

/** The Sent-folder read loadRecentRecipients has in flight, if any. */
let recentRecipientsLoading: Promise<void> | null = null;
/** Shared Sent folders (`accountId:mailboxId`) read or being read this session. */
const sharedRecentRecipientsRead = new Set<string>();

export const useContactStore = create<ContactStore>()(
  persist(
    (set, get) => {

      // A contact's categories, saved on the server when there is one;
      // false when a plugin stopped the change.
      function saveContactKeywords(client: IJMAPClient | null, id: string, keywords: Record<string, boolean>): Promise<boolean> {
        const { supportsSync, updateContact, updateLocalContact } = get();
        return supportsSync && client
          ? updateContact(client, id, { keywords })
          : updateLocalContact(id, { keywords });
      }

      // Clean group member references when contacts are removed
      function cleanGroupMembers(contacts: ContactCard[], removedIds: Set<string>): ContactCard[] {
        // Collect uid/id variants of removed contacts for matching
        const removedKeys = new Set<string>();
        for (const c of contacts) {
          if (!removedIds.has(c.id)) continue;
          removedKeys.add(c.id);
          if (c.uid) {
            removedKeys.add(c.uid);
            const bare = c.uid.startsWith('urn:uuid:') ? c.uid.slice(9) : c.uid;
            removedKeys.add(bare);
          }
          if (c.originalId) removedKeys.add(c.originalId);
        }
        return contacts.map(c => {
          if (c.kind !== 'group' || !c.members) return c;
          let changed = false;
          const newMembers: Record<string, boolean> = {};
          for (const [key, val] of Object.entries(c.members)) {
            const bareKey = key.startsWith('urn:uuid:') ? key.slice(9) : key;
            if (removedKeys.has(key) || removedKeys.has(bareKey)) {
              changed = true;
            } else {
              newMembers[key] = val;
            }
          }
          return changed ? { ...c, members: newMembers } : c;
        });
      }

      // Other cards' relatedTo entries naming deleted cards are taken out, or
      // pointed at `replacementUid` when duplicates were merged into it, so
      // they don't list a contact that is gone (#1707). `before` is the list
      // from before the delete. A card that fails to save keeps its entries;
      // the delete stands either way.
      async function cleanRelatedTo(client: IJMAPClient | null, before: ContactCard[], deletedIds: Set<string>, replacementUid?: string): Promise<void> {
        if (deletedIds.size === 0) return;
        const plan = planRelatedToCleanup(before, deletedIds, get().addressBooks, replacementUid);
        const sync = !!client && get().supportsSync;
        await Promise.all(plan.map(async ({ contact, relatedTo }) => {
          if (sync) {
            try {
              const originalId = contact.originalId || stripLocalAccountPrefix(contact.id, contact.localAccountId);
              const accountId = contact.isShared ? contact.accountId : undefined;
              await resolveAccountClient(client!, contact.localAccountId).updateContact(originalId, { relatedTo }, accountId);
            } catch (error) {
              console.error(`Failed to update the related contacts of ${contact.id}:`, error);
              return;
            }
          }
          set((state) => ({ contacts: state.contacts.map(c => c.id === contact.id ? { ...c, relatedTo } : c) }));
        }));
      }

      return ({
      contacts: [],
      addressBooks: [],
      selectedContactId: null,
      searchQuery: '',
      isLoading: false,
      error: null,
      supportsSync: false,
      contactsLoaded: false,
      trustedSenderEmails: [],
      trustedSendersBookId: null,
      trustedSendersLoaded: false,
      trustedSendersLoading: false,
      trustedSendersBookUnavailable: false,
      recentRecipients: [],
      recentRecipientsLoaded: false,
      sentMailboxId: null,
      sharedRecentRecipients: {},
      selectedContactIds: new Set<string>(),
      lastSelectedContactId: null,
      activeTab: 'all' as const,
      directoryPrincipals: [],
      directoryLoaded: false,
      directoryStatus: 'idle' as DirectoryStatus,

      // Every fetch below captures the store epoch before awaiting the server
      // and drops its result once the stores were cleared for another account
      // (lib/store-epoch.ts): a slow answer for account A must not become
      // account B's address book, autocomplete and contact list. Within one
      // account only the newest fetch lands: the one login's list asked for at
      // a switch could otherwise answer after the Pro shell's list of every
      // login and replace it.
      accountClients: null,
      setAccountClients: (accounts) => {
        set({ accountClients: accounts && accounts.length > 0 ? accounts : null });
      },

      fetchContacts: async (client) => {
        // While the Pro shell lists every login, a refresh lists them all too.
        const merged = get().accountClients;
        if (merged) return get().fetchAllAccountsContacts(merged);
        const epoch = currentStoreEpoch();
        const seq = ++contactsLoadSeq;
        set({ isLoading: true, error: null });
        try {
          const contacts = await client.getAllContacts();
          if (currentStoreEpoch() !== epoch || seq !== contactsLoadSeq) return;
          set({ contacts, isLoading: false, contactsLoaded: true });
        } catch (error) {
          if (currentStoreEpoch() !== epoch || seq !== contactsLoadSeq) return;
          console.error('Failed to fetch contacts:', error);
          // An account that couldn't answer keeps its cards; the others are fresh.
          const partial = partialAccounts<ContactCard>(error);
          set((state) => ({
            error: 'Failed to fetch contacts',
            isLoading: false,
            contactsLoaded: true,
            contacts: partial ? withFailedAccountsKept(partial, state.contacts) : state.contacts,
          }));
        }
      },

      fetchDirectory: async (client) => {
        if (!client.supportsPrincipals()) {
          set({ directoryStatus: 'unavailable' });
          return;
        }
        const epoch = currentStoreEpoch();
        set({ directoryStatus: 'loading' });
        try {
          // The public policy from before the sign-in carries no directory rules.
          await usePolicyStore.getState().refreshIfPartial();
          // Shared with the share dialog and free/busy, narrowed by the admin
          // policy's directory rules (lib/directory-scope.ts).
          const { principals, status } = await loadScopedPrincipalDirectory(client);
          if (currentStoreEpoch() !== epoch) return;
          if (status === 'error') throw new PrincipalsRequestError(null);
          if (status !== 'ok') debug.log('contacts', `Directory listing is ${status}; autocomplete offers ${principals.length} principals`);
          // A restricted listing (Stalwart 1.0 without directory queries) still
          // holds the principals the user knows, for autocomplete and browsing.
          set({
            directoryPrincipals: principalsToDirectory(principals),
            directoryLoaded: true,
            directoryStatus: status === 'restricted' ? 'forbidden' : 'ready',
          });
        } catch (error) {
          if (currentStoreEpoch() !== epoch) return;
          debug.error('Failed to fetch directory principals:', error);
          // Keep what an earlier fetch returned: autocomplete still works off it.
          const forbidden = error instanceof PrincipalsRequestError && error.type === 'forbidden';
          set({ directoryStatus: forbidden ? 'forbidden' : 'error' });
        }
      },

      fetchAddressBooks: async (client) => {
        const merged = get().accountClients;
        if (merged) return get().fetchAllAccountsAddressBooks(merged);
        const epoch = currentStoreEpoch();
        const seq = ++addressBooksLoadSeq;
        try {
          const addressBooks = await client.getAllAddressBooks();
          if (currentStoreEpoch() !== epoch || seq !== addressBooksLoadSeq) return;
          set({ addressBooks });
        } catch (error) {
          if (currentStoreEpoch() !== epoch || seq !== addressBooksLoadSeq) return;
          console.error('Failed to fetch address books:', error);
          const partial = partialAccounts<AddressBook>(error);
          set((state) => ({
            error: 'Failed to fetch address books',
            addressBooks: partial ? withFailedAccountsKept(partial, state.addressBooks) : state.addressBooks,
          }));
        }
      },

      fetchAllAccountsContacts: async (accounts) => {
        const epoch = currentStoreEpoch();
        const seq = ++contactsLoadSeq;
        set({ isLoading: true, error: null });
        try {
          const results = await Promise.all(
            accounts.map(async ({ client, localAccountId }) => {
              try {
                const list = await client.getAllContacts();
                return prefixContactsWithLocalAccount(list, localAccountId);
              } catch (error) {
                debug.error(`Failed to fetch contacts for account ${localAccountId}:`, error);
                // Keep what this login's cards were: it just couldn't answer.
                const held = get().contacts.filter((contact) => contact.localAccountId === localAccountId);
                const partial = partialAccounts<ContactCard>(error);
                if (!partial) return held;
                const fresh = prefixContactsWithLocalAccount(partial.items, localAccountId);
                return withFailedAccountsKept(new PartialAccountsError(fresh, partial.failedAccountIds, partial.primaryAccountId, error), held);
              }
            }),
          );
          if (currentStoreEpoch() !== epoch || seq !== contactsLoadSeq) return;
          set({ contacts: results.flat(), isLoading: false, contactsLoaded: true });
        } catch (error) {
          if (currentStoreEpoch() !== epoch || seq !== contactsLoadSeq) return;
          console.error('Failed to fetch all-account contacts:', error);
          set({ error: 'Failed to fetch contacts', isLoading: false, contactsLoaded: true });
        }
      },

      fetchAllAccountsAddressBooks: async (accounts) => {
        const epoch = currentStoreEpoch();
        const seq = ++addressBooksLoadSeq;
        try {
          const results = await Promise.all(
            accounts.map(async ({ client, localAccountId }) => {
              try {
                const list = await client.getAllAddressBooks();
                return prefixAddressBooksWithLocalAccount(list, localAccountId);
              } catch (error) {
                debug.error(`Failed to fetch address books for account ${localAccountId}:`, error);
                const held = get().addressBooks.filter((book) => book.localAccountId === localAccountId);
                const partial = partialAccounts<AddressBook>(error);
                if (!partial) return held;
                const fresh = prefixAddressBooksWithLocalAccount(partial.items, localAccountId);
                return withFailedAccountsKept(new PartialAccountsError(fresh, partial.failedAccountIds, partial.primaryAccountId, error), held);
              }
            }),
          );
          if (currentStoreEpoch() !== epoch || seq !== addressBooksLoadSeq) return;
          set({ addressBooks: results.flat() });
        } catch (error) {
          if (currentStoreEpoch() !== epoch || seq !== addressBooksLoadSeq) return;
          console.error('Failed to fetch all-account address books:', error);
          set({ error: 'Failed to fetch address books' });
        }
      },

      createContact: async (client, contact, options) => {
        if (!(await contactHooks.onBeforeContactCreate.intercept(draftContactView(contact)))) return false;
        set({ isLoading: true, error: null });
        try {
          // Determine target account from the selected address book. Also
          // pin the local account so we route through the right server's
          // client in multi-account Pro mode.
          let accountId = contact.isShared ? contact.accountId : undefined;
          let cleanedContact = contact;
          let localAccountId = contact.localAccountId;

          // De-namespace addressBookIds (shared and/or local-account prefixes)
          if (contact.addressBookIds) {
            const resolved = resolveRawAddressBookIds(contact.addressBookIds, get().addressBooks, contact);
            localAccountId = resolved.localAccountId;
            if (resolved.sharedAccountId) {
              accountId = resolved.sharedAccountId;
              cleanedContact = { ...contact, addressBookIds: resolved.addressBookIds, isShared: true, accountId: resolved.sharedAccountId };
            } else {
              cleanedContact = { ...contact, addressBookIds: resolved.addressBookIds };
            }
          }

          const owner = resolveAccountClient(client, localAccountId);
          const created = options?.photoKey
            ? await writeContactWithNewPhoto(owner, accountId, cleanedContact, options.photoKey,
              (card) => owner.createContact(card, accountId))
            : await owner.createContact(cleanedContact, accountId);
          // The card under the id the listings give it (getAllContacts, then
          // prefixContactsWithLocalAccount): card ids repeat across accounts,
          // and one from a shared book kept under its bare id was taken for
          // the own card of that id by the next change or delete.
          let stored = created;
          if (accountId) {
            stored = {
              ...created,
              id: `${accountId}:${created.id}`,
              originalId: created.id,
              accountId,
              accountName: contact.accountName
                ?? get().addressBooks.find(b => b.isShared && b.accountId === accountId)?.accountName,
              isShared: true,
              addressBookIds: Object.fromEntries(
                Object.entries(created.addressBookIds ?? {}).map(([bookId, v]) => [`${accountId}:${bookId}`, v]),
              ),
            };
          }
          if (localAccountId) stored = prefixContactsWithLocalAccount([stored], localAccountId)[0];
          set((state) => ({
            contacts: [...state.contacts, stored],
            isLoading: false,
          }));
          void contactHooks.onAfterContactCreate.emit(contactToView(stored));
          notifyBirthdayCalendarIfEnabled();
          return true;
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Failed to create contact';
          set({ error: msg, isLoading: false });
          throw error;
        }
      },

      updateContact: async (client, id, updates, options) => {
        if (!(await contactHooks.onBeforeContactUpdate.intercept({ contactId: id, patch: updates }))) return false;
        set({ error: null });
        try {
          const contact = get().contacts.find(c => c.id === id);
          const originalId = contact?.originalId || stripLocalAccountPrefix(id, contact?.localAccountId);
          const accountId = contact?.isShared ? contact.accountId : undefined;
          const owner = resolveAccountClient(client, contact?.localAccountId);

          // De-namespace addressBookIds before sending to the JMAP server. This
          // applies to personal books too: in multi-account Pro mode every id
          // carries the `local::` prefix, and the server rejects it (#1043).
          let cleanedUpdates = updates;
          if (updates.addressBookIds) {
            const resolved = resolveRawAddressBookIds(updates.addressBookIds, get().addressBooks, contact);
            cleanedUpdates = { ...updates, addressBookIds: resolved.addressBookIds };
          }

          if (options?.photoKey) {
            await writeContactWithNewPhoto(owner, accountId, cleanedUpdates, options.photoKey,
              (card) => owner.updateContact(originalId, card, accountId));
          } else {
            await owner.updateContact(originalId, cleanedUpdates, accountId);
          }
          set((state) => ({
            contacts: state.contacts.map(c =>
              c.id === id ? { ...c, ...updates } : c
            ),
          }));
          const updated = get().contacts.find(c => c.id === id);
          if (updated) void contactHooks.onAfterContactUpdate.emit(contactToView(updated));
          notifyBirthdayCalendarIfEnabled();
          return true;
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Failed to update contact';
          set({ error: msg });
          throw error;
        }
      },

      fetchContactFromServer: async (client, id) => {
        const contact = get().contacts.find(c => c.id === id);
        const originalId = contact?.originalId || stripLocalAccountPrefix(id, contact?.localAccountId);
        const accountId = contact?.isShared ? contact.accountId : undefined;
        return resolveAccountClient(client, contact?.localAccountId).getContact(originalId, accountId);
      },

      deleteContact: async (client, id) => {
        if (!(await contactHooks.onBeforeContactDelete.intercept({ contactIds: [id] }))) return false;
        set({ error: null });
        try {
          const contact = get().contacts.find(c => c.id === id);
          const originalId = contact?.originalId || stripLocalAccountPrefix(id, contact?.localAccountId);
          const accountId = contact?.isShared ? contact.accountId : undefined;
          client = resolveAccountClient(client, contact?.localAccountId);
          await client.deleteContact(originalId, accountId);
          const before = get().contacts;
          const removedIds = new Set([id]);
          set((state) => {
            const cleaned = cleanGroupMembers(state.contacts, removedIds);
            return {
              contacts: cleaned.filter(c => c.id !== id),
              selectedContactId: state.selectedContactId === id ? null : state.selectedContactId,
            };
          });
          await cleanRelatedTo(client, before, removedIds);
          void contactHooks.onAfterContactDelete.emit({ contactIds: [id] });
          notifyBirthdayCalendarIfEnabled();
          return true;
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Failed to delete contact';
          set({ error: msg });
          throw error;
        }
      },

      addLocalContact: async (contact) => {
        if (!(await contactHooks.onBeforeContactCreate.intercept(draftContactView(contact)))) return false;
        set((state) => ({ contacts: [...state.contacts, contact] }));
        void contactHooks.onAfterContactCreate.emit(contactToView(contact));
        notifyBirthdayCalendarIfEnabled();
        return true;
      },

      updateLocalContact: async (id, updates) => {
        if (!(await contactHooks.onBeforeContactUpdate.intercept({ contactId: id, patch: updates }))) return false;
        set((state) => ({
          contacts: state.contacts.map(c =>
            c.id === id ? { ...c, ...updates } : c
          ),
        }));
        const updated = get().contacts.find(c => c.id === id);
        if (updated) void contactHooks.onAfterContactUpdate.emit(contactToView(updated));
        notifyBirthdayCalendarIfEnabled();
        return true;
      },

      deleteLocalContact: async (id) => {
        if (!(await contactHooks.onBeforeContactDelete.intercept({ contactIds: [id] }))) return false;
        const before = get().contacts;
        const removedIds = new Set([id]);
        set((state) => {
          const cleaned = cleanGroupMembers(state.contacts, removedIds);
          return {
            contacts: cleaned.filter(c => c.id !== id),
            selectedContactId: state.selectedContactId === id ? null : state.selectedContactId,
          };
        });
        await cleanRelatedTo(null, before, removedIds);
        void contactHooks.onAfterContactDelete.emit({ contactIds: [id] });
        notifyBirthdayCalendarIfEnabled();
        return true;
      },

      setSelectedContact: (id) => set({ selectedContactId: id }),
      setSearchQuery: (query) => set({ searchQuery: query }),
      setSupportsSync: (supports) => set({ supportsSync: supports }),
      setActiveTab: (tab) => set({ activeTab: tab }),

      clearContacts: () => {
        sharedRecentRecipientsRead.clear();
        set({
          contacts: [],
          contactsLoaded: false,
          addressBooks: [],
          selectedContactId: null,
          searchQuery: '',
          error: null,
          selectedContactIds: new Set<string>(),
          activeTab: 'all',
          directoryPrincipals: [],
          directoryLoaded: false,
          directoryStatus: 'idle',
          sharedRecentRecipients: {},
        });
      },

      getAutocomplete: (query, options) => {
        const { contacts, addressBooks } = get();
        if (!query || query.length < 1) return [];

        const lower = query.toLowerCase();
        const results: RecipientSuggestion[] = [];
        // Every match is collected and ranked: a word that starts with the
        // query ("an": Anna, an@x) before one that only contains it
        // (Daniel), each kind in the order contacts, directory, recent.
        const ranks = new Map<RecipientSuggestion, number>();
        const add = (suggestion: RecipientSuggestion, rank: number) => {
          results.push(suggestion);
          ranks.set(suggestion, rank);
        };

        // Cards only in the "Collected Addresses" book were never saved as
        // contacts: they rank with the recent recipients.
        const collectedBooks = new Set(addressBooks.filter(isCollectedAddressesBook).map((book) => book.id));
        const collected: Array<{ name: string; email: string }> = [];

        for (const contact of contacts) {
          if (isOnlyInBooks(contact, collectedBooks)) {
            const name = getContactDisplayName(contact);
            for (const emailEntry of Object.values(contact.emails ?? {})) {
              if (emailEntry.address) collected.push({ name, email: emailEntry.address });
            }
            continue;
          }
          if (contact.kind === 'group') {
            // Suggest the group itself as a single entry (Outlook-style);
            // the composer turns it into one chip carrying the members.
            const groupName = getContactDisplayName(contact);
            const rank = matchRank(lower, groupName);
            if (rank >= 0) {
              const memberCount = get().getGroupRecipients(contact.id).length;
              if (memberCount > 0) {
                add({ name: groupName, email: '', group: { id: contact.id, memberCount } }, rank);
              }
            }
            continue;
          }

          const name = getContactDisplayName(contact);
          const emails = contact.emails ? Object.values(contact.emails) : [];

          for (const emailEntry of emails) {
            if (!emailEntry.address) continue;
            const rank = matchRank(lower, name, emailEntry.address);
            if (rank >= 0) add({ name, email: emailEntry.address }, rank);
          }
        }

        // Augment with directory principals (other users on the server, RFC 9670).
        // Contacts take precedence, so skip any address already suggested.
        const { directoryPrincipals } = get();
        if (directoryPrincipals.length > 0) {
          const seen = new Set(results.map(r => r.email.toLowerCase()));
          for (const p of directoryPrincipals) {
            const addr = p.email.toLowerCase();
            if (seen.has(addr)) {
              const betterName = p.description || p.name;
              if (betterName && betterName !== p.email) {
                const existing = results.find(r => r.email.toLowerCase() === addr);
                if (existing && (!existing.name || existing.name === existing.email)) {
                  existing.name = betterName;
                }
              }
              continue;
            }
            const rank = matchRank(lower, p.name, addr, p.description);
            if (rank >= 0) {
              const displayName = p.description || p.name;
              const name = displayName !== p.email ? displayName : '';
              add({ name, email: p.email }, rank);
              seen.add(addr);
            }
          }
        }

        // Finally fold in recent recipients from the Sent folder (people you've
        // written to - the OWA-style autocomplete cache). Contacts and directory
        // principals take precedence, so skip any address already suggested (no
        // duplicates). These carry the display name from the message, so match
        // on name or address.
        // Sending from a shared mailbox's address, the people that mailbox
        // wrote to follow the user's own. The collected addresses come first:
        // they keep the people the Sent folder's latest messages no longer
        // reach.
        const { recentRecipients, sharedRecentRecipients } = get();
        const sendingAccountId = options?.sendingAccountId;
        const shared = sendingAccountId && useSettingsStore.getState().sharedSentRecipientSuggestions
          ? sharedRecentRecipients[sendingAccountId] ?? []
          : [];
        if (collected.length > 0 || recentRecipients.length > 0 || shared.length > 0) {
          const seenRecent = new Set(results.map(r => r.email.toLowerCase()));
          for (const rec of [...collected, ...recentRecipients, ...shared]) {
            const addr = rec.email.toLowerCase();
            if (seenRecent.has(addr)) continue;
            const rank = matchRank(lower, addr, rec.name);
            if (rank >= 0) {
              add({ name: rec.name, email: rec.email }, rank);
              seenRecent.add(addr);
            }
          }
        }

        // Array.prototype.sort is stable, so each rank keeps the order above.
        const ranked = [...results].sort((a, b) => (ranks.get(a) ?? 1) - (ranks.get(b) ?? 1));
        return normalizeSuggestions(ranked).slice(0, MAX_SUGGESTIONS);
      },

      getGroups: () => {
        return get().contacts.filter(c => c.kind === 'group');
      },

      getIndividuals: () => {
        return get().contacts.filter(c => c.kind !== 'group');
      },

      getGroupMembers: (groupId) => {
        const { contacts } = get();
        const group = contacts.find(c => c.id === groupId);
        // The same matching as the member's own page (groupsOfContact): a
        // member listed by its server id is found when the card's id carries
        // an account or login prefix (#11 in bulwarkmail/desktop).
        return group ? membersOfGroup(group, contacts) : [];
      },

      getGroupAddressMembers: (groupId) => {
        const group = get().contacts.find(c => c.id === groupId);
        if (!group?.members) return [];
        const known = new Set(get().getGroupMembers(groupId)
          .flatMap(m => Object.values(m.emails ?? {}).map(e => e.address?.trim().toLowerCase()).filter(Boolean)));
        const addresses: string[] = [];
        for (const [key, included] of Object.entries(group.members)) {
          const address = included ? memberKeyAddress(key) : null;
          if (!address || known.has(address.toLowerCase())) continue;
          known.add(address.toLowerCase());
          addresses.push(address);
        }
        return addresses;
      },

      getGroupRecipients: (groupId) => {
        const seen = new Set<string>();
        const recipients: GroupRecipient[] = [];
        for (const member of get().getGroupMembers(groupId)) {
          const email = getContactPrimaryEmail(member).trim();
          if (!email || seen.has(email.toLowerCase())) continue;
          seen.add(email.toLowerCase());
          const name = getContactDisplayName(member);
          recipients.push({ name: name && name !== email ? name : undefined, email });
        }
        for (const email of get().getGroupAddressMembers(groupId)) {
          if (seen.has(email.toLowerCase())) continue;
          seen.add(email.toLowerCase());
          recipients.push({ email });
        }
        return recipients;
      },

      createGroup: async (client, name, memberIds, localAccountId) => {
        const { contacts } = get();
        const members: Record<string, boolean> = {};
        // The login the group goes to: its members' (their uids name cards of
        // that login only), else the one the caller names. On a server every
        // member must be a listed card; a local group keeps the ids it gets.
        const syncing = !!client && get().supportsSync;
        if (syncing && memberIds.some(id => !contacts.some(c => c.id === id))) throw new GroupMemberGoneError();
        const logins = new Set<string | undefined>();
        memberIds.forEach(id => {
          const contact = contacts.find(c => c.id === id);
          logins.add(contact?.localAccountId);
          const key = contact?.uid || id;
          members[key] = true;
        });
        if (logins.size > 1) throw new MixedGroupAccountsError();
        const login = logins.size === 1 ? [...logins][0] : localAccountId;

        const groupData: Partial<ContactCard> = {
          kind: 'group',
          // `full` feeds the mandatory vCard FN; without it strict CardDAV
          // clients (Apple Contacts) drop the card entirely (#430).
          name: { components: [{ kind: 'given', value: name }], isOrdered: true, full: name },
          members,
        };

        let groupId: string;
        if (client && get().supportsSync) {
          const created = await resolveAccountClient(client, login).createContact(groupData);
          // Under the id the listings give it, as createContact keeps a card.
          const stored = login ? prefixContactsWithLocalAccount([created], login)[0] : created;
          set((state) => ({ contacts: [...state.contacts, stored] }));
          groupId = stored.id;
        } else {
          const localGroup: ContactCard = {
            id: `local-${generateUUID()}`,
            addressBookIds: {},
            ...groupData,
          } as ContactCard;
          set((state) => ({ contacts: [...state.contacts, localGroup] }));
          groupId = localGroup.id;
        }
        void contactHooks.onContactGroupChange.emit({ groupId, change: 'created' });
      },

      updateGroup: async (client, groupId, name) => {
        const updates: Partial<ContactCard> = {
          name: { components: [{ kind: 'given', value: name }], isOrdered: true, full: name },
        };
        if (client && get().supportsSync) {
          const group = get().contacts.find(c => c.id === groupId);
          const originalId = group?.originalId || groupId;
          const accountId = group?.isShared ? group.accountId : undefined;
          await resolveAccountClient(client, group?.localAccountId).updateContact(originalId, updates, accountId);
        }
        set((state) => ({
          contacts: state.contacts.map(c =>
            c.id === groupId ? { ...c, ...updates } : c
          ),
        }));
        void contactHooks.onContactGroupChange.emit({ groupId, change: 'updated' });
      },

      addMembersToGroup: async (client, groupId, memberIds) => {
        const { contacts } = get();
        const group = contacts.find(c => c.id === groupId);
        if (!group) return;

        const newMembers = { ...group.members };
        const added: string[] = [];
        // On a server every new member must be a listed card.
        if (client && get().supportsSync && memberIds.some(id => !contacts.some(c => c.id === id))) {
          throw new GroupMemberGoneError();
        }
        // Member uids name cards of the group's own login only.
        if (memberIds.some(id => {
          const contact = contacts.find(c => c.id === id);
          return !!contact && contact.localAccountId !== group.localAccountId;
        })) throw new MixedGroupAccountsError();
        memberIds.forEach(id => {
          const contact = contacts.find(c => c.id === id);
          const key = contact?.uid || contact?.originalId || id;
          if (!newMembers[key]) added.push(id);
          newMembers[key] = true;
        });

        const updates: Partial<ContactCard> = { members: newMembers };
        if (client && get().supportsSync) {
          const originalId = group.originalId || groupId;
          const accountId = group.isShared ? group.accountId : undefined;
          await resolveAccountClient(client, group.localAccountId).updateContact(originalId, updates, accountId);
        }
        set((state) => ({
          contacts: state.contacts.map(c =>
            c.id === groupId ? { ...c, members: newMembers } : c
          ),
        }));
        if (added.length > 0) {
          void contactHooks.onContactGroupMemberChange.emit({ groupId, added, removed: [] });
        }
      },

      removeMembersFromGroup: async (client, groupId, memberIds) => {
        const { contacts } = get();
        const group = contacts.find(c => c.id === groupId);
        if (!group?.members) return;

        const newMembers = { ...group.members };
        const removed: string[] = [];
        memberIds.forEach(id => {
          // Try direct id match first
          if (newMembers[id] !== undefined) {
            delete newMembers[id];
            removed.push(id);
            return;
          }
          // Try uid-based match
          const contact = contacts.find(c => c.id === id);
          if (contact?.uid && newMembers[contact.uid] !== undefined) {
            delete newMembers[contact.uid];
            removed.push(id);
          } else {
            // Try stripping urn:uuid: prefix matching
            for (const key of Object.keys(newMembers)) {
              const bareKey = key.startsWith('urn:uuid:') ? key.slice(9) : key;
              const bareUid = contact?.uid?.startsWith('urn:uuid:') ? contact.uid.slice(9) : contact?.uid;
              if (bareKey === id || bareKey === bareUid) {
                delete newMembers[key];
                removed.push(id);
                break;
              }
            }
          }
        });

        const updates: Partial<ContactCard> = { members: newMembers };
        if (client && get().supportsSync) {
          const originalId = group.originalId || groupId;
          const accountId = group.isShared ? group.accountId : undefined;
          await resolveAccountClient(client, group.localAccountId).updateContact(originalId, updates, accountId);
        }
        set((state) => ({
          contacts: state.contacts.map(c =>
            c.id === groupId ? { ...c, members: newMembers } : c
          ),
        }));
        if (removed.length > 0) {
          void contactHooks.onContactGroupMemberChange.emit({ groupId, added: [], removed });
        }
      },

      deleteGroup: async (client, groupId) => {
        if (client && get().supportsSync) {
          const group = get().contacts.find(c => c.id === groupId);
          const originalId = group?.originalId || groupId;
          const accountId = group?.isShared ? group.accountId : undefined;
          await resolveAccountClient(client, group?.localAccountId).deleteContact(originalId, accountId);
        }
        set((state) => ({
          contacts: state.contacts.filter(c => c.id !== groupId),
          selectedContactId: state.selectedContactId === groupId ? null : state.selectedContactId,
        }));
        void contactHooks.onContactGroupChange.emit({ groupId, change: 'deleted' });
      },

      toggleContactSelection: (id) => set((state) => {
        const next = new Set(state.selectedContactIds);
        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return { selectedContactIds: next, lastSelectedContactId: id };
      }),

      selectRangeContacts: (targetId, sortedIds) => {
        const { lastSelectedContactId, selectedContactIds } = get();
        const anchorId = lastSelectedContactId || sortedIds[0];
        if (!anchorId) return;
        const anchorIndex = sortedIds.indexOf(anchorId);
        const targetIndex = sortedIds.indexOf(targetId);
        if (anchorIndex === -1 || targetIndex === -1) return;
        const start = Math.min(anchorIndex, targetIndex);
        const end = Math.max(anchorIndex, targetIndex);
        const newSelection = new Set(selectedContactIds);
        for (let i = start; i <= end; i++) {
          newSelection.add(sortedIds[i]);
        }
        set({ selectedContactIds: newSelection });
      },

      selectAllContacts: (ids) => set({ selectedContactIds: new Set(ids) }),

      clearSelection: () => set({ selectedContactIds: new Set<string>(), lastSelectedContactId: null }),

      bulkDeleteContacts: async (client, ids, replacementUid) => {
        if (ids.length === 0) return true;
        if (!(await contactHooks.onBeforeContactDelete.intercept({ contactIds: [...ids] }))) return false;
        set({ error: null });
        const { supportsSync, contacts } = get();
        const deletedIds = new Set(ids);

        if (client && supportsSync) {
          for (const id of ids) {
            try {
              const contact = contacts.find(c => c.id === id);
              const originalId = contact?.originalId || id;
              const accountId = contact?.isShared ? contact.accountId : undefined;
              await resolveAccountClient(client, contact?.localAccountId).deleteContact(originalId, accountId);
            } catch (error) {
              console.error(`Failed to delete contact ${id}:`, error);
              deletedIds.delete(id);
            }
          }
          if (deletedIds.size < ids.length) {
            set({ error: `Failed to delete ${ids.length - deletedIds.size} contact(s)` });
          }
        }

        const before = get().contacts;
        set((state) => {
          const cleaned = cleanGroupMembers(state.contacts, deletedIds);
          return {
            contacts: cleaned.filter(c => !deletedIds.has(c.id)),
            selectedContactId: deletedIds.has(state.selectedContactId || '') ? null : state.selectedContactId,
            selectedContactIds: new Set<string>(),
          };
        });
        await cleanRelatedTo(client, before, deletedIds, replacementUid);
        if (deletedIds.size > 0) {
          void contactHooks.onAfterContactDelete.emit({ contactIds: ids.filter(id => deletedIds.has(id)) });
          notifyBirthdayCalendarIfEnabled();
        }
        return true;
      },

      bulkAddToGroup: async (client, groupId, contactIds) => {
        await get().addMembersToGroup(client, groupId, contactIds);
        set({ selectedContactIds: new Set<string>() });
      },

      moveContactToAddressBook: async (client, contactIds, addressBook) => {
        set({ error: null });
        const { contacts } = get();
        const targetBookOriginalId = addressBook.originalId || addressBook.id;
        const targetAccountId = addressBook.accountId;
        // Each card and the book are written through the login they belong
        // to: card ids repeat across logins.
        const targetClient = resolveAccountClient(client, addressBook.localAccountId);
        const primaryAccountId = targetClient.getContactsAccountId();

        for (const id of contactIds) {
          const contact = contacts.find(c => c.id === id);
          if (!contact) continue;

          const originalId = contact.originalId || id;
          const sourceAccountId = contact.isShared ? contact.accountId : undefined;
          const ownerClient = resolveAccountClient(client, contact.localAccountId);

          // Same account: just update the addressBookIds
          if (ownerClient === targetClient
            && (sourceAccountId || primaryAccountId) === (targetAccountId || primaryAccountId)) {
            await ownerClient.updateContact(originalId, { addressBookIds: { [targetBookOriginalId]: true } }, sourceAccountId);
            // Keep the id in the same (possibly namespaced) form the sidebar
            // filters by; `addressBook.id` already is that form.
            set((state) => ({
              contacts: state.contacts.map(c =>
                c.id === id ? { ...c, addressBookIds: { [addressBook.id]: true } } : c
              ),
            }));
            void contactHooks.onContactMove.emit({ contactId: id, toAddressBookId: addressBook.id });
          } else {
            // Cross-account: create in target, delete from source
            const { originalId: _oid, accountId: _aid, accountName: _an, isShared: _is, id: _id, ...contactData } = contact;
            // A blobId names a photo in the source account and need not resolve
            // for the target one; send the bytes. If a download fails the entry
            // goes as it is: the create then either resolves it or fails, and
            // the source card is only deleted after a successful create.
            const media = await inlineContactMedia(contact.media, {
              client: ownerClient,
              accountId: contact.accountId,
              localAccountId: contact.localAccountId,
            }, 'keep');
            const newContact = await targetClient.createContact(
              { ...contactData, media, addressBookIds: { [targetBookOriginalId]: true } },
              targetAccountId
            );
            await ownerClient.deleteContact(originalId, sourceAccountId);

            // Update local state
            const isPrimary = !targetAccountId || targetAccountId === primaryAccountId;
            const localBookId = isPrimary ? targetBookOriginalId : `${targetAccountId}:${targetBookOriginalId}`;
            let moved: ContactCard = {
              ...newContact,
              id: isPrimary ? newContact.id : `${targetAccountId}:${newContact.id}`,
              originalId: newContact.id,
              accountId: targetAccountId,
              accountName: addressBook.accountName || targetAccountId,
              isShared: !isPrimary,
              addressBookIds: { [localBookId]: true },
            };
            if (addressBook.localAccountId) moved = prefixContactsWithLocalAccount([moved], addressBook.localAccountId)[0];
            set((state) => ({
              contacts: state.contacts.map(c => (c.id === id ? moved : c)),
            }));
            void contactHooks.onContactMove.emit({ contactId: id, toAddressBookId: addressBook.id });
          }
        }
      },

      createAddressBook: async (client, name) => {
        set({ error: null });
        const trimmed = name.trim();
        if (!trimmed) throw new Error('Address book name is required');
        try {
          // New books always belong to the active account; the caller refreshes
          // the list afterwards (single- or multi-account aware) so the freshly
          // created book lands in state with its full server-set properties.
          return await client.createAddressBook(trimmed);
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Failed to create address book';
          set({ error: msg });
          throw error;
        }
      },

      renameAddressBook: async (client, addressBook, newName) => {
        set({ error: null });
        const trimmed = newName.trim();
        if (!trimmed) return;
        try {
          const originalId = addressBook.originalId || stripLocalAccountPrefix(addressBook.id, addressBook.localAccountId);
          const accountId = addressBook.isShared ? addressBook.accountId : undefined;
          client = resolveAccountClient(client, addressBook.localAccountId);
          await client.updateAddressBook(originalId, { name: trimmed }, accountId);
          set((state) => ({
            addressBooks: state.addressBooks.map(b =>
              b.id === addressBook.id ? { ...b, name: trimmed } : b
            ),
          }));
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Failed to rename address book';
          set({ error: msg });
          throw error;
        }
      },

      setDefaultAddressBook: async (client, addressBook) => {
        set({ error: null });
        try {
          const originalId = addressBook.originalId || stripLocalAccountPrefix(addressBook.id, addressBook.localAccountId);
          const accountId = addressBook.isShared ? addressBook.accountId : undefined;
          client = resolveAccountClient(client, addressBook.localAccountId);
          await client.setDefaultAddressBook(originalId, accountId);
          set((state) => ({
            addressBooks: state.addressBooks.map(b => {
              if (b.id === addressBook.id) return { ...b, isDefault: true };
              // Only one default per account - clear the flag on siblings in the
              // same local account / shared-account scope.
              if (
                b.isDefault
                && (b.localAccountId ?? null) === (addressBook.localAccountId ?? null)
                && (b.accountId ?? null) === (addressBook.accountId ?? null)
              ) {
                return { ...b, isDefault: false };
              }
              return b;
            }),
          }));
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Failed to set default address book';
          set({ error: msg });
          throw error;
        }
      },

      removeAddressBook: async (client, addressBook) => {
        set({ error: null });
        try {
          const originalId = addressBook.originalId || stripLocalAccountPrefix(addressBook.id, addressBook.localAccountId);
          const accountId = addressBook.isShared ? addressBook.accountId : undefined;
          client = resolveAccountClient(client, addressBook.localAccountId);
          // The confirm dialog tells the user the contacts go with the book.
          await client.deleteAddressBook(originalId, accountId, { removeContents: true });
          set((state) => ({
            addressBooks: state.addressBooks.filter(b => b.id !== addressBook.id),
            contacts: state.contacts.filter(c => !c.addressBookIds?.[addressBook.id]),
          }));
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Failed to delete address book';
          set({ error: msg });
          throw error;
        }
      },

      shareAddressBook: async (client, addressBook, principalId, rights) => {
        set({ error: null });
        try {
          const originalId = addressBook.originalId || stripLocalAccountPrefix(addressBook.id, addressBook.localAccountId);
          const accountId = addressBook.isShared ? addressBook.accountId : undefined;
          client = resolveAccountClient(client, addressBook.localAccountId);
          await client.setAddressBookShare(originalId, principalId, rights, accountId);
          set((state) => ({
            addressBooks: state.addressBooks.map(b => {
              if (b.id !== addressBook.id) return b;
              const next = { ...(b.shareWith ?? {}) };
              if (rights === null) delete next[principalId];
              else next[principalId] = rights;
              return { ...b, shareWith: next };
            }),
          }));
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Failed to share address book';
          set({ error: msg });
          throw error;
        }
      },

      renameKeyword: async (client, oldKeyword, newKeyword) => {
        set({ error: null });
        const oldKw = oldKeyword.trim();
        const newKw = newKeyword.trim();
        if (!oldKw || !newKw || oldKw === newKw) return;

        const { contacts, supportsSync } = get();
        const affected = contacts.filter(c => c.keywords?.[oldKw]);

        for (const contact of affected) {
          const { [oldKw]: _old, ...rest } = contact.keywords || {};
          const updatedKeywords: Record<string, boolean> = { ...rest, [newKw]: true };
          try {
            if (supportsSync && client) {
              const originalId = contact.originalId || contact.id;
              const accountId = contact.isShared ? contact.accountId : undefined;
              await client.updateContact(originalId, { keywords: updatedKeywords }, accountId);
            }
            set((state) => ({
              contacts: state.contacts.map(c =>
                c.id === contact.id ? { ...c, keywords: updatedKeywords } : c
              ),
            }));
          } catch (error) {
            const msg = error instanceof Error ? error.message : 'Failed to rename category';
            set({ error: msg });
            throw error;
          }
        }
      },

      removeKeyword: async (client, keyword) => {
        set({ error: null });
        const kw = keyword.trim();
        const affected = get().contacts.filter(c => c.keywords?.[kw]);
        const done: string[] = [];
        for (const contact of affected) {
          const { [kw]: _gone, ...keywords } = contact.keywords || {};
          void _gone;
          // Through the normal update, so plugins see it and each contact
          // goes to its own account; one a plugin stops keeps the category.
          if (await saveContactKeywords(client, contact.id, keywords)) done.push(contact.id);
        }
        return done;
      },

      addKeyword: async (client, keyword, contactIds) => {
        set({ error: null });
        const kw = keyword.trim();
        for (const id of contactIds) {
          const contact = get().contacts.find(c => c.id === id);
          if (!contact || contact.keywords?.[kw]) continue;
          await saveContactKeywords(client, id, { ...(contact.keywords || {}), [kw]: true });
        }
      },

      loadRecentRecipients: async (client, sentMailboxId) => {
        if (sentMailboxId) {
          set({ sentMailboxId });
          sentMailboxOwner = client;
        }
        if (get().recentRecipientsLoaded || !sentMailboxId) return;
        // One read of the Sent folder at a time: callers retry whenever the
        // folder list changes, which it does several times while signing in.
        if (recentRecipientsLoading) return recentRecipientsLoading;
        recentRecipientsLoading = (async () => {
          try {
            // Read the Sent folder and collect the people we've written to, so
            // compose autocomplete can suggest them (OWA-style). getEmails sorts
            // receivedAt desc, so keeping the first occurrence per address yields
            // the most recent one plus its display name.
            const { emails } = await client.getEmails(sentMailboxId, undefined, 300, 0);
            const recipients = recipientsOf(emails);
            set({ recentRecipients: recipients, recentRecipientsLoaded: true });
            debug.log('contacts', 'Loaded', recipients.length, 'recent recipients from Sent');
          } catch (error) {
            debug.error('Failed to load recent recipients:', error);
            set({ recentRecipientsLoaded: true });
          }
        })().finally(() => { recentRecipientsLoading = null; });
        return recentRecipientsLoading;
      },

      loadSharedRecentRecipients: async (client, folders) => {
        const epoch = currentStoreEpoch();
        // One folder at a time: each read is up to 300 messages.
        for (const { accountId, mailboxId } of folders) {
          const key = `${accountId}:${mailboxId}`;
          if (!accountId || !mailboxId || sharedRecentRecipientsRead.has(key)) continue;
          sharedRecentRecipientsRead.add(key);
          try {
            const { emails } = await client.getEmails(mailboxId, accountId, 300, 0);
            if (currentStoreEpoch() !== epoch) return;
            const recipients = recipientsOf(emails);
            set((state) => ({ sharedRecentRecipients: { ...state.sharedRecentRecipients, [accountId]: recipients } }));
            debug.log('contacts', 'Loaded', recipients.length, 'recent recipients from the Sent folder of', accountId);
          } catch (error) {
            debug.error(`Failed to load recent recipients of shared account ${accountId}:`, error);
          }
        }
      },

      searchRecipients: async (client, query, sendingAccountId) => {
        const q = query.trim();
        if (q.length < 1) return [];
        const own = (async () => {
          try {
            // The account in view searches at once: no lookup before the request.
            const sentMailboxId = !sentMailboxOwner || client === sentMailboxOwner
              ? get().sentMailboxId
              : await sentMailboxOf(client);
            if (!sentMailboxId) return [];
            return await client.searchSentRecipients(q, sentMailboxId);
          } catch (error) {
            debug.error('Recipient server search failed:', error);
            return [];
          }
        })();
        // Sent from a shared mailbox's address: its Sent folder too, when it
        // has one the user can read.
        const shared = sendingAccountId && sendingAccountId !== client.getAccountId()
          ? (async () => {
            try {
              const mailboxId = await sharedSentMailboxOf(client, sendingAccountId);
              if (!mailboxId) return [];
              return await client.searchSentRecipients(q, mailboxId, sendingAccountId);
            } catch (error) {
              debug.error('Shared mailbox recipient search failed:', error);
              return [];
            }
          })()
          : Promise.resolve([]);
        const [ownResults, sharedResults] = await Promise.all([own, shared]);
        if (sharedResults.length === 0) return ownResults;
        const seen = new Set(ownResults.map((r) => r.email.toLowerCase()));
        const merged = [...ownResults];
        for (const r of sharedResults) {
          const key = r.email.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(r);
        }
        return merged;
      },

      collectSentRecipients: async (client, recipients) => {
        const sent = recipientsOf([{ to: recipients }]);
        if (sent.length === 0) return;
        // Suggested at once, newest first: the Sent folder is read once per
        // session, and never had the Bcc recipients.
        const sentAddresses = new Set(sent.map((recipient) => recipient.email.toLowerCase().trim()));
        set((state) => ({
          recentRecipients: [...sent, ...state.recentRecipients.filter((recipient) => !sentAddresses.has(recipient.email.toLowerCase().trim()))],
        }));

        if (!useSettingsStore.getState().collectRecipientAddresses || !client.supportsContacts?.()) return;
        // Before the contacts are in, every saved contact would look new.
        if (!get().contactsLoaded) return;
        const known = knownRecipientAddresses(get());
        const uncollected = sent.filter((recipient) => !known.has(recipient.email.toLowerCase().trim()));
        if (uncollected.length === 0) return;
        const book = await collectedAddressesBookOf(client);
        for (const recipient of uncollected) {
          const address = recipient.email.toLowerCase().trim();
          // Taken before the request, so a second send meanwhile skips it.
          if (book.addresses.has(address)) continue;
          book.addresses.add(address);
          try {
            await client.createContact({
              addressBookIds: { [book.id]: true },
              ...(recipient.name ? { name: { full: recipient.name } } : {}),
              emails: { email: { address: recipient.email.trim() } },
            });
            debug.log('contacts', 'Collected', address, 'into', COLLECTED_ADDRESSES_BOOK_NAME);
          } catch (error) {
            book.addresses.delete(address);
            debug.error('Failed to collect a recipient address:', address, error);
          }
        }
      },

      loadTrustedSendersBook: async (client) => {
        // Share the in-flight load so parallel callers (mail view, settings,
        // the modal, addToTrustedSendersBook) can never create the book twice.
        if (trustedSendersLoadPromise) return trustedSendersLoadPromise;
        // No address books on this server: the list stays on the device,
        // without asking the server or telling the user off.
        if (!client.supportsContacts?.()) {
          set({ trustedSendersLoaded: true, trustedSendersLoading: false, trustedSendersBookUnavailable: true });
          return;
        }
        set({ trustedSendersLoading: true });

        trustedSendersLoadPromise = (async () => {
          try {
            debug.log('contacts', 'Loading trusted senders address book');
            // Must throw rather than yield [] on failure: treating a failed
            // fetch as "no book yet" minted a duplicate on every hiccup (#730).
            const books = await client.getAddressBooks({ throwOnError: true });
            // Sort so every client picks the same book when duplicates exist.
            const matches = books
              .filter(b => b.name === TRUSTED_SENDERS_BOOK_NAME)
              .sort((a, b) => a.id.localeCompare(b.id));

            let book = matches[0];
            if (!book) {
              debug.log('contacts', 'Creating new trusted senders address book');
              book = await client.createAddressBook(TRUSTED_SENDERS_BOOK_NAME);
            }
            const bookId = book.id;
            debug.log('contacts', 'Trusted senders book id:', bookId);
            const contacts = await client.getContacts(bookId, { throwOnError: true });
            debug.log('contacts', 'Loaded', contacts.length, 'trusted sender contacts');
            let emails = collectContactEmails(contacts);

            if (matches.length > 1) {
              debug.log('contacts', 'Found', matches.length, 'trusted senders books, merging duplicates');
              emails = await consolidateTrustedSenderBooks(client, bookId, matches.slice(1), emails);
            }

            // The list kept on this device goes into the book, and what the
            // book now holds leaves the device's list (it syncs to the
            // other devices, which then have nothing left to file).
            if (useSettingsStore.getState().trustedSendersAddressBook) {
              const merged = await mergeLocalTrustedSenders(client, bookId, contacts, emails, useSettingsStore.getState().trustedSenders);
              emails = merged.emails;
              const inBook = new Set(emails);
              const local = useSettingsStore.getState().trustedSenders;
              const remaining = local.filter((address) => !inBook.has(address.toLowerCase().trim()));
              if (remaining.length !== local.length) useSettingsStore.setState({ trustedSenders: remaining });
            }

            set({ trustedSendersBookId: bookId, trustedSenderEmails: emails, trustedSendersLoaded: true, trustedSendersLoading: false, trustedSendersBookUnavailable: false });
          } catch (error) {
            debug.error('Failed to load trusted senders address book:', error);
            set({ trustedSendersLoaded: true, trustedSendersLoading: false, trustedSendersBookUnavailable: true });
          } finally {
            trustedSendersLoadPromise = null;
          }
        })();

        return trustedSendersLoadPromise;
      },

      addToTrustedSendersBook: async (client, email) => {
        // Parse "Name <email>" format to extract display name and email
        const trimmed = email.trim();
        const angleMatch = trimmed.match(/^(.+?)\s*<([^>]+)>$/);
        const displayName = angleMatch ? angleMatch[1].trim() : undefined;
        const emailAddress = (angleMatch ? angleMatch[2] : trimmed).toLowerCase().trim();
        const { trustedSenderEmails } = get();
        if (trustedSenderEmails.includes(emailAddress)) return;

        let bookId = get().trustedSendersBookId;
        if (!bookId) {
          await get().loadTrustedSendersBook(client);
          bookId = get().trustedSendersBookId;
        }
        // The account can't keep the book: the sender stays trusted on this
        // device and goes into the book once it can be had.
        if (!bookId && get().trustedSendersBookUnavailable) {
          useSettingsStore.getState().addTrustedSender(emailAddress);
          return;
        }
        if (!bookId) throw new Error('Could not find or create trusted senders address book');

        debug.log('contacts', 'Adding trusted sender:', emailAddress, 'to book:', bookId);
        await client.createContact({
          addressBookIds: { [bookId]: true },
          ...(displayName ? { name: { full: displayName } } : {}),
          emails: { email: { address: emailAddress } },
        });
        set((state) => ({ trustedSenderEmails: [...state.trustedSenderEmails, emailAddress] }));
        debug.log('contacts', 'Trusted sender added successfully');
        void settingsHooks.onTrustedSenderChange.emit({ email: emailAddress, trusted: true });
      },

      removeFromTrustedSendersBook: async (client, email) => {
        // Parse "Name <email>" format to extract just the email address
        const trimmed = email.trim();
        const angleMatch = trimmed.match(/^(.+?)\s*<([^>]+)>$/);
        const normalizedEmail = (angleMatch ? angleMatch[2] : trimmed).toLowerCase().trim();
        const { trustedSendersBookId } = get();
        // A sender kept on the device (no book here, or not filed yet) is
        // taken off that list too, or it would stay trusted.
        const settings = useSettingsStore.getState();
        const wasLocal = settings.trustedSenders.includes(normalizedEmail);
        if (!trustedSendersBookId) {
          if (wasLocal) settings.removeTrustedSender(normalizedEmail);
          return;
        }

        debug.log('contacts', 'Removing trusted sender:', normalizedEmail);
        const contacts = await client.getContacts(trustedSendersBookId);
        const matches = contacts.filter(c =>
          c.emails && Object.values(c.emails).some(e => e.address.toLowerCase().trim() === normalizedEmail)
        );
        for (const match of matches) {
          await client.deleteContact(match.id);
          debug.log('contacts', 'Trusted sender removed');
        }
        const wasTrusted = get().trustedSenderEmails.includes(normalizedEmail);
        set((state) => ({ trustedSenderEmails: state.trustedSenderEmails.filter(e => e !== normalizedEmail) }));
        if (wasLocal) {
          useSettingsStore.setState({ trustedSenders: useSettingsStore.getState().trustedSenders.filter(e => e !== normalizedEmail) });
        }
        if (wasTrusted || wasLocal) void settingsHooks.onTrustedSenderChange.emit({ email: normalizedEmail, trusted: false });
      },

      isTrustedAddressBookSender: (email) => {
        // Parse "Name <email>" format to extract just the email address
        const trimmed = email.trim();
        const angleMatch = trimmed.match(/^(.+?)\s*<([^>]+)>$/);
        const normalizedEmail = (angleMatch ? angleMatch[2] : trimmed).toLowerCase().trim();
        return get().trustedSenderEmails.includes(normalizedEmail);
      },

      importContacts: async (client, contacts, targetBookId) => {
        const { supportsSync } = get();
        let imported = 0;
        // The book the cards landed in, as the server filed the first one.
        let addressBookId = '';
        const book = targetBookId ? get().addressBooks.find(b => b.id === targetBookId) : undefined;
        // A chosen book that is no longer listed (its login was signed out
        // while the import was open) takes nothing: the cards do not go into
        // another account's default book instead.
        if (client && supportsSync && targetBookId && !book) throw new Error('Address book not found');
        // The chosen book as the server knows it, and the login and account it belongs to.
        const target = book ? resolveRawAddressBookIds({ [book.id]: true }, get().addressBooks) : undefined;

        for (const contact of contacts) {
          try {
            let added: ContactCard;
            if (client && supportsSync && book && target) {
              const { id: _id, ...data } = contact;
              const sharedAccountId = target.sharedAccountId;
              const created = await resolveAccountClient(client, target.localAccountId)
                .createContact({ ...data, addressBookIds: target.addressBookIds }, sharedAccountId);
              // Under the ids the listings give it, as createContact keeps it.
              added = sharedAccountId
                ? {
                  ...created,
                  id: `${sharedAccountId}:${created.id}`,
                  originalId: created.id,
                  accountId: sharedAccountId,
                  accountName: book.accountName,
                  isShared: true,
                  addressBookIds: Object.fromEntries(
                    Object.entries(created.addressBookIds ?? {}).map(([bookId, v]) => [`${sharedAccountId}:${bookId}`, v]),
                  ),
                }
                : created;
              if (target.localAccountId) added = prefixContactsWithLocalAccount([added], target.localAccountId)[0];
            } else if (client && supportsSync) {
              const { id: _id, ...data } = contact;
              added = await client.createContact(data);
            } else {
              added = {
                ...contact,
                id: `local-${generateUUID()}`,
                ...(book ? { addressBookIds: { [book.id]: true } } : {}),
              };
            }
            set((state) => ({ contacts: [...state.contacts, added] }));
            if (!addressBookId) addressBookId = Object.keys(added.addressBookIds || {}).find(k => added.addressBookIds[k]) || '';
            imported++;
          } catch (error) {
            console.error('Failed to import contact:', error);
          }
        }

        if (imported > 0) {
          void contactHooks.onContactsImport.emit({ addressBookId, imported });
          notifyBirthdayCalendarIfEnabled();
        }
        return imported;
      },

      mergeContacts: async (client, plan) => {
        const sync = !!client && get().supportsSync;
        const { keep, others, patch } = plan;
        const before: Partial<ContactCard> = {};
        for (const key of Object.keys(patch) as Array<keyof ContactCard>) {
          (before as Record<string, unknown>)[key] = keep[key];
        }
        // The kept card first: if that fails, nothing is deleted.
        if (Object.keys(patch).length > 0) {
          const updated = sync
            ? await get().updateContact(client!, keep.id, patch)
            : await get().updateLocalContact(keep.id, patch);
          if (!updated) return null;
        }
        const groups: MergeUndo['groups'] = [];
        const moves = planGroupMoves(get().contacts.filter(c => c.kind === 'group'), keep, others);
        try {
          for (const { group, members } of moves) {
            if (sync) {
              const accountId = group.isShared ? group.accountId : undefined;
              await resolveAccountClient(client!, group.localAccountId)
                .updateContact(group.originalId || group.id, { members }, accountId);
            }
            groups.push({ groupId: group.id, members: { ...(group.members ?? {}) } });
            set((state) => ({
              contacts: state.contacts.map(c => c.id === group.id ? { ...c, members } : c),
            }));
            void contactHooks.onContactGroupMemberChange.emit({ groupId: group.id, added: [keep.id], removed: others.map(o => o.id) });
          }
        } catch (error) {
          // The kept card is changed already: hand back what Undo needs, delete nothing.
          console.error('Failed to move group members while merging:', error);
          return { keepId: keep.id, before, others: [], groups, incomplete: true };
        }
        await get().bulkDeleteContacts(sync ? client : null, others.map(o => o.id), keep.uid);
        // A failed delete, or a plugin that stopped it, leaves cards in place:
        // Undo must not create those again.
        const left = new Set(get().contacts.map(c => c.id));
        const deleted = others.filter(o => !left.has(o.id));
        return { keepId: keep.id, before, others: deleted, groups, ...(deleted.length < others.length ? { incomplete: true } : {}) };
      },

      undoMergeContacts: async (client, undo) => {
        const sync = !!client && get().supportsSync;
        let ok = true;
        for (const card of undo.others) {
          try {
            let created: boolean;
            if (sync) {
              const { id: _id, originalId: _originalId, created: _created, updated: _updated, ...data } = card;
              // A photo still only in a blob went with the card.
              const media = card.media
                ? Object.fromEntries(Object.entries(card.media).filter(([, m]) => !!m?.uri))
                : undefined;
              created = await get().createContact(client!, {
                ...data,
                media: media && Object.keys(media).length > 0 ? media : undefined,
              });
            } else {
              created = await get().addLocalContact(card);
            }
            if (!created) ok = false;
          } catch (error) {
            console.error('Failed to restore a merged contact:', error);
            ok = false;
          }
        }
        for (const { groupId, members } of undo.groups) {
          const group = get().contacts.find(c => c.id === groupId);
          if (!group) continue;
          try {
            if (sync) {
              const accountId = group.isShared ? group.accountId : undefined;
              await resolveAccountClient(client!, group.localAccountId)
                .updateContact(group.originalId || group.id, { members }, accountId);
            }
            set((state) => ({
              contacts: state.contacts.map(c => c.id === groupId ? { ...c, members } : c),
            }));
          } catch (error) {
            console.error('Failed to restore group members:', error);
            ok = false;
          }
        }
        if (Object.keys(undo.before).length > 0) {
          try {
            const restored = sync
              ? await get().updateContact(client!, undo.keepId, undo.before)
              : await get().updateLocalContact(undo.keepId, undo.before);
            if (!restored) ok = false;
          } catch (error) {
            console.error('Failed to restore the kept contact:', error);
            ok = false;
          }
        }
        return ok;
      },
    });
    },
    {
      name: 'contact-storage',
      partialize: (state) => ({
        contacts: state.supportsSync ? [] : state.contacts,
        supportsSync: state.supportsSync,
      }),
    }
  )
);

// Tell plugins when the set of checked contacts changes, whichever action
// changed it (toggle, range, select all, clear, bulk actions). Re-setting the
// same ids is not a change.
useContactStore.subscribe((state, prev) => {
  if (state.selectedContactIds === prev.selectedContactIds) return;
  if (contactHooks.onContactSelectionChange.size === 0) return;
  const next = state.selectedContactIds ?? new Set<string>();
  if (sameIdSet(next, prev.selectedContactIds ?? new Set<string>())) return;
  void contactHooks.onContactSelectionChange.emit({ contactIds: [...next] });
});

/**
 * Drops the cards and address books of login `localAccountId` (the Pro shell
 * lists every login's): it was removed, or has no client for longer, so
 * nothing done to them could reach its server.
 */
export function forgetLoginContacts(localAccountId: string): void {
  const ofLogin = (item: { localAccountId?: string }) => item.localAccountId === localAccountId;
  const state = useContactStore.getState();
  if (!state.contacts.some(ofLogin) && !state.addressBooks.some(ofLogin)) return;
  useContactStore.setState((s) => {
    const gone = new Set(s.contacts.filter(ofLogin).map((contact) => contact.id));
    return {
      contacts: s.contacts.filter((contact) => !ofLogin(contact)),
      addressBooks: s.addressBooks.filter((book) => !ofLogin(book)),
      selectedContactId: s.selectedContactId && gone.has(s.selectedContactId) ? null : s.selectedContactId,
      selectedContactIds: new Set([...s.selectedContactIds].filter((id) => !gone.has(id))),
    };
  });
}

export type { ContactName };
