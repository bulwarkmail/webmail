import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ContactCard } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { BulwarkDesktopBridge } from '@/lib/desktop/types';
import type { DirectoryStatus } from '@/stores/contact-store';

// The whole Contacts app in local mode (no JMAP client): the stores hold the
// contacts, and the shell around it is stubbed out.

vi.mock('next/navigation', async () => (await import('./helpers/page-mocks')).contactsRoute());
vi.mock('@/components/contacts/contact-activity', () => ({ ContactActivity: () => null }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => <nav data-testid="rail" /> }));
vi.mock('@/components/layout/sidebar-apps-modal', () => ({ SidebarAppsModal: () => null }));
vi.mock('@/components/layout/inline-app-view', () => ({ InlineAppView: () => null }));
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/plugins/app-top-banner-slot', () => ({ AppTopBannerSlot: () => null }));
vi.mock('@/hooks/use-sidebar-apps', async () => (await import('./helpers/page-mocks')).noSidebarApps());

import { ContactsApp } from '../contacts-app';
import { useRegisteredCommandGroups, type CommandGroup } from '@/lib/command-registry';

/** The palette's command groups as the palette would read them now. */
function getRegisteredGroups(): CommandGroup[] {
  let groups: CommandGroup[] = [];
  function Probe() {
    groups = useRegisteredCommandGroups();
    return null;
  }
  const { unmount } = render(<Probe />);
  unmount();
  return groups;
}
import { useAuthStore } from '@/stores/auth-store';
import { useContactStore } from '@/stores/contact-store';
import { useToastStore } from '@/stores/toast-store';
import { useNotificationCenterStore } from '@/stores/notification-center-store';
import { onPageNavigation } from '@/lib/plugin-sandbox/page-navigation';
import { useSettingsStore } from '@/stores/settings-store';
import { usePrintStore } from '@/stores/print-store';
import { requestAppCommand } from '@/lib/app-commands';
import { resetDesktopCommands, runDesktopCommand } from '@/lib/desktop/commands';

export const alice: ContactCard = {
  id: 'c-alice',
  addressBookIds: {},
  name: { components: [{ kind: 'given', value: 'Alice' }, { kind: 'surname', value: 'Smith' }], isOrdered: true },
  emails: { e0: { address: 'alice@example.com' } },
};
export const bob: ContactCard = {
  id: 'c-bob',
  addressBookIds: {},
  name: { components: [{ kind: 'given', value: 'Bob' }, { kind: 'surname', value: 'Jones' }], isOrdered: true },
  emails: { e0: { address: 'bob@example.com' } },
};

// Only asked whether the server has a directory; supportsSync stays false.
const FAKE_CLIENT = {
  supportsPrincipals: () => false,
} as unknown as IJMAPClient;

export function renderContacts(contacts: ContactCard[] = [alice, bob]) {
  act(() => {
    useAuthStore.setState({ isAuthenticated: true, client: FAKE_CLIENT, isLoading: false });
    useContactStore.setState({
      contacts,
      addressBooks: [],
      selectedContactId: null,
      selectedContactIds: new Set(),
      searchQuery: '',
      supportsSync: false,
      contactsLoaded: true,
    });
  });
  return render(<ContactsApp />);
}

/** Presses Undo on "Changes discarded". */
function undoDiscard() {
  const shown = useToastStore.getState().toasts.find((t) => t.title === 'discard.done');
  expect(shown).toBeTruthy();
  act(() => { shown!.action!.onClick(); });
}

/** The categories drawer of a narrow window (jsdom matches no media query). */
function drawer() {
  return screen.getByTestId('contacts-sidebar-drawer');
}

/** What isn't among the daily entries of a right-click menu. */
const openMoreActions = () => { fireEvent.click(screen.getByTestId('ctx-more')); };

