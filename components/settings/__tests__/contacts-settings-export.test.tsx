import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressBook, ContactCard } from '@/lib/jmap/types';
import { contactFromWire, contactToWire } from '@/lib/jmap/contact-wire';
import { completeCardName } from '@/lib/contacts/card-name';
import { groupsOfContact, planGroupMoves } from '@/lib/contacts/merge';
import { useAuthStore } from '@/stores/auth-store';
import { useContactStore } from '@/stores/contact-store';
import { toast } from '@/stores/toast-store';
import { ContactsSettings } from '../contacts-settings';

vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const rights = { mayRead: true, mayWrite: true, mayShare: true, mayDelete: true };
const book = (id: string, name: string, extra: Partial<AddressBook> = {}): AddressBook =>
  ({ id, name, isDefault: false, isShared: false, myRights: rights, shareWith: null, ...extra }) as AddressBook;

/** Simulates JMAP ContactCard/set create: strips client ids, assigns a new server id, keeps uid/kind/members. */
function makeServerClient(defaultBookId: string) {
  let seq = 0;
  return {
    supportsPrincipals: () => false,
    getContactsAccountId: () => 'fresh',
    getServerUrl: () => 'https://mail.example',
    createContact: vi.fn(async (contact: Partial<ContactCard>) => {
      const wire = contactToWire({ ...contact, name: completeCardName(contact) }, 'create');
      seq += 1;
      return contactFromWire({
        ...(wire as unknown as Partial<ContactCard>),
        id: `srv-${seq}`,
        originalId: `srv-${seq}`,
        uid: (wire.uid as string | undefined) || `urn:uuid:generated-${seq}`,
        accountId: 'fresh',
        isShared: false,
        addressBookIds: { [defaultBookId]: true },
      } as ContactCard);
    }),
  };
}

const initial = { auth: useAuthStore.getState(), contacts: useContactStore.getState() };

