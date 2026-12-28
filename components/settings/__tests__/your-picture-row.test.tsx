import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_CONTACT_PHOTO_BYTES } from '@/components/contacts/contact-photo-file';
import type { AddressBook, ContactCard } from '@/lib/jmap/types';

const processImageFile = vi.hoisted(() => vi.fn());
vi.mock('@/components/contacts/contact-photo-file', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/contacts/contact-photo-file')>()),
  processImageFile,
}));

const connection = vi.hoisted(() => ({ offline: false, canChangeMail: true }));
vi.mock('@/hooks/use-connection-state', () => ({
  useConnectionState: () => connection,
}));

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const { YourPictureRow } = await import('../your-picture-row');
const { useAuthStore } = await import('@/stores/auth-store');
const { useAccountStore } = await import('@/stores/account-store');
const { useContactStore } = await import('@/stores/contact-store');
const { useIdentityStore } = await import('@/stores/identity-store');
const { usePolicyStore } = await import('@/stores/policy-store');
const { DEFAULT_POLICY } = await import('@/lib/admin/types');

const PHOTO = 'data:image/jpeg;base64,SCALED';
const personalBook: AddressBook = {
  id: 'ab-1',
  name: 'Personal',
  isDefault: true,
  isShared: false,
  myRights: { mayRead: true, mayWrite: true, mayDelete: true },
};

const updateContact = vi.fn();
const createContact = vi.fn();
const getContact = vi.fn();
const getAllContacts = vi.fn();
const getAllAddressBooks = vi.fn();

function makeClient(supportsContacts = true) {
  return {
    supportsContacts: () => supportsContacts,
    supportsContactBlobMedia: () => false,
    getContactsAccountId: () => 'acc-jmap',
    getServerUrl: () => 'https://mail.example',
    updateContact,
    createContact,
    getContact,
    getAllContacts,
    getAllAddressBooks,
  };
}

beforeEach(() => {
  connection.offline = false;
  processImageFile.mockReset().mockResolvedValue({ uri: PHOTO, mediaType: 'image/jpeg' });
  updateContact.mockReset().mockResolvedValue(undefined);
  createContact.mockReset().mockImplementation(async (card: Partial<ContactCard>) => ({
    id: 'c-new',
    addressBookIds: card.addressBookIds ?? { 'ab-1': true },
    ...card,
  }));
  getContact.mockReset().mockResolvedValue(null);
  getAllContacts.mockReset().mockResolvedValue([]);
  getAllAddressBooks.mockReset().mockResolvedValue([personalBook]);

  usePolicyStore.setState({
    policy: { ...DEFAULT_POLICY, features: { ...DEFAULT_POLICY.features, contactsEnabled: true } },
    demoFeatureOverrides: {},
  });
  useAccountStore.setState({
    accounts: [{ id: 'acc-1', email: 'nora@meridianlabs.example', username: 'nora@meridianlabs.example', displayName: 'Nora Lindqvist', avatarColor: '#0d9488' } as never],
  });
  useIdentityStore.setState({
    identities: [{ id: 'id-1', name: 'Nora Lindqvist', email: 'nora@meridianlabs.example', mayDelete: false } as never],
  });
  useAuthStore.setState({
    client: makeClient(true) as never,
    activeAccountId: 'acc-1',
    username: 'nora@meridianlabs.example',
    primaryIdentity: { id: 'id-1', name: 'Nora Lindqvist', email: 'nora@meridianlabs.example' } as never,
  });
  useContactStore.setState({
    contacts: [],
    addressBooks: [personalBook],
    contactsLoaded: true,
    supportsSync: true,
    error: null,
  });
});

afterEach(() => {
  useContactStore.setState({ contacts: [], addressBooks: [], contactsLoaded: false, error: null });
  useAccountStore.setState({ accounts: [] });
});

