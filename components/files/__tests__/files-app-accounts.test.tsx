import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileNode } from '@/lib/jmap/types';

// Files in the Pro shell: each login is picked from a list, and what was cut
// in one is not pasted into another.

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  useParams: () => ({ locale: 'en' }),
  usePathname: () => '/en/pro',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/pro',
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/hooks/use-is-embedded', () => ({ useIsEmbedded: () => true }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/sidebar-apps-modal', () => ({ SidebarAppsModal: () => null }));
vi.mock('@/components/layout/inline-app-view', () => ({ InlineAppView: () => null }));
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/plugins/app-top-banner-slot', () => ({ AppTopBannerSlot: () => null }));

const { FilesApp } = await import('@/components/files/files-app');
const { useAuthStore } = await import('@/stores/auth-store');
const { useAccountStore } = await import('@/stores/account-store');
const { useFileStore } = await import('@/stores/file-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { DEFAULT_FILES_SETTINGS } = await import('@/lib/files-settings');
const { useToastStore } = await import('@/stores/toast-store');
const { setPendingDeepLink } = await import('@/lib/deep-link-handoff');

const file = (id: string, name: string): FileNode =>
  ({ id, name, parentId: null, blobId: `b-${id}`, type: 'text/plain', size: 12, created: '', modified: '' }) as FileNode;

function makeClient(name: string) {
  const known: Record<string, unknown> = {
    probeFileNodeSupport: vi.fn(async () => true),
    supportsFiles: () => true,
    listAllFileNodes: vi.fn(async () => [file('c', name)]),
    listAllFileNodesAcrossAccounts: vi.fn(async () => []),
    updateFileNode: vi.fn(async () => {}),
    getMaxSizeUpload: () => 0,
    getFileNameRules: () => null,
    getMaxFileNodeDepth: () => null,
    supportsPrincipals: () => false,
    supportsContacts: () => false,
    getFilesAccountId: () => 'x',
    getCapabilities: () => ({}),
    getUsername: () => 'me',
    getSharedAccounts: () => [],
    hasCapability: () => false,
  };
  return new Proxy(known, {
    get: (target, key: string) => (key in target ? target[key] : key === 'then' ? undefined : vi.fn(async () => null)),
  });
}

const pick = async (login: string) => {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(login) }));
};

