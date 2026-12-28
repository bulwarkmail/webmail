import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressBook, ContactCard, ContactMedia } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import {
  buildSharedAccountContactName,
  findContactInBookByEmail,
  removeSharedAccountContactPhoto,
  resolveSharedAccountContactEmail,
  resolveSharedAccountContactName,
  resolveSharedContactTargets,
  saveSharedAccountContactPhoto,
} from '../shared-account-contact';
import { useContactStore } from '@/stores/contact-store';
import { blackOrWhiteOn } from '@/lib/color-transform';

const makeBook = (overrides: Partial<AddressBook> & { id: string; name: string }): AddressBook => ({
  myRights: { mayRead: true, mayWrite: true, mayDelete: true },
  ...overrides,
});

const makeContact = (overrides: Partial<ContactCard> & { id: string }): ContactCard => ({
  addressBookIds: {},
  ...overrides,
});

describe('blackOrWhiteOn', () => {
  it('picks white for dark backgrounds and black for bright backgrounds', () => {
    expect(blackOrWhiteOn('#2563eb')).toBe('#ffffff');
    expect(blackOrWhiteOn('#000000')).toBe('#ffffff');
    expect(blackOrWhiteOn('#facc15')).toBe('#000000');
    expect(blackOrWhiteOn('#ffffff')).toBe('#000000');
    expect(blackOrWhiteOn('not-a-color')).toBe('#ffffff');
  });
});

describe('resolveSharedAccountContactEmail and name', () => {
  it('uses accountName when it is an email address, else sessionAccountName, else principal', () => {
    expect(
      resolveSharedAccountContactEmail({
        accountName: 'sales@example.org',
        sessionAccountName: 'other@example.org',
        principal: { email: 'p@example.org' },
      }),
    ).toBe('sales@example.org');

    expect(
      resolveSharedAccountContactEmail({
        accountName: 'Sales Team',
        sessionAccountName: 'sales-session@example.org',
        principal: { email: 'p@example.org' },
      }),
    ).toBe('sales-session@example.org');

    expect(
      resolveSharedAccountContactEmail({
        accountName: 'Sales Team',
        sessionAccountName: 'Sales Team',
        principal: { email: 'sales-principal@example.org' },
      }),
    ).toBe('sales-principal@example.org');

    expect(
      resolveSharedAccountContactEmail({
        accountName: 'Sales Team',
        sessionAccountName: null,
        principal: null,
      }),
    ).toBeNull();
  });

  it('resolves display name and builds a vCard-safe name with full', () => {
    expect(
      resolveSharedAccountContactName({
        accountName: 'sales@example.org',
        email: 'sales@example.org',
        principal: { description: 'Sales Desk', name: 'sales' },
      }),
    ).toBe('Sales Desk');

    expect(buildSharedAccountContactName('Sales Desk')).toEqual({
      components: [
        { kind: 'given', value: 'Sales' },
        { kind: 'surname', value: 'Desk' },
      ],
      isOrdered: true,
      full: 'Sales Desk',
    });

    expect(buildSharedAccountContactName('sales@example.org')).toEqual({
      components: [{ kind: 'given', value: 'sales@example.org' }],
      isOrdered: true,
      full: 'sales@example.org',
    });
  });
});

describe('resolveSharedContactTargets', () => {
  it('filters read-only and internal books and sorts own shared book first, then default preference', () => {
    const addressBooks: AddressBook[] = [
      makeBook({ id: 'personal', name: 'Personal', isDefault: true, isShared: false }),
      makeBook({ id: 'trusted', name: 'Trusted Senders', isShared: false }),
      makeBook({ id: 'collected', name: 'Collected Addresses', isShared: false }),
      makeBook({
        id: 'other:ro',
        name: 'Read Only Shared',
        isShared: true,
        accountId: 'other',
        accountName: 'Other',
        myRights: { mayRead: true, mayWrite: false, mayDelete: false },
      }),
      makeBook({ id: 'alpha:ab1', name: 'Team Alpha', isShared: true, accountId: 'alpha', accountName: 'Alpha' }),
      makeBook({ id: 'pref:ab1', name: 'Org Shared', isShared: true, accountId: 'pref', accountName: 'Org' }),
      makeBook({ id: 'target:ab1', name: 'Support Book', isShared: true, accountId: 'target', accountName: 'Support', isDefault: true }),
      makeBook({ id: 'login-b::b:ab1', localAccountId: 'login-b', name: 'Other Login Book', isShared: true, accountId: 'b', accountName: 'B' }),
    ];

    const targets = resolveSharedContactTargets({
      sharedAccountId: 'target',
      email: 'support@example.org',
      addressBooks,
      contacts: [],
      activeLocalAccountId: 'login-a',
      sharedCollectionDefaults: { 'book:login-a': 'pref:ab1' },
    });

    expect(targets.scope).toBe('shared');
    expect(targets.books.map((b) => b.id)).toEqual(['target:ab1', 'pref:ab1', 'alpha:ab1']);
    expect(targets.defaultBookId).toBe('target:ab1');
  });

  it('preselects the book holding an existing contact with a photo for the email', () => {
    const addressBooks: AddressBook[] = [
      makeBook({ id: 'a:ab1', name: 'Book A', isShared: true, accountId: 'a', accountName: 'A' }),
      makeBook({ id: 'b:ab1', name: 'Book B', isShared: true, accountId: 'b', accountName: 'B' }),
    ];
    const contacts: ContactCard[] = [
      makeContact({
        id: 'b:c1',
        addressBookIds: { 'b:ab1': true },
        isShared: true,
        emails: { e0: { address: 'team@example.org' } },
        media: { photo: { kind: 'photo', uri: 'data:image/png;base64,AAA' } },
      }),
    ];

    const targets = resolveSharedContactTargets({
      sharedAccountId: 'target',
      email: 'TEAM@example.org',
      addressBooks,
      contacts,
      activeLocalAccountId: null,
    });

    expect(targets.defaultBookId).toBe('b:ab1');
  });

  it('falls back to writable personal books when no writable shared book exists, and returns none otherwise', () => {
    const personalOnly = [
      makeBook({ id: 'trusted', name: 'Trusted Senders', isShared: false }),
      makeBook({ id: 'p1', name: 'Personal', isDefault: true, isShared: false }),
      makeBook({
        id: 's1:ro',
        name: 'Shared RO',
        isShared: true,
        accountId: 's1',
        myRights: { mayRead: true, mayWrite: false, mayDelete: false },
      }),
    ];

    const fallback = resolveSharedContactTargets({
      sharedAccountId: 's1',
      email: 'team@example.org',
      addressBooks: personalOnly,
      contacts: [],
      activeLocalAccountId: null,
    });
    expect(fallback.scope).toBe('personal-fallback');
    expect(fallback.books.map((b) => b.id)).toEqual(['p1']);

    const none = resolveSharedContactTargets({
      sharedAccountId: 's1',
      email: 'team@example.org',
      addressBooks: [personalOnly[2]],
      contacts: [],
      activeLocalAccountId: null,
    });
    expect(none.scope).toBe('none');
    expect(none.books).toEqual([]);
  });

  it('prefers contacts with a photo when duplicates exist in the same book', () => {
    const contacts = [
      makeContact({ id: 'c1', addressBookIds: { ab: true }, emails: { e0: { address: 'a@example.org' } } }),
      makeContact({
        id: 'c2',
        addressBookIds: { ab: true },
        emails: { e0: { address: 'A@example.org' } },
        media: { p: { kind: 'photo', uri: 'data:image/png;base64,ABC' } },
      }),
    ];
    expect(findContactInBookByEmail(contacts, 'a@example.org', 'ab', null)?.id).toBe('c2');
  });
});

