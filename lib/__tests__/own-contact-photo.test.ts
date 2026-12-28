import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  collectOwnAddresses,
  removeOwnContactPhoto,
  resolveOwnContactPhotoTarget,
  saveOwnContactPhoto,
} from '@/lib/own-contact-photo';
import { TRUSTED_SENDERS_BOOK_NAME, useContactStore } from '@/stores/contact-store';
import { COLLECTED_ADDRESSES_BOOK_NAME } from '@/lib/contacts/collected-addresses';
import type { AddressBook, ContactCard } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

const PHOTO_A = 'data:image/jpeg;base64,PHOTO_A';
const PHOTO_B = 'data:image/jpeg;base64,PHOTO_B';
const PHOTO_NEW = 'data:image/jpeg;base64,PHOTO_NEW';

function book(overrides: Partial<AddressBook> & { id: string; name: string }): AddressBook {
  return {
    isDefault: false,
    isShared: false,
    myRights: { mayRead: true, mayWrite: true, mayDelete: true },
    ...overrides,
  };
}

function card(overrides: Partial<ContactCard> & { id: string }): ContactCard {
  return {
    addressBookIds: { 'ab-personal': true },
    ...overrides,
  };
}

describe('own-contact-photo resolution', () => {
  const personalDefault = book({ id: 'ab-personal', name: 'Personal', isDefault: true });
  const sharedTeam = book({
    id: 'team:ab-team',
    originalId: 'ab-team',
    name: 'Team',
    isDefault: true,
    isShared: true,
    accountId: 'team',
  });

  it('picks the card the avatar already uses when several own cards exist', () => {
    const plain = card({
      id: 'c-plain',
      emails: { e0: { address: 'nora@meridianlabs.example' } },
    });
    const shown = card({
      id: 'c-shown',
      emails: { e0: { address: 'nora@meridianlabs.example' } },
      media: { photo: { kind: 'photo', uri: PHOTO_A, mediaType: 'image/jpeg' } },
    });
    const secondWithPhoto = card({
      id: 'c-other',
      emails: { e0: { address: 'nora@meridianlabs.example' } },
      media: { photo: { kind: 'photo', uri: PHOTO_B, mediaType: 'image/jpeg' } },
    });

    const res = resolveOwnContactPhotoTarget({
      contacts: [plain, shown, secondWithPhoto],
      addressBooks: [personalDefault],
      activeAccountId: 'acc-1',
      ownAddresses: ['nora@meridianlabs.example'],
      avatarEmail: 'nora@meridianlabs.example',
    });

    expect(res.kind).toBe('existing');
    if (res.kind === 'existing') {
      expect(res.contact.id).toBe('c-shown');
      expect(res.hasPhoto).toBe(true);
    }
  });

  it('keeps targeting the primary address card when its photo is removed even if another identity card has a photo', () => {
    const primaryWithoutPhoto = card({
      id: 'c-primary',
      emails: { e0: { address: 'nora@meridianlabs.example' } },
    });
    const supportCard = card({
      id: 'c-support',
      emails: { e0: { address: 'support@meridianlabs.example' } },
      media: { photo: { kind: 'photo', uri: PHOTO_A, mediaType: 'image/jpeg' } },
    });

    const res = resolveOwnContactPhotoTarget({
      contacts: [primaryWithoutPhoto, supportCard],
      addressBooks: [personalDefault],
      activeAccountId: 'acc-1',
      ownAddresses: ['nora@meridianlabs.example', 'support@meridianlabs.example'],
      avatarEmail: 'nora@meridianlabs.example',
    });

    expect(res.kind).toBe('existing');
    if (res.kind === 'existing') {
      expect(res.contact.id).toBe('c-primary');
      expect(res.hasPhoto).toBe(false);
    }
  });

  it('prefers the personal card over a shared card and never creates in a shared book', () => {
    const sharedCard = card({
      id: 'team:c-shared',
      originalId: 'c-shared',
      isShared: true,
      accountId: 'team',
      addressBookIds: { 'team:ab-team': true },
      emails: { e0: { address: 'nora@meridianlabs.example' } },
      media: { photo: { kind: 'photo', uri: PHOTO_A, mediaType: 'image/jpeg' } },
    });
    const personalCard = card({
      id: 'c-personal',
      addressBookIds: { 'ab-personal': true },
      emails: { e0: { address: 'nora@meridianlabs.example' } },
    });

    const withBoth = resolveOwnContactPhotoTarget({
      contacts: [sharedCard, personalCard],
      addressBooks: [sharedTeam, personalDefault],
      activeAccountId: 'acc-1',
      ownAddresses: ['nora@meridianlabs.example'],
      avatarEmail: 'nora@meridianlabs.example',
    });
    expect(withBoth.kind).toBe('existing');
    if (withBoth.kind === 'existing') expect(withBoth.contact.id).toBe('c-personal');

    // Only shared card exists and is writable: allowed as the sole own card.
    const onlyShared = resolveOwnContactPhotoTarget({
      contacts: [sharedCard],
      addressBooks: [sharedTeam, personalDefault],
      activeAccountId: 'acc-1',
      ownAddresses: ['nora@meridianlabs.example'],
      avatarEmail: 'nora@meridianlabs.example',
    });
    expect(onlyShared.kind).toBe('existing');
    if (onlyShared.kind === 'existing') expect(onlyShared.contact.id).toBe('team:c-shared');

    // No own card and only a shared book: never creates in a shared book.
    const onlySharedBook = resolveOwnContactPhotoTarget({
      contacts: [],
      addressBooks: [sharedTeam],
      activeAccountId: 'acc-1',
      ownAddresses: ['nora@meridianlabs.example'],
      avatarEmail: 'nora@meridianlabs.example',
    });
    expect(onlySharedBook.kind).toBe('unwritable');
  });

  it('creates in the default personal book, skipping internal books and other logins', () => {
    const trusted = book({ id: 'ab-trusted', name: TRUSTED_SENDERS_BOOK_NAME, isDefault: true });
    const collected = book({ id: 'ab-collected', name: COLLECTED_ADDRESSES_BOOK_NAME });
    const otherLoginBook = book({ id: 'acc-2::ab-1', originalId: 'ab-1', name: 'Personal', isDefault: true, localAccountId: 'acc-2' });
    const ownLoginBook = book({ id: 'acc-1::ab-2', originalId: 'ab-2', name: 'Contacts', isDefault: true, localAccountId: 'acc-1' });
    const otherLoginCard = card({
      id: 'acc-2::c-1',
      originalId: 'c-1',
      localAccountId: 'acc-2',
      addressBookIds: { 'acc-2::ab-1': true },
      emails: { e0: { address: 'nora@meridianlabs.example' } },
      media: { photo: { kind: 'photo', uri: PHOTO_A, mediaType: 'image/jpeg' } },
    });

    const res = resolveOwnContactPhotoTarget({
      contacts: [otherLoginCard],
      addressBooks: [trusted, collected, otherLoginBook, ownLoginBook],
      activeAccountId: 'acc-1',
      ownAddresses: ['nora@meridianlabs.example'],
      avatarEmail: 'nora@meridianlabs.example',
    });

    expect(res.kind).toBe('create');
    if (res.kind === 'create') expect(res.addressBook.id).toBe('acc-1::ab-2');
  });

  it('reports unwritable when every personal book is read-only', () => {
    const readOnly = book({
      id: 'ab-ro',
      name: 'Personal',
      isDefault: true,
      myRights: { mayRead: true, mayWrite: false, mayDelete: false },
    });
    const roCard = card({
      id: 'c-ro',
      addressBookIds: { 'ab-ro': true },
      emails: { e0: { address: 'nora@meridianlabs.example' } },
    });

    const res = resolveOwnContactPhotoTarget({
      contacts: [roCard],
      addressBooks: [readOnly],
      activeAccountId: 'acc-1',
      ownAddresses: ['nora@meridianlabs.example'],
      avatarEmail: 'nora@meridianlabs.example',
    });
    expect(res.kind).toBe('unwritable');
  });

  it('collects own addresses in priority order without duplicates', () => {
    expect(collectOwnAddresses({
      primaryIdentity: { email: 'Nora.Lead@meridianlabs.example' },
      account: { email: 'nora@meridianlabs.example', username: 'nora@meridianlabs.example' },
      identities: [
        { email: 'nora.lead@meridianlabs.example' },
        { email: 'ops@meridianlabs.example' },
      ],
    })).toEqual([
      'nora.lead@meridianlabs.example',
      'nora@meridianlabs.example',
      'ops@meridianlabs.example',
    ]);
  });
});

