import { cardNameFromText, standInCardName } from '@/lib/contacts/card-name';
import { isCollectedAddressesBook } from '@/lib/contacts/collected-addresses';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { AddressBook, ContactCard, ContactMedia, Identity } from '@/lib/jmap/types';
import { mediaForPhotoEdit } from '@/components/contacts/contact-form-model';
import { writableCollection } from '@/stores/collection-defaults';
import {
  findContactPhotoEntry,
  getContactPhotoRef,
  hasContactPhoto,
  TRUSTED_SENDERS_BOOK_NAME,
  useContactStore,
  type ContactPhotoRef,
} from '@/stores/contact-store';
import type { AccountEntry } from '@/stores/account-store';

/** Addresses belonging to the active login, normalized and deduplicated in priority order. */
export function collectOwnAddresses({
  primaryIdentity,
  identities,
  account,
  username,
  excludedAddresses,
}: {
  primaryIdentity?: Pick<Identity, 'email'> | null;
  identities?: ReadonlyArray<Pick<Identity, 'email'>>;
  account?: Pick<AccountEntry, 'email' | 'username'> | null;
  username?: string | null;
  excludedAddresses?: ReadonlyArray<string | null | undefined>;
}): string[] {
  const excluded = new Set(
    (excludedAddresses ?? [])
      .map((v) => v?.trim().toLowerCase())
      .filter((v): v is string => !!v),
  );
  const seen = new Set<string>();
  const ordered: string[] = [];
  const add = (value: string | null | undefined, allowExcluded = false) => {
    const normalized = value?.trim().toLowerCase();
    if (!normalized || seen.has(normalized)) return;
    if (!allowExcluded && excluded.has(normalized)) return;
    seen.add(normalized);
    ordered.push(normalized);
  };
  add(primaryIdentity?.email, true);
  add(account?.email, true);
  add(account?.username, true);
  add(username, true);
  for (const identity of identities ?? []) add(identity.email);
  return ordered;
}

function belongsToLogin(item: { localAccountId?: string }, activeAccountId: string | null | undefined): boolean {
  return !item.localAccountId || (!!activeAccountId && item.localAccountId === activeAccountId);
}

function isUserAddressBook(book: AddressBook): boolean {
  if (!book.isShared && book.name === TRUSTED_SENDERS_BOOK_NAME) return false;
  if (isCollectedAddressesBook(book)) return false;
  return true;
}

function contactHasAddress(contact: ContactCard, lowerAddress: string): boolean {
  return Object.values(contact.emails ?? {}).some((entry) => entry?.address?.trim().toLowerCase() === lowerAddress);
}

function contactHasAnyAddress(contact: ContactCard, addresses: ReadonlySet<string>): boolean {
  return Object.values(contact.emails ?? {}).some((entry) => {
    const addr = entry?.address?.trim().toLowerCase();
    return !!addr && addresses.has(addr);
  });
}

function isSharedCard(contact: ContactCard, booksById: ReadonlyMap<string, AddressBook>): boolean {
  if (contact.isShared) return true;
  const bookIds = Object.keys(contact.addressBookIds ?? {}).filter((id) => contact.addressBookIds?.[id]);
  const matched = bookIds.map((id) => booksById.get(id)).filter((b): b is AddressBook => !!b);
  return matched.length > 0 && matched.every((b) => b.isShared);
}

function isCardWritable(contact: ContactCard, booksById: ReadonlyMap<string, AddressBook>): boolean {
  const bookIds = Object.keys(contact.addressBookIds ?? {}).filter((id) => contact.addressBookIds?.[id]);
  const matched = bookIds.map((id) => booksById.get(id)).filter((b): b is AddressBook => !!b);
  if (matched.length > 0) return matched.some(writableCollection);
  if (contact.isShared) return false;
  return [...booksById.values()].some((b) => !b.isShared && writableCollection(b));
}

/**
 * The contact card the avatar currently uses for the given addresses, matching
 * getContactPhotoIndex's priority (personal cards first, then shared, in array order).
 */
