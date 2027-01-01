import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContactCard } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { MAX_DISMISSED_DUPLICATE_PAIRS, activeDismissedPairs, entriesOfGroup, hash64, markPairsNotDuplicate } from '@/lib/contacts/not-duplicates';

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
const LOGIN_B = 'bob@example.org@mail.example.org';

const FAKE_CLIENT = {
  supportsPrincipals: () => false,
  supportsContacts: () => true,
  isOfflineOnly: () => false,
  answeredFromDevice: () => false,
  getServerUrl: () => 'https://mail.example.org',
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
const anna3: ContactCard = {
  id: 'c-anna3',
  uid: 'urn:uuid:anna3',
  addressBookIds: {},
  name: { full: 'Anna Weber' },
  emails: { e0: { address: 'anna3@example.org' } },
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

function renderWith(contacts: ContactCard[], extra?: { accountClients?: Array<{ localAccountId: string; client: IJMAPClient }> | null }) {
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
      accountClients: extra?.accountClients ?? null,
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

  it('hides the group at once, offers Undo, moves focus, shows/hides without changing settings, and keeps Find duplicates in the menu', async () => {
    renderWith([anna1, anna2, ben1, ben2]);
    fireEvent.click(screen.getByText(/possible_duplicates/));
    const view = screen.getByTestId('contact-duplicates');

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

    // Even with zero unmarked duplicates left, the Contacts "+" menu still offers Find duplicates.
    fireEvent.click(screen.getByRole('button', { name: 'new' }));
    expect(screen.getByText('find_duplicates')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });

    // Show/Hide is a view only: settings never change.
    const settingsBeforeShow = structuredClone(useSettingsStore.getState().dismissedContactDuplicates);
    fireEvent.click(showLine);
    expect(useSettingsStore.getState().dismissedContactDuplicates).toEqual(settingsBeforeShow);
    expect(within(view).getAllByText('Anna Weber')).toHaveLength(2);
    expect(within(view).getAllByText('Ben Koch')).toHaveLength(2);
    const hideLine = within(view).getByRole('button', { name: /hide_not_duplicates.*"count":2/i });

    const removeButtons = within(view).getAllByRole('button', { name: /^remove_not_duplicate_aria/i });
    expect(removeButtons).toHaveLength(2);
    expect(within(view).queryByRole('button', { name: /^not_duplicate_aria/i })).toBeNull();

    fireEvent.click(hideLine);
    expect(useSettingsStore.getState().dismissedContactDuplicates).toEqual(settingsBeforeShow);
    expect(within(view).getByText('duplicates_none')).toBeInTheDocument();

    // Remove ONLY Anna's mark: Ben stays marked.
    fireEvent.click(within(view).getByRole('button', { name: /show_not_duplicates.*"count":2/i }));
    fireEvent.click(within(view).getAllByRole('button', { name: /^remove_not_duplicate_aria/i })[0]);
    expect(within(view).getAllByRole('button', { name: /^not_duplicate_aria/i })).toHaveLength(1);
    expect(within(view).getAllByRole('button', { name: /^remove_not_duplicate_aria/i })).toHaveLength(1);
    expect(within(view).getByRole('button', { name: /hide_not_duplicates.*"count":1/i })).toBeInTheDocument();
  });

  it('guards rapid double-click so two clicks in a row only dismiss one group', () => {
    renderWith([anna1, anna2, ben1, ben2]);
    fireEvent.click(screen.getByText(/possible_duplicates/));
    const view = screen.getByTestId('contact-duplicates');

    const first = within(view).getAllByRole('button', { name: /^not_duplicate_aria/i })[0];
    // Simulate a browser double-click (click 1 at x=500,y=300; click 2 immediately at same spot with detail=2).
    fireEvent.click(first, { clientX: 500, clientY: 300, detail: 1 });
    const shifted = within(view).getAllByRole('button', { name: /^not_duplicate_aria/i })[0];
    fireEvent.click(shifted, { clientX: 500, clientY: 300, detail: 2 });

    // Ben Koch must still be visible (not accidentally dismissed by the second click).
    expect(within(view).queryByText('Anna Weber')).toBeNull();
    expect(within(view).getAllByText('Ben Koch')).toHaveLength(2);
    expect(useToastStore.getState().toasts.filter((t) => t.title === 'not_duplicate_saved')).toHaveLength(1);
  });

  it('shows a mixed group split as in the normal list plus its marked part', () => {
    const markedAB = markPairsNotDuplicate({}, entriesOfGroup([anna1, anna2]), 1_770_000_000_000);
    act(() => {
      useSettingsStore.setState({ dismissedContactDuplicates: { [LOGIN_ID]: markedAB } });
    });

    renderWith([anna1, anna2, anna3]);
    fireEvent.click(screen.getByText(/possible_duplicates/));
    const view = screen.getByTestId('contact-duplicates');

    // Normal list has [anna1, anna3] and [anna2, anna3] (2 unmarked groups) + quiet line for 1 marked group.
    expect(within(view).getAllByRole('button', { name: /^not_duplicate_aria/i })).toHaveLength(2);
    const showLine = within(view).getByRole('button', { name: /show_not_duplicates.*"count":1/i });

    // Show view keeps the 2 unmarked split groups AND appends the 1 marked [anna1, anna2] part.
    fireEvent.click(showLine);
    expect(within(view).getAllByRole('button', { name: /^not_duplicate_aria/i })).toHaveLength(2);
    expect(within(view).getAllByRole('button', { name: /^remove_not_duplicate_aria/i })).toHaveLength(1);
  });

  it('merges marked cards and restores the mark on merge Undo', async () => {
    renderWith([anna1, anna2]);
    fireEvent.click(screen.getByText(/possible_duplicates/));
    const view = screen.getByTestId('contact-duplicates');
    fireEvent.click(within(view).getByRole('button', { name: /^not_duplicate_aria/i }));
    expect(within(view).getByRole('button', { name: /show_not_duplicates/i })).toBeInTheDocument();

    fireEvent.click(within(view).getByRole('button', { name: /show_not_duplicates/i }));
    fireEvent.click(within(view).getByRole('button', { name: 'merge_selected' }));
    await screen.findByTestId('merge-preview');
    fireEvent.click(screen.getByRole('button', { name: 'merge' }));

    await waitFor(() => expect(useContactStore.getState().contacts).toHaveLength(1));
    expect(activeDismissedPairs(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_ID]).size).toBe(0);

    // Clicking Undo on the merge toast restores the deleted card AND restores the dismissed mark.
    const mergeToast = useToastStore.getState().toasts.at(-1);
    expect(mergeToast?.action?.label).toBe('undo');
    await act(async () => {
      mergeToast!.action!.onClick();
    });
    await waitFor(() => expect(useContactStore.getState().contacts).toHaveLength(2));
    await waitFor(() =>
      expect(activeDismissedPairs(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_ID]).size).toBe(1),
    );
  });

  it('keeps keyboard focus inside the list (never on document.body) when marking or removing a mark in the Show view', () => {
    const markedAnna = markPairsNotDuplicate({}, entriesOfGroup([anna1, anna2]), 1_770_000_000_000);
    act(() => {
      useSettingsStore.setState({ dismissedContactDuplicates: { [LOGIN_ID]: markedAnna } });
    });

    renderWith([anna1, anna2, ben1, ben2]);
    fireEvent.click(screen.getByText(/possible_duplicates/));
    const view = screen.getByTestId('contact-duplicates');

    // Open the Show view: unmarked Ben (index 0) and marked Anna (index 1).
    fireEvent.click(within(view).getByRole('button', { name: /show_not_duplicates.*"count":1/i }));

    // Activate "Not a duplicate" on Ben while marked groups are shown: focus must NOT drop to document.body.
    const benDismiss = within(view).getByRole('button', { name: /^not_duplicate_aria/i });
    benDismiss.focus();
    fireEvent.click(benDismiss);
    expect(document.activeElement).not.toBe(document.body);
    expect(view.contains(document.activeElement)).toBe(true);

    // Activate "Remove mark" on Anna while marked groups are shown: focus must NOT drop to document.body.
    const annaRemove = within(view).getAllByRole('button', { name: /^remove_not_duplicate_aria/i })[0];
    annaRemove.focus();
    fireEvent.click(annaRemove);
    expect(document.activeElement).not.toBe(document.body);
    expect(view.contains(document.activeElement)).toBe(true);
  });

  it('Probe 1: opening Contacts in Pro multi-account mode before cards are prefixed never wipes active login marks', () => {
    const marked = markPairsNotDuplicate({}, entriesOfGroup([anna1, anna2]), 1_770_000_000_000);
    act(() => {
      useSettingsStore.setState({ dismissedContactDuplicates: { [LOGIN_ID]: marked } });
    });

    // Simulate Pro mode setting accountClients while contacts still holds unprefixed cards from Login A's initFeature.
    renderWith([anna1, anna2], {
      accountClients: [
        { localAccountId: LOGIN_ID, client: FAKE_CLIENT },
        { localAccountId: LOGIN_B, client: FAKE_CLIENT },
      ],
    });

    expect(activeDismissedPairs(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_ID]).size).toBe(1);
  });

  it('shows a plain-language notice and keeps existing marks untouched when at the 100-entry limit', () => {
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
    fireEvent.click(within(view).getByRole('button', { name: /^not_duplicate_aria/i }));

    expect(within(view).getAllByText('Anna Weber')).toHaveLength(2);
    expect(useToastStore.getState().toasts.at(-1)?.title).toBe('not_duplicate_limit');
    expect(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_ID]).toEqual(full);
  });
});
