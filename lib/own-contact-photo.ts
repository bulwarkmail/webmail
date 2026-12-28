import { useSyncExternalStore } from 'react';
import { mediaForPhotoEdit } from '@/components/contacts/contact-form-model';
import { cardNameFromText, standInCardName } from '@/lib/contacts/card-name';
import { isCollectedAddressesBook } from '@/lib/contacts/collected-addresses';
import { isBlobMediaRejection } from '@/lib/contact-media';
import { stripLocalAccountPrefix } from '@/lib/cross-account-ids';
import { dataUriToBlob } from '@/lib/data-uri';
import { debug } from '@/lib/debug';
import { emailMatchesLogin } from '@/lib/identity-order';
import { toAsciiEmail } from '@/lib/idn';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { jmapErrorType } from '@/lib/jmap/core/errors';
import type { AddressBook, ContactCard, ContactMedia, Identity } from '@/lib/jmap/types';
import { contactHooks } from '@/lib/plugin-hooks';
import { contactToView } from '@/lib/plugin-projection';
import { currentStoreEpoch } from '@/lib/store-epoch';
import { isValidEmail } from '@/lib/validation';
import type { AccountEntry } from '@/stores/account-store';
import { writableCollection } from '@/stores/collection-defaults';
import { serverRef } from '@/stores/contacts/routing';
import {
  findContactPhotoEntry, getContactPhotoRef, hasContactPhoto, hasOwnContactsAnswer,
  TRUSTED_SENDERS_BOOK_NAME, useContactStore, type ContactPhotoRef,
} from '@/stores/contact-store';

export interface OwnPersonalIdentity {
  email: string;
  name: string;
}

export type OwnPictureOp = 'saving' | 'removing';

interface ExistingTarget {
  kind: 'existing';
  contact: ContactCard;
  photo: ContactPhotoRef | null;
  rawWritableBookIds: Set<string>;
}

export type OwnContactPhotoResolution =
  | ExistingTarget
  | { kind: 'create'; addressBook: AddressBook; photo: null }
  | { kind: 'unwritable'; photo: null };

const pendingOps = new Map<string, OwnPictureOp>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify() {
  listeners.forEach((listener) => listener());
}

export function useOwnPicturePending(loginKey: string): OwnPictureOp | null {
  return useSyncExternalStore(subscribe, () => pendingOps.get(loginKey) ?? null, () => null);
}

export async function runOwnPictureOperation<T>(
  loginKey: string,
  op: OwnPictureOp,
  fn: () => Promise<T>,
): Promise<T | undefined> {
  if (pendingOps.has(loginKey)) return undefined;
  pendingOps.set(loginKey, op);
  notify();
  try {
    return await fn();
  } finally {
    pendingOps.delete(loginKey);
    notify();
  }
}

export function belongsToLogin(item: { localAccountId?: string }, login: string | null | undefined): boolean {
  return !item.localAccountId || item.localAccountId === login;
}

function addressKey(value?: string | null): string {
  return toAsciiEmail(value?.trim() ?? '').toLowerCase();
}

interface IdentityInput {
  client?: IJMAPClient | null;
  addressBooks?: readonly AddressBook[];
  activeAccountId?: string | null;
  primaryIdentity?: Pick<Identity, 'email' | 'name'> | null;
  identities?: ReadonlyArray<Pick<Identity, 'email' | 'name' | 'mayDelete' | 'localAccountId'>>;
  account?: Pick<AccountEntry, 'email' | 'username' | 'displayName'> | null;
  username?: string | null;
  fallbackName?: string;
}

function sharedAddresses({ client, addressBooks, activeAccountId }: IdentityInput): Set<string> {
  const shared = new Set<string>();
  for (const account of client?.getSharedAccounts?.() ?? []) {
    if (account.isPrimary) continue;
    shared.add(addressKey(account.name));
    shared.add(addressKey(client?.getAccountInfo?.(account.id)?.name));
  }
  for (const book of addressBooks ?? []) {
    if (book.isShared && belongsToLogin(book, activeAccountId)) shared.add(addressKey(book.accountName));
  }
  return shared;
}

