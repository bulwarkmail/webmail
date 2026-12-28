import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { jmapError } from '@/lib/jmap/core/errors';
import { PartialAccountsError } from '@/lib/jmap/partial-accounts';
import type { AddressBook, ContactCard } from '@/lib/jmap/types';
import {
  removeOwnContactPhoto,
  resolveOwnContactPhotoTarget,
  resolveOwnPersonalIdentity,
  runOwnPictureOperation,
  saveOwnContactPhoto,
} from '@/lib/own-contact-photo';
import { bumpStoreEpoch } from '@/lib/store-epoch';
import { useContactStore } from '@/stores/contact-store';

const makeBook = (overrides: Partial<AddressBook> = {}): AddressBook => ({
  id: 'book-personal',
  name: 'Personal',
  isDefault: true,
  isShared: false,
  myRights: { mayRead: true, mayWrite: true, mayDelete: true, mayShare: true },
  ...overrides,
});

const makeContact = (overrides: Partial<ContactCard> = {}): ContactCard => ({
  id: 'card-1',
  addressBookIds: { 'book-personal': true },
  name: { full: 'Alice Example' },
  emails: { e0: { address: 'alice@example.com' } },
  ...overrides,
});

const mockClient = (overrides: Partial<IJMAPClient> = {}): IJMAPClient => ({
  supportsContacts: () => true,
  getContactsAccountId: () => 'acc-primary',
  getAccountInfo: (id: string) => (id === 'acc-primary' ? { name: 'alice@example.com', isPersonal: true, isReadOnly: false, accountCapabilities: {} } : null),
  getSharedAccounts: () => [],
  getAllContacts: vi.fn(async () => []),
  getAllAddressBooks: vi.fn(async () => [makeBook()]),
  getContactWithState: vi.fn(async () => ({ card: null, state: 's1' })),
  patchContact: vi.fn(async () => {}),
  createContact: vi.fn(async (card) => ({ id: 'created-1', addressBookIds: { 'book-personal': true }, ...card } as ContactCard)),
  supportsContactBlobMedia: () => false,
  uploadBlob: vi.fn(async () => ({ blobId: 'blob-new', size: 10, type: 'image/jpeg' })),
  rejectContactBlobMedia: vi.fn(),
  ...overrides,
} as unknown as IJMAPClient);