describe('saveSharedAccountContactPhoto and removeSharedAccountContactPhoto', () => {
  const makeClient = () =>
    ({
      getContactsAccountId: vi.fn(() => 'own'),
      supportsContactBlobMedia: vi.fn(() => false),
      createContact: vi.fn(async (card: Partial<ContactCard>) => ({ id: 'new-1', ...card }) as ContactCard),
      updateContact: vi.fn(async () => undefined),
      getContact: vi.fn(async () => null),
    }) as unknown as IJMAPClient;

  beforeEach(() => {
    useContactStore.setState({ contacts: [], addressBooks: [], supportsSync: true });
  });

  it('creates a new contact in the target shared book', async () => {
    const client = makeClient();
    const targetBook = makeBook({
      id: 'shared:ab-1',
      originalId: 'ab-1',
      name: 'Team',
      isShared: true,
      accountId: 'shared',
      accountName: 'Team Account',
    });
    useContactStore.setState({ addressBooks: [targetBook] });

    const ok = await saveSharedAccountContactPhoto({
      client,
      targetBook,
      email: 'team@example.org',
      displayName: 'Team Account',
      existingContact: null,
      photo: { uri: 'data:image/png;base64,PNGDATA', mediaType: 'image/png' },
    });

    expect(ok).toBe(true);
    expect(client.createContact).toHaveBeenCalledWith(
      expect.objectContaining({
        name: buildSharedAccountContactName('Team Account'),
        emails: { e0: { address: 'team@example.org' } },
        addressBookIds: { 'ab-1': true },
        media: { photo: { kind: 'photo', uri: 'data:image/png;base64,PNGDATA', mediaType: 'image/png' } },
      }),
      'shared',
    );
  });

  it('updates an existing contact while preserving non-photo media from the server copy', async () => {
    const existing: ContactCard = makeContact({
      id: 'shared:c1',
      originalId: 'c1',
      isShared: true,
      accountId: 'shared',
      addressBookIds: { 'shared:ab-1': true },
      emails: { e0: { address: 'team@example.org' } },
      media: {
        photo: { kind: 'photo', uri: 'data:image/png;base64,OLD', pref: 1 },
      },
    });
    const serverCopy: ContactCard = {
      ...existing,
      media: {
        photo: { kind: 'photo', blobId: 'old-blob', mediaType: 'image/png', pref: 1 },
        logo: { kind: 'logo', blobId: 'logo-blob', mediaType: 'image/png' } as ContactMedia,
      },
    };
    const client = makeClient();
    (client.getContact as ReturnType<typeof vi.fn>).mockResolvedValue(serverCopy);
    useContactStore.setState({ contacts: [existing] });

    await saveSharedAccountContactPhoto({
      client,
      targetBook: makeBook({ id: 'shared:ab-1', originalId: 'ab-1', name: 'Team', isShared: true, accountId: 'shared' }),
      email: 'team@example.org',
      displayName: 'Team',
      existingContact: existing,
      photo: { uri: 'data:image/png;base64,NEW', mediaType: 'image/png' },
    });

    expect(client.updateContact).toHaveBeenCalledWith(
      'c1',
      {
        media: {
          photo: { kind: 'photo', uri: 'data:image/png;base64,NEW', mediaType: 'image/png', pref: 1 },
          logo: { kind: 'logo', blobId: 'logo-blob', mediaType: 'image/png' },
        },
      },
      'shared',
    );

    await removeSharedAccountContactPhoto({ client, existingContact: existing });
    expect(client.updateContact).toHaveBeenLastCalledWith(
      'c1',
      {
        media: {
          logo: { kind: 'logo', blobId: 'logo-blob', mediaType: 'image/png' },
        },
      },
      'shared',
    );
  });
});
