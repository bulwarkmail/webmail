import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContactCard } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// The delete confirms must name what goes (R3), so this file's t() shows the
// values it was given: "delete_named_title {"name":"Alice Smith"}".
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useLocale: () => 'en',
  useFormatter: () => ({
    dateTime: (d: Date | string) => String(d),
    relativeTime: (d: Date | string) => String(d),
    number: (n: number) => String(n),
  }),
}));
vi.mock('next/navigation', async () => (await import('./helpers/page-mocks')).contactsRoute());
vi.mock('@/components/contacts/contact-activity', () => ({ ContactActivity: () => null }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => <nav data-testid="rail" /> }));
vi.mock('@/components/layout/sidebar-apps-modal', () => ({ SidebarAppsModal: () => null }));
vi.mock('@/components/layout/inline-app-view', () => ({ InlineAppView: () => null }));
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/plugins/app-top-banner-slot', () => ({ AppTopBannerSlot: () => null }));
vi.mock('@/hooks/use-sidebar-apps', async () => (await import('./helpers/page-mocks')).noSidebarApps());

import { ContactsApp } from '../contacts-app';
import { useAuthStore } from '@/stores/auth-store';
import { useContactStore } from '@/stores/contact-store';

const alice: ContactCard = {
  id: 'c-alice',
  addressBookIds: {},
  name: { components: [{ kind: 'given', value: 'Alice' }, { kind: 'surname', value: 'Smith' }], isOrdered: true },
  emails: { e0: { address: 'alice@example.com' } },
};
const bob: ContactCard = {
  id: 'c-bob',
  addressBookIds: {},
  name: { components: [{ kind: 'given', value: 'Bob' }, { kind: 'surname', value: 'Jones' }], isOrdered: true },
  emails: { e0: { address: 'bob@example.com' } },
};
const team = {
  id: 'g-team',
  kind: 'group',
  addressBookIds: {},
  name: { full: 'Team' },
  members: {},
} as unknown as ContactCard;

const FAKE_CLIENT = { supportsPrincipals: () => false } as unknown as IJMAPClient;

function renderContacts(selected: string[] = []) {
  act(() => {
    useAuthStore.setState({ isAuthenticated: true, client: FAKE_CLIENT, isLoading: false });
    useContactStore.setState({
      contacts: [alice, bob, team],
      addressBooks: [],
      selectedContactId: null,
      selectedContactIds: new Set(selected),
      searchQuery: '',
      supportsSync: false,
      contactsLoaded: true,
    });
  });
  return render(<ContactsApp />);
}

describe('Contacts delete confirms', () => {
  afterEach(() => {
    // Unmount first: signed out, the page would draw its whole loading skeleton.
    cleanup();
    act(() => {
      useAuthStore.setState({ isAuthenticated: false, client: null });
      useContactStore.setState({ contacts: [], selectedContactId: null, selectedContactIds: new Set() });
    });
  });

  it('asks in the contact\'s row, and deletes only on yes', async () => {
    renderContacts();
    fireEvent.contextMenu(screen.getByText('Alice Smith'));
    fireEvent.click(screen.getByText('context_menu.delete'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const question = await screen.findByRole('group', { name: /delete/ });
    expect(within(question).getByText('delete_named_title {"name":"Alice Smith"}')).toBeInTheDocument();
    expect(within(question).getByText(/cannot_undo/)).toBeInTheDocument();
    expect(question.closest('[role="listbox"]')).toBeTruthy();
    // Enter on Cancel is the button's, not the list's "open the contact".
    const cancel = within(question).getByRole('button', { name: 'cancel' });
    expect(document.activeElement).toBe(cancel);
    expect(fireEvent.keyDown(cancel, { key: 'Enter' })).toBe(true);
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByRole('group', { name: /delete/ })).toBeNull());
    expect(useContactStore.getState().contacts).toHaveLength(3);

    screen.getByText('Alice Smith').closest<HTMLElement>('[role="option"]')!.focus();
    fireEvent.keyDown(document.activeElement!, { key: 'Delete' });
    fireEvent.click(within(await screen.findByRole('group', { name: /delete/ })).getByRole('button', { name: 'form.delete' }));
    await waitFor(() => expect(useContactStore.getState().contacts.map((c) => c.id)).toEqual(['c-bob', 'g-team']));
  });

  it('asks in the open contact when it is deleted from there', async () => {
    renderContacts();
    fireEvent.click(screen.getByText('Alice Smith'));
    fireEvent.click(screen.getByRole('button', { name: 'detail.more_actions' }));
    fireEvent.click(screen.getByText('context_menu.delete'));
    const question = await screen.findByRole('group', { name: /delete/ });
    expect(question.closest('[role="listbox"]')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(within(question).getByRole('button', { name: 'form.delete' }));
    await waitFor(() => expect(useContactStore.getState().contacts.map((c) => c.id)).toEqual(['c-bob', 'g-team']));
  });

  it('takes the question about a selection away when the selection changes', async () => {
    renderContacts(['c-alice', 'c-bob']);
    fireEvent.contextMenu(screen.getByText('Alice Smith'));
    fireEvent.click(screen.getByRole('menuitem', { name: /context_menu\.delete/ }));
    await screen.findByRole('group', { name: /delete/ });
    act(() => { useContactStore.getState().toggleContactSelection('c-bob'); });
    await waitFor(() => expect(screen.queryByRole('group', { name: /delete/ })).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(useContactStore.getState().contacts).toHaveLength(3);
  });

  it('keeps a form filled in while the question about another contact was open', async () => {
    renderContacts();
    fireEvent.contextMenu(screen.getByText('Bob Jones'));
    fireEvent.click(screen.getByText('context_menu.delete'));
    const question = await screen.findByRole('group', { name: /delete/ });
    fireEvent.click(screen.getByText('Alice Smith'));
    fireEvent.click(screen.getByRole('button', { name: 'form.edit_title' }));
    fireEvent.change(screen.getByPlaceholderText('surname'), { target: { value: 'Marie' } });
    fireEvent.click(within(question).getByRole('button', { name: 'form.delete' }));
    await waitFor(() => expect(useContactStore.getState().contacts.map((c) => c.id)).toEqual(['c-alice', 'g-team']));
    expect(screen.getByPlaceholderText('surname')).toHaveValue('Marie');
  });

  it('counts the contacts when several are selected', async () => {
    renderContacts(['c-alice', 'c-bob']);
    fireEvent.contextMenu(screen.getByText('Alice Smith'));
    fireEvent.click(screen.getByRole('menuitem', { name: /context_menu\.delete/ }));
    const question = await screen.findByRole('group', { name: /delete/ });
    expect(within(question).getByText('bulk.delete_confirm {"count":2}')).toBeInTheDocument();
    expect(within(question).getByText(/cannot_undo/)).toBeInTheDocument();
  });

  it('names the group and says its contacts are kept', async () => {
    renderContacts();
    fireEvent.click(screen.getAllByRole('button', { name: 'open_categories' })[0]);
    fireEvent.contextMenu(screen.getAllByText('Team')[0]);
    fireEvent.click(screen.getByText('groups.delete'));
    const question = await screen.findByRole('group', { name: /delete/ });
    expect(within(question).getByText('delete_named_title {"name":"Team"}')).toBeInTheDocument();
    expect(within(question).getByText(/groups.contacts_kept.*cannot_undo/)).toBeInTheDocument();
  });
});
