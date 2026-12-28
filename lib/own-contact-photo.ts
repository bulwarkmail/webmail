import { useSyncExternalStore } from 'react';
import { mediaForPhotoEdit } from '@/components/contacts/contact-form-model';
import { cardNameFromText, standInCardName } from '@/lib/contacts/card-name';
import { isCollectedAddressesBook } from '@/lib/contacts/collected-addresses';
import { isBlobMediaRejection } from '@/lib/contact-media';
import { stripLocalAccountPrefix } from '@/lib/cross-account-ids';
import { dataUriToBlob } from '@/lib/data-uri';
import { debug } from '@/lib/debug';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { jmapErrorType } from '@/lib/jmap/core/errors';
import type { AddressBook, ContactCard, ContactMedia, Identity } from '@/lib/jmap/types';
import { contactHooks } from '@/lib/plugin-hooks';
import { contactToView } from '@/lib/plugin-projection';
import { currentStoreEpoch } from '@/lib/store-epoch';
import type { AccountEntry } from '@/stores/account-store';
import { writableCollection } from '@/stores/collection-defaults';
import { serverRef } from '@/stores/contacts/routing';
import {
  findContactPhotoEntry, getContactPhotoRef, hasContactPhoto, hasOwnContactsAnswer,
  TRUSTED_SENDERS_BOOK_NAME, useContactStore, type ContactPhotoRef,
} from '@/stores/contact-store';

export interface OwnPersonalIdentity { email: string; name: string }
export type OwnPictureOp = 'saving' | 'removing';
export type OwnContactPhotoResolution =
  | { kind: 'existing'; contact: ContactCard; photo: ContactPhotoRef | null; rawWritableBookIds: Set<string>; rawKnownBookIds: Set<string> }
  | { kind: 'create'; addressBook: AddressBook; photo: null }
  | { kind: 'unwritable'; photo: null };

const pendingOps = new Map<string, OwnPictureOp>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());
export const useOwnPicturePending = (loginKey: string): OwnPictureOp | null =>
  useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => pendingOps.get(loginKey) ?? null, () => null);
export async function runOwnPictureOperation<T>(loginKey: string, op: OwnPictureOp, fn: () => Promise<T>): Promise<T | undefined> {
  if (pendingOps.has(loginKey)) return undefined;
  pendingOps.set(loginKey, op); notify();
  try { return await fn(); }
  finally { if (pendingOps.get(loginKey) === op) { pendingOps.delete(loginKey); notify(); } }
}

export const belongsToLogin = (item: { localAccountId?: string }, login: string | null | undefined): boolean =>
  !item.localAccountId || (!!login && item.localAccountId === login);