describe('Files with several logins in the Pro shell', () => {
  const clients: Record<string, ReturnType<typeof makeClient>> = {};

  beforeEach(() => {
    localStorage.clear();
    clients['a@x'] = makeClient('offer.txt');
    clients['b@x'] = makeClient('salaries.txt');
    act(() => {
      useSettingsStore.setState({ filesSettings: DEFAULT_FILES_SETTINGS });
      useFileStore.setState({ clipboard: null, lastAction: null });
      useAccountStore.setState({
        accounts: ['a@x', 'b@x'].map((id) => ({ id, email: id, label: id, isConnected: true, avatarColor: '#123456', cookieSlot: 0 })) as never,
      });
      useAuthStore.setState({
        isAuthenticated: true, client: clients['a@x'] as never, isLoading: false, activeAccountId: 'a@x',
        getClientForAccount: ((id: string) => clients[id]) as never,
      });
    });
  });

  afterEach(() => {
    cleanup();
    act(() => {
      useAuthStore.setState({ isAuthenticated: false, client: null });
      useAccountStore.setState({ accounts: [] });
      useFileStore.getState().clearClient();
    });
  });

  it('lists the files of a second login picked after the first, and says why a cut file can\'t go there', async () => {
    render(<FilesApp />);
    await pick('a@x');
    expect(await screen.findAllByText('offer.txt')).not.toHaveLength(0);
    act(() => useFileStore.getState().cutResources(['offer.txt']));

    act(() => useFileStore.getState().clearClient());
    await pick('b@x');
    expect(await screen.findAllByText('salaries.txt')).not.toHaveLength(0);
    // Paste isn't on offer, and its key says why.
    expect(screen.queryByTitle('paste_here')).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'v', ctrlKey: true });
    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.title.includes('paste_other_account'))).toBe(true));
    expect(clients['b@x'].updateFileNode).not.toHaveBeenCalled();

    act(() => useFileStore.getState().clearClient());
    await pick('a@x');
    expect(await screen.findByTitle('paste_here')).toBeInTheDocument();
  });

  it('opens the only login by itself, also next to one that has to sign in again', async () => {
    act(() => useAccountStore.setState({
      accounts: [
        { id: 'a@x', email: 'a@x', label: 'a@x', isConnected: true, avatarColor: '#123456', cookieSlot: 0 },
        { id: 'b@x', email: 'b@x', label: 'b@x', isConnected: false, awaitingSignIn: true, avatarColor: '#123456', cookieSlot: 1 },
      ] as never,
    }));
    render(<FilesApp />);
    expect(await screen.findAllByText('offer.txt')).not.toHaveLength(0);
  });

  it('keeps the choice while a second login is still connecting', async () => {
    act(() => useAccountStore.setState({
      accounts: [
        { id: 'a@x', email: 'a@x', label: 'a@x', isConnected: true, avatarColor: '#123456', cookieSlot: 0 },
        { id: 'b@x', email: 'b@x', label: 'b@x', isConnected: false, avatarColor: '#123456', cookieSlot: 1 },
      ] as never,
    }));
    render(<FilesApp />);
    expect(await screen.findByRole('button', { name: /a@x/ })).toBeInTheDocument();
    expect(screen.queryByText('offer.txt')).toBeNull();
  });

  it('always opens the account ticked for it, until it is signed out, and asks again on the way back', async () => {
    const first = render(<FilesApp />);
    await screen.findByRole('button', { name: /b@x/ });
    fireEvent.click(screen.getByRole('checkbox'));
    await pick('b@x');
    expect(useSettingsStore.getState().filesSettings.defaultAccount).toBe('b@x');
    first.unmount();
    act(() => useFileStore.getState().clearClient());

    const second = render(<FilesApp />);
    expect(await screen.findAllByText('salaries.txt')).not.toHaveLength(0);
    // Back at the choice by a click, nothing opens by itself.
    fireEvent.click(within(screen.getByRole('navigation', { name: 'breadcrumbs' })).getByRole('button', { name: 'my_files' }));
    expect(await screen.findByRole('button', { name: /a@x/ })).toBeInTheDocument();
    act(() => useAccountStore.setState({ accounts: [...useAccountStore.getState().accounts] }));
    expect(screen.getByRole('checkbox')).toBeInTheDocument();
    second.unmount();

    act(() => {
      useFileStore.getState().clearClient();
      useAccountStore.setState({ accounts: ['a@x', 'c@x'].map((id) => ({ id, email: id, label: id, isConnected: true, avatarColor: '#123456', cookieSlot: 0 })) as never });
    });
    render(<FilesApp />);
    expect(await screen.findByRole('button', { name: /c@x/ })).toBeInTheDocument();
    expect(useFileStore.getState().currentAccountId).toBeNull();
  });

  it('asks while the account ticked for it waits for a sign-in, instead of opening the other one', async () => {
    act(() => {
      useSettingsStore.setState({ filesSettings: { ...DEFAULT_FILES_SETTINGS, defaultAccount: 'b@x' } });
      useAccountStore.setState({
        accounts: [
          { id: 'a@x', email: 'a@x', label: 'a@x', isConnected: true, avatarColor: '#123456', cookieSlot: 0 },
          { id: 'b@x', email: 'b@x', label: 'b@x', isConnected: false, awaitingSignIn: true, avatarColor: '#123456', cookieSlot: 1 },
        ] as never,
      });
    });
    render(<FilesApp />);
    expect(await screen.findByRole('button', { name: /a@x/ })).toBeInTheDocument();
    expect(useFileStore.getState().currentAccountId).toBeNull();
  });

  it('opens the drive of the login a link names, on opening the tab and while it is open', async () => {
    setPendingDeepLink('files', [], '?login=b%40x');
    render(<FilesApp />);
    expect(await screen.findAllByText('salaries.txt')).not.toHaveLength(0);
    expect(useFileStore.getState().currentAccountId).toBe('b@x');

    act(() => setPendingDeepLink('files', [], '?login=a%40x'));
    expect(await screen.findAllByText('offer.txt')).not.toHaveLength(0);
    expect(useFileStore.getState().currentAccountId).toBe('a@x');
  });

  it('stays in the login picked when another one becomes the active one', async () => {
    render(<FilesApp />);
    await pick('b@x');
    expect(await screen.findAllByText('salaries.txt')).not.toHaveLength(0);
    act(() => useAuthStore.setState({ activeAccountId: 'b@x', client: clients['b@x'] as never }));
    act(() => useAuthStore.setState({ activeAccountId: 'a@x', client: clients['a@x'] as never }));
    expect(useFileStore.getState().currentAccountId).toBe('b@x');
    expect(screen.queryAllByText('salaries.txt')).not.toHaveLength(0);
  });
});
