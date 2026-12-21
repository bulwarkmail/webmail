import { getLuminance, parseColor } from '@/lib/color-transform';
import { isCollectedAddressesBook } from '@/lib/contacts/collected-addresses';
import { stripLocalAccountPrefix } from '@/lib/cross-account-ids';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { AddressBook, ContactCard, ContactMedia, Principal } from '@/lib/jmap/types';
import { mediaForPhotoEdit } from '@/components/contacts/contact-form-model';
import { writableCollection } from '@/stores/collection-defaults';
import {
  findContactPhotoEntry,
  hasContactPhoto,
  TRUSTED_SENDERS_BOOK_NAME,
  useContactStore,
} from '@/stores/contact-store';

/** Accessible preset badge colors (matches avatar palette plus slate). */
export const SHARED_ICON_COLORS = [
  '#2563eb',
  '#7c3aed',
  '#9333ea',
  '#db2777',
  '#dc2626',
  '#ea580c',
  '#d97706',
  '#65a30d',
  '#16a34a',
  '#0d9488',
  '#0891b2',
  '#475569',
] as const;

/** White or black foreground icon color, whichever has higher contrast against `backgroundColor`. */
export function iconForegroundColor(backgroundColor: string): '#ffffff' | '#000000' {
  const rgb = parseColor(backgroundColor);
  if (!rgb) return '#ffffff';
  const l = getLuminance(rgb.r, rgb.g, rgb.b);
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.05 ? '#ffffff' : '#000000';
}

export function resolveSharedAccountContactEmail({
  accountName,
  sessionAccountName,
  principal,
}: {
  accountName: string;
  sessionAccountName?: string | null;
  principal?: Pick<Principal, 'email'> | null;
}): string | null {
  const trimmedName = accountName.trim();
  if (trimmedName.includes('@')) return trimmedName;
  const trimmedSession = sessionAccountName?.trim();
  if (trimmedSession && trimmedSession.includes('@')) return trimmedSession;
  const fromPrincipal = principal?.email?.trim();
  if (fromPrincipal && fromPrincipal.includes('@')) return fromPrincipal;
  return null;
}

export function resolveSharedAccountContactName({
  accountName,
  email,
  principal,
}: {
  accountName: string;
  email: string;
  principal?: Pick<Principal, 'name' | 'description'> | null;
}): string {
  return principal?.description?.trim() || principal?.name?.trim() || accountName.trim() || email;
}

export function buildSharedAccountContactName(displayName: string): ContactCard['name'] {
  const trimmed = displayName.trim();
  const space = trimmed.indexOf(' ');
  const components: NonNullable<ContactCard['name']>['components'] =
    space > 0
      ? [
          { kind: 'given', value: trimmed.slice(0, space) },
          { kind: 'surname', value: trimmed.slice(space + 1).trim() },
        ]
      : [{ kind: 'given', value: trimmed }];
  return {
    components,
    isOrdered: true,
    full: trimmed,
  };
}

function contactMatchesEmail(contact: ContactCard, lowerEmail: string): boolean {
  return Object.values(contact.emails ?? {}).some((entry) => entry?.address?.trim().toLowerCase() === lowerEmail);
}

function isUserAddressBook(book: AddressBook): boolean {
  if (!book.isShared && book.name === TRUSTED_SENDERS_BOOK_NAME) return false;
  if (isCollectedAddressesBook(book)) return false;
  return true;
}

export interface SharedContactTargets {
  scope: 'shared' | 'personal-fallback' | 'none';
  books: AddressBook[];
  defaultBookId: string;
}

