import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileNode } from '@/lib/jmap/types';

// The Files page as a whole, against a client with a small drive: what it
// lists, where a link takes it, and what a click opens. Pins the page
// before its state moves into hooks.

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  useParams: () => ({ locale: 'en' }),
  usePathname: () => '/en/files',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/files',
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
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

const { FilesApp } = await import('@/components/files/files-app');
const { useAuthStore } = await import('@/stores/auth-store');
const { useFileStore } = await import('@/stores/file-store');
const { emitPushStateChange } = await import('@/lib/push-events');

const T = '2026-09-01T08:00:00Z';
const node = (id: string, name: string, parentId: string | null, blobId: string | null, type = ''): FileNode =>
  ({ id, name, parentId, blobId, type, size: blobId ? 12 : 0, created: T, modified: T }) as FileNode;
const NODES: FileNode[] = [
  node('d1', 'Docs', null, null),
  node('f1', 'notes.txt', null, 'b1', 'text/plain'),
  node('f2', 'plan.txt', 'd1', 'b2', 'text/plain'),
];

function makeClient() {
  const known: Record<string, unknown> = {
    probeFileNodeSupport: vi.fn(async () => true),
    supportsFiles: () => true,
    listAllFileNodes: vi.fn(async () => NODES),
    listAllFileNodesAcrossAccounts: vi.fn(async () => NODES),
    getMaxSizeUpload: () => 0,
    getFileNameRules: () => null,
    getMaxFileNodeDepth: () => null,
    supportsPrincipals: () => false,
    supportsContacts: () => false,
    getFilesAccountId: () => 'acc',
    getCapabilities: () => ({}),
    getUsername: () => 'me@example.org',
    getSharedAccounts: () => [],
    hasCapability: () => false,
    destroyFileNodes: vi.fn(async (ids: string[]) => ({ destroyed: ids, notDestroyed: {} })),
  };
  return new Proxy(known, {
    get: (target, key: string) => (key in target ? target[key] : key === 'then' ? undefined : vi.fn(async () => null)),
  });
}

function open(linkSegments?: string[]) {
  const client = makeClient();
  act(() => {
    useAuthStore.setState({ isAuthenticated: true, client: client as never, isLoading: false, activeAccountId: 'login-a' });
  });
  render(<FilesApp linkSegments={linkSegments} />);
  return client;
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  act(() => {
    useAuthStore.setState({ isAuthenticated: false, client: null });
    useFileStore.getState().clearClient();
  });
});

describe('the Files page', () => {
  it('checks for file storage and lists the top folder', async () => {
    const client = open();
    expect(await screen.findAllByText('notes.txt')).not.toHaveLength(0);
    expect(screen.getAllByText('Docs').length).toBeGreaterThan(0);
    expect(screen.queryByText('plan.txt')).toBeNull();
    expect(client.probeFileNodeSupport).toHaveBeenCalled();
    expect(useFileStore.getState().supportsFiles).toBe(true);
  });

  it('opens the folder a link names', async () => {
    open(['Docs']);
    expect(await screen.findAllByText('plan.txt')).not.toHaveLength(0);
    expect(useFileStore.getState().currentPath).toBe('/Docs');
  });

  it('opens a folder on double-click', async () => {
    open();
    const row = (await screen.findAllByText('Docs')).find((el) => el.closest('[data-resource]'));
    fireEvent.doubleClick(row!);
    await waitFor(() => expect(useFileStore.getState().currentPath).toBe('/Docs'));
    expect(await screen.findAllByText('plan.txt')).not.toHaveLength(0);
  });

  it('opens a file in the preview on double-click', async () => {
    open();
    const row = (await screen.findAllByText('notes.txt')).find((el) => el.closest('[data-resource]'));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.doubleClick(row!);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  // A file uploaded over WebDAV came in as a push change, and the list stayed
  // as it was until Refresh. (#2087)
  it('shows a file added elsewhere when push reports it', async () => {
    const client = open();
    expect(await screen.findAllByText('notes.txt')).not.toHaveLength(0);
    NODES.push(node('f3', 'added.txt', null, 'b3', 'text/plain'));
    // The page waits out a burst of push changes (500 ms) before it lists again.
    vi.useFakeTimers();
    try {
      act(() => emitPushStateChange({ '@type': 'StateChange', changed: { acc: { FileNode: 's2' } } } as never, client as never, 'active'));
      act(() => { vi.advanceTimersByTime(500); });
      vi.useRealTimers();
      expect(await screen.findAllByText('added.txt')).not.toHaveLength(0);
    } finally {
      vi.useRealTimers();
      NODES.pop();
    }
  });

  it('goes from a preview to the next row of the list, past hidden files', async () => {
    const sized = (id: string, name: string, size: number) => ({ ...node(id, name, null, id, 'text/plain'), size });
    NODES.push(sized('s1', 'a.txt', 300), sized('s2', 'b.txt', 100), sized('s3', '.hidden.txt', 150), sized('s4', 'c.txt', 200));
    try {
      open();
      expect(await screen.findAllByText('a.txt')).not.toHaveLength(0);
      fireEvent.click(screen.getByRole('button', { name: /^size/ }));
      fireEvent.doubleClick(screen.getAllByText('c.txt').find((el) => el.closest('[data-resource]'))!);
      expect(await screen.findByRole('dialog', { name: 'c.txt' })).toBeInTheDocument();
      fireEvent.keyDown(document.body, { key: 'ArrowRight' });
      expect(await screen.findByRole('dialog', { name: 'b.txt' })).toBeInTheDocument();
    } finally {
      NODES.splice(-4);
    }
  });
});