describe('resolveOwnPersonalIdentity', () => {
  const alice = { email: 'alice@example.com', name: 'Alice', mayDelete: false };
  const alias = { email: 'alias@example.com', name: 'Alias', mayDelete: true };

  it('matches a short login even when the default alias comes first and both identities can be deleted', () => {
    const client = mockClient({ getAccountInfo: () => null, getSessionUsername: () => 'alice' });
    expect(resolveOwnPersonalIdentity({
      client,
      primaryIdentity: alias,
      identities: [alias, { ...alice, mayDelete: true }],
    })).toEqual({ email: alice.email, name: alice.name });
  });

  it('uses the canonical mail identity when the session has a different login address', () => {
    const client = mockClient({ getAccountInfo: () => null, getSessionUsername: () => 'a123@sign-in.example.com' });
    expect(resolveOwnPersonalIdentity({
      client,
      primaryIdentity: alias,
      identities: [alias, alice],
    })).toEqual({ email: alice.email, name: alice.name });
  });

  it('does not choose between unrelated sending addresses by their order', () => {
    const client = mockClient({ getAccountInfo: () => null, getSessionUsername: () => 'a123' });
    expect(resolveOwnPersonalIdentity({
      client,
      primaryIdentity: alias,
      identities: [alias, { ...alice, mayDelete: true }],
    })).toBeNull();
  });

  it('keeps the name of a different sender off a new personal card', () => {
    expect(resolveOwnPersonalIdentity({
      client: mockClient(),
      identities: [alias, { ...alice, name: '' }],
      primaryIdentity: alias,
      fallbackName: alias.name,
    })).toEqual({ email: alice.email, name: '' });
  });

  it('uses only identities from this login when matching a short username', () => {
    const other = { email: 'alice@work.example.com', name: 'Work', mayDelete: false, localAccountId: 'work' };
    const client = mockClient({ getAccountInfo: () => null, getSessionUsername: () => 'alice' });
    expect(resolveOwnPersonalIdentity({
      client,
      activeAccountId: 'home',
      identities: [other, { ...alice, mayDelete: true }],
    })).toEqual({ email: alice.email, name: alice.name });
  });

  it('uses the personal login address even when a team/shared account is the default identity', () => {
    const client = mockClient({
      getSharedAccounts: () => [
        { id: 'acc-primary', name: 'alice@example.com', isPrimary: true, capabilities: { mail: true, sieve: true, calendars: true, contacts: true, filenode: false } },
        { id: 'acc-team', name: 'Team', isPrimary: false, capabilities: { mail: true, sieve: false, calendars: false, contacts: true, filenode: false } },
      ],
      getAccountInfo: (id: string) => {
        if (id === 'acc-primary') return { name: 'alice@example.com', isPersonal: true, isReadOnly: false, accountCapabilities: {} };
        if (id === 'acc-team') return { name: 'team@example.com', isPersonal: false, isReadOnly: false, accountCapabilities: {} };
        return null;
      },
    });
    const identity = resolveOwnPersonalIdentity({
      client,
      primaryIdentity: { email: 'team@example.com', name: 'Support Team' },
      account: { email: 'team@example.com', username: 'alice@example.com', displayName: 'Support Team' },
      identities: [
        { email: 'team@example.com', name: 'Support Team', mayDelete: true },
        { email: 'alice@example.com', name: 'Alice', mayDelete: false },
      ],
      username: 'alice@example.com',
    });
    expect(identity).toEqual({ email: 'alice@example.com', name: 'Alice' });
  });

  it('excludes shared addresses when login username is not an email', () => {
    const client = mockClient({
      getAccountInfo: (id: string) => {
        if (id === 'acc-primary') return { name: 'alice', isPersonal: true, isReadOnly: false, accountCapabilities: {} };
        if (id === 'acc-team') return { name: 'team@example.com', isPersonal: false, isReadOnly: false, accountCapabilities: {} };
        return null;
      },
      getSharedAccounts: () => [
        { id: 'acc-primary', name: 'alice', isPrimary: true, capabilities: { mail: true, sieve: false, calendars: false, contacts: true, filenode: false } },
        { id: 'acc-team', name: 'Team', isPrimary: false, capabilities: { mail: true, sieve: false, calendars: false, contacts: true, filenode: false } },
      ],
    });
    const identity = resolveOwnPersonalIdentity({
      client,
      primaryIdentity: { email: 'team@example.com', name: 'Team' },
      account: { email: 'team@example.com', username: 'alice', displayName: 'Team' },
      identities: [
        { email: 'team@example.com', name: 'Team', mayDelete: true },
        { email: 'alice@example.com', name: 'Alice', mayDelete: false },
      ],
      username: 'alice',
    });
    expect(identity).toEqual({ email: 'alice@example.com', name: 'Alice' });
  });

  it('returns null when only shared/team addresses exist', () => {
    const client = mockClient({
      getAccountInfo: (id: string) => (id === 'acc-team' ? { name: 'team@example.com', isPersonal: false, isReadOnly: false, accountCapabilities: {} } : null),
      getSharedAccounts: () => [
        { id: 'acc-team', name: 'team@example.com', isPrimary: false, capabilities: { mail: true, sieve: false, calendars: false, contacts: true, filenode: false } },
      ],
    });
    expect(resolveOwnPersonalIdentity({
      client,
      primaryIdentity: { email: 'team@example.com', name: 'Team' },
      identities: [{ email: 'team@example.com', name: 'Team', mayDelete: true }],
    })).toBeNull();
  });
});

