import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { FileBrowser } from '../file-browser';
import { APP_SEARCH_PAUSE_MS } from '@/components/plugins/plugin-app-search-results';
import { PENDING_GRACE_MS } from '@/lib/plugin-app-search-results';
import { useFileStore, type FileResource } from '@/stores/file-store';
import { setActionDispatcher } from '@/lib/plugin-sandbox/actions';
import { clearAllHooks, fileHooks } from '@/lib/plugin-hooks';
import { usePluginStore } from '@/stores/plugin-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// onProvideFileSearchResults: what is typed in the Files search bar also goes
// to plugins, and their entries show above the folder's list; a click goes
// back to the plugin as onAction, or opens the file an entry names when the
// drive on screen reads it. The folder's names are filtered as before.

vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/settings/share-collection-dialog', () => ({ ShareCollectionDialog: () => null }));

const folder = {
  id: 'f-leases', name: 'Leases', serverName: 'Leases', isDirectory: true, contentType: '', contentLength: 0,
  lastModified: '2026-10-01T00:00:00Z', blobId: null, parentId: null,
} as FileResource;
const notes = {
  id: 'f-notes', name: 'notes.txt', serverName: 'notes.txt', isDirectory: false, contentType: 'text/plain', contentLength: 10,
  lastModified: '2026-10-01T00:00:00Z', blobId: 'b-notes', parentId: 'f-leases',
} as FileResource;

const pottery = {
  id: 'f-pottery', name: 'Pottery', serverName: 'Pottery', isDirectory: true, contentType: '', contentLength: 0,
  lastModified: '2026-10-01T00:00:00Z', blobId: null, parentId: null,
} as FileResource;

const NONE = { mail: false, sieve: false, calendars: false, contacts: false, filenode: false };
const onOpenRecent = vi.fn();

/** The browser in /Leases; the returned function moves it to /Pottery, as a click in the tree does. */
function renderBrowser() {
  const client = {
    listAllFileNodesAcrossAccounts: vi.fn(async () => []),
    getFilesAccountId: () => 'acc-1',
    getSharedAccounts: () => [
      { id: 'acc-1', name: 'me', isPrimary: true, capabilities: { ...NONE, mail: true, filenode: true } },
      { id: 'team-drive', name: 'Team', isPrimary: false, capabilities: { ...NONE, filenode: true } },
      { id: 'team-mail', name: 'Team mail', isPrimary: false, capabilities: { ...NONE, mail: true } },
    ],
  } as unknown as IJMAPClient;
  act(() => {
    useFileStore.setState({
      client, sharedRoots: [], allFolders: [folder, pottery], currentParentId: 'f-leases',
      pathStack: [{ id: null, name: '' }, { id: 'f-leases', name: 'Leases' }], hasListed: true,
    });
  });
  const noop = vi.fn(async () => {});
  const browser = (currentPath: string, resources: FileResource[]) => (
    <FileBrowser
      currentPath={currentPath}
      resources={resources}
      isLoading={false}
      error={null}
      selectedResources={new Set()}
      uploadProgress={null}
      clipboard={null}
      onNavigate={vi.fn()}
      onSetSelection={vi.fn()}
      onToggleSelect={vi.fn()}
      onPreviewFile={vi.fn()}
      onDownload={noop}
      onCreateFolder={noop}
      onUploadFiles={noop}
      onUploadFolder={noop}
      onCancelUpload={vi.fn()}
      onDelete={noop}
      onBatchDelete={noop}
      onRename={noop}
      onBatchDownload={noop}
      onRefresh={noop}
      onClearSelection={vi.fn()}
      onCut={vi.fn()}
      onCopy={vi.fn()}
      onPaste={noop}
      onMoveTo={noop}
      onPreviewImage={vi.fn()}
      onCreateFile={noop}
      onDuplicate={noop}
      getImageUrl={async () => ''}
      favorites={[]}
      recentFiles={[]}
      onToggleFavorite={vi.fn()}
      onOpenRecent={onOpenRecent}
      onRenameNode={noop}
      onDeleteNode={noop}
      onDownloadNode={noop}
      onRevealNode={noop}
      onRemoveRecent={vi.fn()}
      client={client}
      ownAccountId="a"
    />
  );
  const { rerender } = render(browser('/Leases', [notes]));
  return () => {
    act(() => {
      useFileStore.setState({
        currentParentId: 'f-pottery', pathStack: [{ id: null, name: '' }, { id: 'f-pottery', name: 'Pottery' }],
      });
      rerender(browser('/Pottery', []));
    });
  };
}

async function type(text: string) {
  fireEvent.change(screen.getAllByRole('searchbox')[0], { target: { value: text } });
  await act(async () => { await vi.advanceTimersByTimeAsync(APP_SEARCH_PAUSE_MS); });
}

