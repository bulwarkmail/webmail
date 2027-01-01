import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContactCard } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${JSON.stringify(params)}` : key,
  useLocale: () => 'en',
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
import { useAccountStore } from '@/stores/account-store';
import { useContactStore } from '@/stores/contact-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';

const FAKE_CLIENT = {
  supportsPrincipals: () => false,
} as unknown as IJMAPClient;

const anna1: ContactCard = {
  id: 'c-anna1',
  uid: 'urn:uuid:anna1',
  addressBookIds: {},
  name: { full: 'Anna Weber' },
  emails: { e0: { address: 'anna1@example.org' } },
};
const anna2: ContactCard = {
  id: 'c-anna2',
  uid: 'urn:uuid:anna2',
  addressBookIds: {},
  name: { full: 'Anna Weber' },
  emails: { e0: { address: 'anna2@example.org' } },
};
const ben1: ContactCard = {
  id: 'c-ben1',
  uid: 'urn:uuid:ben1',
  addressBookIds: {},
  name: { full: 'Ben Koch' },
  emails: { e0: { address: 'ben1@example.org' } },
};
const ben2: ContactCard = {
  id: 'c-ben2',
  uid: 'urn:uuid:ben2',
  addressBookIds: {},
  name: { full: 'Ben Koch' },
  emails: { e0: { address: 'ben2@example.org' } },
};

function renderWith(contacts: ContactCard[]) {
  act(() => {
    useAuthStore.setState({ isAuthenticated: true, client: FAKE_CLIENT, isLoading: false });
    useAccountStore.setState({ accounts: [{ id: 'alice@example.org@mail.example.org' }] as never, activeAccountId: 'alice@example.org@mail.example.org' });
    useContactStore.setState({
      contacts,
      addressBooks: [],
      selectedContactId: null,
      selectedContactIds: new Set(),
      searchQuery: '',
      supportsSync: false,
      contactsLoaded: true,
      accountClients: null,
    });
  });
  return render(<ContactsApp />);
}

describe('Possible duplicates: Not a duplicate', () => {
  beforeEach(() => {
    localStorage.clear();
    act(() => {
      useSettingsStore.setState({ dismissedContactDuplicates: {} });
      useToastStore.setState({ toasts: [] });
    });
  });

  afterEach(() => cleanup());

  it('hides the group at once, offers Undo, moves focus to the next group, and lets the user show marked pairs again', async () => {
    renderWith([anna1, anna2, ben1, ben2]);
    fireEvent.click(screen.getByText(/possible_duplicates/));
    const view = screen.getByTestId('contact-duplicates');

    // Accessible name identifies the contacts in each group.
    const dismissButtons = within(view).getAllByRole('button', { name: /not_duplicate_aria/i });
    expect(dismissButtons).toHaveLength(2);
    expect(dismissButtons[0].getAttribute('aria-label')).toContain('Anna Weber');
    expect(dismissButtons[1].getAttribute('aria-label')).toContain('Ben Koch');

    // Dismissing the first group removes it immediately and moves focus to the next group.
    fireEvent.click(dismissButtons[0]);

    expect(within(view).queryByText('Anna Weber')).toBeNull();
    expect(within(view).getAllByText('Ben Koch')).toHaveLength(2);
    expect(document.activeElement?.textContent).toContain('Ben Koch');

    // Toast offers Undo; clicking Undo brings Anna Weber back.
    const toast = useToastStore.getState().toasts.at(-1);
    expect(toast?.title).toBe('not_duplicate_saved');
    expect(toast?.action?.label).toBe('undo');
    act(() => { toast!.action!.onClick(); });
    expect(within(view).getAllByText('Anna Weber')).toHaveLength(2);

    // Dismiss both groups: empty state + quiet "Show <n>..." line gets focus.
    fireEvent.click(within(view).getAllByRole('button', { name: /not_duplicate_aria/i })[0]);
    fireEvent.click(within(view).getAllByRole('button', { name: /not_duplicate_aria/i })[0]);
    expect(within(view).getByText('duplicates_none')).toBeInTheDocument();
    const showAgain = within(view).getByRole('button', { name: /show_not_duplicates.*"count":2/i });
    expect(document.activeElement).toBe(showAgain);

    // Clicking "Show again" restores both groups and removes the quiet line.
    fireEvent.click(showAgain);
    expect(within(view).getAllByText('Anna Weber')).toHaveLength(2);
    expect(within(view).getAllByText('Ben Koch')).toHaveLength(2);
    expect(within(view).queryByRole('button', { name: /show_not_duplicates/i })).toBeNull();
  });

  it('allows merging two cards that were marked as not duplicates and forgets the pair', async () => {
    renderWith([anna1, anna2]);
    fireEvent.click(screen.getByText(/possible_duplicates/));
    const view = screen.getByTestId('contact-duplicates');
    fireEvent.click(within(view).getByRole('button', { name: /not_duplicate_aria/i }));
    expect(within(view).getByRole('button', { name: /show_not_duplicates/i })).toBeInTheDocument();

    // User changes their mind and merges the two cards from the contact list.
    fireEvent.click(screen.getAllByText('Anna Weber')[0]);
    fireEvent.click(screen.getAllByText('Anna Weber')[1], { ctrlKey: true });
    fireEvent.click(screen.getAllByRole('button', { name: 'merge_selected' })[0]);
    await screen.findByTestId('merge-preview');
    fireEvent.click(screen.getByRole('button', { name: 'merge' }));

    await waitFor(() => expect(useContactStore.getState().contacts).toHaveLength(1));
    // The dismissed pair is forgotten (no active dismissed pairs left).
    const active = Object.values(useSettingsStore.getState().dismissedContactDuplicates['alice@example.org@mail.example.org'] ?? {})
      .filter((v) => v > 0);
    expect(active).toEqual([]);
  });
});