describe('ContactsApp', () => {
  beforeEach(() => {
    localStorage.clear();
    act(() => { useToastStore.setState({ toasts: [] }); });
  });

  it('takes the contacts of the sign-in when it opens, instead of loading them again', () => {
    const { fetchContacts } = useContactStore.getState();
    const asked = vi.fn<typeof fetchContacts>(async () => {});
    useContactStore.setState({ fetchContacts: asked });
    onTestFinished(() => { useContactStore.setState({ fetchContacts }); });
    renderContacts();
    act(() => useContactStore.setState({ supportsSync: true }));
    expect(asked).toHaveBeenCalledExactlyOnceWith(FAKE_CLIENT, { unlessJustLoaded: true });
  });

  it("takes the closed drawer out of reach, so it can't cover the nav rail or catch Tab", () => {
    renderContacts();
    expect(drawer()).toHaveAttribute('inert');

    fireEvent.click(screen.getAllByRole('button', { name: 'open_categories' })[0]);
    expect(drawer()).not.toHaveAttribute('inert');
    expect(within(drawer()).getByText('tabs.all')).toBeInTheDocument();
  });

  it('takes the focus into the drawer, keeps Tab there and gives it back to the menu button on Escape', () => {
    renderContacts();
    const menu = screen.getAllByRole('button', { name: 'open_categories' })[0];
    menu.focus();
    fireEvent.click(menu);
    // The category on screen.
    const current = within(drawer()).getByRole('button', { name: /tabs\.all/ });
    expect(document.activeElement).toBe(current);
    const stops = Array.from(drawer().querySelectorAll<HTMLElement>('button:not(:disabled)'));
    stops.at(-1)!.focus();
    fireEvent.keyDown(stops.at(-1)!, { key: 'Tab' });
    expect(document.activeElement).toBe(stops[0]);

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(drawer()).toHaveAttribute('inert');
    expect(document.activeElement).toBe(menu);
  });

  it('dims the whole window behind the drawer and closes it on a click there, back to the menu button', () => {
    renderContacts();
    const menu = screen.getAllByRole('button', { name: 'open_categories' })[0];
    menu.focus();
    fireEvent.click(menu);
    const scrim = screen.getByTestId('drawer-scrim');
    // A press on the scrim drops the focus to the page.
    (document.activeElement as HTMLElement).blur();
    fireEvent.click(scrim);
    expect(drawer()).toHaveAttribute('inert');
    expect(screen.queryByTestId('drawer-scrim')).toBeNull();
    expect(document.activeElement).toBe(menu);
  });

  it("closes the drawer when something in it is picked, so it doesn't stay over the form", () => {
    renderContacts();
    fireEvent.click(screen.getAllByRole('button', { name: 'open_categories' })[0]);
    expect(drawer()).not.toHaveAttribute('inert');

    // The header's "+" menu, then "New contact".
    fireEvent.click(within(drawer()).getByRole('button', { name: 'new' }));
    fireEvent.click(screen.getByText('create_new'));
    expect(drawer()).toHaveAttribute('inert');
  });

  it('closes a contact form with changes at once, and Undo opens it again with everything typed', async () => {
    renderContacts();
    fireEvent.click(screen.getByText('Alice Smith'));
    fireEvent.click(screen.getByRole('button', { name: /detail.edit|edit/ }));
    fireEvent.change(screen.getByPlaceholderText('surname'), { target: { value: 'Marie' } });

    fireEvent.click(screen.getByText('Bob Jones'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByPlaceholderText('surname')).toBeNull();
    expect(useContactStore.getState().selectedContactId).toBe('c-bob');

    undoDiscard();
    expect(await screen.findByPlaceholderText('surname')).toHaveValue('Marie');
    expect(useContactStore.getState().selectedContactId).toBe('c-alice');
    // Only what was changed is saved, as if the form had stayed open.
    const updateLocalContact = vi.fn(async () => true);
    const real = useContactStore.getState().updateLocalContact;
    act(() => { useContactStore.setState({ updateLocalContact } as never); });
    onTestFinished(() => { act(() => { useContactStore.setState({ updateLocalContact: real }); }); });
    fireEvent.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(() => expect(updateLocalContact).toHaveBeenCalledOnce());
    const [id, data] = updateLocalContact.mock.calls[0] as unknown as [string, object];
    expect(id).toBe('c-alice');
    expect(Object.keys(data)).toEqual(['name']);
  });

  it('starts an empty form when a new contact follows on one with input', () => {
    renderContacts();
    const newContact = () => fireEvent.click(screen.getByRole('button', { name: 'new' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'open_categories' })[0]);
    newContact();
    fireEvent.click(screen.getByText('create_new'));
    fireEvent.change(screen.getByPlaceholderText('surname'), { target: { value: 'Marie' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'open_categories' })[0]);
    newContact();
    fireEvent.click(screen.getByText('create_new'));
    expect(screen.getByPlaceholderText('surname')).toHaveValue('');
    undoDiscard();
    expect(screen.getByPlaceholderText('surname')).toHaveValue('Marie');
  });

  it('puts a new group back with its name and members', async () => {
    renderContacts();
    fireEvent.contextMenu(screen.getByText('Alice Smith'));
    fireEvent.click(screen.getByText('contacts_add_to_group'));
    fireEvent.change(screen.getByLabelText('groups.name_label'), { target: { value: 'Team' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.cancel' }));
    expect(screen.queryByLabelText('groups.name_label')).toBeNull();
    undoDiscard();
    expect(await screen.findByLabelText('groups.name_label')).toHaveValue('Team');
    expect(screen.getByText('groups.members_label (1)')).toBeInTheDocument();
  });

  it('adds the open contact to the selection on Ctrl+click, as Files does', () => {
    renderContacts();
    fireEvent.click(screen.getByText('Alice Smith'));
    fireEvent.click(screen.getByText('Bob Jones'), { ctrlKey: true });
    expect([...useContactStore.getState().selectedContactIds].sort()).toEqual(['c-alice', 'c-bob']);
  });

  it('selects from the open contact on Shift+click', () => {
    const carol: ContactCard = { ...bob, id: 'c-carol', name: { full: 'Carol King' }, emails: { e0: { address: 'carol@example.com' } } };
    renderContacts([alice, bob, carol]);
    fireEvent.click(screen.getByText('Bob Jones'));
    fireEvent.click(screen.getByText('Carol King'), { shiftKey: true });
    expect([...useContactStore.getState().selectedContactIds].sort()).toEqual(['c-bob', 'c-carol']);
  });

  it('keeps the input when the page is left, and Undo goes back to Contacts with it', async () => {
    const went: string[] = [];
    const stop = onPageNavigation((href) => { went.push(href); });
    onTestFinished(stop);
    const { unmount } = renderContacts();
    fireEvent.click(screen.getByText('Alice Smith'));
    fireEvent.click(screen.getByRole('button', { name: /detail.edit|edit/ }));
    fireEvent.change(screen.getByPlaceholderText('surname'), { target: { value: 'Marie' } });
    unmount();
    undoDiscard();
    expect(went).toEqual(['/contacts']);
    renderContacts();
    expect(await screen.findByPlaceholderText('surname')).toHaveValue('Marie');
  });

  it('takes Undo after an account switch back to the account the form was filled in for', async () => {
    const switchAccount = vi.fn(async (id: string) => { useAuthStore.setState({ activeAccountId: id }); });
    act(() => { useAuthStore.setState({ activeAccountId: 'login-a', switchAccount } as never); });
    onTestFinished(() => { act(() => { useAuthStore.setState({ activeAccountId: null }); }); });
    renderContacts();
    fireEvent.click(screen.getByText('Alice Smith'));
    fireEvent.click(screen.getByRole('button', { name: /detail.edit|edit/ }));
    fireEvent.change(screen.getByPlaceholderText('surname'), { target: { value: 'Marie' } });

    act(() => { useAuthStore.setState({ activeAccountId: 'login-b' }); });
    expect(screen.queryByPlaceholderText('surname')).toBeNull();
    undoDiscard();
    await waitFor(() => expect(switchAccount).toHaveBeenCalledWith('login-a'));
    expect(await screen.findByPlaceholderText('surname')).toHaveValue('Marie');
  });

  it('leaves an untouched contact form without asking', () => {
    renderContacts();
    fireEvent.click(screen.getByText('Alice Smith'));
    fireEvent.click(screen.getByRole('button', { name: /detail.edit|edit/ }));
    fireEvent.click(screen.getByText('Bob Jones'));
    expect(useToastStore.getState().toasts).toEqual([]);
    expect(useContactStore.getState().selectedContactId).toBe('c-bob');
  });

  it('starts a new group with the contact when "Add to group" finds no group to add to', () => {
    renderContacts();
    fireEvent.contextMenu(screen.getByText('Alice Smith'));
    fireEvent.click(screen.getByText('contacts_add_to_group'));
    expect(screen.getByText('groups.members_label (1)')).toBeInTheDocument();
  });

  it('says a group was created, not a contact', async () => {
    renderContacts();
    const createGroup = vi.fn(async () => {});
    const realCreate = useContactStore.getState().createGroup;
    act(() => { useContactStore.setState({ createGroup } as never); });
    try {
      fireEvent.contextMenu(screen.getByText('Alice Smith'));
      fireEvent.click(screen.getByText('contacts_add_to_group'));
      fireEvent.change(screen.getByLabelText('groups.name_label'), { target: { value: 'Team' } });
      fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
      await waitFor(() => expect(createGroup).toHaveBeenCalled());
      await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.title).toBe('groups.created'));
    } finally {
      act(() => { useContactStore.setState({ createGroup: realCreate }); });
    }
  });

  it('offers a new group, with the selection in it, next to the existing groups', () => {
    const team: ContactCard = { id: 'g-team', kind: 'group', addressBookIds: {}, name: { full: 'Team' }, members: {} };
    renderContacts([alice, bob, team]);
    fireEvent.contextMenu(screen.getByText('Bob Jones'));
    fireEvent.click(screen.getByText('contacts_add_to_group'));
    fireEvent.click(screen.getByText('bulk.new_group'));
    expect(screen.getByText('groups.members_label (1)')).toBeInTheDocument();
  });

  it('offers no Edit, Move or Delete for a contact in an address book shared read-only', () => {
    const shared = { ...alice, addressBookIds: { 'ab-shared': true } };
    renderContacts([shared, bob]);
    act(() => {
      useContactStore.setState({ addressBooks: [{ id: 'ab-shared', name: 'Team', myRights: { mayRead: true, mayWrite: false } }] as never });
    });
    fireEvent.contextMenu(screen.getByText('Alice Smith'));
    expect(screen.queryByRole('menuitem', { name: 'context_menu.edit' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /context_menu.delete/ })).toBeNull();
    openMoreActions();
    expect(screen.getByRole('menuitem', { name: 'context_menu.export_vcard' })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

    fireEvent.contextMenu(screen.getByText('Bob Jones'));
    expect(screen.getByRole('menuitem', { name: 'context_menu.edit' })).toBeInTheDocument();
  });

  it('imports in a real dialog that Escape closes', () => {
    renderContacts();
    fireEvent.click(screen.getAllByRole('button', { name: 'open_categories' })[0]);
    fireEvent.click(within(drawer()).getByRole('button', { name: 'new' }));
    fireEvent.click(screen.getByText('import_menu'));
    const dialog = screen.getByRole('dialog', { name: 'import.title' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'import.title' })).toBeNull();
  });

  it('deletes a category without asking and brings it back on Undo', async () => {
    const tagged = { ...alice, keywords: { Friends: true } };
    renderContacts([tagged, bob]);
    fireEvent.click(screen.getAllByRole('button', { name: 'open_categories' })[0]);
    fireEvent.click(within(drawer()).getByRole('button', { name: 'row_actions' }));
    fireEvent.click(screen.getByText('delete_category'));

    await waitFor(() => expect(useContactStore.getState().contacts.find((c) => c.id === 'c-alice')?.keywords?.Friends).toBeUndefined());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const toastState = useToastStore.getState().toasts.at(-1)!;
    expect(toastState.title).toBe('category_deleted');
    await act(async () => { toastState.action!.onClick(); });
    await waitFor(() => expect(useContactStore.getState().contacts.find((c) => c.id === 'c-alice')?.keywords?.Friends).toBe(true));
  });

  it('says a category rename failed when some contacts kept the old name', async () => {
    const tagged = { ...alice, keywords: { Friends: true } };
    renderContacts([tagged, { ...bob, keywords: { Friends: true } }]);
    const realRename = useContactStore.getState().renameKeyword;
    const renameKeyword = vi.fn(async () => ({ renamed: ['c-alice'], notRenamed: ['c-bob'] }));
    act(() => { useContactStore.setState({ renameKeyword }); });
    onTestFinished(() => {
      act(() => {
        useContactStore.setState({ renameKeyword: realRename });
        useToastStore.setState({ toasts: [] });
        // The error toast is kept in the notification center: the next phone header would count it.
        useNotificationCenterStore.getState().clear();
      });
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'open_categories' })[0]);
    fireEvent.click(within(drawer()).getByRole('button', { name: 'row_actions' }));
    fireEvent.click(screen.getByText('rename_category'));
    const field = screen.getByDisplayValue('Friends');
    fireEvent.change(field, { target: { value: 'Pals' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    await waitFor(() => expect(renameKeyword).toHaveBeenCalledWith(null, 'Friends', 'Pals'));
    await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.title).toBe('category_rename_failed'));
    expect(useToastStore.getState().toasts.some((toast) => toast.title === 'category_renamed')).toBe(false);
  });

  it('refuses to rename a category to one that exists, which would merge the two', () => {
    renderContacts([{ ...alice, keywords: { Friends: true } }, { ...bob, keywords: { Work: true } }]);
    const renameKeyword = vi.fn(async () => ({ renamed: [], notRenamed: [] }));
    const real = useContactStore.getState().renameKeyword;
    act(() => { useContactStore.setState({ renameKeyword }); });
    onTestFinished(() => { act(() => { useContactStore.setState({ renameKeyword: real }); }); });
    fireEvent.click(screen.getAllByRole('button', { name: 'open_categories' })[0]);
    fireEvent.click(within(drawer()).getAllByRole('button', { name: 'row_actions' })[0]);
    fireEvent.click(screen.getByText('rename_category'));
    const field = screen.getByDisplayValue('Friends');
    fireEvent.change(field, { target: { value: 'work' } });
    expect(within(drawer()).getByRole('alert')).toHaveTextContent('category_taken');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(renameKeyword).not.toHaveBeenCalled();
  });

  it('names a new address book in the drawer, also when it is asked for from elsewhere', async () => {
    renderContacts();
    const createAddressBook = vi.fn(async () => { throw new Error('no'); });
    const real = useContactStore.getState().createAddressBook;
    act(() => { useContactStore.setState({ createAddressBook } as never); });
    onTestFinished(() => { act(() => { useContactStore.setState({ createAddressBook: real }); }); });
    const command = getRegisteredGroups().flatMap((g) => g.commands).find((c) => c.id === 'new-address-book')!;
    act(() => { void command.run(); });
    const field = await within(drawer()).findByRole('textbox', { name: 'address_books.create' });
    expect(drawer()).not.toHaveAttribute('inert');
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: 'Club' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    // It stays, with what was typed and why it couldn't be made.
    expect(await within(drawer()).findByRole('alert')).toHaveTextContent('address_books.create_failed');
    expect(field).toHaveValue('Club');
    expect(createAddressBook).toHaveBeenCalledWith(FAKE_CLIENT, 'Club');
  });

  it('has a create button on the phone, as Mail and Files do', () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...matchMedia(query), matches: query.includes('width <') })) as typeof window.matchMedia;
    try {
      renderContacts();
      fireEvent.click(screen.getByRole('button', { name: 'create_new' }));
      expect(screen.getByPlaceholderText('surname')).toBeInTheDocument();
    } finally {
      window.matchMedia = matchMedia;
    }
  });

  it('prints the list in its own order and search from a phone with a form open', () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...matchMedia(query), matches: query.includes('width <') })) as typeof window.matchMedia;
    useSettingsStore.setState({ sortContactsByLastName: true, groupContactsByLetter: true });
    try {
      renderContacts([alice, bob, { ...alice, id: 'c-zoe', name: { full: 'Zoe' }, emails: {} }]);
      act(() => useContactStore.setState({ searchQuery: 'example.com' }));
      fireEvent.click(screen.getByRole('button', { name: 'create_new' }));
      act(() => usePrintStore.setState({ printing: true, target: null }));
      expect([...document.querySelectorAll('.pr-contact-name')].map((el) => el.textContent)).toEqual(['Bob Jones', 'Alice Smith']);
      expect([...document.querySelectorAll('.pr-letter')].map((el) => el.textContent)).toEqual(['J', 'S']);
    } finally {
      act(() => usePrintStore.setState({ printing: false, target: null }));
      useSettingsStore.getState().resetToDefaults();
      window.matchMedia = matchMedia;
    }
  });

  it('shows all contacts after the chosen group was deleted from its page', async () => {
    const team: ContactCard = { id: 'g-team', kind: 'group', addressBookIds: {}, name: { full: 'Team' }, members: { 'c-alice': true } };
    renderContacts([alice, bob, team]);
    fireEvent.click(screen.getAllByRole('button', { name: 'open_categories' })[0]);
    fireEvent.click(within(drawer()).getByText('Team'));
    expect(screen.queryByText('Bob Jones')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'detail.more_actions' })[0]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'groups.delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'form.delete' }));
    await waitFor(() => expect(screen.getByText('Bob Jones')).toBeInTheDocument());
  });

  it('shows a new contact once it is saved, instead of an empty pane', async () => {
    renderContacts();
    fireEvent.click(screen.getAllByRole('button', { name: 'open_categories' })[0]);
    fireEvent.click(within(drawer()).getByRole('button', { name: 'new' }));
    fireEvent.click(screen.getByText('create_new'));
    fireEvent.change(screen.getByPlaceholderText('given_name'), { target: { value: 'Zed' } });
    fireEvent.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Zed' })).toBeInTheDocument());
  });

  it('copies a contact into the new-contact form and saves the copy in the same groups (#2066)', async () => {
    const office: ContactCard = { ...alice, uid: 'urn:uuid:alice', organizations: { o0: { name: 'Example Ltd' } } };
    const team: ContactCard = { id: 'g-team', kind: 'group', addressBookIds: {}, name: { full: 'Team' }, members: { 'urn:uuid:alice': true } };
    renderContacts([office, bob, team]);
    fireEvent.contextMenu(screen.getByText('Alice Smith'));
    openMoreActions();
    fireEvent.click(screen.getByRole('menuitem', { name: 'context_menu.copy_to_new' }));
    // Nothing is saved until the form is.
    expect(screen.getByRole('heading', { name: 'create_title' })).toBeInTheDocument();
    expect(useContactStore.getState().contacts).toHaveLength(3);

    fireEvent.change(screen.getByPlaceholderText('given_name'), { target: { value: 'Carol' } });
    fireEvent.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Carol Smith' })).toBeInTheDocument());

    const contacts = useContactStore.getState().contacts;
    const copy = contacts.at(-1)!;
    expect(copy.id).not.toBe('c-alice');
    expect(Object.values(copy.organizations ?? {}).map((o) => o.name)).toEqual(['Example Ltd']);
    expect(Object.values(copy.emails ?? {}).map((e) => e.address)).toEqual(['alice@example.com']);
    expect(contacts.find((c) => c.id === 'g-team')?.members).toEqual({ 'urn:uuid:alice': true, [copy.id]: true });
    expect(contacts.find((c) => c.id === 'c-alice')).toEqual(office);
  });

  it('opens an empty form for New contact after a copy was left', () => {
    renderContacts();
    fireEvent.contextMenu(screen.getByText('Alice Smith'));
    openMoreActions();
    fireEvent.click(screen.getByRole('menuitem', { name: 'context_menu.copy_to_new' }));
    expect(screen.getByPlaceholderText('given_name')).toHaveValue('Alice');
    fireEvent.click(screen.getByText('Bob Jones'));
    const contacts = getRegisteredGroups().find((g) => g.label === 'contacts');
    act(() => { contacts!.commands.find((c) => c.id === 'new-contact')!.run(); });
    expect(screen.getByPlaceholderText('given_name')).toHaveValue('');
  });

  it('adds New contact, Import and New group to the command palette while open', () => {
    renderContacts();
    const groups = getRegisteredGroups();
    const contacts = groups.find((g) => g.label === 'contacts');
    expect(contacts?.commands.map((c) => c.label)).toEqual(expect.arrayContaining(['create_new', 'import.title', 'groups.create']));
    act(() => { contacts!.commands.find((c) => c.id === 'new-contact')!.run(); });
    expect(screen.getByPlaceholderText('surname')).toBeInTheDocument();
  });

  it('puts New group and Import in the phone header menu', () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...matchMedia(query), matches: query.includes('width <') })) as typeof window.matchMedia;
    try {
      renderContacts();
      fireEvent.click(screen.getByRole('button', { name: 'more' }));
      fireEvent.click(screen.getByText('import_menu'));
      expect(screen.getByRole('dialog', { name: 'import.title' })).toBeInTheDocument();
    } finally {
      window.matchMedia = matchMedia;
    }
  });

  it('says an empty address book is empty, not that the account has no contacts, and offers Import', () => {
    renderContacts([alice]);
    act(() => { useContactStore.setState({ addressBooks: [{ id: 'b2', name: 'Work', isDefault: false } as never] }); });
    fireEvent.click(screen.getAllByRole('button', { name: 'open_categories' })[0]);
    fireEvent.click(within(drawer()).getByText('Work'));
    expect(screen.getByText('empty_view_title')).toBeInTheDocument();
    expect(screen.queryByText('empty_state_title')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /import_menu/ }));
    expect(screen.getByRole('dialog', { name: 'import.title' })).toBeInTheDocument();
  });

  it("marks a message started from Contacts as the app's own, so Mail does not ask for an account", async () => {
    const { consumePendingMailto } = await import('@/lib/protocol-handlers/session');
    renderContacts();
    fireEvent.contextMenu(screen.getByText('Alice Smith'));
    fireEvent.click(screen.getByText('context_menu.send_email'));
    expect(consumePendingMailto()).toMatchObject({ to: [expect.stringContaining('alice@example.com')], inApp: true });
  });

  describe('merging duplicates (pim-14)', () => {
    const anna1: ContactCard = {
      id: 'c-anna1', uid: 'urn:uuid:anna1', addressBookIds: {}, updated: '2026-01-01T00:00:00Z',
      name: { components: [{ kind: 'given', value: 'Anna' }, { kind: 'surname', value: 'Example' }], isOrdered: true },
      emails: { e0: { address: 'anna@home.example.net' } },
      addresses: { a0: { components: [{ kind: 'name', value: 'Hauptstraße 1' }, { kind: 'locality', value: 'Berlin' }], isOrdered: true } },
    };
    const anna2: ContactCard = {
      id: 'c-anna2', uid: 'urn:uuid:anna2', addressBookIds: {}, updated: '2026-06-01T00:00:00Z',
      name: { components: [{ kind: 'given', value: 'Anna' }, { kind: 'surname', value: 'Example' }], isOrdered: true },
      emails: { e0: { address: 'anna@example.net' } },
    };
    const club: ContactCard = { id: 'g-club', kind: 'group', addressBookIds: {}, name: { full: 'Club' }, members: { 'urn:uuid:anna1': true } };
    const lastToast = () => useToastStore.getState().toasts.at(-1);

    it('merges two ticked contacts from the selection bar, keeps all their data and group, and Undo brings the other back', async () => {
      renderContacts([anna1, anna2, bob, club]);
      fireEvent.click(screen.getAllByText('Anna Example')[0]);
      fireEvent.click(screen.getAllByText('Anna Example')[1], { ctrlKey: true });
      // The list's selection bar (the selection pane on the right has the same button).
      fireEvent.click(screen.getAllByRole('button', { name: 'merge_selected' })[0]);
      const preview = await screen.findByTestId('merge-preview');
      expect(within(preview).getByText('anna@example.net')).toBeInTheDocument();
      expect(within(preview).getByText('anna@home.example.net')).toBeInTheDocument();
      // One line per address line, as the card shows it (pim-p2-14); getByText joins the lines with a space.
      expect(within(preview).getByText('Hauptstraße 1 Berlin')).toBeInTheDocument();
      expect(within(preview).getByText('Club')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'merge' }));

      await waitFor(() => expect(useContactStore.getState().contacts.map((c) => c.id)).toEqual(['c-anna2', 'c-bob', 'g-club']));
      const kept = useContactStore.getState().contacts[0];
      expect(Object.values(kept.emails ?? {}).map((e) => e.address)).toEqual(['anna@example.net', 'anna@home.example.net']);
      expect(Object.values(kept.addresses ?? {})).toEqual([anna1.addresses!.a0]);
      expect(useContactStore.getState().contacts[2].members).toEqual({ 'urn:uuid:anna2': true });
      expect(lastToast()?.title).toBe('merged');

      await act(async () => { lastToast()?.action?.onClick(); });
      await waitFor(() => expect(useContactStore.getState().contacts.map((c) => c.id).sort()).toEqual(['c-anna1', 'c-anna2', 'c-bob', 'g-club']));
      const restored = useContactStore.getState().contacts;
      expect(Object.keys(restored.find((c) => c.id === 'c-anna2')!.emails ?? {})).toEqual(['e0']);
      expect(restored.find((c) => c.id === 'g-club')?.members).toEqual({ 'urn:uuid:anna1': true });
    });

    it('lists possible duplicates over the list and merges a set from there', async () => {
      renderContacts([anna1, anna2, bob]);
      fireEvent.click(screen.getByText('possible_duplicates'));
      const view = screen.getByTestId('contact-duplicates');
      expect(within(view).getAllByText('Anna Example')).toHaveLength(2);
      expect(within(view).queryByText('Bob Jones')).toBeNull();
      fireEvent.click(within(view).getByRole('button', { name: /merge_selected/ }));
      await screen.findByTestId('merge-preview');
      fireEvent.click(screen.getByRole('button', { name: 'merge' }));
      await waitFor(() => expect(useContactStore.getState().contacts.map((c) => c.id)).toEqual(['c-anna2', 'c-bob']));
      // Nothing left to merge: the line goes away.
      await waitFor(() => expect(screen.queryByText('possible_duplicates')).toBeNull());
    });

    it('offers Merge with… instead of Duplicate, picks the other card, then merges', async () => {
      renderContacts([anna1, anna2, bob]);
      fireEvent.contextMenu(screen.getByText('Bob Jones'));
      expect(screen.queryByText('context_menu.duplicate')).toBeNull();
      openMoreActions();
      fireEvent.click(screen.getByText('merge_with'));
      const list = await screen.findByTestId('merge-pick-list');
      fireEvent.click(within(list).getAllByText('Anna Example')[0]);
      await screen.findByTestId('merge-preview');
      fireEvent.click(screen.getByRole('button', { name: 'merge' }));
      await waitFor(() => expect(useContactStore.getState().contacts).toHaveLength(2));
    });

    it('says so when the merge fails, and deletes nothing', async () => {
      renderContacts([anna1, anna2]);
      const updateLocalContact = vi.fn(async () => { throw new Error('quota'); });
      act(() => { useContactStore.setState({ updateLocalContact }); });
      fireEvent.click(screen.getByText('possible_duplicates'));
      fireEvent.click(within(screen.getByTestId('contact-duplicates')).getByRole('button', { name: /merge_selected/ }));
      await screen.findByTestId('merge-preview');
      fireEvent.click(screen.getByRole('button', { name: 'merge' }));
      await waitFor(() => expect(lastToast()?.title).toBe('merge_failed'));
      expect(useContactStore.getState().contacts).toHaveLength(2);
    });
  });

  it('leaves cards only in the Trusted Senders book out of All, Uncategorized and Possible duplicates (#2108)', () => {
    const books = [
      { id: 'ab-main', name: 'Contacts', isDefault: true },
      { id: 'ab-trusted', name: 'Trusted Senders' },
    ];
    const inMain = { ...alice, addressBookIds: { 'ab-main': true } };
    const trustedAlice: ContactCard = {
      id: 'c-trusted-alice', addressBookIds: { 'ab-trusted': true },
      name: { full: 'Alice Smith' }, emails: { e0: { address: 'alice@example.com' } },
    };
    const trustedOnly: ContactCard = {
      id: 'c-trusted-news', addressBookIds: { 'ab-trusted': true },
      name: { full: 'Newsletter Sender' }, emails: { e0: { address: 'news@example.org' } },
    };
    // A card in the Trusted Senders book and another one is still a contact.
    const inBoth: ContactCard = { ...bob, addressBookIds: { 'ab-main': true, 'ab-trusted': true }, keywords: { vip: true } };
    renderContacts([inMain, trustedAlice, trustedOnly, inBoth]);
    act(() => { useContactStore.setState({ addressBooks: books as never }); });

    expect(screen.queryByText('Newsletter Sender')).toBeNull();
    expect(screen.getAllByText('Alice Smith')).toHaveLength(1);
    expect(screen.getByText('Bob Jones')).toBeInTheDocument();
    expect(screen.queryByText('possible_duplicates')).toBeNull();

    fireEvent.click(screen.getAllByText('no_category')[0]);
    expect(screen.queryByText('Newsletter Sender')).toBeNull();
    expect(screen.getAllByText('Alice Smith')).toHaveLength(1);
    expect(screen.queryByText('Bob Jones')).toBeNull();
  });

  it("opens a group from the Groups on a contact's page (#1881)", () => {
    const team: ContactCard = { id: 'g-team', addressBookIds: {}, kind: 'group', name: { full: 'Team' }, members: { 'c-alice': true, 'c-bob': true } };
    renderContacts([alice, bob, team]);
    fireEvent.click(screen.getByText('Alice Smith'));
    const groups = screen.getByText('detail.groups').closest('section') as HTMLElement;
    fireEvent.click(within(groups).getByRole('button', { name: 'Team' }));
    expect(screen.getByText('groups.members_label')).toBeInTheDocument();
  });

  it('drops a member from the group page as soon as it is removed', async () => {
    const team: ContactCard = { id: 'g-team', addressBookIds: {}, kind: 'group', name: { full: 'Team' }, members: { 'c-alice': true, 'c-bob': true } };
    renderContacts([alice, bob, team]);
    fireEvent.click(screen.getByText('Alice Smith'));
    fireEvent.click(within(screen.getByText('detail.groups').closest('section') as HTMLElement).getByRole('button', { name: 'Team' }));
    expect(screen.getAllByRole('button', { name: 'groups.remove_member' })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'groups.remove_member' })[0]);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'groups.remove_member' })).toHaveLength(1));
  });

  it("marks no member in the list on a group's page, even with a contact open before", () => {
    const team: ContactCard = { id: 'g-team', addressBookIds: {}, kind: 'group', name: { full: 'Team' }, members: { 'c-alice': true, 'c-bob': true } };
    renderContacts([alice, bob, team]);
    fireEvent.click(screen.getByText('Alice Smith'));
    expect(document.querySelector('[data-contact-id="c-alice"]')).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getAllByRole('button', { name: 'open_categories' })[0]);
    fireEvent.click(within(drawer()).getByText('Team'));
    expect(screen.getByText('groups.members_label')).toBeInTheDocument();
    expect(document.querySelector('[data-contact-id="c-alice"]')).toHaveAttribute('aria-selected', 'false');
    expect(document.querySelectorAll('[data-contact-id][aria-selected="true"]')).toHaveLength(0);
  });
});