export function findAvatarContactCard(
  scopedContacts: readonly ContactCard[],
  orderedAddresses: readonly string[],
): ContactCard | null {
  const withPhoto = [
    ...scopedContacts.filter((c) => !c.isShared && hasContactPhoto(c)),
    ...scopedContacts.filter((c) => c.isShared && hasContactPhoto(c)),
  ];
  for (const address of orderedAddresses) {
    const match = withPhoto.find((c) => contactHasAddress(c, address));
    if (match) return match;
  }
  return null;
}

export type OwnContactPhotoResolution =
  | {
      kind: 'existing';
      contact: ContactCard;
      shownPhoto: ContactPhotoRef | null;
      hasPhoto: boolean;
    }
  | {
      kind: 'create';
      addressBook: AddressBook;
      shownPhoto: ContactPhotoRef | null;
      hasPhoto: false;
    }
  | {
      kind: 'unwritable';
      shownPhoto: ContactPhotoRef | null;
      hasPhoto: false;
    };

/**
 * Picks which contact card (or personal address book to create in) stores the
 * signed-in user's own picture:
 *
 * - Prefers a writable personal contact card matching one of the login's own
 *   addresses. When several exist, takes the one the avatar already uses.
 * - Never writes into a shared or group address book unless the user's only
 *   existing own card is already there (and writable).
 * - When no suitable card exists, creates one in the default writable personal
 *   address book (ignoring internal books like Trusted Senders / Collected
 *   Addresses).
 */
export function resolveOwnContactPhotoTarget({
  contacts,
  addressBooks,
  activeAccountId,
  ownAddresses,
  avatarEmail,
  createEmail,
}: {
  contacts: readonly ContactCard[];
  addressBooks: readonly AddressBook[];
  activeAccountId: string | null | undefined;
  ownAddresses: readonly string[];
  avatarEmail?: string | null;
  createEmail?: string | null;
}): OwnContactPhotoResolution {
  const scopedBooks = addressBooks.filter((b) => belongsToLogin(b, activeAccountId));
  const scopedContacts = contacts.filter((c) => belongsToLogin(c, activeAccountId) && c.kind !== 'group');
  const booksById = new Map(scopedBooks.map((b) => [b.id, b]));

  const normalizedAvatarEmail = avatarEmail?.trim().toLowerCase() || '';
  const addressPriority: string[] = [];
  if (normalizedAvatarEmail) addressPriority.push(normalizedAvatarEmail);
  for (const addr of ownAddresses) {
    const lower = addr.trim().toLowerCase();
    if (lower && !addressPriority.includes(lower)) addressPriority.push(lower);
  }
  const addressSet = new Set(addressPriority);

  const writablePersonalBooks = scopedBooks
    .filter((b) => !b.isShared && writableCollection(b) && isUserAddressBook(b))
    .sort((a, b) => (a.isDefault ? 0 : 1) - (b.isDefault ? 0 : 1));
  const defaultPersonalBook = writablePersonalBooks[0] ?? null;

  const ownContacts = addressSet.size > 0
    ? scopedContacts.filter((c) => contactHasAnyAddress(c, addressSet))
    : [];

  const avatarCard = findAvatarContactCard(ownContacts, addressPriority);
  const shownPhoto = avatarCard ? getContactPhotoRef(avatarCard) ?? null : null;

  const personalOwn = ownContacts.filter((c) => !isSharedCard(c, booksById));
  const writablePersonalOwn = personalOwn.filter((c) => isCardWritable(c, booksById));

  const pickFrom = (candidates: ContactCard[]): ContactCard => {
    // Prefer addresses in priority order (avatar / primary identity first).
    // Within the highest-priority address that has matching cards, take the
    // card the avatar already uses (first with a photo), else the first match.
    // Removing the photo from the primary card therefore stays on that card
    // instead of falling over to a secondary or team identity card.
    for (const addr of addressPriority) {
      const forAddr = candidates.filter((c) => contactHasAddress(c, addr));
      if (forAddr.length === 0) continue;
      if (avatarCard && forAddr.includes(avatarCard)) return avatarCard;
      const withPhoto = forAddr.find(hasContactPhoto);
      return withPhoto ?? forAddr[0];
    }
    return candidates[0];
  };

  if (writablePersonalOwn.length > 0) {
    const contact = pickFrom(writablePersonalOwn);
    return {
      kind: 'existing',
      contact,
      shownPhoto: getContactPhotoRef(contact) ?? shownPhoto,
      hasPhoto: hasContactPhoto(contact),
    };
  }

  const sharedOwn = ownContacts.filter((c) => isSharedCard(c, booksById));
  const writableSharedOwn = sharedOwn.filter((c) => isCardWritable(c, booksById));

  // Only write into a shared book when no personal own card exists and the
  // card in the shared book is already the only own card (or no personal book
  // can be written to).
  if (
    personalOwn.length === 0
    && writableSharedOwn.length > 0
    && (sharedOwn.length === 1 || !defaultPersonalBook)
  ) {
    const contact = pickFrom(writableSharedOwn);
    return {
      kind: 'existing',
      contact,
      shownPhoto: getContactPhotoRef(contact) ?? shownPhoto,
      hasPhoto: hasContactPhoto(contact),
    };
  }

  const effectiveCreateEmail = createEmail?.trim() || avatarEmail?.trim() || ownAddresses[0] || '';
  if (defaultPersonalBook && effectiveCreateEmail) {
    return {
      kind: 'create',
      addressBook: defaultPersonalBook,
      shownPhoto,
      hasPhoto: false,
    };
  }

  return {
    kind: 'unwritable',
    shownPhoto,
    hasPhoto: false,
  };
}