const lease = { key: 'n1', title: 'lease.pdf', snippet: 'The <mark>rent</mark> is due', location: 'My files › Leases' };
const dispatch = vi.fn().mockResolvedValue(undefined);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  dispatch.mockClear();
  onOpenRecent.mockClear();
  setActionDispatcher(dispatch);
  usePluginStore.setState({ plugins: [{ id: 'docs', name: 'Docs Index' }] } as never);
});

afterEach(() => {
  cleanup();
  clearAllHooks();
  setActionDispatcher(null);
  vi.useRealTimers();
  act(() => { useFileStore.setState({ client: null, sharedRoots: [], allFolders: [], currentParentId: null }); });
});

describe('the Files search bar with onProvideFileSearchResults', () => {
  it('asks the plugins once typing pauses, with the query and the open folder', async () => {
    const handler = vi.fn(() => [lease]);
    fileHooks.onProvideFileSearchResults.register('docs', handler);
    renderBrowser();

    fireEvent.change(screen.getAllByRole('searchbox')[0], { target: { value: 're' } });
    fireEvent.change(screen.getAllByRole('searchbox')[0], { target: { value: 'rent' } });
    expect(handler).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(APP_SEARCH_PAUSE_MS); });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith([], { query: 'rent', folder: { id: 'f-leases', path: '/Leases' } });
  });

  it('shows the entries above the list under the plugin\'s name, with location and marked snippet', async () => {
    fileHooks.onProvideFileSearchResults.register('docs', () => [lease]);
    renderBrowser();
    // A word that also matches a name in the folder, so its list shows below.
    await type('notes');

    const block = await screen.findByRole('region', { name: 'Docs Index' });
    const entry = within(block).getByRole('button', { name: /lease\.pdf/ });
    expect(entry).toHaveTextContent('My files › Leases');
    expect(within(entry).getByText('rent').tagName).toBe('MARK');
    // Above the folder's own list.
    const list = screen.getByRole('grid', { name: 'file_list' });
    expect(block.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('sends a click back to the plugin with the query and the folder', async () => {
    fileHooks.onProvideFileSearchResults.register('docs', () => [lease]);
    renderBrowser();
    await type('rent');

    fireEvent.click(await screen.findByRole('button', { name: /lease\.pdf/ }));

    expect(dispatch).toHaveBeenCalledWith('docs', 'file-search-results', 'n1', { query: 'rent', folder: { id: 'f-leases', path: '/Leases' } });
  });

  it('opens the file an entry names in Files when the drive reads its account, as a recent file opens', async () => {
    fileHooks.onProvideFileSearchResults.register('docs', () => [
      { ...lease, file: { id: 'n-lease' } },
      { ...lease, key: 'n2', title: 'team.pdf', file: { id: 'n-team', accountId: 'team-drive' } },
    ]);
    renderBrowser();
    await type('rent');

    fireEvent.click(await screen.findByRole('button', { name: /lease\.pdf/ }));
    fireEvent.click(screen.getByRole('button', { name: /team\.pdf/ }));

    expect(onOpenRecent.mock.calls).toEqual([['n-lease'], ['team-drive:n-team']]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('sends the click back to the plugin for a file the drive does not read, or a bad one', async () => {
    fileHooks.onProvideFileSearchResults.register('docs', () => [
      { ...lease, key: 'mail', title: 'mail.pdf', file: { id: 'n1', accountId: 'team-mail' } },
      { ...lease, key: 'away', title: 'away.pdf', file: { id: 'n2', accountId: 'elsewhere' } },
      { ...lease, key: 'bad', title: 'bad.pdf', file: { id: 42 } },
    ]);
    renderBrowser();
    await type('rent');

    for (const name of [/mail\.pdf/, /away\.pdf/, /bad\.pdf/]) fireEvent.click(await screen.findByRole('button', { name }));

    expect(onOpenRecent).not.toHaveBeenCalled();
    const context = { query: 'rent', folder: { id: 'f-leases', path: '/Leases' } };
    expect(dispatch.mock.calls).toEqual([
      ['docs', 'file-search-results', 'mail', context],
      ['docs', 'file-search-results', 'away', context],
      ['docs', 'file-search-results', 'bad', context],
    ]);
  });

  it('does not say nothing matches while plugin entries show', async () => {
    fileHooks.onProvideFileSearchResults.register('docs', () => [lease]);
    renderBrowser();
    await type('rent');

    await screen.findByRole('region', { name: 'Docs Index' });
    expect(screen.queryByText('no_results_for')).toBeNull();
  });

  it('says nothing matches, as before, when no plugin has an entry', async () => {
    fileHooks.onProvideFileSearchResults.register('docs', () => []);
    renderBrowser();
    await type('rent');

    expect(await screen.findByText('no_results_for')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Docs Index' })).toBeNull();
  });

  it('drops the answer to a query that was changed, and the block when the bar is cleared', async () => {
    let release: (value: unknown) => void = () => {};
    fileHooks.onProvideFileSearchResults.register('docs', (_: unknown, { query }: { query: string }) => (
      query === 'old' ? new Promise((resolve) => { release = resolve; }) : [{ ...lease, key: 'new', title: 'new.pdf' }]
    ));
    renderBrowser();
    await type('old');
    await type('new');
    await act(async () => { release([{ ...lease, key: 'old', title: 'old.pdf' }]); });

    expect(await screen.findByRole('button', { name: /new\.pdf/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /old\.pdf/ })).toBeNull();

    await type('');
    expect(screen.queryByRole('region', { name: 'Docs Index' })).toBeNull();
  });


  it('says it is still searching once the bar has waited PENDING_GRACE_MS for a plugin, and nothing before', async () => {
    fileHooks.onProvideFileSearchResults.register('docs', () => new Promise(() => {}));
    renderBrowser();
    fireEvent.change(screen.getAllByRole('searchbox')[0], { target: { value: 'rent' } });

    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_GRACE_MS - 50); });
    expect(screen.queryByText('more_results_searching')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(APP_SEARCH_PAUSE_MS + 50); });
    expect(screen.getByText('more_results_searching')).toBeInTheDocument();
  });

  it('does not say nothing matches while a slow plugin has not answered, and says it once it answers none', async () => {
    let answer: (value: unknown) => void = () => {};
    fileHooks.onProvideFileSearchResults.register('docs', () => new Promise((resolve) => { answer = resolve; }));
    renderBrowser();

    // Not while the bar rests, nor while the plugin searches.
    fireEvent.change(screen.getAllByRole('searchbox')[0], { target: { value: 'rent' } });
    expect(screen.queryByText('no_results_for')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(APP_SEARCH_PAUSE_MS + PENDING_GRACE_MS); });
    expect(screen.queryByText('no_results_for')).toBeNull();

    await act(async () => { answer([]); });
    expect(await screen.findByText('no_results_for')).toBeInTheDocument();
  });

  it('keeps the entries shown while the text changes, until the first answer to the new text', async () => {
    let answer: (value: unknown) => void = () => {};
    fileHooks.onProvideFileSearchResults.register('docs', (_: unknown, { query }: { query: string }) => (
      query === 'rent' ? [lease] : new Promise((resolve) => { answer = resolve; })
    ));
    renderBrowser();
    await type('rent');
    expect(await screen.findByRole('button', { name: /lease\.pdf/ })).toBeInTheDocument();

    await type('rent due');
    expect(screen.getByRole('button', { name: /lease\.pdf/ })).toBeInTheDocument();
    expect(screen.queryByText('no_results_for')).toBeNull();

    await act(async () => { answer([{ ...lease, key: 'due', title: 'due.pdf' }]); });
    expect(await screen.findByRole('button', { name: /due\.pdf/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /lease\.pdf/ })).toBeNull();
  });

  it('clears the entries when the folder changes, and drops the old folder\'s late answer', async () => {
    let answerLeases: (value: unknown) => void = () => {};
    let calls = 0;
    fileHooks.onProvideFileSearchResults.register('docs', (_: unknown, { folder: where }: { folder: { path: string } }) => {
      calls += 1;
      if (where.path === '/Leases' && calls === 1) return [lease];
      if (where.path === '/Leases') return new Promise((resolve) => { answerLeases = resolve; });
      return new Promise(() => {});
    });
    const goToPottery = renderBrowser();
    await type('rent');
    expect(await screen.findByRole('button', { name: /lease\.pdf/ })).toBeInTheDocument();

    // A new text is pending in /Leases when the user opens /Pottery.
    await type('rent due');
    goToPottery();
    expect(screen.queryByRole('button', { name: /lease\.pdf/ })).toBeNull();

    await act(async () => { answerLeases([{ ...lease, key: 'late', title: 'late.pdf' }]); });
    await act(async () => { await vi.advanceTimersByTimeAsync(APP_SEARCH_PAUSE_MS); });
    expect(screen.queryByRole('button', { name: /late\.pdf/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /lease\.pdf/ })).toBeNull();
  });

  it('draws a hostile snippet, title and location as text, never as markup', async () => {
    const hostile = {
      key: 'x',
      title: '<img src=x onerror="window.pwned=1">evil.pdf',
      location: '<script>window.pwned=1</script>',
      snippet: 'a <mark>rent</mark> <img src=x onerror="window.pwned=1"> <b>bold</b> <mark>open',
    };
    fileHooks.onProvideFileSearchResults.register('docs', () => [hostile]);
    renderBrowser();
    await type('rent');

    const block = await screen.findByRole('region', { name: 'Docs Index' });
    expect(block.querySelector('img, script, b')).toBeNull();
    expect(block.querySelectorAll('mark').length).toBeGreaterThanOrEqual(1);
    expect(within(block).getByText('rent').tagName).toBe('MARK');
    expect(block.textContent).toContain('<img src=x onerror="window.pwned=1">');
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
  });
});