describe('YourPictureRow', () => {
  it('hides when the server has no contacts capability or the policy disables contacts', () => {
    useAuthStore.setState({ client: makeClient(false) as never });
    const noCap = render(<YourPictureRow />);
    expect(noCap.container.firstChild).toBeNull();
    noCap.unmount();

    useAuthStore.setState({ client: makeClient(true) as never });
    usePolicyStore.setState({
      policy: { ...DEFAULT_POLICY, features: { ...DEFAULT_POLICY.features, contactsEnabled: false } },
    });
    const policyOff = render(<YourPictureRow />);
    expect(policyOff.container.firstChild).toBeNull();
  });

  it('creates an own contact card when picking a valid picture and no own card exists', async () => {
    render(<YourPictureRow />);
    expect(screen.queryByTestId('own-picture-remove')).toBeNull();

    const input = screen.getByTestId('own-picture-input') as HTMLInputElement;
    const file = new File(['img'], 'me.png', { type: 'image/png' });
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
    });

    expect(processImageFile).toHaveBeenCalledWith(file);
    expect(createContact).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('own-picture-remove')).not.toBeNull();
  });

  it('rejects oversized and broken image files without saving', async () => {
    render(<YourPictureRow />);
    const input = screen.getByTestId('own-picture-input') as HTMLInputElement;

    const huge = new File(['x'], 'huge.jpg', { type: 'image/jpeg' });
    Object.defineProperty(huge, 'size', { value: MAX_CONTACT_PHOTO_BYTES + 1 });
    await act(async () => {
      fireEvent.change(input, { target: { files: [huge] } });
    });
    expect(screen.getByRole('alert').textContent).toBe('photo_too_large');
    expect(createContact).not.toHaveBeenCalled();

    processImageFile.mockRejectedValueOnce(new Error('invalid-image'));
    const broken = new File(['not-an-image'], 'broken.jpg', { type: 'image/jpeg' });
    await act(async () => {
      fireEvent.change(input, { target: { files: [broken] } });
    });
    expect(screen.getByRole('alert').textContent).toBe('photo_invalid');
    expect(createContact).not.toHaveBeenCalled();
  });

  it('removes the photo from an existing own card and leaves the card', async () => {
    const existing: ContactCard = {
      id: 'c-1',
      addressBookIds: { 'ab-1': true },
      name: { full: 'Nora Lindqvist' },
      emails: { e0: { address: 'nora@meridianlabs.example' } },
      media: { photo: { kind: 'photo', uri: PHOTO, mediaType: 'image/jpeg' } },
    };
    useContactStore.setState({ contacts: [existing] });
    getContact.mockResolvedValue(existing);

    render(<YourPictureRow />);
    await act(async () => {
      fireEvent.click(screen.getByTestId('own-picture-remove'));
    });

    expect(updateContact).toHaveBeenCalledWith('c-1', { media: null }, undefined);
    expect(useContactStore.getState().contacts.some((c) => c.id === 'c-1')).toBe(true);
    expect(screen.queryByTestId('own-picture-remove')).toBeNull();
  });

  it('explains why and disables Change when no address book is writable', () => {
    useContactStore.setState({
      addressBooks: [{ ...personalBook, myRights: { mayRead: true, mayWrite: false, mayDelete: false } }],
    });
    render(<YourPictureRow />);
    expect((screen.getByTestId('own-picture-change') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('not_writable')).not.toBeNull();
  });

  it('disables Change and Remove while offline', () => {
    connection.offline = true;
    useContactStore.setState({
      contacts: [{
        id: 'c-1',
        addressBookIds: { 'ab-1': true },
        emails: { e0: { address: 'nora@meridianlabs.example' } },
        media: { photo: { kind: 'photo', uri: PHOTO, mediaType: 'image/jpeg' } },
      }],
    });
    render(<YourPictureRow />);
    expect((screen.getByTestId('own-picture-change') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('own-picture-remove') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('offline')).not.toBeNull();
  });

  it('loads contacts before enabling Change when contacts are not loaded yet', async () => {
    let resolveContacts!: (cards: ContactCard[]) => void;
    getAllContacts.mockReturnValue(new Promise<ContactCard[]>((r) => { resolveContacts = r; }));
    useContactStore.setState({ contacts: [], addressBooks: [], contactsLoaded: false });

    render(<YourPictureRow />);
    expect((screen.getByTestId('own-picture-change') as HTMLButtonElement).disabled).toBe(true);

    await act(async () => { resolveContacts([]); });
    await waitFor(() => expect((screen.getByTestId('own-picture-change') as HTMLButtonElement).disabled).toBe(false));
  });
});
