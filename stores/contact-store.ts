import { rememberSharedDefault, writableCollection } from '@/stores/collection-defaults';
import { create } from 'zustand';
import { registerAccountStore } from '@/lib/account-state-manager';
import { persist } from 'zustand/middleware';
import type { ContactCard, AddressBook, AddressBookRights, ContactMedia } from '@/lib/jmap/types';
import { foldCase } from '@/lib/lower-case-same-length';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { loadScopedPrincipalDirectory } from '@/lib/directory-scope';
import { generateUUID } from '@/lib/uuid';
import { debug } from '@/lib/debug';
import { calendarHooks, contactHooks, settingsHooks } from '@/lib/plugin-hooks';
import { BIRTHDAY_CALENDAR_ID } from '@/lib/birthday-calendar-id';
import { useAccountStore } from './account-store';
import { isSettingsLoadSettled, onSettingsLoadSettled, readSettingsOwner } from './settings-owner';
import { useSettingsStore } from './settings-store';
import { useIdentityStore } from './identity-store';
import { resolveAccountClient } from '@/lib/cross-account-ids';
import { scopedId } from '@/lib/jmap/scoped-ids';
import { prefixAddressBooksWithLocalAccount, prefixContactsWithLocalAccount, resolveRawAddressBookIds, serverRef, sharedAccountCard } from '@/stores/contacts/routing';
import { getActiveClient } from './client-registry';
import { usePolicyStore } from './policy-store';
import { MAX_SUGGESTIONS, matchRank, normalizeSuggestions, type RecipientSuggestion } from '@/lib/contacts/recipient-suggestions';
import { recipientsOf, sentMailboxOf, sharedSentMailboxOf } from '@/lib/contacts/sent-recipients';
import { collectContactEmails, consolidateTrustedSenderBooks, isBareTrustCard, mergeLocalTrustedSenders } from '@/lib/contacts/trusted-senders-book';
import { COLLECTED_ADDRESSES_BOOK_NAME, collectedAddressesBookOf, forgetCollectedAddressesBook, isCollectedAddressesBook, isOnlyInBooks } from '@/lib/contacts/collected-addresses';
import { inlineContactMedia, writeContactWithNewPhoto, type ContactSaveOptions } from '@/lib/contact-media';
import { contactToView } from '@/lib/plugin-projection';
import { PrincipalsRequestError } from '@/lib/jmap/principals-error';
import { jmapErrorType } from '@/lib/jmap/core/errors';
import { errorMessage } from '@/lib/error-message';
import { isOfflineNow } from '@/lib/offline/state';
import { isNetworkFailure } from '@/lib/jmap/core/interceptor';
import { sharedLoad } from '@/lib/shared-load';
import { PartialAccountsError, partialAccounts, withFailedAccountsKept } from '@/lib/jmap/partial-accounts';
import type { EmailAddress, Principal } from '@/lib/jmap/types';
import { currentStoreEpoch } from '@/lib/store-epoch';
import { bareUid, memberKeys, membersOfGroup, planGroupMoves, type MergePlan } from '@/lib/contacts/merge';
import { sharedOwnerTag } from '@/lib/contacts/not-duplicates';
import { cardNameFromText, hasStandInName, standInCardName } from '@/lib/contacts/card-name';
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
  if (useSettingsStore.getState().showBirthdayCalendar) {
    void calendarHooks.onCalendarChange.emit({ calendarId: BIRTHDAY_CALENDAR_ID, change: 'updated' });
  }
}

function sameIdSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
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
// Monotonic order between interrupted imports and contact loads (no clock ties).
let contactOrderSeq = 0;

type CardsLoadResult =
  | { ok: true; contacts: ContactCard[]; startedAt: number; fromDevice: boolean }
  | { ok: false; error: unknown; startedAt: number; fromDevice: boolean };

/** True when `client` cannot talk to the server right now (offline session or unreachable server). */
const isClientOffline = (client: IJMAPClient) => Boolean(client.isOfflineOnly?.() || isLoginOffline(client));
/** True when `client`'s last call was answered from the device's offline copy rather than the server. */
const answeredOffline = (client: IJMAPClient) => Boolean(client.isOfflineOnly?.() || client.answeredFromDevice?.() || isLoginOffline(client));

/** Every contact of a login. With photos that is hundreds of MB, so nobody asks for it beside a load that is running. */
const loadCards = sharedLoad(async (client: IJMAPClient, options: { background?: boolean }): Promise<CardsLoadResult> => {
  const startedAt = ++contactOrderSeq;
  const offlineBefore = isClientOffline(client);
  try {
    const contacts = await client.getAllContacts({ ...options, batch: true });
    return { ok: true, contacts, startedAt, fromDevice: offlineBefore || answeredOffline(client) };
  } catch (error) {
    return { ok: false, error, startedAt, fromDevice: offlineBefore || answeredOffline(client) };
  }
});

/** How long the contacts count as just loaded for a page that opens. */
const JUST_LOADED_MS = 60_000;
/** When each login's contacts last came in full. */
const cardsLoaded = new WeakMap<IJMAPClient, number>();
/**
 * The logins the list holds. `alone`: the one it lists under its own ids, null
 * for the merged list of the Pro shell. Holds for the sign-in (store epoch) it
 * was noted in: a switch puts another login's cards there (its snapshot).
 */
let listed: { alone: IJMAPClient | null; logins: Set<IJMAPClient>; epoch: number } = { alone: null, logins: new Set(), epoch: 0 };
const noteListed = (alone: IJMAPClient | null, logins: IJMAPClient[]) => { listed = { alone, logins: new Set(logins), epoch: currentStoreEpoch() }; };
const isListed = (client: IJMAPClient) => listed.epoch === currentStoreEpoch() && listed.logins.has(client);
/** Whether cards without a login in their ids are this login's. */
const listsPlain = (client: IJMAPClient, localAccountId: string) => (listed.epoch === currentStoreEpoch() && listed.alone
  ? listed.alone === client
  : useAccountStore.getState().activeAccountId === localAccountId);

const noteCardsLoaded = (client: IJMAPClient) => cardsLoaded.set(client, Date.now());
/** Whether the list holds the login's cards as they came a moment ago. */
const isJustLoaded = (client: IJMAPClient) => isListed(client) && Date.now() - (cardsLoaded.get(client) ?? 0) < JUST_LOADED_MS;

/** Asked while the contacts are loading, both get the load that is running, unless `changed`. */
export interface ContactsLoadOptions {
  /** Something changed, or the user asked for it: a load already running may be too old. */
  changed?: boolean;
  /** For a page that opens: contacts that were just loaded will do. */
  unlessJustLoaded?: boolean;
}

/** The contacts an import left out: the server's reason when it refused them all, none when an answer never came. */
export interface NotImported {
  count: number;
  reason?: string;
}

// What isn't known of a login's contacts, by account: '' is its own, EVERY stands for all of them.
const EVERY = '*';
/** Accounts that didn't answer when the contacts were last loaded. */
const unanswered = new WeakMap<IJMAPClient, Set<string>>();
/** Accounts that didn't answer when the address books were last loaded. */
const unansweredBooks = new WeakMap<IJMAPClient, Set<string>>();
/** Accounts an import went to where a card had no answer, and when: it may be there. */
const uncertain = new WeakMap<IJMAPClient, Map<string, number>>();

