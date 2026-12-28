import type { ComponentProps } from 'react';
import { act } from '@testing-library/react';
import { vi } from 'vitest';
import type { FileBrowser } from '../../file-browser';
import { useFileStore, type FileResource } from '@/stores/file-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

/** Puts the file store at the top of a listed drive that has these folders; returns the client it holds. */
export function showRoot(allFolders: FileResource[] = []): IJMAPClient {
  const client = { listAllFileNodesAcrossAccounts: vi.fn(async () => []) } as unknown as IJMAPClient;
  act(() => {
    useFileStore.setState({ client, sharedRoots: [], allFolders, currentParentId: null, pathStack: [{ id: null, name: '' }], hasListed: true });
  });
  return client;
}

/** The props FileBrowser can't do without: an empty top folder, nothing selected, handlers that do nothing. */
export function browserProps(client: IJMAPClient | null): ComponentProps<typeof FileBrowser> {
  const noop = vi.fn(async () => {});
  return {
    currentPath: '/',
    resources: [],
    isLoading: false,
    error: null,
    selectedResources: new Set(),
    uploadProgress: null,
    clipboard: null,
    onNavigate: vi.fn(),
    onSetSelection: vi.fn(),
    onToggleSelect: vi.fn(),
    onClearSelection: vi.fn(),
    onPreviewFile: vi.fn(),
    onPreviewImage: vi.fn(),
    onDownload: noop,
    onBatchDownload: noop,
    onCreateFolder: noop,
    onCreateFile: noop,
    onUploadFiles: noop,
    onUploadFolder: noop,
    onCancelUpload: vi.fn(),
    onDelete: noop,
    onBatchDelete: noop,
    onRename: noop,
    onDuplicate: noop,
    onRefresh: noop,
    onCut: vi.fn(),
    onCopy: vi.fn(),
    onPaste: noop,
    onMoveTo: noop,
    getImageUrl: async () => '',
    favorites: [],
    recentFiles: [],
    onToggleFavorite: vi.fn(),
    onOpenRecent: vi.fn(),
    onRemoveRecent: vi.fn(),
    onRenameNode: noop,
    onDeleteNode: noop,
    onDownloadNode: noop,
    onRevealNode: noop,
    client,
    ownAccountId: 'a',
  };
}
