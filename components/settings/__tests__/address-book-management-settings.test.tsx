import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressBook, ContactCard } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useContactStore } from '@/stores/contact-store';
import { AddressBookManagementSettings } from '../address-book-management-settings';

// Settings > Contacts: an address book can be deleted here as in the
// Contacts sidebar (after a question in its row), and a category can be deleted,
// with Undo.

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast }));
vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const rights = { mayRead: true, mayWrite: true, mayShare: true, mayDelete: true };
const book = (id: string, extra: Partial<AddressBook> = {}) =>
  ({ id, name: id === 'home' ? 'Home' : 'Club', isDefault: false, isShared: false, myRights: rights, shareWith: null, ...extra }) as unknown as AddressBook;
const contact = (id: string, keywords: Record<string, boolean>) =>
  ({ id, kind: 'individual', keywords, addressBookIds: { home: true } }) as unknown as ContactCard;

const initial = { auth: useAuthStore.getState(), contacts: useContactStore.getState() };
let removeAddressBook: ReturnType<typeof vi.fn>;
let updateContact: ReturnType<typeof vi.fn>;
beforeEach(() => {
  toast.success.mockClear();
  removeAddressBook = vi.fn(async () => {});
  updateContact = vi.fn(async (_client: unknown, id: string, updates: Partial<ContactCard>) => {
    useContactStore.setState((s) => ({ contacts: s.contacts.map((c) => (c.id === id ? { ...c, ...updates } : c)) }));
    return true;
  });
  useAuthStore.setState({ client: { getAccountId: () => 'acc' } } as never);
  useContactStore.setState({
    addressBooks: [book('home', { isDefault: true }), book('club')],
    contacts: [contact('a', { friends: true }), contact('b', { friends: true, work: true }), contact('c', { work: true })],
    supportsSync: true,
    fetchAddressBooks: vi.fn(async () => {}),
    removeAddressBook,
    updateContact,
  } as never);
});
afterEach(() => {
  useAuthStore.setState(initial.auth, true);
  useContactStore.setState(initial.contacts, true);
});

describe('address books in Settings', () => {
  it('deletes an address book after asking in its row, and never the default one', async () => {
    render(<AddressBookManagementSettings />);
    // Only "Club" can go: "Home" is the default.
    const deletes = screen.getAllByRole('button', { name: 'delete' });
    expect(deletes).toHaveLength(1);

    fireEvent.click(deletes[0]);
    const question = within(screen.getByRole('group', { name: 'confirm_delete cannot_undo' }));
    expect(removeAddressBook).not.toHaveBeenCalled();
    fireEvent.click(question.getByRole('button', { name: 'delete' }));
    await waitFor(() => expect(removeAddressBook).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 'club' })));
  });
});

it('drops the rename of an address book when another account comes on screen', () => {
  useAuthStore.setState({ activeAccountId: 'login-a' });
  render(<AddressBookManagementSettings />);
  const row = screen.getByText('Club').closest('.group') as HTMLElement;
  fireEvent.click(within(row).getByRole('button', { name: 'rename' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'name_label' }), { target: { value: 'Choir' } });
  // Its address books have the same ids.
  act(() => useAuthStore.setState({ activeAccountId: 'login-b' }));
  expect(screen.queryByRole('textbox')).toBeNull();
});

describe('a new address book', () => {
  it('is named in the list, and the name stays when it could not be made', async () => {
    const createAddressBook = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValue({});
    useContactStore.setState({ createAddressBook } as never);
    render(<AddressBookManagementSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'create' }));
    const field = screen.getByRole('textbox', { name: 'create' });
    fireEvent.change(field, { target: { value: 'Choir' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(await screen.findByText('create_failed')).toBeTruthy();
    expect(field).toHaveValue('Choir');

    fireEvent.change(field, { target: { value: 'Choir 2' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('created'));
    expect(createAddressBook).toHaveBeenLastCalledWith(expect.anything(), 'Choir 2');
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  });
});

// Phone: four icons next to an address book's name left it a few letters.
// The actions are in a named ⋮ menu (right-click too), as for calendars.
describe('address book row menu', () => {
  it('offers the row actions from a named ⋮ menu, Delete last and only where it applies', async () => {
    render(<AddressBookManagementSettings />);
    const more = screen.getAllByRole('button', { name: 'row_actions' });
    expect(more).toHaveLength(2);

    fireEvent.click(more[1]); // Club, not the default book
    const menu = await screen.findByRole('menu');
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent);
    expect(items).toEqual(['rename', 'set_default', 'share', 'delete']);

    fireEvent.click(screen.getByRole('menuitem', { name: 'delete' }));
    expect(await screen.findByRole('group', { name: 'confirm_delete cannot_undo' })).toBeTruthy();
  });

  it('hides the row icons on a phone, where the menu is', () => {
    render(<AddressBookManagementSettings />);
    const group = screen.getAllByRole('button', { name: 'rename' })[0].parentElement as HTMLElement;
    expect(group.className).toMatch(/(^| )hidden( |$)/);
    expect(group.className).toContain('@lg:flex');
  });
});

describe('categories in Settings', () => {
  it('deletes a category from its contacts, and Undo puts it back on the same ones', async () => {
    render(<AddressBookManagementSettings />);
    fireEvent.click(screen.getAllByRole('button', { name: 'delete_category' })[0]); // "friends" sorts first

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('category_deleted', expect.anything()));
    const keywords = () => Object.fromEntries(useContactStore.getState().contacts.map((c) => [c.id, c.keywords]));
    expect(keywords()).toEqual({ a: {}, b: { work: true }, c: { work: true } });

    (toast.success.mock.calls[0][1] as { action: { onClick: () => void } }).action.onClick();
    await waitFor(() => expect(keywords()).toEqual({ a: { friends: true }, b: { work: true, friends: true }, c: { work: true } }));
  });

  it('says a category rename failed when some contacts kept the old name', async () => {
    toast.error.mockClear();
    const renameKeyword = vi.fn(async () => ({ renamed: ['a'], notRenamed: ['b'] }));
    useContactStore.setState({ renameKeyword } as never);
    render(<AddressBookManagementSettings />);
    fireEvent.click(screen.getAllByTitle('rename_category')[0]); // "friends" sorts first
    const field = screen.getByDisplayValue('friends');
    fireEvent.change(field, { target: { value: 'pals' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('category_rename_failed'));
    expect(renameKeyword).toHaveBeenCalledWith(expect.anything(), 'friends', 'pals');
    expect(toast.success).not.toHaveBeenCalledWith('category_renamed');
  });
});