// Bumped whenever clearContacts() runs so older answers never count as current.
let contactsClearSeq = 0;
/** Server-answered card fetches in this session/epoch (offline copies are never recorded here). */
const serverCardAnswers = new WeakMap<IJMAPClient, { epoch: number; clearSeq: number; failed: Set<string> }>();
/** Server-answered address-book fetches in this session/epoch (offline copies are never recorded here). */
const serverBookAnswers = new WeakMap<IJMAPClient, { epoch: number; clearSeq: number; failed: Set<string> }>();

function noteBookAnswers(client: IJMAPClient, fromDevice: boolean, error?: unknown): void {
  const partial = error ? partialAccounts<AddressBook>(error) : null;
  const failed = new Set(!error ? [] : partial ? partial.failedAccountIds.map((id) => (id === partial.primaryAccountId ? '' : id)) : [EVERY]);
  unansweredBooks.set(client, failed);
  if (fromDevice) {
    serverBookAnswers.delete(client);
  } else {
    serverBookAnswers.set(client, { epoch: currentStoreEpoch(), clearSeq: contactsClearSeq, failed });
  }
}

/** Notes how a load went; `anewSince` is when one was asked for that shares no load already running. */
function noteAnswers(client: IJMAPClient, anewSince: number | null, error?: unknown, fromDevice = false): void {
  const partial = error ? partialAccounts<ContactCard>(error) : null;
  const failed = new Set(!error ? [] : partial ? partial.failedAccountIds.map((id) => (id === partial.primaryAccountId ? '' : id)) : [EVERY]);
  unanswered.set(client, failed);
  if (fromDevice) {
    serverCardAnswers.delete(client);
  } else {
    serverCardAnswers.set(client, { epoch: currentStoreEpoch(), clearSeq: contactsClearSeq, failed });
  }
  if (anewSince === null || failed.has(EVERY)) return;
  const accounts = uncertain.get(client);
  for (const [account, since] of accounts ?? []) if (since <= anewSince && !failed.has(account)) accounts!.delete(account);
}

/** The accounts of a login that the contacts listed now may lack something of. */
function openAccounts(client: IJMAPClient): Set<string> {
  const failed = unanswered.get(client);
  if (!isListed(client) || !failed) return new Set([EVERY]);
  return new Set([...failed, ...(uncertain.get(client)?.keys() ?? [])]);
}

/** Whether this login's own contacts account answered completely without error in the current store epoch. */
export function hasOwnContactsAnswer(client: IJMAPClient | null): boolean {
  if (!client) return false;
  const open = openAccounts(client);
  return !open.has(EVERY) && !open.has('');
}

/**
 * Which contact owners (own account `''` and/or shared accounts) of `client`
 * were answered in full by the server in this session/epoch. Offline copies,
 * missing clients, or servers that do not advertise contacts never count as
 * complete so stale-entry cleanup never drops pairs against local or partial data.
 */
export function completeContactOwners(
  client: IJMAPClient | null,
  localAccountId?: string,
): { allComplete: true } | { allComplete: false; ownerTags: Set<string> } {
  const state = useContactStore.getState();
  if (!state.contactsLoaded || !state.supportsSync || !client) {
    return { allComplete: false, ownerTags: new Set() };
  }
  if (client.supportsContacts && !client.supportsContacts()) {
    return { allComplete: false, ownerTags: new Set() };
  }
  if (isClientOffline(client) || !isListed(client)) {
    return { allComplete: false, ownerTags: new Set() };
  }
  const epoch = currentStoreEpoch();
  const cardAnswer = serverCardAnswers.get(client);
  if (!cardAnswer || cardAnswer.epoch !== epoch || cardAnswer.clearSeq !== contactsClearSeq) {
    return { allComplete: false, ownerTags: new Set() };
  }
  const bookAnswer = serverBookAnswers.get(client);
  const bookFail =
    bookAnswer && bookAnswer.epoch === epoch && bookAnswer.clearSeq === contactsClearSeq
      ? bookAnswer.failed
      : null;
  const open = new Set([...cardAnswer.failed, ...(uncertain.get(client)?.keys() ?? [])]);
  if (open.has(EVERY) || bookFail?.has(EVERY)) {
    return { allComplete: false, ownerTags: new Set() };
  }
  if (open.size === 0 && (!bookFail || bookFail.size === 0)) {
    return { allComplete: true };
  }

  const ownerTags = new Set<string>();
  if (!open.has('') && !bookFail?.has('')) ownerTags.add('');
  const belongs = (item: { localAccountId?: string }) =>
    localAccountId ? item.localAccountId === localAccountId : !item.localAccountId;
  for (const item of [...state.contacts, ...state.addressBooks]) {
    if (!item.isShared || !item.accountId || !belongs(item)) continue;
    if (!open.has(item.accountId) && !bookFail?.has(item.accountId)) {
      ownerTags.add(sharedOwnerTag(item.accountId));
    }
  }
  return { allComplete: false, ownerTags };
}

/** The server of this login can't be reached; another login's may be. */
const isLoginOffline = (client: IJMAPClient) => isOfflineNow(client.getServerUrl?.());

/** The contacts to look for duplicates in before an import, and how much of them that is. */
export interface ContactsBeforeImport {
  contacts: ContactCard[];
  /** Whether every account listed has answered. */
  complete: boolean;
  /**
   * Whether the account of `bookId` has, or without one the account the server files
   * new cards in. True only for these contacts: a load that lands later isn't in them,
   * and an import that breaks off leaves it open again.
   */
  answered: (bookId?: string) => boolean;
  /** Whether the server of that login can't be reached now. */
  isOffline: (bookId?: string) => boolean;
}

/** It can't be said which contacts are there already, so nothing is imported: some could end up there twice. */
export class ContactsNotLoadedError extends Error {
  constructor() {
    super('The contacts could not be loaded before the import');
    this.name = 'ContactsNotLoadedError';
  }
}
const LOAD_FAILED = 'Failed to fetch contacts';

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