/** A default sender can be an alias or a team. Prefer the personal mailbox the server names. */
export function resolveOwnPersonalIdentity(input: IdentityInput): OwnPersonalIdentity | null {
  const { client, primaryIdentity, account, fallbackName } = input;
  const shared = sharedAddresses(input);
  const personal = (value?: string | null) => isValidEmail(addressKey(value)) && !shared.has(addressKey(value));
  const mailId = client?.getAccountId?.() || client?.getContactsAccountId?.();
  const mail = mailId ? client?.getAccountInfo?.(mailId) : null;
  const identities = (input.identities ?? []).filter((id) =>
    belongsToLogin(id, input.activeAccountId) && personal(id.email));
  const login = client?.getSessionUsername?.() || client?.getUsername?.() || account?.username || input.username || '';
  const matches = identities.filter((id) => emailMatchesLogin(id.email, login));
  const canonical = identities.filter((id) => id.mayDelete === false);

  let email: string;
  if (mail?.isPersonal && personal(mail.name)) email = mail.name;
  else if (matches.length === 1) email = matches[0].email;
  else if (canonical.length === 1) email = canonical[0].email;
  else if (identities.length === 1) email = identities[0].email;
  else if (!identities.length && personal(login)) email = login;
  else return null;

  const key = addressKey(email);
  const matched = identities.find((id) => addressKey(id.email) === key);
  const sameSender = addressKey(primaryIdentity?.email || account?.email) === key;
  const senderName = sameSender ? primaryIdentity?.name || fallbackName || account?.displayName : '';
  return { email: email.trim(), name: matched?.name?.trim() || senderName?.trim() || '' };
}

function eligibleCard(card: ContactCard, email: string, writableIds: Set<string>): boolean {
  if (card.isShared || (card.kind && card.kind !== 'individual')) return false;
  if (!Object.values(card.emails ?? {}).some((entry) => addressKey(entry?.address) === email)) return false;
  const ids = Object.keys(card.addressBookIds ?? {}).filter((id) => card.addressBookIds?.[id]);
  return ids.length > 0 && ids.every((id) => writableIds.has(id));
}

export function resolveOwnContactPhotoTarget(input: {
  contacts: readonly ContactCard[];
  addressBooks: readonly AddressBook[];
  activeAccountId: string | null | undefined;
  personalEmail: string | null | undefined;
  primaryAccountId?: string | null;
}): OwnContactPhotoResolution {
  const { contacts, addressBooks, activeAccountId, personalEmail, primaryAccountId } = input;
  const email = addressKey(personalEmail);
  const owned = (item: AddressBook | ContactCard) => belongsToLogin(item, activeAccountId)
    && !item.isShared && (!primaryAccountId || !item.accountId || item.accountId === primaryAccountId);
  const writable = addressBooks.filter((book) => owned(book) && writableCollection(book)
    && !Object.keys(book.shareWith ?? {}).length
    && book.name !== TRUSTED_SENDERS_BOOK_NAME && !isCollectedAddressesBook(book));
  if (!isValidEmail(email) || !writable.length) return { kind: 'unwritable', photo: null };

  const ids = new Set(writable.map((book) => book.id));
  const eligible = contacts.filter((card) => owned(card) && eligibleCard(card, email, ids));
  const contact = eligible.find(hasContactPhoto) ?? eligible[0];
  if (!contact) {
    const addressBook = writable.find((book) => book.isDefault) ?? writable[0];
    return { kind: 'create', addressBook, photo: null };
  }

  return {
    kind: 'existing',
    contact,
    photo: getContactPhotoRef(contact) ?? null,
    rawWritableBookIds: new Set(writable.map((book) => book.originalId || stripLocalAccountPrefix(book.id, book.localAccountId))),
  };
}

type Photo = { uri: string; mediaType: string };
type PhotoEdit = ({ kind: 'new' } & Photo) | { kind: 'removed' };
type Media = Record<string, ContactMedia>;

async function uploadPhoto(owner: IJMAPClient, edit: PhotoEdit): Promise<string | undefined> {
  const accountId = owner.getContactsAccountId();
  if (edit.kind !== 'new' || !owner.supportsContactBlobMedia?.(accountId)) return;
  const bytes = dataUriToBlob(edit.uri, edit.mediaType);
  if (!bytes) return;
  try {
    const file = new File([bytes], 'photo', { type: bytes.type });
    return (await owner.uploadBlob(file, accountId)).blobId;
  } catch (error) {
    debug.warn('contacts', 'Contact photo upload failed, saving it inline:', error);
  }
}