describe('resolveOwnContactPhotoTarget', () => {
  it('uses a private book for the picture even when the default book is shared out', () => {
    const shared = makeBook({ shareWith: { bob: { mayRead: true, mayWrite: false, mayDelete: false } } });
    const personal = makeBook({ id: 'private', isDefault: false });
    const contact = makeContact({ addressBookIds: { private: true, [shared.id]: true } });
    const result = resolveOwnContactPhotoTarget({
      contacts: [contact],
      addressBooks: [shared, personal],
      activeAccountId: null,
      personalEmail: 'alice@example.com',
    });
    expect(result).toMatchObject({ kind: 'create', addressBook: personal });
  });

  it('picks only a personal writable user-book individual card matching the personal address', () => {
    const books = [
      makeBook({ id: 'book-personal', isDefault: true }),
      makeBook({ id: 'book-ro', name: 'Read only', isDefault: false, myRights: { mayRead: true, mayWrite: false, mayDelete: false, mayShare: false } }),
      makeBook({ id: 'book-shared', name: 'Shared', isDefault: false, isShared: true, accountId: 'acc-shared' }),
      makeBook({ id: 'book-ts', name: 'Trusted Senders', isDefault: false }),
      makeBook({ id: 'book-collected', name: 'Collected Addresses', isDefault: false }),
    ];
    const cards = [
      makeContact({ id: 'shared-card', isShared: true, accountId: 'acc-shared', addressBookIds: { 'book-shared': true }, media: { p: { kind: 'photo', uri: 'data:image/png;base64,SHARED' } } }),
      makeContact({ id: 'ts-card', addressBookIds: { 'book-ts': true }, media: { p: { kind: 'photo', uri: 'data:image/png;base64,TS' } } }),
      makeContact({ id: 'collected-card', addressBookIds: { 'book-collected': true }, media: { p: { kind: 'photo', uri: 'data:image/png;base64,COL' } } }),
      makeContact({ id: 'ro-card', addressBookIds: { 'book-ro': true }, media: { p: { kind: 'photo', uri: 'data:image/png;base64,RO' } } }),
      makeContact({ id: 'unknown-book', addressBookIds: { 'book-missing': true }, media: { p: { kind: 'photo', uri: 'data:image/png;base64,UNK' } } }),
      makeContact({ id: 'empty-books', addressBookIds: {}, media: { p: { kind: 'photo', uri: 'data:image/png;base64,EMPTY' } } }),
      makeContact({ id: 'group-card', kind: 'group', addressBookIds: { 'book-personal': true }, media: { p: { kind: 'photo', uri: 'data:image/png;base64,GRP' } } }),
      makeContact({ id: 'org-card', kind: 'org', addressBookIds: { 'book-personal': true }, media: { p: { kind: 'photo', uri: 'data:image/png;base64,ORG' } } }),
      makeContact({ id: 'other-login', localAccountId: 'login-b', addressBookIds: { 'book-personal': true }, media: { p: { kind: 'photo', uri: 'data:image/png;base64,B' } } }),
      makeContact({ id: 'alias-card', emails: { e0: { address: 'alias@example.com' } }, addressBookIds: { 'book-personal': true }, media: { p: { kind: 'photo', uri: 'data:image/png;base64,ALIAS' } } }),
    ];

    // None of those cards are eligible -> offers to create in default personal book, showing initials (photo: null).
    const createRes = resolveOwnContactPhotoTarget({
      contacts: cards,
      addressBooks: books,
      activeAccountId: 'login-a',
      personalEmail: 'alice@example.com',
      primaryAccountId: 'acc-primary',
    });
    expect(createRes.kind).toBe('create');
    expect(createRes.photo).toBeNull();
    if (createRes.kind === 'create') expect(createRes.addressBook.id).toBe('book-personal');

    // Adding an eligible card selects exactly that card.
    const ownCard = makeContact({ id: 'own-card', media: { p: { kind: 'photo', uri: 'data:image/png;base64,OWN' } } });
    const existingRes = resolveOwnContactPhotoTarget({
      contacts: [...cards, ownCard],
      addressBooks: books,
      activeAccountId: 'login-a',
      personalEmail: 'alice@example.com',
      primaryAccountId: 'acc-primary',
    });
    expect(existingRes.kind).toBe('existing');
    if (existingRes.kind === 'existing') {
      expect(existingRes.contact.id).toBe('own-card');
      expect(existingRes.photo).toEqual({ uri: 'data:image/png;base64,OWN' });
    }
  });

  it('returns unwritable when only shared or read-only books are writable', () => {
    const books = [
      makeBook({ id: 'book-shared', isShared: true, accountId: 'acc-shared' }),
      makeBook({ id: 'book-ro', myRights: { mayRead: true, mayWrite: false, mayDelete: false, mayShare: false } }),
      makeBook({ id: 'book-ts', name: 'Trusted Senders' }),
      makeBook({ id: 'book-collected', name: 'Collected Addresses' }),
    ];
    const res = resolveOwnContactPhotoTarget({
      contacts: [makeContact({ id: 'shared-card', isShared: true, accountId: 'acc-shared', addressBookIds: { 'book-shared': true } })],
      addressBooks: books,
      activeAccountId: 'login-a',
      personalEmail: 'alice@example.com',
      primaryAccountId: 'acc-primary',
    });
    expect(res).toEqual({ kind: 'unwritable', photo: null });
  });
});

