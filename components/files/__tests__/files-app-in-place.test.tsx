import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileNode } from '@/lib/jmap/types';

// What the Files page asks in the page itself: names, uploads of a name that
// is taken, and deleting for good.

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
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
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
const { registerPartialCatalog } = await import('@/i18n/catalog-ready');
const { TRASH_LOCATION, TRASH_FOLDER_NAME } = await import('@/lib/files-trash');

const T = '2026-09-01T08:00:00Z';
let nodes: FileNode[];
const node = (id: string, name: string, parentId: string | null, blobId: string | null): FileNode =>
  ({ id, name, parentId, blobId, type: blobId ? 'text/plain' : '', size: blobId ? 12 : 0, created: T, modified: T }) as FileNode;

function open() {
  const known: Record<string, unknown> = {
    probeFileNodeSupport: async () => true,
    supportsFiles: () => true,
    listAllFileNodes: async () => nodes,
    listAllFileNodesAcrossAccounts: async () => nodes,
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
    uploadBlob: vi.fn(async () => ({ blobId: 'up', type: 'text/plain' })),
    createFileDirectory: vi.fn(async (name: string, parentId: string | null) => {
      const made = node(`new-${name}`, name, parentId, null);
      nodes = [...nodes, made];
      return made;
    }),
    createFileNode: vi.fn(async (name: string, blobId: string, _type: string, _size: number, parentId: string | null) => {
      const made = node(`new-${name}`, name, parentId, blobId);
      nodes = [...nodes, made];
      return made;
    }),
    replaceFileNodeBlob: vi.fn(async () => {}),
    destroyFileNodes: vi.fn(async (ids: string[]) => {
      nodes = nodes.filter((n) => !ids.includes(n.id));
      return { destroyed: ids, notDestroyed: {} };
    }),
  };
  const client = new Proxy(known, {
    get: (target, key: string) => (key in target ? target[key] : key === 'then' ? undefined : vi.fn(async () => null)),
  }) as Record<string, ReturnType<typeof vi.fn>>;
  act(() => {
    useAuthStore.setState({ isAuthenticated: true, client: client as never, isLoading: false, activeAccountId: 'login-a' });
  });
  const { unmount } = render(<FilesApp />);
  return { client, unmount };
}

const row = async (name: string) => {
  await waitFor(() => expect(document.querySelector(`[data-resource="${name}"]`)).not.toBeNull());
  return document.querySelector<HTMLElement>(`[data-resource="${name}"]`)!;
};
const menu = async (name: string, entry: string) => {
  fireEvent.contextMenu(await row(name));
  fireEvent.click(await screen.findByRole('menuitem', { name: entry }));
};
const newItem = async (entry: string) => {
  await row('notes.txt');
  fireEvent.click(screen.getByTestId('files-new'));
  fireEvent.click(await screen.findByRole('menuitem', { name: entry }));
  return within(screen.getByTestId('files-name-field')).getByRole('textbox') as HTMLInputElement;
};
const popup = () => screen.queryByRole('dialog') ?? screen.queryByRole('alertdialog');
const go = (id: string | null, name?: string) => act(async () => { await useFileStore.getState().navigate(id, name); });

beforeEach(() => {
  localStorage.clear();
  nodes = [node('d1', 'Docs', null, null), node('f1', 'notes.txt', null, 'b1'), node('f2', 'plan.txt', 'd1', 'b2')];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  act(() => {
    useAuthStore.setState({ isAuthenticated: false, client: null });
    useFileStore.getState().clearClient();
  });
});