describe('Settings > Contacts > Export with groups', () => {
  let exported: Blob | undefined;

  beforeEach(() => {
    exported = undefined;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      exported = blob as Blob;
      return 'blob:vcf';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    useAuthStore.setState({ client: makeServerClient('fresh-book') as never });
  });

  afterEach(() => {
    useAuthStore.setState(initial.auth, true);
    useContactStore.setState(initial.contacts, true);
    vi.restoreAllMocks();
  });

  async function exportFromSettings(contacts: ContactCard[], addressBooks: AddressBook[]): Promise<string> {
    useContactStore.setState({
      contacts,
      addressBooks,
      contactsLoaded: true,
      supportsSync: true,
    });
    const view = render(<ContactsSettings />);
    const button = screen.getByRole('button', { name: 'export.title' });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(exported).toBeDefined());
    view.unmount();
    return exported!.text();
  }

  async function importIntoFreshAccount(vcfText: string) {
    const server = makeServerClient('fresh-book');
    useAuthStore.setState({ client: server as never });
    useContactStore.setState({
      contacts: [],
      addressBooks: [book('fresh-book', 'Personal', { isDefault: true, accountId: 'fresh' })],
      contactsLoaded: true,
      supportsSync: true,
      contactsBeforeImport: vi.fn(async () => ({
        contacts: useContactStore.getState().contacts,
        complete: true,
        answered: () => true,
        isOffline: () => false,
      })),
    });

    const view = render(<ContactsSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'import.title' }));
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([vcfText], 'contacts.vcf', { type: 'text/vcard' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    const importButton = await screen.findByRole('button', { name: 'import.import_button' });
    fireEvent.click(importButton);
    await screen.findByText('import.success');
    view.unmount();
  }

  it('round-trips a group with its members in one address book', async () => {
    const alice: ContactCard = {
      id: 'c1', uid: 'urn:uuid:alice', accountId: 'own', addressBookIds: { b1: true },
      name: { full: 'Alice Weber' }, emails: { e0: { address: 'alice@example.org' } },
    };
    const bob: ContactCard = {
      id: 'c2', accountId: 'own', addressBookIds: { b1: true },
      name: { full: 'Bob Klein' }, emails: { e0: { address: 'bob@example.org' } },
    };
    const team: ContactCard = {
      id: 'g1', uid: 'urn:uuid:team', accountId: 'own', addressBookIds: { b1: true },
      kind: 'group', name: { full: 'Team' },
      members: { alice: true, c2: true, 'mailto:ext@example.org': true, removed: false },
    };

    const vcf = await exportFromSettings(
      [alice, bob, team],
      [book('b1', 'Personal', { isDefault: true, accountId: 'own' })],
    );
    await importIntoFreshAccount(vcf);

    const store = useContactStore.getState();
    const groups = store.contacts.filter((c) => c.kind === 'group');
    expect(groups.map((g) => g.name?.full)).toEqual(['Team']);
    expect(store.getGroupMembers(groups[0].id).map((m) => m.name?.full)).toEqual(['Alice Weber', 'Bob Klein']);
    expect(store.getGroupAddressMembers(groups[0].id)).toEqual(['ext@example.org']);
    expect(Object.keys(groups[0].members ?? {})).not.toContain('removed');
  });

  it('round-trips groups across several books, a cross-book group, a shared book, and an empty group', async () => {
    const alice: ContactCard = {
      id: 'c1', originalId: 'c1', accountId: 'own', addressBookIds: { b1: true },
      name: { full: 'Alice Own' }, emails: { e0: { address: 'alice@example.org' } },
    };
    const bobInOtherBook: ContactCard = {
      id: 'c2', originalId: 'c2', accountId: 'own', addressBookIds: { b2: true },
      name: { full: 'Bob Work' }, emails: { e0: { address: 'bob@example.org' } },
    };
    const doraOwn: ContactCard = {
      id: 'c3', originalId: 'c3', accountId: 'own', addressBookIds: { b1: true },
      name: { full: 'Dora SharedEmail' }, emails: { e0: { address: 'dora@example.org' } },
    };
    const carolShared: ContactCard = {
      id: 'shared:c1', originalId: 'c1', accountId: 'shared', isShared: true,
      addressBookIds: { 'shared:ab': true },
      name: { full: 'Carol Shared' }, emails: { e0: { address: 'carol@example.org' } },
    };
    const doraShared: ContactCard = {
      id: 'shared:c4', originalId: 'c4', uid: 'urn:uuid:dora-shared', accountId: 'shared', isShared: true,
      addressBookIds: { 'shared:ab': true },
      name: { full: 'Dora SharedEmail' }, emails: { e0: { address: 'dora@example.org' } },
    };
    const ownGroup: ContactCard = {
      id: 'g1', originalId: 'g1', accountId: 'own', addressBookIds: { b1: true },
      kind: 'group', name: { full: 'Own Group' }, members: { c1: true },
    };
    const crossBookGroup: ContactCard = {
      id: 'g2', originalId: 'g2', accountId: 'own', addressBookIds: { b1: true },
      kind: 'group', name: { full: 'Cross Book' }, members: { c1: true, c2: true },
    };
    const sharedGroup: ContactCard = {
      id: 'shared:g1', originalId: 'g1', accountId: 'shared', isShared: true,
      addressBookIds: { 'shared:ab': true },
      kind: 'group', name: { full: 'Shared Team' }, members: { c1: true, 'urn:uuid:dora-shared': true },
    };
    const emptyGroup: ContactCard = {
      id: 'g3', originalId: 'g3', accountId: 'own', addressBookIds: { b2: true },
      kind: 'group', name: { full: 'Empty Group' }, members: {},
    };

    const vcf = await exportFromSettings(
      [alice, bobInOtherBook, doraOwn, carolShared, doraShared, ownGroup, crossBookGroup, sharedGroup, emptyGroup],
      [
        book('b1', 'Personal', { isDefault: true, accountId: 'own' }),
        book('b2', 'Work', { accountId: 'own' }),
        book('shared:ab', 'Team', { accountId: 'shared', isShared: true }),
      ],
    );
    await importIntoFreshAccount(vcf);

    const store = useContactStore.getState();
    const groupByName = (name: string) => store.contacts.find((c) => c.kind === 'group' && c.name?.full === name);
    const membersOf = (name: string) => {
      const group = groupByName(name);
      expect(group).toBeDefined();
      return store.getGroupMembers(group!.id).map((m) => m.name?.full);
    };

    expect(membersOf('Own Group')).toEqual(['Alice Own']);
    expect(membersOf('Cross Book')).toEqual(['Alice Own', 'Bob Work']);
    expect(membersOf('Shared Team')).toEqual(['Dora SharedEmail', 'Carol Shared']);
    expect(membersOf('Empty Group')).toEqual([]);
  });

  it('enables export and round-trips when the only card is an empty group', async () => {
    const emptyOnly: ContactCard = {
      id: 'g-empty', accountId: 'own', addressBookIds: { b1: true },
      kind: 'group', name: { full: 'Solo Empty Group' },
    };

    const vcf = await exportFromSettings(
      [emptyOnly],
      [book('b1', 'Personal', { isDefault: true, accountId: 'own' })],
    );
    await importIntoFreshAccount(vcf);

    const store = useContactStore.getState();
    expect(store.contacts).toHaveLength(1);
    expect(store.contacts[0].kind).toBe('group');
    expect(store.contacts[0].name?.full).toBe('Solo Empty Group');
    expect(store.getGroupMembers(store.contacts[0].id)).toEqual([]);
  });

  it('keeps a shared group pointed at its own member when an own contact has the same UID', async () => {
    const aliceOwn: ContactCard = {
      id: 'c1', originalId: 'c1', uid: 'urn:uuid:same-uid', accountId: 'own',
      addressBookIds: { b1: true },
      name: { full: 'Alice Own' }, emails: { e0: { address: 'alice@example.org' } },
    };
    const carolShared: ContactCard = {
      id: 'shared:c1', originalId: 'c1', uid: 'urn:uuid:same-uid', accountId: 'shared', isShared: true,
      addressBookIds: { 'shared:ab': true },
      name: { full: 'Carol Shared' }, emails: { e0: { address: 'carol@example.org' } },
    };
    const sharedGroup: ContactCard = {
      id: 'shared:g1', originalId: 'g1', accountId: 'shared', isShared: true,
      addressBookIds: { 'shared:ab': true },
      kind: 'group', name: { full: 'Shared Team' }, members: { c1: true },
    };

    const vcf = await exportFromSettings(
      [aliceOwn, carolShared, sharedGroup],
      [
        book('b1', 'Personal', { isDefault: true, accountId: 'own' }),
        book('shared:ab', 'Team', { accountId: 'shared', isShared: true }),
      ],
    );
    await importIntoFreshAccount(vcf);

    const store = useContactStore.getState();
    const team = store.contacts.find((c) => c.kind === 'group' && c.name?.full === 'Shared Team');
    expect(team).toBeDefined();
    expect(store.getGroupMembers(team!.id).map((m) => m.name?.full)).toEqual(['Carol Shared']);
    expect(store.contacts.filter((c) => c.kind !== 'group').map((c) => c.name?.full)).toEqual(['Alice Own', 'Carol Shared']);
  });

  it('leaves out unlisted group members while keeping mailto addresses', async () => {
    const aliceOwn: ContactCard = {
      id: 'c1', addressBookIds: { b1: true },
      name: { full: 'Alice Own' }, emails: { e0: { address: 'alice@example.org' } },
    };
    const bobOwn: ContactCard = {
      id: 'c2', uid: 'c2', accountId: 'own', addressBookIds: { b1: true },
      name: { full: 'Bob Own' }, emails: { e0: { address: 'bob@example.org' } },
    };
    const sharedGroup: ContactCard = {
      id: 'shared:g1', originalId: 'g1', accountId: 'shared', isShared: true,
      addressBookIds: { 'shared:ab': true },
      kind: 'group', name: { full: 'Shared Team' },
      members: { c1: true, 'urn:uuid:c2': true, 'mailto:ext@example.org': true },
    };

    const vcf = await exportFromSettings(
      [aliceOwn, bobOwn, sharedGroup],
      [
        book('b1', 'Personal', { isDefault: true, accountId: 'own' }),
        book('shared:ab', 'Team', { accountId: 'shared', isShared: true }),
      ],
    );
    await importIntoFreshAccount(vcf);

    const store = useContactStore.getState();
    const team = store.contacts.find((c) => c.kind === 'group' && c.name?.full === 'Shared Team');
    expect(team).toBeDefined();
    expect(store.getGroupMembers(team!.id)).toEqual([]);
    expect(store.getGroupAddressMembers(team!.id)).toEqual(['ext@example.org']);
  });

  it('restores a deleted group through Settings import when existing cards carry a Pro login prefix', async () => {
    const alice: ContactCard = {
      id: 'L1::c1', originalId: 'c1', localAccountId: 'L1', accountId: 'own',
      uid: 'urn:uuid:alice', addressBookIds: { 'L1::b1': true },
      name: { full: 'Alice Weber' }, emails: { e0: { address: 'alice@example.org' } },
    };
    const friends: ContactCard = {
      id: 'L1::g1', originalId: 'g1', localAccountId: 'L1', accountId: 'own',
      uid: 'urn:uuid:friends', addressBookIds: { 'L1::b1': true },
      kind: 'group', name: { full: 'Friends' }, members: { 'urn:uuid:alice': true },
    };
    const books = [book('L1::b1', 'Personal', { isDefault: true, originalId: 'b1', localAccountId: 'L1', accountId: 'own' })];

    const vcf = await exportFromSettings([alice, friends], books);

    // Delete only the group while Alice stays in the store with her Pro login prefix.
    const server = makeServerClient('b1');
    server.createContact.mockImplementation(async (contact: Partial<ContactCard>) => {
      const wire = contactToWire({ ...contact, name: completeCardName(contact) }, 'create');
      return contactFromWire({
        ...(wire as unknown as Partial<ContactCard>),
        id: 'srv-restored',
        originalId: 'srv-restored',
        uid: (wire.uid as string | undefined) || 'urn:uuid:restored',
        addressBookIds: { b1: true },
      } as ContactCard);
    });
    useAuthStore.setState({ client: server as never });
    useContactStore.setState({
      contacts: [alice],
      addressBooks: books,
      contactsLoaded: true,
      supportsSync: true,
      contactsBeforeImport: vi.fn(async () => ({
        contacts: useContactStore.getState().contacts,
        complete: true,
        answered: () => true,
        isOffline: () => false,
      })),
    });

    const view = render(<ContactsSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'import.title' }));
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [new File([vcf], 'contacts.vcf', { type: 'text/vcard' })] } });
    fireEvent.click(await screen.findByRole('button', { name: 'import.import_button' }));
    await screen.findByText('import.success');
    view.unmount();

    const store = useContactStore.getState();
    const restored = store.contacts.find((c) => c.kind === 'group' && c.name?.full === 'Friends');
    expect(restored).toBeDefined();
    expect(store.getGroupMembers(restored!.id).map((m) => m.id)).toEqual(['L1::c1']);
    expect(groupsOfContact([restored!], alice).map((g) => g.id)).toEqual([restored!.id]);

    const duplicateAlice: ContactCard = {
      ...alice, id: 'L1::c2', originalId: 'c2', uid: 'urn:uuid:alice-new',
    };
    const moves = planGroupMoves([restored!], duplicateAlice, [alice]);
    expect(moves).toHaveLength(1);
    expect(moves[0].members).toEqual({ 'urn:uuid:alice-new': true });
  });
});