const emailOnly = (v: string | null | undefined): string => { const s = v?.trim() ?? ''; return s.includes('@') ? s : ''; };
const activeBookIds = (c: Pick<ContactCard, 'addressBookIds'>): string[] => Object.keys(c.addressBookIds ?? {}).filter((id) => Boolean(c.addressBookIds?.[id]));
const hasAddress = (c: ContactCard, lower: string): boolean => Object.values(c.emails ?? {}).some((e) => e?.address?.trim().toLowerCase() === lower);
const rawBookId = (b: AddressBook): string => b.originalId || stripLocalAccountPrefix(b.id, b.localAccountId);
const escapePtr = (k: string): string => k.replace(/~/g, '~0').replace(/\//g, '~1');

/** Resolves this login's own personal address and name, excluding team/shared accounts. */
export function resolveOwnPersonalIdentity(input: {
  client?: IJMAPClient | null; addressBooks?: readonly AddressBook[]; activeAccountId?: string | null;
  primaryIdentity?: Pick<Identity, 'email' | 'name'> | null; identities?: ReadonlyArray<Pick<Identity, 'email' | 'name' | 'mayDelete'>>;
  account?: Pick<AccountEntry, 'email' | 'username' | 'displayName'> | null; username?: string | null; fallbackName?: string;
}): OwnPersonalIdentity | null {
  const { client, addressBooks, activeAccountId, primaryIdentity, identities, account, username, fallbackName } = input;
  const excluded = new Set<string>();
  const skip = (v: string | null | undefined) => { const s = v?.trim().toLowerCase(); if (s) excluded.add(s); };
  for (const a of client?.getSharedAccounts?.() ?? []) if (!a.isPrimary) { skip(a.name); skip(client?.getAccountInfo?.(a.id)?.name); }
  for (const b of addressBooks ?? []) if (b.isShared && belongsToLogin(b, activeAccountId)) skip(b.accountName);
  const primaryId = client?.getContactsAccountId?.();
  const primaryInfo = primaryId ? client?.getAccountInfo?.(primaryId) : null;
  const email = [
    primaryInfo && primaryInfo.isPersonal !== false ? primaryInfo.name : undefined,
    client?.getSessionUsername?.(), client?.getUsername?.(), account?.username, username, primaryIdentity?.email, account?.email,
    ...(identities ?? []).filter((id) => !id.mayDelete).map((id) => id.email), ...(identities ?? []).map((id) => id.email),
  ].map(emailOnly).find((c) => c && !excluded.has(c.toLowerCase())) ?? '';
  if (!email) return null;
  const lower = email.toLowerCase();
  const matched = (identities ?? []).find((id) => id.email.trim().toLowerCase() === lower);
  const name = matched?.name?.trim() || (primaryIdentity?.email?.trim().toLowerCase() === lower ? primaryIdentity.name?.trim() : '')
    || fallbackName?.trim() || account?.displayName?.trim() || '';
  return { email, name };
}

/** Picks the single eligible personal card for this login, or the default writable personal user book. */
export function resolveOwnContactPhotoTarget(input: {
  contacts: readonly ContactCard[]; addressBooks: readonly AddressBook[]; activeAccountId: string | null | undefined;
  personalEmail: string | null | undefined; primaryAccountId?: string | null;
}): OwnContactPhotoResolution {
  const { contacts, addressBooks, activeAccountId, personalEmail, primaryAccountId } = input;
  const personalBooks = addressBooks.filter((b) => belongsToLogin(b, activeAccountId) && !b.isShared && (!primaryAccountId || !b.accountId || b.accountId === primaryAccountId));
  const knownIds = new Set(personalBooks.map((b) => b.id));
  const writable = personalBooks.filter((b) => writableCollection(b) && b.name !== TRUSTED_SENDERS_BOOK_NAME && !isCollectedAddressesBook(b)).sort((a, b) => (a.isDefault ? 0 : 1) - (b.isDefault ? 0 : 1));
  const writableIds = new Set(writable.map((b) => b.id));
  const lowerEmail = emailOnly(personalEmail).toLowerCase();
  if (!lowerEmail || writable.length === 0) return { kind: 'unwritable', photo: null };
  const eligible = contacts.filter((c) => {
    if (!belongsToLogin(c, activeAccountId) || c.isShared || (primaryAccountId && c.accountId && c.accountId !== primaryAccountId)) return false;
    if ((c.kind && c.kind !== 'individual') || !hasAddress(c, lowerEmail)) return false;
    const ids = activeBookIds(c);
    return ids.length > 0 && ids.every((id) => knownIds.has(id)) && ids.some((id) => writableIds.has(id));
  });
  if (eligible.length === 0) return { kind: 'create', addressBook: writable[0], photo: null };
  const contact = eligible.find(hasContactPhoto) ?? eligible[0];
  return { kind: 'existing', contact, photo: getContactPhotoRef(contact) ?? null, rawWritableBookIds: new Set(writable.map(rawBookId)), rawKnownBookIds: new Set(personalBooks.map(rawBookId)) };
}

async function editOwnContactMedia(
  client: IJMAPClient,
  target: Extract<OwnContactPhotoResolution, { kind: 'existing' }>,
  personalEmail: string,
  edit: { kind: 'new'; uri: string; mediaType: string } | { kind: 'removed' },
): Promise<boolean> {
  const epoch = currentStoreEpoch();
  const { contact, rawWritableBookIds, rawKnownBookIds } = target;
  const { client: owner, id: originalId, accountId } = serverRef(client, contact, contact.id);
  const targetAccountId = accountId || owner.getContactsAccountId();
  const lowerEmail = personalEmail.trim().toLowerCase();
  let blob: { id: string; mime: string } | null = null;
  const bytes = edit.kind === 'new' && owner.supportsContactBlobMedia?.(targetAccountId) ? dataUriToBlob(edit.uri, edit.mediaType) : null;
  if (bytes && edit.kind === 'new') {
    try {
      const { blobId } = await owner.uploadBlob(new File([bytes], 'photo', { type: bytes.type }), owner.getContactsAccountId());
      blob = { id: blobId, mime: edit.mediaType || bytes.type };
    } catch (err) { debug.warn('contacts', 'Contact photo upload failed, saving it inline:', err); }
  }

  let intercepted = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { card: fresh, state } = await owner.getContactWithState(originalId, accountId);
    if (currentStoreEpoch() !== epoch) return false;
    const freshBooks = fresh ? activeBookIds(fresh) : [];
    if (!fresh || (fresh.kind && fresh.kind !== 'individual') || !hasAddress(fresh, lowerEmail)
      || freshBooks.length === 0 || !freshBooks.every((id) => rawKnownBookIds.has(id)) || !freshBooks.some((id) => rawWritableBookIds.has(id))) {
      throw new Error('Contact card is no longer eligible for this picture');
    }

    const freshMedia = fresh.media ?? {};
    const hasMedia = Object.keys(freshMedia).length > 0;
    let localMedia: Record<string, ContactMedia> | undefined;
    let wireMedia: Record<string, ContactMedia> | null;
    let keyPatch: Record<string, unknown> | null = null;
    let skipWrite = false;
    if (edit.kind === 'new') {
      const prevKey = findContactPhotoEntry(contact)?.[0];
      const shownKey = (prevKey && freshMedia[prevKey]?.kind === 'photo' ? prevKey : undefined) ?? findContactPhotoEntry(fresh)?.[0];
      const edited = mediaForPhotoEdit(freshMedia, contact.media ?? {}, shownKey, edit);
      const photoKey = edited.photoKey!;
      localMedia = edited.media ?? undefined;
      const base = edited.media![photoKey];
      const wireEntry: ContactMedia = blob ? (({ uri: _u, ...rest }) => ({ ...rest, mediaType: blob.mime, blobId: blob.id }))(base) : base;
      wireMedia = { ...freshMedia, [photoKey]: wireEntry };
      if (hasMedia) keyPatch = { [`media/${escapePtr(photoKey)}`]: wireEntry };
    } else {
      const photoKeys = Object.keys(freshMedia).filter((k) => freshMedia[k]?.kind === 'photo');
      const kept = Object.fromEntries(Object.entries(freshMedia).filter(([k]) => !photoKeys.includes(k)));
      localMedia = Object.keys(kept).length > 0 ? kept : undefined;
      wireMedia = localMedia ?? null;
      skipWrite = photoKeys.length === 0;
      if (hasMedia && !skipWrite) keyPatch = Object.fromEntries(photoKeys.map((k) => [`media/${escapePtr(k)}`, null]));
    }
    if (!skipWrite) {
      if (!intercepted) {
        intercepted = true;
        if (!(await contactHooks.onBeforeContactUpdate.intercept({ contactId: contact.id, patch: { media: localMedia } })) || currentStoreEpoch() !== epoch) return false;
      }
      const opts = { accountId, ifInState: state ?? undefined };
      const sendWhole = async () => {
        try { await owner.patchContact(originalId, { media: wireMedia }, opts); }
        catch (err) {
          if (edit.kind === 'new' && blob && isBlobMediaRejection(err)) {
            owner.rejectContactBlobMedia?.(targetAccountId); blob = null;
            await owner.patchContact(originalId, { media: localMedia ?? null }, opts);
          } else throw err;
        }
      };
      try {
        if (keyPatch) {
          try { await owner.patchContact(originalId, keyPatch, { accountId }); }
          catch (err) { const t = jmapErrorType(err); if (t !== 'invalidPatch' && t !== 'invalidProperties') throw err; await sendWhole(); }
        } else await sendWhole();
      } catch (err) { if (attempt === 0 && jmapErrorType(err) === 'stateMismatch') continue; throw err; }
    }
    if (currentStoreEpoch() !== epoch) return false;
    useContactStore.setState((s) => ({ error: null, contacts: s.contacts.map((c) => (c.id === contact.id && c.localAccountId === contact.localAccountId ? { ...c, media: localMedia } : c)) }));
    const updated = useContactStore.getState().contacts.find((c) => c.id === contact.id && c.localAccountId === contact.localAccountId);
    if (updated && !skipWrite) void contactHooks.onAfterContactUpdate.emit(contactToView(updated));
    return true;
  }
  return false;
}