/**
 * Saves a newly picked photo on the user's own contact card, or creates a card
 * with the default identity's name and address in the default personal address
 * book when none exists. On an existing card, only `media` is written so every
 * other property stays intact.
 */
export async function saveOwnContactPhoto({
  client,
  target,
  email,
  displayName,
  photo,
}: {
  client: IJMAPClient;
  target: Extract<OwnContactPhotoResolution, { kind: 'existing' | 'create' }>;
  email: string;
  displayName?: string;
  photo: { uri: string; mediaType: string };
}): Promise<boolean> {
  const store = useContactStore.getState();

  if (target.kind === 'existing') {
    const { contact } = target;
    const current = await store.fetchContactFromServer(client, contact.id).catch(() => null);
    const known = contact.media ?? {};
    const shownKey = findContactPhotoEntry(contact)?.[0];
    const edited = mediaForPhotoEdit(current ? current.media ?? {} : known, known, shownKey, {
      kind: 'new',
      uri: photo.uri,
      mediaType: photo.mediaType,
    });
    return store.updateContact(
      client,
      contact.id,
      { media: edited.media as Record<string, ContactMedia> },
      edited.photoKey ? { photoKey: edited.photoKey } : undefined,
    );
  }

  const trimmedName = displayName?.trim() || '';
  const trimmedEmail = email.trim();
  const nameValue = trimmedName ? cardNameFromText(trimmedName) : standInCardName(trimmedEmail);
  const newCard: Partial<ContactCard> = {
    name: nameValue,
    emails: { e0: { address: trimmedEmail } },
    addressBookIds: { [target.addressBook.id]: true },
    media: { photo: { kind: 'photo', uri: photo.uri, mediaType: photo.mediaType } },
    ...(target.addressBook.localAccountId ? { localAccountId: target.addressBook.localAccountId } : {}),
  };
  return store.createContact(client, newCard, { photoKey: 'photo' });
}

/**
 * Removes the photo from the user's own contact card while leaving the card
 * and any non-photo media (such as logos or sounds) in place.
 */
export async function removeOwnContactPhoto({
  client,
  contact,
}: {
  client: IJMAPClient;
  contact: ContactCard;
}): Promise<boolean> {
  const store = useContactStore.getState();
  const current = await store.fetchContactFromServer(client, contact.id).catch(() => null);
  const known = contact.media ?? {};
  const shownKey = findContactPhotoEntry(contact)?.[0];
  const edited = mediaForPhotoEdit(current ? current.media ?? {} : known, known, shownKey, {
    kind: 'removed',
  });
  return store.updateContact(client, contact.id, {
    media: edited.media as Record<string, ContactMedia>,
  });
}
