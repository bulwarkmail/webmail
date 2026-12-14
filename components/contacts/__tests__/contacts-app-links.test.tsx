import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// The Contacts page as a whole: which pane a link opens, and how the panes
// follow each other. Pins the page before its state moves into hooks.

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
import type { ContactCard } from '@/lib/jmap/types';

const alice: ContactCard = {
  id: 'c-alice', addressBookIds: {}, emails: { e0: { address: 'alice@example.com' } },
  name: { components: [{ kind: 'given', value: 'Alice' }, { kind: 'surname', value: 'Smith' }], isOrdered: true },
};
const bob: ContactCard = {
  id: 'c-bob', addressBookIds: {}, emails: { e0: { address: 'bob@example.com' } },
  name: { components: [{ kind: 'given', value: 'Bob' }, { kind: 'surname', value: 'Jones' }], isOrdered: true },
};

const FAKE_CLIENT = { supportsPrincipals: () => false } as unknown as IJMAPClient;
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

afterEach(() => {
  cleanup();
  act(() => {
    useAuthStore.setState({ isAuthenticated: false, client: null });
    useContactStore.setState({ contacts: [], selectedContactId: null, selectedContactIds: new Set() });
  });
});

describe('the Contacts page', () => {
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

  it('opens a contact picked in the list, then its form from Edit', () => {
    open();
    fireEvent.click(screen.getAllByText('Bob Jones')[0]);
    expect(useContactStore.getState().selectedContactId).toBe('c-bob');
    fireEvent.click(screen.getAllByRole('button', { name: /form\.edit_title|^edit$/ })[0]);
    expect(screen.queryByDisplayValue('Bob')).not.toBeNull();
  });
});
