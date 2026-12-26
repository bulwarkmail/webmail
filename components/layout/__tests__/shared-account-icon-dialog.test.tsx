import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressBook, ContactCard, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ startTour: vi.fn(), resetTourCompletion: vi.fn(), activeTour: null, endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/contexts/drag-drop-context', () => ({
  useDragDropContext: () => ({ isDragging: false }),
}));
vi.mock('@/hooks/use-mailbox-drop', () => ({
  useMailboxDrop: () => ({ dropHandlers: {}, isValidDropTarget: false, isInvalidDropTarget: false }),
}));
vi.mock('@/hooks/use-tag-drop', () => ({
  useTagDrop: () => ({ dropHandlers: {}, isValidDropTarget: false }),
}));
vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));
vi.mock('@/lib/offline/availability', () => ({ keptCopyUsable: () => true }));
vi.mock('@/lib/shared-account-avatar', () => ({
  MAX_AVATAR_FILE_BYTES: 10 * 1024 * 1024,
  renderIconSvgToPng: vi.fn(async () => ({ uri: 'data:image/png;base64,ICONPNG', mediaType: 'image/png' })),
  processAvatarImageFile: vi.fn(async () => ({ uri: 'data:image/png;base64,UPLOADPNG', mediaType: 'image/png' })),
}));

