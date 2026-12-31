import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import en from '@/locales/en/common.json';
import { getByPath } from '@/lib/get-by-path';
import { processImageFile } from '@/components/contacts/contact-photo-file';
import { YourPictureRow } from '../your-picture-row';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { AddressBook, ContactCard } from '@/lib/jmap/types';
import { bumpStoreEpoch } from '@/lib/store-epoch';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useContactStore } from '@/stores/contact-store';
import { useIdentityStore } from '@/stores/identity-store';
import { usePolicyStore } from '@/stores/policy-store';

vi.mock('next-intl', () => ({
  useTranslations: (ns?: string) => (key: string) => {
    const val = getByPath(en, ns ? `${ns}.${key}` : key);
    return typeof val === 'string' ? val : key;
  },
  useLocale: () => 'en',
}));

vi.mock('@/components/contacts/contact-photo-file', () => ({
  MAX_CONTACT_PHOTO_BYTES: 10 * 1024 * 1024,
  processImageFile: vi.fn(async () => ({ uri: 'data:image/jpeg;base64,NEWPHOTO', mediaType: 'image/jpeg' })),
}));

let mockOffline = false;
vi.mock('@/hooks/use-connection-state', () => ({
  useConnectionState: () => ({ offline: mockOffline, reconnecting: false }),
}));

vi.mock('@/lib/offline/state', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/offline/state')>(),
  isOfflineNow: () => mockOffline,
}));

const renderRow = (fallbackName?: string) => render(<YourPictureRow fallbackName={fallbackName} />);

const personalBook: AddressBook = {
  id: 'book-personal',
  name: 'Personal',
  isDefault: true,
  isShared: false,
  myRights: { mayRead: true, mayWrite: true, mayDelete: true, mayShare: true },
};

const makeClient = (overrides: Partial<IJMAPClient> = {}): IJMAPClient => ({
  supportsContacts: () => true,
  getContactsAccountId: () => 'acc-primary',
  getAccountInfo: (id: string) => (id === 'acc-primary' ? { name: 'alice@example.com', isPersonal: true, isReadOnly: false, accountCapabilities: {} } : null),
  getSharedAccounts: () => [],
  getSessionUsername: () => 'alice@example.com',
  getServerUrl: () => 'https://mail.example.com',
  getAllAddressBooks: vi.fn(async () => [personalBook]),
  getAllContacts: vi.fn(async () => []),
  getContactWithState: vi.fn(async () => ({ card: null, state: 's1' })),
  patchContact: vi.fn(async () => {}),
  createContact: vi.fn(async (card) => ({ id: 'created-1', addressBookIds: { 'book-personal': true }, ...card } as ContactCard)),
  supportsContactBlobMedia: () => false,
  ...overrides,
} as unknown as IJMAPClient);

const seedStores = (client: IJMAPClient | null) => {
  useAuthStore.setState({
    client,
    activeAccountId: 'acct-1',
    username: 'alice@example.com',
    primaryIdentity: { id: 'id-1', name: 'Alice Example', email: 'alice@example.com', mayDelete: false },
  } as never);
  useIdentityStore.setState({
    identities: [{ id: 'id-1', name: 'Alice Example', email: 'alice@example.com', mayDelete: false }],
  } as never);
  useAccountStore.setState({
    accounts: [{ id: 'acct-1', email: 'alice@example.com', username: 'alice@example.com', displayName: 'Alice Example', avatarColor: '#2563eb' }],
    activeAccountId: 'acct-1',
  } as never);
  usePolicyStore.setState({
    policy: { features: { contactsEnabled: true } },
    isFeatureEnabled: (key: string) => key !== 'contactsEnabled' || true,
  } as never);
};

