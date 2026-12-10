import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { FilesHeader, type Crumb } from '../files-header';

// A phone-wide window: only the 30rem query matches.
vi.mock('@/hooks/use-media-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-media-query')>()),
  useMediaQuery: (query: string) => query.includes('30rem'),
}));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));

const crumbs: Crumb[] = [
  { id: null, name: 'my_files', path: '/' },
  { id: 'd', name: 'Documents', path: '/Documents' },
];

function renderBar(compact: boolean) {
  const noop = vi.fn();
  render(
    <FilesHeader
      crumbs={crumbs} onNavigateCrumb={noop} onDropOnCrumb={noop} onMenuClick={noop}
      searchQuery="" onSearchChange={noop} searchInputRef={{ current: null }} sortKey="name" sortDir="asc"
      onSortChange={noop} viewMode="list" onViewModeChange={noop} showDetails={false} onToggleDetails={noop}
      clipboardCount={0} onPaste={noop} onRefresh={noop} isLoading={false} compact={compact}
      selection={{
        count: 1, fileCount: 1, canOpen: false, canRename: true, canShare: true, onOpen: noop, onDownload: noop,
        onShare: noop, onRename: noop, onCut: noop, onCopy: noop, onDelete: noop, onClear: noop, pluginFiles: [],
      }}
    />,
  );
  return screen.getByRole('toolbar', { name: 'selection_actions' });
}

describe('Files selection bar on a phone', () => {
  it('leaves the path out, so it cannot run under the count, and keeps the folder button', () => {
    const bar = renderBar(true);
    expect(within(bar).queryByRole('navigation', { name: 'breadcrumbs' })).toBeNull();
    expect(within(bar).getByRole('button', { name: 'open_folder_tree' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'clear_selection' })).toBeInTheDocument();
  });

  it('keeps the path on a wider screen', () => {
    const bar = renderBar(false);
    expect(within(bar).getByRole('navigation', { name: 'breadcrumbs' })).toBeInTheDocument();
  });
});

describe('Files selection bar actions on a phone', () => {
  it('keeps Cut and Copy for the row menu, so the row fits', () => {
    const bar = renderBar(true);
    expect(within(bar).queryByRole('button', { name: 'cut' })).toBeNull();
    expect(within(bar).queryByRole('button', { name: 'copy' })).toBeNull();
    expect(within(bar).getByRole('button', { name: 'download' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'delete' })).toBeInTheDocument();
  });
});