export async function saveOwnContactPhoto(input: { client: IJMAPClient; target: Extract<OwnContactPhotoResolution, { kind: 'existing' | 'create' }>; email: string; displayName?: string; photo: { uri: string; mediaType: string } }): Promise<boolean> {
  if (input.target.kind === 'existing') return editOwnContactMedia(input.client, input.target, input.email, { kind: 'new', ...input.photo });
  if (!hasOwnContactsAnswer(input.client)) throw new Error('Contacts have not finished loading');
  const email = input.email.trim();
  const name = input.displayName?.trim() || '';
  return useContactStore.getState().createContact(input.client, {
    name: name ? cardNameFromText(name) : standInCardName(email), emails: { e0: { address: email } },
    addressBookIds: { [input.target.addressBook.id]: true },
    media: { photo: { kind: 'photo', uri: input.photo.uri, mediaType: input.photo.mediaType } },
    ...(input.target.addressBook.localAccountId ? { localAccountId: input.target.addressBook.localAccountId } : {}),
  }, { photoKey: 'photo' });
}
export const removeOwnContactPhoto = (input: { client: IJMAPClient; target: Extract<OwnContactPhotoResolution, { kind: 'existing' }>; email: string }): Promise<boolean> =>
  editOwnContactMedia(input.client, input.target, input.email, { kind: 'removed' });