function mediaPath(key: string) {
  return 'media/' + key.replace(/~/g, '~0').replace(/\//g, '~1');
}

function photoPatch(card: ContactCard, fresh: ContactCard, edit: PhotoEdit, blobId?: string) {
  const media = fresh.media ?? {};
  const previous = findContactPhotoEntry(card)?.[0];
  const shown = previous && media[previous]?.kind === 'photo' ? previous : findContactPhotoEntry(fresh)?.[0];
  const edited = mediaForPhotoEdit(media, media, shown, edit);
  const local = edited.media ?? undefined;
  const key = edited.photoKey;
  if (!key || !local) {
    const photos = Object.keys(media).filter((id) => media[id].kind === 'photo');
    const patch = Object.fromEntries(photos.map((id) => [mediaPath(id), null]));
    return { local, wire: edited.media, patch };
  }

  const { uri: _uri, ...entry } = local[key];
  const photo = blobId ? { ...entry, blobId } : local[key];
  const wire = { ...media, [key]: photo };
  const patch = Object.keys(media).length ? { [mediaPath(key)]: photo } : { media: wire };
  return { local, wire, patch };
}

async function writePhotoPatch(
  owner: IJMAPClient,
  id: string,
  options: { accountId?: string; ifInState?: string },
  change: ReturnType<typeof photoPatch>,
  epoch: number,
) {
  try {
    await owner.patchContact(id, change.patch, options);
  } catch (error) {
    const type = jmapErrorType(error);
    if ('media' in change.patch || (type !== 'invalidPatch' && type !== 'invalidProperties')) throw error;
    if (currentStoreEpoch() !== epoch) return;
    await owner.patchContact(id, { media: change.wire }, options);
  }
}

function applyPhoto(contact: ContactCard, media: Media | undefined, written: boolean) {
  const matches = (card: ContactCard) => card.id === contact.id && card.localAccountId === contact.localAccountId;
  useContactStore.setState((state) => ({
    error: null,
    contacts: state.contacts.map((card) => matches(card) ? { ...card, media } : card),
  }));
  const updated = useContactStore.getState().contacts.find(matches);
  if (updated && written) void contactHooks.onAfterContactUpdate.emit(contactToView(updated));
}

async function editOwnContactMedia(
  client: IJMAPClient,
  target: ExistingTarget,
  personalEmail: string,
  edit: PhotoEdit,
): Promise<boolean> {
  const epoch = currentStoreEpoch();
  const { contact, rawWritableBookIds } = target;
  const { client: owner, id, accountId } = serverRef(client, contact, contact.id);
  let blobId = await uploadPhoto(owner, edit);
  let intercepted = false;
  let retried = false;

  while (currentStoreEpoch() === epoch) {
    const { card, state } = await owner.getContactWithState(id, accountId);
    if (currentStoreEpoch() !== epoch) return false;
    if (!card || card.id !== id || !eligibleCard(card, addressKey(personalEmail), rawWritableBookIds)) {
      throw new Error('Contact card is no longer eligible for this picture');
    }

    const change = photoPatch(contact, card, edit, blobId);
    if (!Object.keys(change.patch).length) {
      applyPhoto(contact, change.local, false);
      return true;
    }
    if (!intercepted) {
      const patch = { media: change.local };
      if (!(await contactHooks.onBeforeContactUpdate.intercept({ contactId: contact.id, patch }))) return false;
      if (currentStoreEpoch() !== epoch) return false;
      intercepted = true;
    }

    try {
      await writePhotoPatch(owner, id, { accountId, ifInState: state ?? undefined }, change, epoch);
    } catch (error) {
      if (currentStoreEpoch() !== epoch) return false;
      if (!retried && jmapErrorType(error) === 'stateMismatch') {
        retried = true;
        continue;
      }
      if (!blobId || !isBlobMediaRejection(error)) throw error;
      owner.rejectContactBlobMedia?.(owner.getContactsAccountId());
      blobId = undefined;
      continue;
    }
    if (currentStoreEpoch() !== epoch) return false;
    applyPhoto(contact, change.local, true);
    return true;
  }
  return false;
}

export async function saveOwnContactPhoto(input: {
  client: IJMAPClient;
  target: Extract<OwnContactPhotoResolution, { kind: 'existing' | 'create' }>;
  email: string;
  displayName?: string;
  photo: Photo;
}): Promise<boolean> {
  const { client, target, photo } = input;
  if (target.kind === 'existing') {
    return editOwnContactMedia(client, target, input.email, { kind: 'new', ...photo });
  }
  if (!hasOwnContactsAnswer(client)) throw new Error('Contacts have not finished loading');
  const email = input.email.trim();
  const name = input.displayName?.trim();
  const { id, localAccountId } = target.addressBook;
  return useContactStore.getState().createContact(client, {
    name: name ? cardNameFromText(name) : standInCardName(email),
    emails: { e0: { address: email } },
    addressBookIds: { [id]: true },
    media: { photo: { kind: 'photo', ...photo } },
    ...(localAccountId ? { localAccountId } : {}),
  }, { photoKey: 'photo' });
}

export function removeOwnContactPhoto(input: {
  client: IJMAPClient;
  target: ExistingTarget;
  email: string;
}): Promise<boolean> {
  return editOwnContactMedia(input.client, input.target, input.email, { kind: 'removed' });
}
