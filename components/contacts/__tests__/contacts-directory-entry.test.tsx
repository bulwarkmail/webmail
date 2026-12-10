import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { DirectoryStatus } from '@/stores/contact-store';

// The Directory entry in the Contacts sidebar (#1457): it follows the user's
// setting, and goes away when the server refuses to list its directory.

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  useParams: () => ({ locale: 'en' }),
  usePathname: () => '/en/contacts',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/components/contacts/contact-activity', () => ({ ContactActivity: () => null }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => <nav data-testid="rail" /> }));
vi.mock('@/components/layout/sidebar-apps-modal', () => ({ SidebarAppsModal: () => null }));
vi.mock('@/components/layout/inline-app-view', () => ({ InlineAppView: () => null }));
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/plugins/app-top-banner-slot', () => ({ AppTopBannerSlot: () => null }));
vi.mock('@/hooks/use-sidebar-apps', () => ({
  useSidebarApps: () => ({
    showAppsModal: false, inlineApp: null, handleManageApps: vi.fn(),
    handleInlineApp: vi.fn(), closeInlineApp: vi.fn(), closeAppsModal: vi.fn(),
  }),
}));

import { ContactsApp } from '../contacts-app';
import { useAuthStore } from '@/stores/auth-store';
import { useContactStore } from '@/stores/contact-store';
import { useSettingsStore } from '@/stores/settings-store';
import { presettableSetting } from '@/lib/admin/policy-settings';

const CLIENT = { supportsPrincipals: () => true } as unknown as IJMAPClient;

function renderContacts(directoryStatus: DirectoryStatus) {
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
      directoryLoaded: true,
      directoryStatus,
    });
  });
  return render(<ContactsApp />);
}

const entry = () => screen.queryByTestId('contacts-directory-entry');

afterEach(() => {
  useSettingsStore.setState({ showContactsDirectory: true });
});

describe('Directory entry in Contacts', () => {
  it('shows when the server lists its directory', () => {
    renderContacts('ready');
    expect(entry()).not.toBeNull();
  });

  it('is hidden when the server refuses to list the directory', () => {
    renderContacts('forbidden');
    expect(entry()).toBeNull();
  });

  it('is hidden when the user turned it off', () => {
    useSettingsStore.setState({ showContactsDirectory: false });
    renderContacts('ready');
    expect(entry()).toBeNull();
  });

  it('leaves the directory view when the entry goes away', () => {
    renderContacts('ready');
    fireEvent.click(entry()!);
    expect(screen.getByRole('checkbox', { name: 'select_page' })).toBeInTheDocument();
    act(() => { useContactStore.setState({ directoryStatus: 'forbidden' }); });
    expect(entry()).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'select_page' })).toBeNull();
  });

  it('shows ticked entries in the side pane with Send email, and Escape clears them', () => {
    renderContacts('ready');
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

  it('can be preset and locked by the admin policy', () => {
    expect(presettableSetting('showContactsDirectory')).toMatchObject({ type: 'boolean', defaultValue: true });
  });
});