describe('saveOwnContactPhoto and removeOwnContactPhoto', () => {
  beforeEach(() => {
    bumpStoreEpoch();
    useContactStore.setState({ contacts: [], addressBooks: [], contactsLoaded: false, error: null });
  });

  it('stops with an error when fresh read fails or returns null', async () => {
    const card = makeContact({ id: 'c1', media: { photo: { kind: 'photo', uri: 'data:image/png;base64,OLD', mediaType: 'image/png' } } });
    const book = makeBook();
    useContactStore.setState({ contacts: [card], addressBooks: [book] });
    const target = resolveOwnContactPhotoTarget({ contacts: [card], addressBooks: [book], activeAccountId: null, personalEmail: 'alice@example.com' });
    expect(target.kind).toBe('existing');
    if (target.kind !== 'existing') return;

    const patchContact = vi.fn(async () => {});
    const clientNull = mockClient({ getContactWithState: vi.fn(async () => ({ card: null, state: 's1' })), patchContact });
    await expect(saveOwnContactPhoto({ client: clientNull, target, email: 'alice@example.com', photo: { uri: 'data:image/png;base64,NEW', mediaType: 'image/png' } })).rejects.toThrow();
    expect(patchContact).not.toHaveBeenCalled();

    const clientErr = mockClient({ getContactWithState: vi.fn(async () => { throw new Error('network'); }), patchContact });
    await expect(removeOwnContactPhoto({ client: clientErr, target, email: 'alice@example.com' })).rejects.toThrow('network');
    expect(patchContact).not.toHaveBeenCalled();
  });

  it('stops without writing if address, kind, or address book changed on the server', async () => {
    const card = makeContact({ id: 'c1' });
    const book = makeBook();
    useContactStore.setState({ contacts: [card], addressBooks: [book] });
    const target = resolveOwnContactPhotoTarget({ contacts: [card], addressBooks: [book], activeAccountId: null, personalEmail: 'alice@example.com' });
    if (target.kind !== 'existing') throw new Error('expected existing');

    const badVariants: ContactCard[] = [
      makeContact({ id: 'c1', emails: { e0: { address: 'other@example.com' } } }),
      makeContact({ id: 'c1', kind: 'group' }),
      makeContact({ id: 'c1', addressBookIds: { 'book-unknown': true } }),
    ];
    for (const fresh of badVariants) {
      const patchContact = vi.fn(async () => {});
      const client = mockClient({ getContactWithState: vi.fn(async () => ({ card: fresh, state: 's1' })), patchContact });
      await expect(saveOwnContactPhoto({ client, target, email: 'alice@example.com', photo: { uri: 'data:image/png;base64,NEW', mediaType: 'image/png' } })).rejects.toThrow();
      expect(patchContact).not.toHaveBeenCalled();
    }
  });

  it('uses a key-level media patch so a sound or logo added concurrently survives change and remove', async () => {
    const card = makeContact({ id: 'c1', media: { photo: { kind: 'photo', uri: 'data:image/png;base64,OLD', mediaType: 'image/png' } } });
    const book = makeBook();
    useContactStore.setState({ contacts: [card], addressBooks: [book] });
    const target = resolveOwnContactPhotoTarget({ contacts: [card], addressBooks: [book], activeAccountId: null, personalEmail: 'alice@example.com' });
    if (target.kind !== 'existing') throw new Error('expected existing');

    const serverCard = makeContact({
      id: 'c1',
      media: {
        photo: { kind: 'photo', uri: 'data:image/png;base64,OLD', mediaType: 'image/png' },
        sound: { kind: 'sound', uri: 'data:audio/mpeg;base64,SND', mediaType: 'audio/mpeg' },
      },
    });
    const patchContact = vi.fn(async (_id: string, patch: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(patch)) {
        if (k.startsWith('media/')) {
          const sub = k.slice(6);
          if (v === null) delete serverCard.media![sub];
          else serverCard.media![sub] = v as NonNullable<ContactCard['media']>[string];
        }
      }
    });
    const client = mockClient({
      getContactWithState: vi.fn(async () => ({ card: structuredClone(serverCard), state: 's1' })),
      patchContact,
    });

    await saveOwnContactPhoto({ client, target, email: 'alice@example.com', photo: { uri: 'data:image/png;base64,NEW', mediaType: 'image/png' } });
    expect(patchContact).toHaveBeenCalledWith('c1', {
      'media/photo': { kind: 'photo', uri: 'data:image/png;base64,NEW', mediaType: 'image/png' },
    }, { accountId: undefined, ifInState: 's1' });
    expect(serverCard.media?.sound).toBeDefined();

    await removeOwnContactPhoto({ client, target, email: 'alice@example.com' });
    expect(patchContact).toHaveBeenLastCalledWith('c1', { 'media/photo': null }, { accountId: undefined, ifInState: 's1' });
    expect(serverCard.media?.photo).toBeUndefined();
    expect(serverCard.media?.sound).toEqual({ kind: 'sound', uri: 'data:audio/mpeg;base64,SND', mediaType: 'audio/mpeg' });
  });

  it('keeps a logo that took the photo key while Remove was running', async () => {
    const card = makeContact({ media: { photo: { kind: 'photo', uri: 'data:image/png;base64,OLD' } } });
    const target = resolveOwnContactPhotoTarget({
      contacts: [card], addressBooks: [makeBook()], activeAccountId: null, personalEmail: 'alice@example.com',
    });
    if (target.kind !== 'existing') throw new Error('expected existing');

    const logo = { kind: 'logo' as const, uri: 'data:image/png;base64,LOGO' };
    let reads = 0;
    const client = mockClient({
      getContactWithState: async () => ++reads === 1
        ? { card, state: 'before' }
        : { card: makeContact({ media: { photo: logo } }), state: 'after' },
      patchContact: vi.fn(async (_id, _patch, options) => {
        if (options?.ifInState === 'before') throw jmapError('Changed', { type: 'stateMismatch' });
      }),
    });
    useContactStore.setState({ contacts: [card] });
    await removeOwnContactPhoto({ client, target, email: 'alice@example.com' });
    expect(useContactStore.getState().contacts[0].media?.photo).toEqual(logo);
    expect(client.patchContact).toHaveBeenCalledTimes(1);
  });

  it('falls back to whole-media patch with ifInState and retries once on stateMismatch so a concurrent sound survives', async () => {
    const card = makeContact({ id: 'c1', media: { photo: { kind: 'photo', uri: 'data:image/png;base64,OLD', mediaType: 'image/png' } } });
    const book = makeBook();
    useContactStore.setState({ contacts: [card], addressBooks: [book] });
    const target = resolveOwnContactPhotoTarget({ contacts: [card], addressBooks: [book], activeAccountId: null, personalEmail: 'alice@example.com' });
    if (target.kind !== 'existing') throw new Error('expected existing');

    let readCount = 0;
    const getContactWithState = vi.fn(async () => {
      readCount++;
      if (readCount === 1) {
        return { card: makeContact({ id: 'c1', media: { photo: { kind: 'photo', uri: 'data:image/png;base64,OLD', mediaType: 'image/png' } } }), state: 'state-1' };
      }
      return {
        card: makeContact({
          id: 'c1',
          media: {
            photo: { kind: 'photo', uri: 'data:image/png;base64,OLD', mediaType: 'image/png' },
            logo: { kind: 'logo', uri: 'data:image/png;base64,LOGO', mediaType: 'image/png' },
          },
        }),
        state: 'state-2',
      };
    });

    const receivedPatches: Array<{ patch: Record<string, unknown>; ifInState?: string }> = [];
    const patchContact = vi.fn(async (_id: string, patch: Record<string, unknown>, opts?: { ifInState?: string }) => {
      receivedPatches.push({ patch, ifInState: opts?.ifInState });
      if (Object.keys(patch).some((k) => k.startsWith('media/'))) {
        throw jmapError('Invalid patch', { type: 'invalidPatch' });
      }
      if (opts?.ifInState === 'state-1') {
        throw jmapError('State mismatch', { type: 'stateMismatch' });
      }
    });

    const client = mockClient({ getContactWithState, patchContact });
    await saveOwnContactPhoto({ client, target, email: 'alice@example.com', photo: { uri: 'data:image/png;base64,NEW', mediaType: 'image/png' } });

    expect(readCount).toBe(2);
    const finalWhole = receivedPatches.at(-1)!;
    expect(finalWhole.ifInState).toBe('state-2');
    expect(finalWhole.patch).toEqual({
      media: {
        photo: { kind: 'photo', uri: 'data:image/png;base64,NEW', mediaType: 'image/png' },
        logo: { kind: 'logo', uri: 'data:image/png;base64,LOGO', mediaType: 'image/png' },
      },
    });
  });

  it('refuses to create a card when contacts load failed or was partial for the own account, and allows after complete load', async () => {
    const book = makeBook();
    const target = resolveOwnContactPhotoTarget({ contacts: [], addressBooks: [book], activeAccountId: null, personalEmail: 'alice@example.com' });
    if (target.kind !== 'create') throw new Error('expected create');

    const createContact = vi.fn(async (c: Partial<ContactCard>) => ({ id: 'created-1', addressBookIds: { 'book-personal': true }, ...c } as ContactCard));
    const failingClient = mockClient({
      getAllContacts: vi.fn(async () => { throw new Error('500'); }),
      createContact,
    });
    await useContactStore.getState().fetchContacts(failingClient);
    await expect(saveOwnContactPhoto({
      client: failingClient, target, email: 'alice@example.com', displayName: 'Alice',
      photo: { uri: 'data:image/png;base64,NEW', mediaType: 'image/png' },
    })).rejects.toThrow();
    expect(createContact).not.toHaveBeenCalled();

    // Partial load where primary account failed also blocks create.
    const partialPrimaryClient = mockClient({
      getAllContacts: vi.fn(async () => { throw new PartialAccountsError([], ['acc-primary'], 'acc-primary', new Error('fail')); }),
      createContact,
    });
    await useContactStore.getState().fetchContacts(partialPrimaryClient);
    await expect(saveOwnContactPhoto({
      client: partialPrimaryClient, target, email: 'alice@example.com', displayName: 'Alice',
      photo: { uri: 'data:image/png;base64,NEW', mediaType: 'image/png' },
    })).rejects.toThrow();
    expect(createContact).not.toHaveBeenCalled();

    // Complete load succeeds and allows creating the card.
    const goodClient = mockClient({ getAllContacts: vi.fn(async () => []), createContact });
    await useContactStore.getState().fetchContacts(goodClient);
    const created = await saveOwnContactPhoto({
      client: goodClient, target, email: 'alice@example.com', displayName: 'Alice',
      photo: { uri: 'data:image/png;base64,NEW', mediaType: 'image/png' },
    });
    expect(created).toBe(true);
    expect(createContact).toHaveBeenCalledTimes(1);
  });

  it('cancels a create if the login changes during the upload', async () => {
    const client = mockClient({
      supportsContactBlobMedia: () => true,
      uploadBlob: async () => {
        bumpStoreEpoch();
        return { blobId: 'blob', size: 3, type: 'image/png', accountId: 'acc-primary' };
      },
    });
    await useContactStore.getState().fetchContacts(client);
    expect(await saveOwnContactPhoto({
      client,
      target: { kind: 'create', addressBook: makeBook(), photo: null },
      email: 'alice@example.com',
      photo: { uri: 'data:image/png;base64,QUJD', mediaType: 'image/png' },
    })).toBe(false);
    expect(client.createContact).not.toHaveBeenCalled();
  });

  it('ignores a late response after account switch or sign-out (store epoch change)', async () => {
    const card = makeContact({ id: 'c1', media: { photo: { kind: 'photo', uri: 'data:image/png;base64,OLD', mediaType: 'image/png' } } });
    const book = makeBook();
    useContactStore.setState({ contacts: [card], addressBooks: [book] });
    const target = resolveOwnContactPhotoTarget({ contacts: [card], addressBooks: [book], activeAccountId: null, personalEmail: 'alice@example.com' });
    if (target.kind !== 'existing') throw new Error('expected existing');

    let finishPatch!: () => void;
    const patchContact = vi.fn(() => new Promise<void>((resolve) => { finishPatch = resolve; }));
    const client = mockClient({
      getContactWithState: vi.fn(async () => ({ card: structuredClone(card), state: 's1' })),
      patchContact,
    });

    const op = saveOwnContactPhoto({ client, target, email: 'alice@example.com', photo: { uri: 'data:image/png;base64,NEW', mediaType: 'image/png' } });
    await vi.waitFor(() => expect(patchContact).toHaveBeenCalledTimes(1));

    // User switches to another login while write is in flight.
    bumpStoreEpoch();
    const otherLoginCard = makeContact({ id: 'c1', emails: { e0: { address: 'bob@example.com' } }, media: { photo: { kind: 'photo', uri: 'data:image/png;base64,BOB', mediaType: 'image/png' } } });
    useContactStore.setState({ contacts: [otherLoginCard] });

    finishPatch();
    expect(await op).toBe(false);
    expect(useContactStore.getState().contacts[0].media?.photo?.uri).toBe('data:image/png;base64,BOB');
  });

  it('runs only one operation per login at a time while allowing another login independently', async () => {
    let releaseA!: () => void;
    const first = runOwnPictureOperation('login-a', 'saving', () => new Promise<string>((r) => { releaseA = () => r('ok-a'); }));
    const secondSame = await runOwnPictureOperation('login-a', 'removing', async () => 'blocked');
    const otherLogin = await runOwnPictureOperation('login-b', 'saving', async () => 'ok-b');
    expect(secondSame).toBeUndefined();
    expect(otherLogin).toBe('ok-b');
    releaseA();
    expect(await first).toBe('ok-a');
  });
});