describe('own-contact-photo mutations', () => {
  const personalDefault = book({ id: 'ab-personal', name: 'Personal', isDefault: true });
  let client: IJMAPClient;
  const updateContact = vi.fn();
  const createContact = vi.fn();
  const deleteContact = vi.fn();
  const getContact = vi.fn();

  beforeEach(() => {
    updateContact.mockReset().mockResolvedValue(undefined);
    createContact.mockReset().mockImplementation(async (c: Partial<ContactCard>) => ({
      id: 'c-created',
      addressBookIds: c.addressBookIds ?? { 'ab-personal': true },
      ...c,
    }));
    deleteContact.mockReset().mockResolvedValue(undefined);
    getContact.mockReset().mockResolvedValue(null);
    client = {
      updateContact,
      createContact,
      deleteContact,
      getContact,
      getContactsAccountId: () => 'acc-jmap',
      supportsContactBlobMedia: () => false,
    } as unknown as IJMAPClient;
    useContactStore.setState({
      contacts: [],
      addressBooks: [personalDefault],
      contactsLoaded: true,
      supportsSync: true,
      error: null,
    });
  });

  it('changes only the photo on an existing card and leaves every other field intact', async () => {
    const existing = card({
      id: 'c-me',
      name: { full: 'Nora Lindqvist', components: [{ kind: 'given', value: 'Nora' }, { kind: 'surname', value: 'Lindqvist' }] },
      emails: { e0: { address: 'nora@meridianlabs.example' } },
      phones: { p0: { number: '+49 30 555 0199' } },
      notes: { n0: { note: 'Keep this note' } },
      media: {
        photo: { kind: 'photo', uri: PHOTO_A, mediaType: 'image/jpeg', pref: 1 },
        logo: { kind: 'logo', uri: 'data:image/png;base64,LOGO', mediaType: 'image/png' },
      },
    });
    useContactStore.setState({ contacts: [existing] });
    getContact.mockResolvedValue(existing);

    const saved = await saveOwnContactPhoto({
      client,
      target: { kind: 'existing', contact: existing, shownPhoto: { uri: PHOTO_A }, hasPhoto: true },
      email: 'nora@meridianlabs.example',
      displayName: 'Nora Lindqvist',
      photo: { uri: PHOTO_NEW, mediaType: 'image/jpeg' },
    });

    expect(saved).toBe(true);
    expect(updateContact).toHaveBeenCalledTimes(1);
    const [id, patch] = updateContact.mock.calls[0];
    expect(id).toBe('c-me');
    expect(Object.keys(patch)).toEqual(['media']);
    expect(patch.media).toEqual({
      photo: { kind: 'photo', uri: PHOTO_NEW, mediaType: 'image/jpeg', pref: 1 },
      logo: { kind: 'logo', uri: 'data:image/png;base64,LOGO', mediaType: 'image/png' },
    });
    const stored = useContactStore.getState().contacts.find((c) => c.id === 'c-me')!;
    expect(stored.phones?.p0.number).toBe('+49 30 555 0199');
    expect(stored.notes?.n0.note).toBe('Keep this note');
  });

  it('creates a card with the default identity name and address in the default personal book', async () => {
    const saved = await saveOwnContactPhoto({
      client,
      target: { kind: 'create', addressBook: personalDefault, shownPhoto: null, hasPhoto: false },
      email: 'nora@meridianlabs.example',
      displayName: 'Nora Lindqvist',
      photo: { uri: PHOTO_NEW, mediaType: 'image/jpeg' },
    });

    expect(saved).toBe(true);
    expect(createContact).toHaveBeenCalledTimes(1);
    const [createdPayload] = createContact.mock.calls[0];
    expect(createdPayload.name?.full).toBe('Nora Lindqvist');
    expect(createdPayload.emails).toEqual({ e0: { address: 'nora@meridianlabs.example' } });
    expect(createdPayload.addressBookIds).toEqual({ 'ab-personal': true });
    expect(createdPayload.media).toEqual({
      photo: { kind: 'photo', uri: PHOTO_NEW, mediaType: 'image/jpeg' },
    });
  });

  it('removes the photo and leaves the card and non-photo media in place', async () => {
    const existing = card({
      id: 'c-me',
      name: { full: 'Nora Lindqvist' },
      emails: { e0: { address: 'nora@meridianlabs.example' } },
      media: {
        photo: { kind: 'photo', uri: PHOTO_A, mediaType: 'image/jpeg' },
        logo: { kind: 'logo', uri: 'data:image/png;base64,LOGO', mediaType: 'image/png' },
      },
    });
    useContactStore.setState({ contacts: [existing] });
    getContact.mockResolvedValue(existing);

    const removed = await removeOwnContactPhoto({ client, contact: existing });

    expect(removed).toBe(true);
    expect(deleteContact).not.toHaveBeenCalled();
    expect(updateContact).toHaveBeenCalledWith('c-me', {
      media: { logo: { kind: 'logo', uri: 'data:image/png;base64,LOGO', mediaType: 'image/png' } },
    }, undefined);
    expect(useContactStore.getState().contacts.some((c) => c.id === 'c-me')).toBe(true);
  });
});