const { Sidebar } = await import('../sidebar');
const { SharedAccountIconDialog } = await import('../sidebar/shared-account-icon-dialog');
const { useAuthStore } = await import('@/stores/auth-store');
const { useContactStore } = await import('@/stores/contact-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { useOfflineStore } = await import('@/lib/offline/state');
const { renderIconSvgToPng, processAvatarImageFile } = await import('@/lib/shared-account-avatar');

const sharedInbox: Mailbox = {
  id: 'g1-inbox',
  name: 'Inbox',
  role: 'inbox',
  parentId: undefined,
  totalEmails: 2,
  unreadEmails: 1,
  totalThreads: 2,
  unreadThreads: 1,
  sortOrder: 0,
  isSubscribed: true,
  myRights: { mayAddItems: true } as Mailbox['myRights'],
  accountId: 'g1',
  accountName: 'team@example.org',
  isShared: true,
};

const mailboxes: Mailbox[] = [
  {
    id: 'inbox',
    name: 'Inbox',
    role: 'inbox',
    parentId: undefined,
    totalEmails: 0,
    unreadEmails: 0,
    totalThreads: 0,
    unreadThreads: 0,
    sortOrder: 0,
    isSubscribed: true,
    myRights: { mayAddItems: true } as Mailbox['myRights'],
  },
  sharedInbox,
];

const sharedBook = (id: string, name: string, accountId: string, accountName: string): AddressBook => ({
  id: `${accountId}:${id}`,
  originalId: id,
  name,
  isShared: true,
  accountId,
  accountName,
  myRights: { mayRead: true, mayWrite: true, mayDelete: true },
});

const makeClient = (supportsContacts = true) =>
  ({
    getAccountId: vi.fn(() => 'own'),
    supportsContacts: vi.fn(() => supportsContacts),
    getContactsAccountId: vi.fn(() => 'own'),
    supportsContactBlobMedia: vi.fn(() => false),
    createContact: vi.fn(async (card: Partial<ContactCard>) => ({ id: 'created-1', ...card }) as ContactCard),
    updateContact: vi.fn(async () => undefined),
    getContact: vi.fn(async () => null),
  }) as unknown as IJMAPClient;

describe('shared account icon dialog and sidebar menu', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidebarSharedExpanded', 'true');
    useOfflineStore.setState({ browserOffline: false, downServers: [], enabled: [] });
    useSettingsStore.setState({
      hideAccountSwitcher: true,
      showSharedMailAccounts: true,
      hiddenSharedMailAccounts: {},
      compactSharedMailboxes: false,
      sharedCollectionDefaults: {},
    } as never);
    useContactStore.setState({
      addressBooks: [],
      contacts: [],
      contactsLoaded: true,
      supportsSync: true,
      fetchAddressBooks: vi.fn(async () => {}),
      fetchContacts: vi.fn(async () => {}),
    } as never);
    vi.clearAllMocks();
  });

  afterEach(() => {
    useOfflineStore.setState({ browserOffline: false, downServers: [], enabled: [] });
    useAuthStore.setState({ client: null, activeAccountId: null } as never);
  });

  it('shows the menu item when contacts are supported and disables it offline', () => {
    useAuthStore.setState({ activeAccountId: 'login-a', client: makeClient(true) } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);

    fireEvent.contextMenu(screen.getByTestId('section-shared-account'));
    const menuItem = screen.getByTestId('mailbox-change-shared-account-icon') as HTMLButtonElement;
    expect(menuItem.disabled).toBe(false);

    fireEvent.keyDown(document, { key: 'Escape' });
    useOfflineStore.setState({ browserOffline: true });
    fireEvent.contextMenu(screen.getByTestId('section-shared-account'));
    expect((screen.getByTestId('mailbox-change-shared-account-icon') as HTMLButtonElement).disabled).toBe(true);
  });

  it('hides the menu item when contacts are unsupported', () => {
    useAuthStore.setState({ activeAccountId: 'login-a', client: makeClient(false) } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);

    fireEvent.contextMenu(screen.getByTestId('section-shared-account'));
    expect(screen.queryByTestId('mailbox-change-shared-account-icon')).toBeNull();
  });

  it('opens from a compact shared mailbox row context menu', () => {
    useSettingsStore.setState({ compactSharedMailboxes: true } as never);
    useAuthStore.setState({ activeAccountId: 'login-a', client: makeClient(true) } as never);
    render(<Sidebar mailboxes={mailboxes} selectedMailbox="inbox" />);

    const row = screen.getByTestId('compact-shared-mailbox').querySelector('[data-testid="folder-row"]')!;
    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByTestId('ctx-more'));
    fireEvent.click(screen.getByTestId('mailbox-change-shared-account-icon'));

    expect(screen.getByTestId('shared-account-icon-dialog')).toBeInTheDocument();
  });

  it('saves a rasterized icon into the chosen shared address book', async () => {
    const client = makeClient(true);
    const onClose = vi.fn();
    useAuthStore.setState({ activeAccountId: 'login-a', client } as never);
    useContactStore.setState({
      addressBooks: [
        sharedBook('ab1', 'Team Contacts', 'g1', 'team@example.org'),
        sharedBook('ab2', 'Company Contacts', 'org', 'org@example.org'),
      ],
      contacts: [],
      contactsLoaded: true,
    } as never);

    render(
      <SharedAccountIconDialog
        target={{ accountId: 'g1', accountName: 'team@example.org' }}
        onClose={onClose}
      />,
    );

    const select = screen.getByTestId('shared-account-icon-book-select') as HTMLSelectElement;
    expect(select.value).toBe('g1:ab1');
    fireEvent.change(select, { target: { value: 'org:ab2' } });
    fireEvent.click(screen.getByTestId('shared-account-icon-save'));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(renderIconSvgToPng).toHaveBeenCalledTimes(1);
    expect(client.createContact).toHaveBeenCalledWith(
      expect.objectContaining({
        emails: { e0: { address: 'team@example.org' } },
        addressBookIds: { ab2: true },
        media: { photo: { kind: 'photo', uri: 'data:image/png;base64,ICONPNG', mediaType: 'image/png' } },
      }),
      'org',
    );
  });

  it('validates uploaded files and saves an image in image mode', async () => {
    const client = makeClient(true);
    const onClose = vi.fn();
    useAuthStore.setState({ activeAccountId: 'login-a', client } as never);
    useContactStore.setState({
      addressBooks: [sharedBook('ab1', 'Team Contacts', 'g1', 'team@example.org')],
      contacts: [],
      contactsLoaded: true,
    } as never);

    render(
      <SharedAccountIconDialog
        target={{ accountId: 'g1', accountName: 'team@example.org' }}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'tab_image' }));
    const fileInput = screen.getByTestId('shared-account-icon-file-input');

    fireEvent.change(fileInput, {
      target: { files: [new File(['hi'], 'doc.txt', { type: 'text/plain' })] },
    });
    expect(await screen.findByText('image_invalid')).toBeInTheDocument();

    fireEvent.change(fileInput, {
      target: { files: [new File(['png'], 'team.png', { type: 'image/png' })] },
    });
    await waitFor(() => expect(processAvatarImageFile).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId('shared-account-icon-save'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(client.createContact).toHaveBeenCalledWith(
      expect.objectContaining({
        media: { photo: { kind: 'photo', uri: 'data:image/png;base64,UPLOADPNG', mediaType: 'image/png' } },
      }),
      'g1',
    );
  });

  it('shows personal fallback notice and supports resetting an existing contact photo to initials', async () => {
    const client = makeClient(true);
    const onClose = vi.fn();
    useAuthStore.setState({ activeAccountId: 'login-a', client } as never);
    useContactStore.setState({
      addressBooks: [
        { id: 'p1', name: 'Personal', isDefault: true, isShared: false, myRights: { mayRead: true, mayWrite: true, mayDelete: true } },
      ],
      contacts: [
        {
          id: 'c1',
          addressBookIds: { p1: true },
          emails: { e0: { address: 'team@example.org' } },
          media: { photo: { kind: 'photo', uri: 'data:image/png;base64,OLD', mediaType: 'image/png' } },
        },
      ],
      contactsLoaded: true,
    } as never);

    render(
      <SharedAccountIconDialog
        target={{ accountId: 'g1', accountName: 'team@example.org' }}
        onClose={onClose}
      />,
    );

    expect(screen.getByText('personal_fallback_notice')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('shared-account-icon-remove'));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(client.updateContact).toHaveBeenCalledWith('c1', { media: null }, undefined);
  });

  it('takes the colour of an account whose address comes later', async () => {
    const { avatarColor } = await import('@/components/ui/avatar');
    const email = ['a', 'b', 'c', 'd'].map((n) => `${n}@example.org`).find((e) => avatarColor('Support', e) !== avatarColor('Support', 'Support'))!;
    const client = Object.assign(makeClient(true), { getAccountOwners: vi.fn(async () => ({ g1: { id: 'p1', name: 'Support', email } })) });
    const onClose = vi.fn();
    useAuthStore.setState({ activeAccountId: 'login-a', client } as never);
    render(<SharedAccountIconDialog target={{ accountId: 'g1', accountName: 'Support' }} onClose={onClose} />);
    await screen.findByText(email);
    expect(screen.getByLabelText('custom_color')).toHaveValue(avatarColor('Support', email).toLowerCase());
    fireEvent.keyDown(screen.getByTestId('shared-account-icon-dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