describe('YourPictureRow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockOffline = false;
    bumpStoreEpoch();
    useContactStore.setState({ contacts: [], addressBooks: [], contactsLoaded: false, isLoading: false, error: null });
    seedStores(makeClient());
  });

  it('hides when contacts capability or policy is off', () => {
    seedStores(makeClient({ supportsContacts: () => false }));
    const { container, unmount } = renderRow();
    expect(container.innerHTML).toBe('');
    unmount();

    seedStores(makeClient());
    usePolicyStore.setState({ isFeatureEnabled: () => false } as never);
    const res = renderRow();
    expect(res.container.innerHTML).toBe('');
  });

  it('shows Loading contacts while fetching, then borderless buttons with accessible names', async () => {
    let resolveContacts!: (cards: ContactCard[]) => void;
    const ownCard: ContactCard = {
      id: 'c1',
      addressBookIds: { 'book-personal': true },
      emails: { e0: { address: 'alice@example.com' } },
      media: { photo: { kind: 'photo', uri: 'data:image/png;base64,OWN', mediaType: 'image/png' } },
    };
    const client = makeClient({
      getAllContacts: vi.fn(() => new Promise<ContactCard[]>((r) => { resolveContacts = r; })),
    });
    seedStores(client);
    renderRow();

    expect(screen.getByText('Loading contacts…')).toBeTruthy();
    expect(screen.getByTestId('own-picture-change')).toBeDisabled();
    expect(screen.queryByTestId('own-picture-remove')).toBeNull();

    resolveContacts([ownCard]);

    await waitFor(() => expect(screen.getByTestId('own-picture-change')).not.toBeDisabled());
    const changeBtn = screen.getByRole('button', { name: 'Change picture' });
    const removeBtn = screen.getByRole('button', { name: 'Remove picture' });
    expect(changeBtn.getAttribute('data-button')).toBe('ghost');
    expect(removeBtn.getAttribute('data-button')).toBe('ghost');
    expect(changeBtn.getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText('Saves to your contact card.')).toBeTruthy();
  });

  it('shows initials and no Remove when only a shared or alias card has a photo', async () => {
    const sharedBook: AddressBook = { ...personalBook, id: 'book-shared', name: 'Team', isShared: true, isDefault: false, accountId: 'acc-shared' };
    const sharedCard: ContactCard = {
      id: 'shared-1', isShared: true, accountId: 'acc-shared', addressBookIds: { 'book-shared': true },
      emails: { e0: { address: 'alice@example.com' } },
      media: { photo: { kind: 'photo', uri: 'data:image/png;base64,SHARED', mediaType: 'image/png' } },
    };
    const aliasCard: ContactCard = {
      id: 'alias-1', addressBookIds: { 'book-personal': true },
      emails: { e0: { address: 'alias@example.com' } },
      media: { photo: { kind: 'photo', uri: 'data:image/png;base64,ALIAS', mediaType: 'image/png' } },
    };
    const client = makeClient({
      getAllAddressBooks: vi.fn(async () => [personalBook, sharedBook]),
      getAllContacts: vi.fn(async () => [sharedCard, aliasCard]),
    });
    seedStores(client);
    renderRow('Alice Example');

    await waitFor(() => expect(screen.getByTestId('own-picture-change')).not.toBeDisabled());
    expect(screen.queryByTestId('own-picture-remove')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByText('AE')).toBeTruthy();
  });

  it('blocks creating a second card after a failed contacts load even after remount', async () => {
    const createContact = vi.fn();
    const client = makeClient({
      getAllContacts: vi.fn(async () => { throw new Error('network'); }),
      createContact,
    });
    seedStores(client);
    const { unmount } = renderRow();

    await waitFor(() => expect(screen.getByText('Contacts could not be loaded.')).toBeTruthy());
    expect(screen.getByTestId('own-picture-change')).toBeDisabled();
    unmount();

    // Remounting still retries and blocks create when the load fails again.
    renderRow();
    await waitFor(() => expect(screen.getByText('Contacts could not be loaded.')).toBeTruthy());
    expect(screen.getByTestId('own-picture-change')).toBeDisabled();
    expect(createContact).not.toHaveBeenCalled();
  });

  it('retries an incomplete load even after a recent successful load', async () => {
    const getAllContacts = vi.fn(async (): Promise<ContactCard[]> => []);
    const client = makeClient({ getAllContacts });
    seedStores(client);
    await useContactStore.getState().fetchContacts(client);
    getAllContacts.mockRejectedValueOnce(new Error('network'));
    await useContactStore.getState().fetchContacts(client);
    renderRow();
    await waitFor(() => expect(screen.getByTestId('own-picture-change')).toBeEnabled());
    expect(getAllContacts).toHaveBeenCalledTimes(3);
  });

  it('keeps Change and Remove disabled across unmount and remount while a write is running', async () => {
    const ownCard: ContactCard = {
      id: 'c1',
      addressBookIds: { 'book-personal': true },
      emails: { e0: { address: 'alice@example.com' } },
      media: { photo: { kind: 'photo', uri: 'data:image/png;base64,OWN', mediaType: 'image/png' } },
    };
    let finishPatch!: () => void;
    const patchContact = vi.fn(() => new Promise<void>((r) => { finishPatch = r; }));
    const client = makeClient({
      getAllContacts: vi.fn(async () => [ownCard]),
      getContactWithState: vi.fn(async () => ({ card: structuredClone(ownCard), state: 's1' })),
      patchContact,
    });
    seedStores(client);

    const { unmount } = renderRow();
    await waitFor(() => expect(screen.getByTestId('own-picture-remove')).not.toBeDisabled());
    fireEvent.click(screen.getByTestId('own-picture-remove'));
    await waitFor(() => expect(patchContact).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('own-picture-change')).toBeDisabled();
    expect(screen.getByTestId('own-picture-remove')).toBeDisabled();

    // Leave and reopen the page while the request is still in flight.
    unmount();
    renderRow();
    expect(screen.getByTestId('own-picture-change')).toBeDisabled();
    expect(screen.getByTestId('own-picture-remove')).toBeDisabled();

    finishPatch();
    await waitFor(() => expect(screen.getByTestId('own-picture-change')).not.toBeDisabled());
    expect(screen.queryByTestId('own-picture-remove')).toBeNull();
  });

  it('stops a selection when the login changes while processing the image', async () => {
    const card: ContactCard = {
      id: 'c1',
      addressBookIds: { 'book-personal': true },
      emails: { e0: { address: 'alice@example.com' } },
    };
    const client = makeClient({
      getAllContacts: async () => [card],
      getContactWithState: async () => ({ card, state: 's1' }),
    });
    seedStores(client);
    const { unmount } = renderRow();
    await waitFor(() => expect(screen.getByTestId('own-picture-change')).toBeEnabled());

    let finish!: () => void;
    vi.mocked(processImageFile).mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ uri: 'data:image/jpeg;base64,NEWPHOTO', mediaType: 'image/jpeg' });
    }));
    const file = new File(['hi'], 'photo.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByTestId('own-picture-input'), { target: { files: [file] } });
    unmount();
    bumpStoreEpoch();
    seedStores(makeClient());
    await act(async () => finish());
    expect(client.patchContact).not.toHaveBeenCalled();
  });

  it('moves focus to Change after Remove succeeds', async () => {
    const ownCard: ContactCard = {
      id: 'c1',
      addressBookIds: { 'book-personal': true },
      emails: { e0: { address: 'alice@example.com' } },
      media: { photo: { kind: 'photo', uri: 'data:image/png;base64,OWN', mediaType: 'image/png' } },
    };
    const client = makeClient({
      getAllContacts: vi.fn(async () => [ownCard]),
      getContactWithState: vi.fn(async () => ({ card: structuredClone(ownCard), state: 's1' })),
      patchContact: vi.fn(async () => {}),
    });
    seedStores(client);
    renderRow();

    const removeBtn = await screen.findByRole('button', { name: 'Remove picture' });
    removeBtn.focus();
    fireEvent.click(removeBtn);

    const changeBtn = screen.getByRole('button', { name: 'Change picture' });
    await waitFor(() => expect(document.activeElement).toBe(changeBtn));
  });

  it('does not offer a picture when the contacts account is a team mailbox', async () => {
    seedStores(makeClient({
      getAccountInfo: () => ({
        name: 'team@example.com', isPersonal: false, isReadOnly: false, accountCapabilities: {},
      }),
    }));
    renderRow();
    await waitFor(() => expect(screen.queryByText('Loading contacts…')).toBeNull());
    expect(screen.getByTestId('own-picture-change')).toBeDisabled();
  });

  it('disables and explains when no writable personal address book exists or when offline', async () => {
    const roBook: AddressBook = { ...personalBook, myRights: { mayRead: true, mayWrite: false, mayDelete: false, mayShare: false } };
    const sharedWritable: AddressBook = { ...personalBook, id: 'book-shared', isShared: true, isDefault: false, accountId: 'acc-shared' };
    seedStores(makeClient({ getAllAddressBooks: vi.fn(async () => [roBook, sharedWritable]), getAllContacts: vi.fn(async () => []) }));
    const { unmount } = renderRow();

    await waitFor(() => expect(screen.getByText('No writable personal address book.')).toBeTruthy());
    expect(screen.getByTestId('own-picture-change')).toBeDisabled();
    unmount();

    mockOffline = true;
    seedStores(makeClient());
    renderRow();
    expect(screen.getByText('Unavailable while offline.')).toBeTruthy();
    expect(screen.getByTestId('own-picture-change')).toBeDisabled();
  });

  it('rejects non-image and oversized files with an alert', async () => {
    const client = makeClient({ getAllContacts: vi.fn(async () => []) });
    seedStores(client);
    renderRow();
    await waitFor(() => expect(screen.getByTestId('own-picture-change')).not.toBeDisabled());

    const input = screen.getByTestId('own-picture-input');
    fireEvent.change(input, { target: { files: [new File(['hi'], 'doc.txt', { type: 'text/plain' })] } });
    expect(screen.getByText(en.contacts.form.photo_invalid)).toBeTruthy();

    const big = new File([new Uint8Array(11 * 1024 * 1024)], 'big.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [big] } });
    expect(screen.getByText(en.contacts.form.photo_too_large)).toBeTruthy();
  });
});