describe('names typed in the list', () => {
  it('says under the field that a name is taken, and makes the folder once it is free', async () => {
    const { client } = open();
    const input = await newItem('files_new_folder');
    fireEvent.change(input, { target: { value: 'Docs' } });
    expect(screen.getByRole('alert')).toHaveTextContent('name_taken');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(client.createFileDirectory).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'Bills' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await row('Bills');
    await waitFor(() => expect(screen.queryByTestId('files-name-field')).toBeNull());
    expect(popup()).toBeNull();
  });

  it('gives a text file its extension only when none was typed', async () => {
    open();
    let input = await newItem('files_new_text_file');
    fireEvent.change(input, { target: { value: 'todo' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await row('todo.txt');
    await waitFor(() => expect(screen.queryByTestId('files-name-field')).toBeNull());
    input = await newItem('files_new_text_file');
    fireEvent.change(input, { target: { value: 'readme.md' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await row('readme.md');
  });

  it('makes the folder where the name was typed when another folder opens meanwhile', async () => {
    const { client } = open();
    const input = await newItem('files_new_folder');
    fireEvent.change(input, { target: { value: 'Bills' } });
    await go('d1', 'Docs');
    expect(client.createFileDirectory).toHaveBeenCalledExactlyOnceWith('Bills', null);
  });
});

describe('an upload of a name that is taken', () => {
  const upload = async () => {
    await row('notes.txt');
    const input = document.querySelector<HTMLInputElement>('input[type="file"]:not([webkitdirectory])')!;
    fireEvent.change(input, { target: { files: [new File(['x'], 'notes.txt', { type: 'text/plain' })] } });
  };

  it('asks on top of the list, and in a dialog once another folder is open', async () => {
    const { client } = open();
    await upload();
    expect(await screen.findByTestId('upload-conflict')).toHaveTextContent('conflict_here');
    await act(async () => { await new Promise((done) => requestAnimationFrame(done)); });
    expect(popup()).toBeNull();
    await go('d1', 'Docs');
    // The folder it was started in, not the one on screen by now.
    expect(await screen.findByRole('alertdialog')).toHaveAccessibleDescription('my_files conflict_file_hint');
    expect(screen.queryByTestId('upload-conflict')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'replace' }));
    await waitFor(() => expect(client.replaceFileNodeBlob).toHaveBeenCalledWith('f1', 'up'));
  });

  it('names the open folder and the one the files were dropped on', async () => {
    nodes = [...nodes, node('d2', 'Bills', 'd1', null), node('f3', 'notes.txt', 'd2', 'b3')];
    open();
    await row('notes.txt');
    await go('d1', 'Docs');
    const files = [new File(['x'], 'notes.txt', { type: 'text/plain' })];
    fireEvent.drop(await row('Bills'), { dataTransfer: { files, types: ['Files'], items: [], getData: () => '' } });
    await screen.findByTestId('upload-conflict');
    await go(null);
    expect(await screen.findByRole('alertdialog')).toHaveAccessibleDescription('my_files / Docs / Bills conflict_file_hint');
  });

  describe('answered fast, one file after the other', () => {
    let later = 0;
    const real = performance.now.bind(performance);
    beforeEach(() => { later = 0; vi.spyOn(performance, 'now').mockImplementation(() => real() + later); });
    afterEach(() => { vi.mocked(performance.now).mockRestore(); });
    const names = ['q2.txt', 'q3.txt', 'q4.txt'];
    const start = async (inFolder?: boolean) => {
      nodes = [...nodes, ...names.map((name) => node(name[1], name, null, `b-${name}`))];
      const { client } = open();
      await row('q4.txt');
      const input = document.querySelector<HTMLInputElement>('input[type="file"]:not([webkitdirectory])')!;
      fireEvent.change(input, { target: { files: names.map((name) => new File(['x'], name, { type: 'text/plain' })) } });
      await screen.findByTestId('upload-conflict');
      if (inFolder) await go('d1', 'Docs');
      if (inFolder) await screen.findByRole('alertdialog');
      later += 600;
      return client;
    };
    // `detail` 1: a new click, and every tap of a finger.
    const click = async (name: string, detail = 1) => {
      later += 250;
      // The dialog of the next file takes a frame or two.
      const button = await screen.findByRole('button', { name });
      await act(async () => { fireEvent.mouseDown(button, { detail }); fireEvent.click(button, { detail }); });
      await act(async () => { await new Promise((done) => requestAnimationFrame(done)); });
    };

    it.each([['the line above the list', false], ['the dialog', true]])('gives every file its own answer in %s', async (_where, inFolder) => {
      const client = await start(inFolder);
      await click('keep_both');
      await click('replace');
      await click('skip');
      await waitFor(() => expect(client.replaceFileNodeBlob).toHaveBeenCalledExactlyOnceWith('3', 'up'));
      expect(client.createFileNode).toHaveBeenCalledOnce();
      expect(client.createFileNode.mock.calls[0][0]).toMatch(/^q2 /);
    });

    it.each([
      ['double click', false, 2], ['double tap', false, 1], ['double click in the dialog', true, 2], ['double tap in the dialog', true, 1],
    ])('replaces one file with a %s, and lets no quick click after it reach the wrong one', async (_what, inFolder, detail) => {
      const client = await start(inFolder);
      await click('replace');
      await click('replace', detail);
      // Meant for the third file, while the second is still asked about.
      await click('skip');
      later += 600;
      await click('keep_both');
      await click('skip');
      await waitFor(() => expect(client.createFileNode).toHaveBeenCalledOnce());
      expect(client.createFileNode.mock.calls[0][0]).toMatch(/^q3 /);
      expect(client.replaceFileNodeBlob).toHaveBeenCalledExactlyOnceWith('2', 'up');
    });
  });

  it('uploads it as new when the file to replace was deleted while it asked', async () => {
    const { client } = open();
    await upload();
    await screen.findByTestId('upload-conflict');
    nodes = nodes.filter((n) => n.id !== 'f1');
    fireEvent.click(screen.getByRole('button', { name: 'replace' }));
    await waitFor(() => expect(client.createFileNode).toHaveBeenCalled());
    expect(client.replaceFileNodeBlob).not.toHaveBeenCalled();
  });

  it('is called off when the page is left', async () => {
    const { client, unmount } = open();
    await upload();
    await screen.findByTestId('upload-conflict');
    await act(async () => { unmount(); });
    expect(client.uploadBlob).not.toHaveBeenCalled();
  });
});

describe('deleting for good, in the trash', () => {
  const openTrash = async () => {
    nodes = [node('t', TRASH_FOLDER_NAME, null, null), node('x1', 'old.txt', 't', 'b8'), node('x2', 'older.txt', 't', 'b9'), ...nodes];
    const page = open();
    await row('notes.txt');
    await go(TRASH_LOCATION);
    await row('old.txt');
    return page;
  };

  it('asks in the row, starting on Cancel', async () => {
    const { client } = await openTrash();
    await menu('old.txt', 'delete_forever');
    const question = await screen.findByText('delete_forever_message');
    expect(popup()).toBeNull();
    expect(document.querySelector('[data-resource="old.txt"]')).toBeNull();
    expect(document.querySelector('[data-resource="older.txt"]')).not.toBeNull();
    const buttons = within(question.closest('[data-inline-question]') as HTMLElement);
    expect(buttons.getByRole('button', { name: 'cancel' })).toHaveFocus();
    fireEvent.click(buttons.getByRole('button', { name: 'delete_forever' }));
    await waitFor(() => expect(client.destroyFileNodes).toHaveBeenCalledWith(['x1']));
  });

  it('asks in the side pane for several files', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.startsWith('(width >='), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    const { client } = await openTrash();
    fireEvent.click(await row('old.txt'));
    fireEvent.click(await row('older.txt'), { ctrlKey: true });
    fireEvent.click(await screen.findByTestId('files-pane-delete'));
    const question = await screen.findByText('delete_forever_message_count');
    expect(question.closest('[data-testid="files-details-pane"]')).not.toBeNull();
    fireEvent.click(within(question.closest('[data-inline-question]') as HTMLElement).getByRole('button', { name: 'delete_forever' }));
    await waitFor(() => expect(client.destroyFileNodes).toHaveBeenCalledWith(['x1', 'x2']));
  });

  it('opens the trash to ask about emptying it from the folder tree', async () => {
    await openTrash();
    await go(null);
    await row('notes.txt');
    fireEvent.contextMenu(within(screen.getByRole('navigation', { name: 'folders' })).getByText('trash'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'empty_trash' }));
    expect(await screen.findByText('empty_trash_message')).toBeInTheDocument();
    expect(popup()).toBeNull();
    await row('old.txt');
  });

  it("asks nothing once another login's files are open", async () => {
    await openTrash();
    const other = { ...useFileStore.getState().client, destroyFileNodes: vi.fn(async (ids: string[]) => ({ destroyed: ids, notDestroyed: {} })) };
    let textsCame = () => {};
    const ready = registerPartialCatalog(() => new Promise((resolve) => { textsCame = () => { ready(); resolve(true); }; }));
    fireEvent.click(screen.getByRole('button', { name: 'empty_trash' }));
    await act(async () => { useFileStore.getState().initClient(other as never, 'login-b'); });
    await act(async () => { textsCame(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.queryByText('empty_trash_message')).toBeNull();
    expect(popup()).toBeNull();
  });
});