export function getContactDisplayName(contact: ContactCard): string {
  if (contact.name) {
    // The card's own display name (RFC 9553 name.full, vCard FN) first: an
    // imported "Dr. Jürgen Müller" stays that, and this app's form keeps it
    // in step with the parts it writes.
    // An address standing in for the name gives way to a nickname.
    if (contact.nicknames && hasStandInName(contact) && contact.name.full?.includes('@')) {
      const nickname = Object.values(contact.nicknames)[0]?.name;
      if (nickname) return nickname;
    }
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

export function getContactPrimaryPhone(contact: ContactCard): string {
  if (!contact.phones) return '';
  return Object.values(contact.phones)[0]?.number || '';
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
 * returns every embedded photo as a blob; a card stored by Stalwart 0.16 may
 * still carry a data: URI.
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

const photoIndexes = new WeakMap<ContactCard[], Map<string, ContactPhotoRef>>();
const sharedPhotoIndexes = new WeakMap<ContactCard[], Map<string, ContactPhotoRef>>();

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

/**
 * Lowercased address to photo index that checks shared contacts first, so an
 * icon or image saved in a shared address book takes priority over a personal
 * card with the same email address.
 */
export function getSharedContactPhotoIndex(contacts: ContactCard[]): Map<string, ContactPhotoRef> {
  let index = sharedPhotoIndexes.get(contacts);
  if (!index) {
    index = new Map();
    const record = (contact: ContactCard) => {
      const photo = getContactPhotoRef(contact);
      if (!photo) return;
      for (const entry of Object.values(contact.emails ?? {})) {
        const address = entry?.address?.toLowerCase();
        if (address && !index!.has(address)) index!.set(address, photo);
      }
    };
    for (const contact of contacts) if (contact.isShared) record(contact);
    for (const contact of contacts) if (!contact.isShared) record(contact);
    sharedPhotoIndexes.set(contacts, index);
  }
  return index;
}

export const TRUSTED_SENDERS_BOOK_NAME = 'Trusted Senders';

/** In-flight trusted senders loads per client, shared by all callers to keep them single-flight. */
const trustedSendersLoads = new WeakMap<object, Promise<void>>();
/** The client the trusted senders in the store belong to. A load for any other keeps its answer to itself. */
let trustedSendersClient: object | null = null;

/**
 * Whether this client is of another login than the one on screen: a composer
 * opened before a switch keeps its own. The store holds one login's trusted
 * senders and recent recipients, so nothing read through such a client goes in.
 */
function isOtherLogin(client: IJMAPClient): boolean {
  const active = getActiveClient();
  return active !== null && active !== client;
}

/**
 * Whether the senders trusted on this device are those of the account on
 * screen alone, so they may go into its address book. With settings sync the
 * browser's settings are swapped for the account's own some time after a
 * switch. Without it, all accounts signed in here share them.
 */
function deviceSendersAreOwn(): boolean {
  const { activeAccountId, accounts } = useAccountStore.getState();
  const owner = readSettingsOwner();
  if (activeAccountId && isSettingsLoadSettled(activeAccountId)) return owner === activeAccountId;
  return accounts.length <= 1 && (owner === null || owner === activeAccountId);
}

/** Lookups of another login's trusted senders book, shared while they run so the book is made once. */
const otherLoginTrustedBooks = new WeakMap<IJMAPClient, Promise<{ id: string; addresses: Set<string> }>>();

function trustedBookOfOtherLogin(client: IJMAPClient): Promise<{ id: string; addresses: Set<string> }> {
  const running = otherLoginTrustedBooks.get(client);
  if (running) return running;
  const lookup = (async () => {
    // Asked for while that login was on screen: it may be making the book.
    await trustedSendersLoads.get(client);
    const existing = (await client.getAddressBooks({ throwOnError: true }))
      .filter((book) => book.name === TRUSTED_SENDERS_BOOK_NAME)
      .sort((a, b) => a.id.localeCompare(b.id))[0];
    if (existing) {
      return { id: existing.id, addresses: new Set(collectContactEmails(await client.getContacts(existing.id, { throwOnError: true, batch: true }))) };
    }
    const made = await client.createAddressBook(TRUSTED_SENDERS_BOOK_NAME);
    // Read before the book was there: back on screen, that login would make a second one.
    resolvedOwnAddressBooks.delete(client);
    return { id: made.id, addresses: new Set<string>() };
  })().finally(() => { otherLoginTrustedBooks.delete(client); });
  otherLoginTrustedBooks.set(client, lookup);
  return lookup;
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

// The store's `sentMailboxId` is the Sent folder of the account in view, and
// `sentMailboxOwner` the client it came from. A message composed from another
// account's identity searches through that account's client, where the id
// means nothing (the Gmail bridge rejects it: "Invalid Gmail object id"), so
// such a client looks its own Sent folder up once.
let sentMailboxOwner: IJMAPClient | null = null;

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

  // Directory (RFC 9670 principals) — other users/groups on the server, used to
  // augment recipient autocomplete and for the browsable company directory.
  // Runtime only, not persisted.
  directoryPrincipals: DirectoryEntry[];
  directoryStatus: DirectoryStatus;
  /** The last listing may lack colleagues (the account's own domains could not be read): opening the directory asks again. */
  directoryIncomplete?: boolean;

  /** `background`: a load nobody on screen waits for (start-up off its page); it goes after what someone waits for. */
  fetchContacts: (client: IJMAPClient, options?: { background?: boolean } & ContactsLoadOptions) => Promise<void>;
  fetchDirectory: (client: IJMAPClient, options?: { background?: boolean }) => Promise<void>;
  fetchAddressBooks: (client: IJMAPClient, options?: { background?: boolean }) => Promise<void>;
  fetchAllAccountsContacts: (accounts: ContactAccountClient[], options?: ContactsLoadOptions) => Promise<void>;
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
  clearContacts: () => void;

  /**
   * `sendingAccountId`: the shared account the message is sent from; its
   * Sent folder's recipients are suggested too.
   */
  getAutocomplete: (query: string, options?: { sendingAccountId?: string }) => Array<{ name: string; email: string; group?: { id: string; memberCount: number } }>;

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
  /**
   * Rename a category on every contact that has it. `notRenamed` lists the
   * contacts that keep the old name: a plugin stopped the change, or their
   * login is signed out or the server refused it.
   */
  renameKeyword: (client: IJMAPClient | null, oldKeyword: string, newKeyword: string) => Promise<{ renamed: string[]; notRenamed: string[] }>;
  /** Take a category off every contact; returns the ids of the contacts that had it, for undo. */
  removeKeyword: (client: IJMAPClient | null, keyword: string) => Promise<{ removed: string[]; failed: string[] }>;
  /** Put a category on contacts, e.g. to undo removing it. */
  addKeyword: (client: IJMAPClient | null, keyword: string, contactIds: string[]) => Promise<void>;

  /**
   * Into `addressBookId` when given, else where the server files new cards.
   * Resolves how many went in; `onNotImported` is told about the rest.
   */
  importContacts: (client: IJMAPClient | null, contacts: ContactCard[], addressBookId?: string, onNotImported?: (left: NotImported) => void) => Promise<number>;
  /**
   * The contacts to look for duplicates in before an import. Loaded first when
   * they aren't yet, or when an import was interrupted: a card whose answer
   * never came may be on the server. Only into an account that has answered
   * can cards go without ending up there twice; the others don't stop it.
   */
  contactsBeforeImport: (client: IJMAPClient | null) => Promise<ContactsBeforeImport>;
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

/** The Sent-folder read loadRecentRecipients has in flight, per client. */
const recentRecipientsLoads = new WeakMap<object, Promise<void>>();
/** Shared Sent folders (`accountId:mailboxId`) read or being read this session. */
const sharedRecentRecipientsRead = new Set<string>();
/** The client the recent recipients in the store were last asked for with. */
let recentRecipientsClient: object | null = null;

/** The trusted senders and recent recipients of nobody yet: the next login loads its own. */
function withoutLoginSenders() {
  trustedSendersClient = null;
  recentRecipientsClient = null;
  return {
    trustedSenderEmails: [],
    trustedSendersBookId: null,
    trustedSendersLoaded: false,
    trustedSendersLoading: false,
    trustedSendersBookUnavailable: false,
    recentRecipients: [],
    recentRecipientsLoaded: false,
  };
}

/** In-flight and resolved own address books per client, shared with loadTrustedSendersBook. */
const ADDRESS_BOOKS_REUSE_TTL_MS = 10_000;
const inFlightAddressBooks = new WeakMap<object, Promise<AddressBook[]>>();
const resolvedOwnAddressBooks = new WeakMap<object, { at: number; books: AddressBook[] }>();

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

      // Takes a deleted card out of the list, its groups and the related
      // contacts of the others (on the server through `client`, if given),
      // and tells plugins and the birthday calendar.
      async function forgetDeletedContact(client: IJMAPClient | null, id: string): Promise<void> {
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
      }

      // A group's new member list, saved on the server when there is one;
      // `added` and `removed` (card ids) go to plugins when either is non-empty.
      async function saveGroupMembers(
        client: IJMAPClient | null,
        group: ContactCard,
        members: Record<string, boolean>,
        added: string[],
        removed: string[],
      ): Promise<void> {
        const groupId = group.id;
        if (client && get().supportsSync) {
          const owner = serverRef(client, group, groupId);
          await owner.client.updateContact(owner.id, { members }, owner.accountId);
        }
        set((state) => ({
          contacts: state.contacts.map(c =>
            c.id === groupId ? { ...c, members } : c
          ),
        }));
        if (added.length > 0 || removed.length > 0) {
          void contactHooks.onContactGroupMemberChange.emit({ groupId, added, removed });
        }
      }

      // Takes removed cards out of the groups of their own account. A key that
      // still names a card there (a copy with the same uid) stays.
      function cleanGroupMembers(contacts: ContactCard[], removedIds: Set<string>): ContactCard[] {
        const removed = contacts.filter(c => removedIds.has(c.id));
        const remaining = contacts.filter(c => !removedIds.has(c.id));
        const bareKeys = (cards: ContactCard[]) => new Set(cards.flatMap(memberKeys).map(bareUid));
        return contacts.map(c => {
          if (c.kind !== 'group' || !c.members) return c;
          const gone = bareKeys(membersOfGroup(c, removed));
          if (gone.size === 0) return c;
          const left = bareKeys(membersOfGroup(c, remaining));
          return {
            ...c,
            members: Object.fromEntries(Object.entries(c.members).filter(([key]) => !gone.has(bareUid(key)) || left.has(bareUid(key)))),
          };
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
              const owner = serverRef(client!, contact, contact.id);
              await owner.client.updateContact(owner.id, { relatedTo }, owner.accountId);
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
      directoryPrincipals: [],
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

      fetchContacts: async (client, options) => {
        // While the Pro shell lists every login, a refresh lists them all too.
        const merged = get().accountClients;
        const { changed, unlessJustLoaded, ...request } = options ?? {};
        if (merged) return get().fetchAllAccountsContacts(merged, { changed, unlessJustLoaded });
        if (unlessJustLoaded && get().contactsLoaded && listed.alone === client && isJustLoaded(client)) return;
        const epoch = currentStoreEpoch();
        const seq = ++contactsLoadSeq;
        set({ isLoading: true, error: null });
        const result = await loadCards(client, request, { changed: changed ? 'after' : undefined });
        if (currentStoreEpoch() !== epoch || seq !== contactsLoadSeq) return;
        if (!result.ok) {
          console.error('Failed to fetch contacts:', result.error);
          // An account that couldn't answer keeps its cards; the others are fresh.
          const partial = partialAccounts<ContactCard>(result.error);
          noteAnswers(client, result.startedAt, result.error, result.fromDevice);
          if (partial) noteListed(client, [client]);
          set((state) => ({
            error: LOAD_FAILED,
            isLoading: false,
            contactsLoaded: true,
            contacts: partial ? withFailedAccountsKept(partial, state.contacts) : state.contacts,
          }));
          return;
        }
        noteCardsLoaded(client);
        noteAnswers(client, result.startedAt, undefined, result.fromDevice);
        noteListed(client, [client]);
        set({ contacts: result.contacts, isLoading: false, contactsLoaded: true });
      },

      fetchDirectory: async (client, options) => {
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
          const { principals, status, incomplete } = await (options?.background
            ? loadScopedPrincipalDirectory(client, { background: true })
            : loadScopedPrincipalDirectory(client));
          if (currentStoreEpoch() !== epoch) return;
          if (status === 'error') throw new PrincipalsRequestError(null);
          if (status !== 'ok') debug.log('contacts', `Directory listing is ${status}; autocomplete offers ${principals.length} principals`);
          if (incomplete) {
            // Colleagues may be missing: keep a list that had them, and ask again on the next look.
            set((s) => ({
              directoryPrincipals: s.directoryPrincipals.length > 0 ? s.directoryPrincipals : principalsToDirectory(principals),
              directoryStatus: 'error',
              directoryIncomplete: true,
            }));
            return;
          }
          // A restricted listing (Stalwart 1.0 without directory queries) still
          // holds the principals the user knows, for autocomplete and browsing.
          set({
            directoryPrincipals: principalsToDirectory(principals),
            directoryStatus: status === 'restricted' ? 'forbidden' : 'ready',
            directoryIncomplete: false,
          });
        } catch (error) {
          if (currentStoreEpoch() !== epoch) return;
          debug.error('Failed to fetch directory principals:', error);
          // Keep what an earlier fetch returned: autocomplete still works off it.
          const forbidden = error instanceof PrincipalsRequestError && error.type === 'forbidden';
          set({ directoryStatus: forbidden ? 'forbidden' : 'error' });
        }
      },

      fetchAddressBooks: async (client, options) => {
        const merged = get().accountClients;
        if (merged) return get().fetchAllAccountsAddressBooks(merged);
        const epoch = currentStoreEpoch();
        const seq = ++addressBooksLoadSeq;
        const offlineBefore = isClientOffline(client);
        try {
          const pending = client.getAllAddressBooks(options);
          inFlightAddressBooks.set(client, pending);
          const addressBooks = await pending.finally(() => {
            if (inFlightAddressBooks.get(client) === pending) inFlightAddressBooks.delete(client);
          });
          noteBookAnswers(client, offlineBefore || answeredOffline(client));
          resolvedOwnAddressBooks.set(client, { at: Date.now(), books: addressBooks.filter((b) => !b.isShared) });
          if (currentStoreEpoch() !== epoch || seq !== addressBooksLoadSeq) return;
          set({ addressBooks });
        } catch (error) {
          noteBookAnswers(client, offlineBefore || answeredOffline(client), error);
          if (currentStoreEpoch() !== epoch || seq !== addressBooksLoadSeq) return;
          console.error('Failed to fetch address books:', error);
          const partial = partialAccounts<AddressBook>(error);
          set((state) => ({
            error: 'Failed to fetch address books',
            addressBooks: partial ? withFailedAccountsKept(partial, state.addressBooks) : state.addressBooks,
          }));
        }
      },

      fetchAllAccountsContacts: async (accounts, options) => {
        const epoch = currentStoreEpoch();
        const { changed, unlessJustLoaded } = options ?? {};
        // As the list holds them when the loads are in, with what was changed here meanwhile.
        const cardsHeld = (client: IJMAPClient, localAccountId: string) => {
          const { contacts } = get();
          const plain = listsPlain(client, localAccountId) ? contacts.filter((contact) => !contact.localAccountId) : [];
          return [...contacts.filter((contact) => contact.localAccountId === localAccountId), ...prefixContactsWithLocalAccount(plain, localAccountId)];
        };
        const isHeld = ({ client }: ContactAccountClient) => !!unlessJustLoaded && get().contactsLoaded && isJustLoaded(client);
        const loaded: Array<{ client: IJMAPClient; startedAt: number; fromDevice: boolean }> = [];
        const failures = new Map<IJMAPClient, { error: unknown; startedAt: number; fromDevice: boolean }>();
        const held = new Set(accounts.filter(isHeld).map((account) => account.localAccountId));
        const seq = ++contactsLoadSeq;
        set({ isLoading: true, error: null });
        const results = await Promise.all(
          accounts.map(async ({ client, localAccountId }) => {
            if (held.has(localAccountId)) return null;
            const result = await loadCards(client, {}, { changed: changed ? 'after' : undefined });
            if (!result.ok) {
              const error = result.error;
              debug.error(`Failed to fetch contacts for account ${localAccountId}:`, error);
              failures.set(client, { error, startedAt: result.startedAt, fromDevice: result.fromDevice });
              // Keep what this login's cards were: it just couldn't answer.
              const heldCards = cardsHeld(client, localAccountId);
              const partial = partialAccounts<ContactCard>(error);
              if (!partial) return heldCards;
              const fresh = prefixContactsWithLocalAccount(partial.items, localAccountId);
              return withFailedAccountsKept(new PartialAccountsError(fresh, partial.failedAccountIds, partial.primaryAccountId, error), heldCards);
            }
            loaded.push({ client, startedAt: result.startedAt, fromDevice: result.fromDevice });
            return prefixContactsWithLocalAccount(result.contacts, localAccountId);
          }),
        );
        if (currentStoreEpoch() !== epoch || seq !== contactsLoadSeq) return;
        const contacts = results.flatMap((list, i) => list ?? cardsHeld(accounts[i].client, accounts[i].localAccountId));
        loaded.forEach(({ client, startedAt, fromDevice }) => {
          noteCardsLoaded(client);
          noteAnswers(client, startedAt, undefined, fromDevice);
        });
        failures.forEach(({ error, startedAt, fromDevice }, client) => noteAnswers(client, startedAt, error, fromDevice));
        noteListed(null, accounts.map((account) => account.client));
        set({ contacts, isLoading: false, contactsLoaded: true });
      },

      fetchAllAccountsAddressBooks: async (accounts) => {
        const epoch = currentStoreEpoch();
        const seq = ++addressBooksLoadSeq;
        const results = await Promise.all(
          accounts.map(async ({ client, localAccountId }) => {
            const offlineBefore = isClientOffline(client);
            try {
              const list = await client.getAllAddressBooks();
              noteBookAnswers(client, offlineBefore || answeredOffline(client));
              return prefixAddressBooksWithLocalAccount(list, localAccountId);
            } catch (error) {
              noteBookAnswers(client, offlineBefore || answeredOffline(client), error);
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
      },

      createContact: async (client, contact, options) => {
        const epoch = currentStoreEpoch();
        if (!(await contactHooks.onBeforeContactCreate.intercept(draftContactView(contact)))) return false;
        if (currentStoreEpoch() !== epoch) return false;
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
              (card) => currentStoreEpoch() === epoch ? owner.createContact(card, accountId) : Promise.resolve(null))
            : await owner.createContact(cleanedContact, accountId);
          if (!created || currentStoreEpoch() !== epoch) return false;
          // The card under the id the listings give it (getAllContacts, then
          // prefixContactsWithLocalAccount): card ids repeat across accounts,
          // and one from a shared book kept under its bare id was taken for
          // the own card of that id by the next change or delete.
          let stored = created;
          if (accountId) {
            stored = sharedAccountCard(
              created,
              accountId,
              contact.accountName ?? get().addressBooks.find(b => b.isShared && b.accountId === accountId)?.accountName,
            );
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
          if (currentStoreEpoch() === epoch) set({ error: msg, isLoading: false });
          throw error;
        }
      },

      updateContact: async (client, id, updates, options) => {
        if (!(await contactHooks.onBeforeContactUpdate.intercept({ contactId: id, patch: updates }))) return false;
        set({ error: null });
        try {
          const contact = get().contacts.find(c => c.id === id);
          const { client: owner, id: originalId, accountId } = serverRef(client, contact, id);

          // De-namespace addressBookIds before sending to the JMAP server. This
          // applies to personal books too: in multi-account Pro mode every id
          // carries the `local::` prefix, and the server rejects it (#1043).
          let cleanedUpdates = updates;
          if (updates.addressBookIds) {
            const resolved = resolveRawAddressBookIds(updates.addressBookIds, get().addressBooks, contact);
            cleanedUpdates = { ...updates, addressBookIds: resolved.addressBookIds };
          }
          // The form edits one link of each kind: the card's others go along,
          // or the update would remove them (contactToWire).
          if (('calendarUri' in updates || 'freeBusyUri' in updates) && !('calendars' in updates) && contact?.calendars) {
            cleanedUpdates = { ...cleanedUpdates, calendars: contact.calendars };
          }
          if ('schedulingUri' in updates && !('schedulingAddresses' in updates) && contact?.schedulingAddresses) {
            cleanedUpdates = { ...cleanedUpdates, schedulingAddresses: contact.schedulingAddresses };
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
        const owner = serverRef(client, contact, id);
        return owner.client.getContact(owner.id, owner.accountId);
      },

      deleteContact: async (client, id) => {
        if (!(await contactHooks.onBeforeContactDelete.intercept({ contactIds: [id] }))) return false;
        set({ error: null });
        try {
          const contact = get().contacts.find(c => c.id === id);
          const owner = serverRef(client, contact, id);
          client = owner.client;
          await client.deleteContact(owner.id, owner.accountId);
          await forgetDeletedContact(client, id);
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
        await forgetDeletedContact(null, id);
        return true;
      },

      setSelectedContact: (id) => set({ selectedContactId: id }),
      setSearchQuery: (query) => set({ searchQuery: query }),
      setSupportsSync: (supports) => set({ supportsSync: supports }),

      clearContacts: () => {
        contactsClearSeq++;
        sharedRecentRecipientsRead.clear();
        set({
          contacts: [],
          contactsLoaded: false,
          addressBooks: [],
          selectedContactId: null,
          searchQuery: '',
          error: null,
          selectedContactIds: new Set<string>(),
          directoryPrincipals: [],
          directoryStatus: 'idle',
          directoryIncomplete: false,
          sharedRecentRecipients: {},
          ...withoutLoginSenders(),
        });
      },

      getAutocomplete: (query, options) => {
        const { contacts, addressBooks } = get();
        if (!query || query.length < 1) return [];

        const lower = foldCase(query);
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
          if (collectedBooks.size > 0 && isOnlyInBooks(contact, collectedBooks)) {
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
            const rank = matchRank(lower, p.name, p.email, p.description);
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
            const rank = matchRank(lower, rec.email, rec.name);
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
          const key = contact?.uid || contact?.originalId || id;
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
          const owner = serverRef(client, get().contacts.find(c => c.id === groupId), groupId);
          await owner.client.updateContact(owner.id, updates, owner.accountId);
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

        await saveGroupMembers(client, group, newMembers, added, []);
      },

      removeMembersFromGroup: async (client, groupId, memberIds) => {
        const { contacts } = get();
        const group = contacts.find(c => c.id === groupId);
        if (!group?.members) return;

        const newMembers = { ...group.members };
        const removed: string[] = [];
        memberIds.forEach(id => {
          const contact = contacts.find(c => c.id === id);
          const keys = new Set([id, ...(contact ? memberKeys(contact) : [])].map(bareUid));
          const listed = Object.keys(newMembers).filter(key => keys.has(bareUid(key)));
          if (listed.length === 0) return;
          listed.forEach(key => { delete newMembers[key]; });
          removed.push(id);
        });

        await saveGroupMembers(client, group, newMembers, [], removed);
      },

      deleteGroup: async (client, groupId) => {
        if (client && get().supportsSync) {
          const owner = serverRef(client, get().contacts.find(c => c.id === groupId), groupId);
          await owner.client.deleteContact(owner.id, owner.accountId);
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
              const owner = serverRef(client, contacts.find(c => c.id === id), id);
              await owner.client.deleteContact(owner.id, owner.accountId);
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
            const localBookId = isPrimary ? targetBookOriginalId : scopedId(targetAccountId, targetBookOriginalId);
            let moved: ContactCard = {
              ...newContact,
              id: isPrimary ? newContact.id : scopedId(targetAccountId, newContact.id),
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
          const { client: owner, id: originalId, accountId } = serverRef(client, addressBook, addressBook.id);
          client = owner;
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
          if (!writableCollection(addressBook)) throw new Error('Failed to set default address book');
          if (addressBook.isShared) return rememberSharedDefault('book', addressBook);
          const { client: owner, id: originalId, accountId } = serverRef(client, addressBook, addressBook.id);
          await owner.setDefaultAddressBook(originalId, accountId);
          rememberSharedDefault('book', addressBook);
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
          const { client: owner, id: originalId, accountId } = serverRef(client, addressBook, addressBook.id);
          client = owner;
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
          const { client: owner, id: originalId, accountId } = serverRef(client, addressBook, addressBook.id);
          client = owner;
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
        const renamed: string[] = [];
        const notRenamed: string[] = [];
        if (!oldKw || !newKw || oldKw === newKw) return { renamed, notRenamed };

        const affected = get().contacts.filter(c => c.keywords?.[oldKw]);
        // Logins whose server couldn't be reached: their other cards would
        // only wait for the same failure, one request each.
        const unreachable = new Set<string>();
        for (const contact of affected) {
          const login = contact.localAccountId ?? '';
          if (unreachable.has(login)) {
            notRenamed.push(contact.id);
            continue;
          }
          const { [oldKw]: _old, ...rest } = contact.keywords || {};
          void _old;
          // Through the normal update, like removing a category: plugins see
          // it and each contact goes to its own login. A card that fails (its
          // login signed out) doesn't hold up the others.
          let saved = false;
          try {
            saved = await saveContactKeywords(client, contact.id, { ...rest, [newKw]: true });
          } catch (error) {
            console.error(`Failed to rename the category of ${contact.id}:`, error);
            if (isNetworkFailure(error)) unreachable.add(login);
          }
          (saved ? renamed : notRenamed).push(contact.id);
        }
        return { renamed, notRenamed };
      },

      removeKeyword: async (client, keyword) => {
        set({ error: null });
        const kw = keyword.trim();
        const affected = get().contacts.filter(c => c.keywords?.[kw]);
        const removed: string[] = [];
        const failed: string[] = [];
        // As in renameKeyword: one request per login that is out of reach.
        const unreachable = new Set<string>();
        for (const contact of affected) {
          const login = contact.localAccountId ?? '';
          if (unreachable.has(login)) {
            failed.push(contact.id);
            continue;
          }
          const { [kw]: _gone, ...keywords } = contact.keywords || {};
          void _gone;
          // Through the normal update, so plugins see it and each contact
          // goes to its own account; one a plugin stops keeps the category.
          try {
            if (await saveContactKeywords(client, contact.id, keywords)) removed.push(contact.id);
          } catch (error) {
            console.error(`Failed to remove the category from ${contact.id}:`, error);
            if (isNetworkFailure(error)) unreachable.add(login);
            failed.push(contact.id);
          }
        }
        return { removed, failed };
      },

      addKeyword: async (client, keyword, contactIds) => {
        set({ error: null });
        const kw = keyword.trim();
        // One contact that can't be changed doesn't hold up the others; the caller hears of it after.
        const errors: unknown[] = [];
        for (const id of contactIds) {
          const contact = get().contacts.find(c => c.id === id);
          if (!contact || contact.keywords?.[kw]) continue;
          try {
            await saveContactKeywords(client, id, { ...(contact.keywords || {}), [kw]: true });
          } catch (error) {
            errors.push(error);
          }
        }
        if (errors.length > 0) throw errors[0];
      },

      loadRecentRecipients: async (client, sentMailboxId) => {
        if (isOtherLogin(client)) return;
        if (sentMailboxId) {
          set({ sentMailboxId });
          sentMailboxOwner = client;
        }
        const loadedForClient = get().recentRecipientsLoaded && (recentRecipientsClient ?? client) === client;
        if (loadedForClient || !sentMailboxId) return;
        recentRecipientsClient = client;
        // One read of the Sent folder at a time: callers retry whenever the
        // folder list changes, which it does several times while signing in.
        const running = recentRecipientsLoads.get(client);
        if (running) return running;
        const load = (async () => {
          try {
            // Read the Sent folder and collect the people we've written to, so
            // compose autocomplete can suggest them (OWA-style). getEmails sorts
            // receivedAt desc, so keeping the first occurrence per address yields
            // the most recent one plus its display name.
            const emails = client.getSentRecipients
              ? await client.getSentRecipients(sentMailboxId, undefined, 300)
              : (await client.getEmails(sentMailboxId, undefined, 300, 0)).emails;
            // Asked for with another login's client since: that answer counts.
            if (recentRecipientsClient !== client) return;
            const recipients = recipientsOf(emails);
            set({ recentRecipients: recipients, recentRecipientsLoaded: true });
            debug.log('contacts', 'Loaded', recipients.length, 'recent recipients from Sent');
          } catch (error) {
            debug.error('Failed to load recent recipients:', error);
            if (recentRecipientsClient === client) set({ recentRecipientsLoaded: true });
          }
        })().finally(() => { recentRecipientsLoads.delete(client); });
        recentRecipientsLoads.set(client, load);
        return load;
      },

      loadSharedRecentRecipients: async (client, folders) => {
        if (isOtherLogin(client)) return;
        const epoch = currentStoreEpoch();
        // One folder at a time: each read is up to 300 messages.
        for (const { accountId, mailboxId } of folders) {
          const key = `${accountId}:${mailboxId}`;
          if (!accountId || !mailboxId || sharedRecentRecipientsRead.has(key)) continue;
          sharedRecentRecipientsRead.add(key);
          try {
            const emails = client.getSentRecipients
              ? await client.getSentRecipients(mailboxId, accountId, 300)
              : (await client.getEmails(mailboxId, accountId, 300, 0)).emails;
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
        if (!isOtherLogin(client)) {
          set((state) => ({
            recentRecipients: [...sent, ...state.recentRecipients.filter((recipient) => !sentAddresses.has(recipient.email.toLowerCase().trim()))],
          }));
        }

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
              name: recipient.name?.trim() ? cardNameFromText(recipient.name) : standInCardName(recipient.email),
              emails: { email: { address: recipient.email.trim() } },
            });
            debug.log('contacts', 'Collected', address, 'into', COLLECTED_ADDRESSES_BOOK_NAME);
          } catch (error) {
            book.addresses.delete(address);
            // The book may be gone (deleted in another client): look it up
            // again on the next send instead of filing into it forever.
            forgetCollectedAddressesBook(client);
            debug.error('Failed to collect a recipient address:', address, error);
          }
        }
      },

      loadTrustedSendersBook: async (client) => {
        if (isOtherLogin(client)) return;
        trustedSendersClient = client;
        const current = () => trustedSendersClient === client;
        // Share the in-flight load so parallel callers (mail view, settings,
        // the modal, addToTrustedSendersBook) can never create the book twice.
        const running = trustedSendersLoads.get(client);
        if (running) {
          set({ trustedSendersLoading: true });
          return running;
        }
        // No address books on this server: the list stays on the device,
        // without asking the server or telling the user off.
        if (!client.supportsContacts?.()) {
          set({ trustedSendersLoaded: true, trustedSendersLoading: false, trustedSendersBookUnavailable: true });
          return;
        }
        set({ trustedSendersLoading: true });

        const load = (async () => {
          try {
            debug.log('contacts', 'Loading trusted senders address book');
            // Reuse addressBooks fetched for this client (in-flight or already
            // resolved in this session) to avoid a second AddressBook/get on boot.
            // Only throws / falls back when fetchAddressBooks failed or didn't run (#730).
            const cachedBooks = resolvedOwnAddressBooks.get(client);
            let books = cachedBooks && Date.now() - cachedBooks.at < ADDRESS_BOOKS_REUSE_TTL_MS
              ? cachedBooks.books
              : undefined;
            if (!books) {
              const pendingBooks = inFlightAddressBooks.get(client);
              if (pendingBooks) {
                try {
                  books = (await pendingBooks).filter((b) => !b.isShared);
                } catch {
                  // Fall back to explicit primary fetch so failures surface cleanly (#730).
                }
              }
            }
            if (!books) {
              books = await client.getAddressBooks({ throwOnError: true });
            }
            // Sort so every client picks the same book when duplicates exist.
            const matches = books
              .filter(b => b.name === TRUSTED_SENDERS_BOOK_NAME)
              .sort((a, b) => a.id.localeCompare(b.id));

            let book = matches[0];
            let created = false;
            if (!book) {
              debug.log('contacts', 'Creating new trusted senders address book');
              book = await client.createAddressBook(TRUSTED_SENDERS_BOOK_NAME);
              created = true;
            }
            const bookId = book.id;
            debug.log('contacts', 'Trusted senders book id:', bookId);
            const contacts = created
              ? []
              : await client.getContacts(bookId, { throwOnError: true, batch: true });
            debug.log('contacts', 'Loaded', contacts.length, 'trusted sender contacts');
            let emails = collectContactEmails(contacts);

            if (matches.length > 1) {
              debug.log('contacts', 'Found', matches.length, 'trusted senders books, merging duplicates');
              emails = await consolidateTrustedSenderBooks(client, bookId, matches.slice(1), emails);
            }

            // Another login is on screen by now, and the settings are its own.
            if (!current()) return;

            // The list kept on this device goes into the book, and what the
            // book now holds leaves the device's list (it syncs to the
            // other devices, which then have nothing left to file).
            if (useSettingsStore.getState().trustedSendersAddressBook) {
              const own = deviceSendersAreOwn();
              const merged = await mergeLocalTrustedSenders(client, bookId, contacts, emails, own ? useSettingsStore.getState().trustedSenders : []);
              if (!current()) return;
              emails = merged.emails;
              const inBook = new Set(emails);
              const local = useSettingsStore.getState().trustedSenders;
              const remaining = !own ? local : local.filter((address) => !inBook.has(address.toLowerCase().trim()));
              if (remaining.length !== local.length) useSettingsStore.setState({ trustedSenders: remaining });
            }

            set({ trustedSendersBookId: bookId, trustedSenderEmails: emails, trustedSendersLoaded: true, trustedSendersLoading: false, trustedSendersBookUnavailable: false });
          } catch (error) {
            debug.error('Failed to load trusted senders address book:', error);
            if (!current()) return;
            set({ trustedSendersLoaded: true, trustedSendersLoading: false, trustedSendersBookUnavailable: true });
          }
        })().finally(() => { trustedSendersLoads.delete(client); });

        trustedSendersLoads.set(client, load);
        return load;
      },

      addToTrustedSendersBook: async (client, email) => {
        // Parse "Name <email>" format to extract display name and email
        const trimmed = email.trim();
        const angleMatch = trimmed.match(/^(.+?)\s*<([^>]+)>$/);
        const displayName = angleMatch ? angleMatch[1].trim() : undefined;
        const emailAddress = (angleMatch ? angleMatch[2] : trimmed).toLowerCase().trim();
        const newCard = (bookId: string) => ({
          addressBookIds: { [bookId]: true },
          name: displayName ? cardNameFromText(displayName) : standInCardName(emailAddress),
          emails: { email: { address: emailAddress } },
        });
        if (isOtherLogin(client)) {
          if (!client.supportsContacts?.()) {
            // Settings that sync are the ones of the account on screen.
            if (readSettingsOwner() !== null) throw new Error('The sender could not be added to the trusted senders: that account has no address book. Switch to it and trust the sender again.');
            useSettingsStore.getState().addTrustedSender(emailAddress);
            return;
          }
          const book = await trustedBookOfOtherLogin(client);
          if (book.addresses.has(emailAddress)) return;
          // Taken before the request, so the same sender asked for meanwhile gets no second card.
          book.addresses.add(emailAddress);
          await client.createContact(newCard(book.id));
          return;
        }
        const { trustedSenderEmails } = get();
        if (trustedSenderEmails.includes(emailAddress)) return;
        const epoch = currentStoreEpoch();

        let bookId = get().trustedSendersBookId;
        if (!bookId) {
          await get().loadTrustedSendersBook(client);
          // The book and the device's list are another login's now.
          if (currentStoreEpoch() !== epoch) throw new Error('The account was switched before the sender could be added to the trusted senders. Switch back and trust the sender again.');
          bookId = get().trustedSendersBookId;
        }
        // The account can't keep the book: the sender stays trusted on this
        // device and goes into the book once it can be had.
        if (!bookId && get().trustedSendersBookUnavailable) {
          useSettingsStore.getState().addTrustedSender(emailAddress);
          return;
        }
        if (!bookId) throw new Error('Could not find or create trusted senders address book');
        // The load may have found the address in the book.
        if (get().trustedSenderEmails.includes(emailAddress)) return;

        debug.log('contacts', 'Adding trusted sender:', emailAddress, 'to book:', bookId);
        await client.createContact(newCard(bookId));
        if (currentStoreEpoch() !== epoch) return;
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
        const epoch = currentStoreEpoch();
        const cards = await client.getContacts(trustedSendersBookId, { throwOnError: true });
        const matches = cards.filter((c) => collectContactEmails([c]).includes(normalizedEmail));
        const otherBooks = (c: ContactCard) => Object.fromEntries(
          Object.entries(c.addressBookIds ?? {}).filter(([id, inBook]) => inBook && id !== trustedSendersBookId));
        const filedElsewhere = (c: ContactCard) => Object.keys(otherBooks(c)).length > 0;
        // A card that holds more than the address stays: it leaves this book
        // for the others it is in, or for the default one.
        const kept = matches.filter((c) => filedElsewhere(c) || !isBareTrustCard(c));
        let home: string | undefined;
        if (!kept.every(filedElsewhere)) {
          const books = (await client.getAddressBooks({ throwOnError: true }))
            .filter((b) => b.name !== TRUSTED_SENDERS_BOOK_NAME && b.id !== trustedSendersBookId && b.myRights?.mayWrite !== false);
          home = (books.find((b) => b.isDefault) ?? books.find((b) => !isCollectedAddressesBook(b)) ?? books[0])?.id;
          if (!home) throw new Error('There is no other address book to keep the contact in. Create one, then take the sender off the list.');
        }
        for (const match of matches) {
          if (!kept.includes(match)) {
            await client.deleteContact(match.id);
            continue;
          }
          const addressBookIds = filedElsewhere(match) ? otherBooks(match) : { [home!]: true };
          await client.updateContact(match.id, { addressBookIds });
          if (currentStoreEpoch() === epoch) {
            set((state) => ({ contacts: state.contacts.map((c) => (c.id === match.id && !c.isShared ? { ...c, addressBookIds } : c)) }));
          }
        }
        debug.log('contacts', 'Trusted sender removed');
        // The lists are another login's now.
        if (currentStoreEpoch() !== epoch) return;
        const wasTrusted = get().trustedSenderEmails.includes(normalizedEmail);
        // The other addresses of a card that left the book are off the list too.
        const stillTrusted = new Set(collectContactEmails(cards.filter((c) => !matches.includes(c))));
        const ended = new Set([normalizedEmail, ...collectContactEmails(matches).filter((e) => !stillTrusted.has(e))]);
        set((state) => ({ trustedSenderEmails: state.trustedSenderEmails.filter((e) => !ended.has(e)) }));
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

      contactsBeforeImport: async (client) => {
        const logins = () => get().accountClients?.map((account) => account.client) ?? (client ? [client] : []);
        if (!client || !get().supportsSync) return { contacts: get().contacts, complete: true, answered: () => true, isOffline: () => isOfflineNow() };
        const complete = () => logins().every((login) => openAccounts(login).size === 0);
        if ((!get().contactsLoaded || !complete()) && !logins().every(isLoginOffline)) {
          await get().fetchContacts(client, { changed: logins().some((login) => !!uncertain.get(login)?.size) });
        }
        const openThen = new Map(logins().map((login) => [login, openAccounts(login)]));
        const targetOf = (bookId?: string) => {
          const book = bookId ? get().addressBooks.find((b) => b.id === bookId) : undefined;
          const target = book && resolveRawAddressBookIds({ [book.id]: true }, get().addressBooks);
          try {
            return { login: resolveAccountClient(client, target?.localAccountId), account: target?.sharedAccountId ?? '' };
          } catch {
            // Signed out while the import was open.
            return null;
          }
        };
        return {
          contacts: get().contacts,
          complete: complete(),
          answered: (bookId) => {
            const target = targetOf(bookId);
            return !!target && [openThen.get(target.login), openAccounts(target.login)].every((open) => !!open && !open.has(EVERY) && !open.has(target.account));
          },
          isOffline: (bookId) => {
            const target = targetOf(bookId);
            return !!target && isLoginOffline(target.login);
          },
        };
      },

      importContacts: async (client, contacts, targetBookId, onNotImported) => {
        const { supportsSync } = get();
        let imported = 0;
        // The first answer that said no, and whether any card had no answer at all.
        let refusal: unknown;
        let interrupted = false;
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
              added = sharedAccountId ? sharedAccountCard(created, sharedAccountId, book.accountName) : created;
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
            if (jmapErrorType(error)) refusal ??= error;
            else interrupted = true;
          }
        }
        if (interrupted && client) {
          const login = resolveAccountClient(client, target?.localAccountId);
          uncertain.set(login, new Map(uncertain.get(login)).set(target?.sharedAccountId ?? '', ++contactOrderSeq));
        }
        if (imported < contacts.length) {
          onNotImported?.({ count: contacts.length - imported, ...(interrupted ? {} : { reason: errorMessage(refusal) }) });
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
              const owner = serverRef(client!, group, group.id);
              await owner.client.updateContact(owner.id, { members }, owner.accountId);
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
              const owner = serverRef(client!, group, group.id);
              await owner.client.updateContact(owner.id, { members }, owner.accountId);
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

// The book is often in before the account's settings are. The senders trusted
// on the device wait for those, and go into the book now.
onSettingsLoadSettled((accountId) => {
  const { trustedSendersLoaded, trustedSendersBookUnavailable, loadTrustedSendersBook } = useContactStore.getState();
  const { trustedSendersAddressBook, trustedSenders } = useSettingsStore.getState();
  if (accountId !== useAccountStore.getState().activeAccountId || !trustedSendersLoaded || trustedSendersBookUnavailable) return;
  // A whole domain has no card: it stays on the device.
  if (!trustedSendersAddressBook || !trustedSenders.some((entry) => !entry.startsWith('@')) || !deviceSendersAreOwn()) return;
  const client = getActiveClient();
  if (client) void loadTrustedSendersBook(client);
});

registerAccountStore('contact', {
  snapshot: () => {
    const s = useContactStore.getState();
    // Left before its contacts or directory were in: their answer is dropped,
    // so the account loads them again (initFeature) when it is back.
    if (s.supportsSync && (!s.contactsLoaded || s.directoryStatus === 'loading')) return undefined;
    return {
      contacts: [...s.contacts],
      contactsLoaded: s.contactsLoaded,
      addressBooks: [...s.addressBooks],
      supportsSync: s.supportsSync,
      directoryPrincipals: [...s.directoryPrincipals],
      directoryStatus: s.directoryStatus,
    };
  },
  restore: (snapshot) => useContactStore.setState(snapshot),
  clear: () => useContactStore.getState().clearContacts(),
  forgetLogin: forgetLoginContacts,
  initFeature: (client, background) => {
    const contactStore = useContactStore.getState();
    // While a login signs in, the page still loads with the client of the one before.
    if ((trustedSendersClient ?? client) !== client || (recentRecipientsClient ?? client) !== client) {
      useContactStore.setState(withoutLoginSenders());
    }
    if (client.supportsContacts()) {
      contactStore.setSupportsSync(true);
      contactStore.fetchAddressBooks(client, { background }).catch((err) => debug.error('Failed to fetch address books:', err));
      contactStore.fetchContacts(client, { background }).catch((err) => debug.error('Failed to fetch contacts:', err));
    } else {
      contactStore.setSupportsSync(false);
    }
    if (client.supportsPrincipals()) {
      contactStore.fetchDirectory(client, { background }).catch((err) => debug.error('Failed to fetch directory:', err));
    }
  },
});
