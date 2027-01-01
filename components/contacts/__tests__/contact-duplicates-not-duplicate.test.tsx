import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContactCard } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { MAX_DISMISSED_DUPLICATE_PAIRS, hash64 } from '@/lib/contacts/not-duplicates';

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

const LOGIN_ID = 'alice@example.org@mail.example.org';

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
    useAccountStore.setState({ accounts: [{ id: LOGIN_ID }] as never, activeAccountId: LOGIN_ID });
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

  it('hides the group at once, offers Undo, moves focus to the next group, and shows/hides marked groups without changing settings', async () => {
    renderWith([anna1, anna2, ben1, ben2]);
    fireEvent.click(screen.getByText(/possible_duplicates/));
    const view = screen.getByTestId('contact-duplicates');

    // Accessible name identifies the contacts in each group.
    const dismissButtons = within(view).getAllByRole('button', { name: /^not_duplicate_aria/i });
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
    fireEvent.click(within(view).getAllByRole('button', { name: /^not_duplicate_aria/i })[0]);
    fireEvent.click(within(view).getAllByRole('button', { name: /^not_duplicate_aria/i })[0]);
    expect(within(view).getByText('duplicates_none')).toBeInTheDocument();
    const showLine = within(view).getByRole('button', { name: /show_not_duplicates.*"count":2/i });
    expect(document.activeElement).toBe(showLine);

    // Snapshot settings before toggling Show/Hide.
    const settingsBeforeShow = structuredClone(useSettingsStore.getState().dismissedContactDuplicates);

    // Clicking "Show ..." opens a view with both marked groups; settings do NOT change.
    fireEvent.click(showLine);
    expect(useSettingsStore.getState().dismissedContactDuplicates).toEqual(settingsBeforeShow);
    expect(within(view).getAllByText('Anna Weber')).toHaveLength(2);
    expect(within(view).getAllByText('Ben Koch')).toHaveLength(2);
    const hideLine = within(view).getByRole('button', { name: /hide_not_duplicates.*"count":2/i });

    // Marked groups show "Remove mark" (with contact names in aria-label) beside Merge, not "Not a duplicate".
    const removeButtons = within(view).getAllByRole('button', { name: /^remove_not_duplicate_aria/i });
    expect(removeButtons).toHaveLength(2);
    expect(removeButtons[0].getAttribute('aria-label')).toContain('Anna Weber');
    expect(within(view).queryByRole('button', { name: /^not_duplicate_aria/i })).toBeNull();

    // Clicking "Hide ..." hides both again and STILL does not change settings.
    fireEvent.click(hideLine);
    expect(useSettingsStore.getState().dismissedContactDuplicates).toEqual(settingsBeforeShow);
    expect(within(view).getByText('duplicates_none')).toBeInTheDocument();
    expect(within(view).getByRole('button', { name: /show_not_duplicates.*"count":2/i })).toBeInTheDocument();

    // Show again and remove ONLY Anna's mark: Ben stays marked!
    fireEvent.click(within(view).getByRole('button', { name: /show_not_duplicates.*"count":2/i }));
    fireEvent.click(within(view).getAllByRole('button', { name: /^remove_not_duplicate_aria/i })[0]);
    expect(within(view).getAllByRole('button', { name: /^not_duplicate_aria/i })).toHaveLength(1);
    expect(within(view).getAllByRole('button', { name: /^remove_not_duplicate_aria/i })).toHaveLength(1);
    expect(within(view).getByRole('button', { name: /hide_not_duplicates.*"count":1/i })).toBeInTheDocument();

    // Hiding now keeps Anna visible as a normal duplicate and hides only Ben.
    fireEvent.click(within(view).getByRole('button', { name: /hide_not_duplicates.*"count":1/i }));
    expect(within(view).getAllByText('Anna Weber')).toHaveLength(2);
    expect(within(view).queryByText('Ben Koch')).toBeNull();
    expect(within(view).getByRole('button', { name: /show_not_duplicates.*"count":1/i })).toBeInTheDocument();
  });

  it('allows merging two cards that were marked as not duplicates and forgets the pair', async () => {
    renderWith([anna1, anna2]);
    fireEvent.click(screen.getByText(/possible_duplicates/));
    const view = screen.getByTestId('contact-duplicates');
    fireEvent.click(within(view).getByRole('button', { name: /not_duplicate_aria/i }));
    expect(within(view).getByRole('button', { name: /show_not_duplicates/i })).toBeInTheDocument();

    // User opens the Show view and merges directly from the marked group.
    fireEvent.click(within(view).getByRole('button', { name: /show_not_duplicates/i }));
    fireEvent.click(within(view).getByRole('button', { name: 'merge_selected' }));
    await screen.findByTestId('merge-preview');
    fireEvent.click(screen.getByRole('button', { name: 'merge' }));

    await waitFor(() => expect(useContactStore.getState().contacts).toHaveLength(1));
    // The dismissed pair is forgotten (no active dismissed entries left).
    const active = Object.values(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_ID] ?? {})
      .filter((v) => v > 0);
    expect(active).toEqual([]);
  });

  it('shows a plain-language notice and keeps existing marks untouched when at the 120-entry limit', () => {
    const full: Record<string, number> = {};
    for (let i = 0; i < MAX_DISMISSED_DUPLICATE_PAIRS; i++) {
      const a = hash64(`u:old-a-${i}`);
      const b = hash64(`u:old-b-${i}`);
      full[a <= b ? `${a}.${b}` : `${b}.${a}`] = 1_770_000_000_000 + i;
    }
    act(() => {
      useSettingsStore.setState({ dismissedContactDuplicates: { [LOGIN_ID]: full } });
    });

    renderWith([anna1, anna2]);
    fireEvent.click(screen.getByText(/possible_duplicates/));
    const view = screen.getByTestId('contact-duplicates');
    fireEvent.click(within(view).getByRole('button', { name: /not_duplicate_aria/i }));

    // Group stays visible, notice explains the limit, and none of the 120 marks were dropped.
    expect(within(view).getAllByText('Anna Weber')).toHaveLength(2);
    expect(useToastStore.getState().toasts.at(-1)?.title).toBe('not_duplicate_limit');
    expect(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_ID]).toEqual(full);
  });
});
