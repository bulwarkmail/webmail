import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { FileBrowser } from '../file-browser';
import { APP_SEARCH_PAUSE_MS } from '@/components/plugins/plugin-app-search-results';
import { invalidateFileSearchCache } from '@/lib/global-search/providers/files';
import type { FileNode } from '@/lib/jmap/types';
import { nodeToResource, useFileStore } from '@/stores/file-store';
import { useSettingsStore } from '@/stores/settings-store';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { browserProps } from './helpers/file-browser';

// The Files search (#2752): the list filters at once, the folders below follow
// from the listing, and the server adds what it finds inside files.

vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));

const node = (id: string, name: string, parentId: string | null, more: Partial<FileNode> = {}): FileNode =>
  ({ id, name, parentId, type: 'text/plain', blobId: `b-${id}`, size: 5, created: '2026-10-01T00:00:00Z', modified: '2026-10-01T00:00:00Z', ...more }) as FileNode;
const dir = (id: string, name: string, parentId: string | null, more: Partial<FileNode> = {}) => node(id, name, parentId, { type: 'd', blobId: null, ...more });
const ann = { isShared: true, accountId: 'ann', accountName: 'Ann' };

const NODES = [
  dir('d1', 'Contracts', null), node('f1', 'harbour lease.txt', 'd1'), node('f2', 'notes.txt', 'd1'),
  dir('d2', '2026', 'd1'), node('f3', 'harbour plan.txt', 'd2'), node('f4', 'minutes.txt', 'd2'),
  dir('d3', '.private', 'd1'), node('f5', 'harbour key.txt', 'd3'),
  node('f6', 'harbour elsewhere.txt', null),
  dir('t', '.Trash', null), node('f7', 'harbour gone.txt', 't'),
  // The same ids in Ann's account.
  dir('ann:d1', 'Boats', null, ann), node('ann:f4', 'minutes.txt', 'ann:d1', ann),
];

const searchFileContents = vi.fn();
const onOpenFound = vi.fn();
const onRevealNode = vi.fn(async () => {});

function renderIn(folderId: string | null) {
  const client = makeClientDouble({ getFilesAccountId: () => 'me', listAllFileNodesAcrossAccounts: async () => NODES, searchFileContents });
  const folder = NODES.find((n) => n.id === folderId);
  act(() => {
    useFileStore.setState({ client, currentAccountId: 'login', sharedRoots: [], allFolders: [], currentParentId: folderId, pathStack: [{ id: null, name: '' }], hasListed: true });
  });
  render(<FileBrowser
    {...browserProps(client)}
    currentPath={folder ? `/${folder.name}` : '/'}
    resources={NODES.filter((n) => n.parentId === folderId && n.id !== 't' && !n.isShared).map(nodeToResource)}
    onOpenFound={onOpenFound}
    onRevealNode={onRevealNode}
  />);
}

function answer(ids: string[], more: object = {}) {
  searchFileContents.mockResolvedValue({ ids, hasMore: false, supported: true, failed: false, ...more });
}

const type = async (text: string, ms = APP_SEARCH_PAUSE_MS) => {
  fireEvent.change(screen.getAllByRole('searchbox')[0], { target: { value: text } });
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
};
const found = () => screen.queryAllByTestId('file-search-results')
  .flatMap((block) => within(block).getAllByRole('listitem').map((row) => row.querySelector('[data-found-file]')!.getAttribute('data-found-file')));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  invalidateFileSearchCache();
  searchFileContents.mockReset();
  onOpenFound.mockClear();
  onRevealNode.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  act(() => { useFileStore.setState({ client: null, currentAccountId: null, currentParentId: null }); });
});

describe('the Files search', () => {
  it('finds names in the folders below at once, but none outside, hidden, in the trash or listed already', async () => {
    answer([]);
    renderIn('d1');
    await type('harbour', 0);
    expect(document.querySelector('[data-resource="harbour lease.txt"]')).not.toBeNull();
    expect(document.querySelector('[data-resource="notes.txt"]')).toBeNull();
    expect(found()).toEqual(['f3']);
    expect(searchFileContents).not.toHaveBeenCalled();
  });

  it('finds files in hidden folders when those are shown, but still nothing in the trash', async () => {
    answer([]);
    const { filesSettings } = useSettingsStore.getState();
    useSettingsStore.setState({ filesSettings: { ...filesSettings, showHiddenFiles: true } });
    renderIn(null);
    await type('harbour', 0);
    expect(found()).toEqual(['f5', 'f1', 'f3']);
    act(() => { useSettingsStore.setState({ filesSettings }); });
  });

  it('adds what the server finds inside files of this folder, apart from what the name shows already', async () => {
    answer(['f1', 'f2', 'f3', 'f4']);
    renderIn('d1');
    await type('harbour');
    expect(searchFileContents).toHaveBeenCalledWith('harbour', expect.objectContaining({ folderId: 'd1', exceptFolderId: 't' }));
    expect(found()).toEqual(['f3', 'f2', 'f4']);
    const section = screen.getByRole('region', { name: 'found_inside' });
    expect(within(section).getByText('Contracts / 2026')).toBeInTheDocument();
  });

  it('opens the right one of two files with the same id in two accounts, and shows its folder', async () => {
    answer(['f4', 'ann:f4']);
    renderIn(null);
    await type('due');
    expect(found()).toEqual(['f4', 'ann:f4']);
    fireEvent.click(screen.getByRole('button', { name: /Ann \/ Boats/ }));
    expect(onOpenFound).toHaveBeenCalledWith(expect.objectContaining({ resource: expect.objectContaining({ id: 'ann:f4', ownerAccountId: 'ann', blobId: 'b-ann:f4' }) }));
    fireEvent.click(screen.getAllByRole('button', { name: 'show_in_folder' })[1]);
    expect(onRevealNode).toHaveBeenCalledWith('ann:f4');
    expect(screen.getAllByRole('searchbox')[0]).toHaveValue('');
  });

  it('waits for the server before it says that nothing matches', async () => {
    let resolve!: (value: unknown) => void;
    searchFileContents.mockReturnValue(new Promise((r) => { resolve = r; }));
    renderIn('d1');
    await type('zebra');
    expect(screen.queryByText('no_results_for')).toBeNull();
    await act(async () => { resolve({ ids: [], hasMore: false, supported: true, failed: false }); });
    expect(screen.getByText('no_results_for')).toBeInTheDocument();
  });

  it('only speaks of names when the server does not search inside files', async () => {
    answer([], { supported: false });
    renderIn('d1');
    await type('zebra');
    expect(screen.getByText('no_names_for')).toBeInTheDocument();
    expect(screen.queryByText('no_results_for')).toBeNull();
  });

  it('asks nothing without a connection, and still finds names', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    renderIn('d1');
    await type('harbour');
    expect(found()).toEqual(['f3']);
    expect(searchFileContents).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('says when the search inside files broke off, and tries again', async () => {
    searchFileContents.mockRejectedValueOnce(new Error('boom'));
    renderIn('d1');
    await type('due');
    expect(screen.getByRole('status')).toHaveTextContent('search_inside_failed');
    answer(['f2']);
    fireEvent.click(screen.getByRole('button', { name: 'retry' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(APP_SEARCH_PAUSE_MS); });
    expect(found()).toEqual(['f2']);
  });
});