export function resolveSharedContactTargets({
  sharedAccountId,
  email,
  addressBooks,
  contacts,
  activeLocalAccountId,
  sharedCollectionDefaults,
}: {
  sharedAccountId: string;
  email: string | null;
  addressBooks: AddressBook[];
  contacts: ContactCard[];
  activeLocalAccountId: string | null;
  sharedCollectionDefaults?: Record<string, string>;
}): SharedContactTargets {
  const inActiveLogin = (item: { localAccountId?: string }) =>
    !item.localAccountId || item.localAccountId === activeLocalAccountId;

  const scopedBooks = addressBooks.filter(inActiveLogin).filter(isUserAddressBook);
  const scopedContacts = contacts.filter(inActiveLogin);

  const defaultSharedId = sharedCollectionDefaults?.[`book:${activeLocalAccountId ?? ''}`];
  const isDefaultShared = (book: AddressBook) =>
    !!defaultSharedId && stripLocalAccountPrefix(book.id, book.localAccountId) === defaultSharedId;

  const writableShared = scopedBooks
    .filter((book) => book.isShared && writableCollection(book))
    .sort((a, b) => {
      const aOwn = a.accountId === sharedAccountId ? 0 : 1;
      const bOwn = b.accountId === sharedAccountId ? 0 : 1;
      if (aOwn !== bOwn) return aOwn - bOwn;
      if (aOwn === 0) {
        const aDef = a.isDefault ? 0 : 1;
        const bDef = b.isDefault ? 0 : 1;
        if (aDef !== bDef) return aDef - bDef;
        return a.name.localeCompare(b.name);
      }
      const aPref = isDefaultShared(a) ? 0 : 1;
      const bPref = isDefaultShared(b) ? 0 : 1;
      if (aPref !== bPref) return aPref - bPref;
      const aDef = a.isDefault ? 0 : 1;
      const bDef = b.isDefault ? 0 : 1;
      if (aDef !== bDef) return aDef - bDef;
      const ownerCmp = (a.accountName ?? '').localeCompare(b.accountName ?? '');
      if (ownerCmp !== 0) return ownerCmp;
      return a.name.localeCompare(b.name);
    });

  const writablePersonal = scopedBooks
    .filter((book) => !book.isShared && writableCollection(book))
    .sort((a, b) => {
      const aDef = a.isDefault ? 0 : 1;
      const bDef = b.isDefault ? 0 : 1;
      if (aDef !== bDef) return aDef - bDef;
      return a.name.localeCompare(b.name);
    });

  let scope: SharedContactTargets['scope'] = 'none';
  let books: AddressBook[] = [];
  if (writableShared.length > 0) {
    scope = 'shared';
    books = writableShared;
  } else if (writablePersonal.length > 0) {
    scope = 'personal-fallback';
    books = writablePersonal;
  }

  let defaultBookId = books[0]?.id ?? '';
  const lowerEmail = email?.trim().toLowerCase();
  if (lowerEmail && books.length > 0) {
    let best: { bookId: string; ownRank: number; photoRank: number; index: number } | null = null;
    for (let index = 0; index < books.length; index++) {
      const book = books[index];
      const matches = scopedContacts.filter(
        (contact) => contact.addressBookIds?.[book.id] === true && contactMatchesEmail(contact, lowerEmail),
      );
      if (matches.length === 0) continue;
      const ownRank = book.accountId === sharedAccountId ? 0 : 1;
      const photoRank = matches.some(hasContactPhoto) ? 0 : 1;
      if (
        !best
        || ownRank < best.ownRank
        || (ownRank === best.ownRank && photoRank < best.photoRank)
        || (ownRank === best.ownRank && photoRank === best.photoRank && index < best.index)
      ) {
        best = { bookId: book.id, ownRank, photoRank, index };
      }
    }
    if (best) defaultBookId = best.bookId;
  }

  return { scope, books, defaultBookId };
}

export function findContactInBookByEmail(
  contacts: ContactCard[],
  email: string | null,
  bookId: string,
  activeLocalAccountId: string | null,
): ContactCard | null {
  const lowerEmail = email?.trim().toLowerCase();
  if (!lowerEmail || !bookId) return null;
  const matches = contacts.filter(
    (contact) =>
      (!contact.localAccountId || contact.localAccountId === activeLocalAccountId)
      && contact.addressBookIds?.[bookId] === true
      && contactMatchesEmail(contact, lowerEmail),
  );
  if (matches.length === 0) return null;
  return matches.find(hasContactPhoto) ?? matches[0];
}

export async function saveSharedAccountContactPhoto({
  client,
  targetBook,
  email,
  displayName,
  existingContact,
  photo,
}: {
  client: IJMAPClient;
  targetBook: AddressBook;
  email: string;
  displayName: string;
  existingContact: ContactCard | null;
  photo: { uri: string; mediaType: string };
}): Promise<boolean> {
  const store = useContactStore.getState();
  if (existingContact) {
    const current = await store.fetchContactFromServer(client, existingContact.id).catch(() => null);
    const known = existingContact.media ?? {};
    const shownKey = findContactPhotoEntry(existingContact)?.[0];
    const edited = mediaForPhotoEdit(current ? current.media ?? {} : known, known, shownKey, {
      kind: 'new',
      uri: photo.uri,
      mediaType: photo.mediaType,
    });
    return store.updateContact(
      client,
      existingContact.id,
      { media: edited.media as Record<string, ContactMedia> },
      edited.photoKey ? { photoKey: edited.photoKey } : undefined,
    );
  }

  const newCard: Partial<ContactCard> = {
    name: buildSharedAccountContactName(displayName),
    emails: { e0: { address: email } },
    addressBookIds: { [targetBook.id]: true },
    media: { photo: { kind: 'photo', uri: photo.uri, mediaType: photo.mediaType } },
    ...(targetBook.isShared
      ? {
          isShared: true,
          accountId: targetBook.accountId,
          accountName: targetBook.accountName,
        }
      : {}),
    ...(targetBook.localAccountId ? { localAccountId: targetBook.localAccountId } : {}),
  };
  return store.createContact(client, newCard, { photoKey: 'photo' });
}

export async function removeSharedAccountContactPhoto({
  client,
  existingContact,
}: {
  client: IJMAPClient;
  existingContact: ContactCard;
}): Promise<boolean> {
  const store = useContactStore.getState();
  const current = await store.fetchContactFromServer(client, existingContact.id).catch(() => null);
  const known = existingContact.media ?? {};
  const shownKey = findContactPhotoEntry(existingContact)?.[0];
  const edited = mediaForPhotoEdit(current ? current.media ?? {} : known, known, shownKey, {
    kind: 'removed',
  });
  return store.updateContact(client, existingContact.id, {
    media: edited.media as Record<string, ContactMedia>,
  });
}
