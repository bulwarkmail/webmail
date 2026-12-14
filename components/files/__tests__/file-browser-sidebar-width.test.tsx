import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { FileBrowser } from '../file-browser';
import { useFileStore } from '@/stores/file-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// The folder sidebar's stored width: a value that is no use (hand-edited or
// left by an old version) gives the default width, as the boot skeleton
// drew it, not a width of its own.

vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/settings/share-collection-dialog', () => ({ ShareCollectionDialog: () => null }));
vi.mock('@/hooks/use-media-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-media-query')>()),
  useIsFullDesktop: () => true,
  useIsMobile: () => false,
}));

function renderBrowser() {
  const client = { listAllFileNodesAcrossAccounts: vi.fn(async () => []) } as unknown as IJMAPClient;
  act(() => {
    useFileStore.setState({ client, sharedRoots: [], allFolders: [], currentParentId: null, pathStack: [{ id: null, name: '' }], hasListed: true });
  });
  const noop = vi.fn(async () => {});
  render(
    <FileBrowser
      currentPath="/"
      resources={[]}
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
      onOpenRecent={vi.fn()}
      onRenameNode={noop}
      onDeleteNode={noop}
      onDownloadNode={noop}
      onRevealNode={noop}
      onRemoveRecent={vi.fn()}
      client={client}
      ownAccountId="a"
    />,
  );
}

const sidebar = () => document.querySelector<HTMLElement>('[data-pane="sidebar"]')!;

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

describe('Files sidebar width', () => {
  it.each(['-50', 'Infinity', 'wide'])('starts at the default width for a stored "%s"', (stored) => {
    localStorage.setItem('files-sidebar-width', stored);
    renderBrowser();
    expect(sidebar().style.width).toBe('256px');
  });

  it('keeps a usable stored width, inside the limits', () => {
    localStorage.setItem('files-sidebar-width', '1000');
    renderBrowser();
    expect(sidebar().style.width).toBe('400px');
  });
});