afterEach(() => {
  cleanup();
  act(() => {
    useAuthStore.setState({ isAuthenticated: false, client: null });
    useContactStore.setState({ contacts: [], selectedContactId: null, selectedContactIds: new Set() });
  });
});

// Which pane a link opens, and how the panes follow each other.
describe('the Contacts page', () => {
  const group = {
    id: 'g-team', addressBookIds: {}, kind: 'group', name: { full: 'Team' },
    members: { 'urn:uuid:alice': true },
  };

  function open(linkSegments?: string[]) {
    act(() => {
      useAuthStore.setState({ isAuthenticated: true, client: FAKE_CLIENT, isLoading: false });
      useContactStore.setState({
        contacts: [{ ...alice, uid: 'urn:uuid:alice' }, bob, group as never],
        addressBooks: [], selectedContactId: null, selectedContactIds: new Set(),
        searchQuery: '', supportsSync: false, contactsLoaded: true,
      });
    });
    return render(<ContactsApp linkSegments={linkSegments} />);
  }

  const givenName = () => screen.queryByDisplayValue('Alice');

  it('opens the contact a link names', () => {
    open(['c-alice']);
    expect(useContactStore.getState().selectedContactId).toBe('c-alice');
    expect(screen.getAllByText('Alice Smith').length).toBeGreaterThan(0);
    expect(givenName()).toBeNull();
  });

  it('opens the contact form for an edit link', () => {
    open(['c-alice', 'edit']);
    expect(givenName()).not.toBeNull();
  });

  it('opens an empty contact form for a new-contact link', () => {
    open(['new']);
    expect(useContactStore.getState().selectedContactId).toBeNull();
    expect(screen.getAllByRole('textbox').length).toBeGreaterThan(0);
    expect(givenName()).toBeNull();
  });

  it('shows the list with no pane open without a link', () => {
    open();
    expect(screen.getAllByText('Alice Smith').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Bob Jones').length).toBeGreaterThan(0);
    expect(givenName()).toBeNull();
  });
});

// pim-15: the desktop app's Edit > Search contacts and File > Import > Contacts….
describe('Contacts in the desktop menus', () => {
  function fakeBridge() {
    const setState = vi.fn();
    window.bulwarkDesktop = { version: 1, platform: 'win32', menu: { setState, onCommand: () => () => {} } } as unknown as BulwarkDesktopBridge;
    return { setState };
  }

  afterEach(() => {
    window.bulwarkDesktop = undefined;
    resetDesktopCommands();
  });

  it('Edit > Search contacts is on offer and puts the cursor in the contacts search', async () => {
    const shell = fakeBridge();
    renderContacts([alice]);
    await waitFor(() => expect(shell.setState).toHaveBeenCalled());
    expect(shell.setState.mock.lastCall![0]).toMatchObject({ 'edit.search': true });
    let ran = false;
    act(() => { ran = runDesktopCommand('edit.search'); });
    expect(ran).toBe(true);
    expect(document.activeElement).toBe(screen.getAllByRole('searchbox', { name: 'search_placeholder' })[0]);
  });

  it('File > Import > Contacts… opens the contacts import', () => {
    renderContacts([alice]);
    expect(screen.queryByRole('dialog', { name: 'import.title' })).toBeNull();
    let taken = false;
    act(() => { taken = requestAppCommand('import-contacts'); });
    expect(taken).toBe(true);
    expect(screen.getByRole('dialog', { name: 'import.title' })).toBeInTheDocument();
  });
});

// The Directory entry in the Contacts sidebar (#1457): it follows the user's
// setting, and goes away when the server refuses to list its directory.
describe('Directory entry in Contacts', () => {
  const CLIENT = { supportsPrincipals: () => true } as unknown as IJMAPClient;

  function renderDirectory(directoryStatus: DirectoryStatus) {
    act(() => {
      useAuthStore.setState({ isAuthenticated: true, client: CLIENT, isLoading: false });
      useContactStore.setState({
        contacts: [],
        addressBooks: [],
        selectedContactId: null,
        selectedContactIds: new Set(),
        searchQuery: '',
        supportsSync: false,
        contactsLoaded: true,
        directoryPrincipals: [],
        directoryStatus,
      });
    });
    return render(<ContactsApp />);
  }

  const entry = () => screen.queryByTestId('contacts-directory-entry');

  afterEach(() => {
    useSettingsStore.setState({ showContactsDirectory: true });
  });

  it('shows when the server lists its directory', () => {
    renderDirectory('ready');
    expect(entry()).not.toBeNull();
  });

  it('is hidden when the server refuses to list the directory', () => {
    renderDirectory('forbidden');
    expect(entry()).toBeNull();
  });

  it('is hidden when the user turned it off', () => {
    useSettingsStore.setState({ showContactsDirectory: false });
    renderDirectory('ready');
    expect(entry()).toBeNull();
  });

  it('leaves the directory view when the entry goes away', () => {
    renderDirectory('ready');
    fireEvent.click(entry()!);
    expect(screen.getByRole('checkbox', { name: 'select_page' })).toBeInTheDocument();
    act(() => { useContactStore.setState({ directoryStatus: 'forbidden' }); });
    expect(entry()).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'select_page' })).toBeNull();
  });

  it('shows ticked entries in the side pane with Send email, and Escape clears them', () => {
    renderDirectory('ready');
    act(() => {
      useContactStore.setState({
        directoryPrincipals: [
          { id: 'p1', name: 'Ada Admin', email: 'ada@example.com', type: 'individual' },
          { id: 'p2', name: 'Ben Board', email: 'ben@example.com', type: 'individual' },
        ],
      });
    });
    fireEvent.click(entry()!);
    const boxes = screen.getAllByRole('checkbox', { name: 'select_entry' });
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
    const pane = screen.getByTestId('contact-selection-pane');
    expect(pane.textContent).toContain('Ada Admin, Ben Board');
    expect(screen.getByTestId('directory-selection-send')).toBeInTheDocument();
    // Read-only entries: nothing in the pane changes them.
    expect(pane.querySelectorAll('[data-selection-row]')).toHaveLength(0);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByTestId('contact-selection-pane')).toBeNull();
  });
});
