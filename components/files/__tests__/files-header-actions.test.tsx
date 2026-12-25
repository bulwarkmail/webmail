import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ContextMenuItem } from '@/components/ui/context-menu';
import { FilePlus, FolderPlus } from '@/components/icons';
import { FilesHeader, type Crumb } from '../files-header';

// The Files header (files-04): Upload as a labelled primary action with New
// beside it, and a selection said in words instead of a row of bare icons.

vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));

const crumbs: Crumb[] = [
  { id: null, name: 'my_files', path: '/' },
  { id: 'd', name: 'Documents', path: '/Documents' },
];

function renderHeader(props: Partial<React.ComponentProps<typeof FilesHeader>> = {}) {
  const noop = vi.fn();
  return render(
    <FilesHeader
      crumbs={crumbs} onNavigateCrumb={noop} onDropOnCrumb={noop}
      searchQuery="" onSearchChange={noop} searchInputRef={{ current: null }} sortKey="name" sortDir="asc"
      onSortChange={noop} viewMode="list" onViewModeChange={noop} showHidden={false} onToggleShowHidden={noop} showDetails={false} onToggleDetails={noop}
      clipboardCount={0} onPaste={noop} onRefresh={noop} isLoading={false} compact={false}
      selection={null}
      {...props}
    />,
  );
}

describe('Files header', () => {
  it('has an eye toggle for hidden files that says whether they are shown', () => {
    const onToggleShowHidden = vi.fn();
    const { rerender } = renderHeader({ showHidden: false, onToggleShowHidden });
    const eye = screen.getByRole('button', { name: 'show_hidden_files' });
    expect(eye.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(eye);
    expect(onToggleShowHidden).toHaveBeenCalledTimes(1);
    const noop = vi.fn();
    rerender(
      <FilesHeader
        crumbs={crumbs} onNavigateCrumb={noop} onDropOnCrumb={noop}
        searchQuery="" onSearchChange={noop} searchInputRef={{ current: null }} sortKey="name" sortDir="asc"
        onSortChange={noop} viewMode="list" onViewModeChange={noop} showHidden onToggleShowHidden={onToggleShowHidden}
        showDetails={false} onToggleDetails={noop} clipboardCount={0} onPaste={noop} onRefresh={noop}
        isLoading={false} compact={false} selection={null}
      />,
    );
    expect(screen.getByRole('button', { name: 'show_hidden_files' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('leads with a labelled Upload, and New opens the rest of what can be made', () => {
    const onUpload = vi.fn();
    const newFolder = vi.fn();
    renderHeader({
      create: {
        onUpload,
        newMenu: (close) => (
          <>
            <ContextMenuItem icon={FolderPlus} label="files_new_folder" onClick={() => { close(); newFolder(); }} />
            <ContextMenuItem icon={FilePlus} label="files_new_file" onClick={close} />
          </>
        ),
      },
    });
    const upload = screen.getByRole('button', { name: 'upload' });
    expect(upload.textContent).toBe('upload');
    fireEvent.click(upload);
    expect(onUpload).toHaveBeenCalled();
    // Upload before New, both before the search.
    const newButton = screen.getByRole('button', { name: 'new' });
    expect(upload.compareDocumentPosition(newButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(newButton.compareDocumentPosition(screen.getByRole('searchbox')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(newButton);
    fireEvent.click(screen.getByRole('menuitem', { name: 'files_new_folder' }));
    expect(newFolder).toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('offers no Upload where nothing can be made, nor on a phone, which has its own button', () => {
    const { unmount } = renderHeader({ create: null });
    expect(screen.queryByRole('button', { name: 'upload' })).toBeNull();
    unmount();
    renderHeader({ compact: true, create: { onUpload: vi.fn(), newMenu: () => null } });
    expect(screen.queryByRole('button', { name: 'upload' })).toBeNull();
  });

  it('sorts by the column headings in the list and with a button in the grid', () => {
    const { unmount } = renderHeader({ viewMode: 'list' });
    expect(screen.queryByRole('button', { name: 'sort_by' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'refresh' })).toBeNull();
    unmount();
    renderHeader({ viewMode: 'grid' });
    expect(screen.getByRole('button', { name: 'sort_by' })).toBeInTheDocument();
  });

  it('says a selection in words and keeps the path, with no row of icon buttons', () => {
    renderHeader({ selection: { count: 3 }, create: { onUpload: vi.fn(), newMenu: () => null } });
    const header = screen.getByRole('toolbar', { name: 'toolbar' });
    expect(within(header).getByText('selected_count')).toBeInTheDocument();
    expect(within(header).getByRole('navigation', { name: 'breadcrumbs' })).toBeInTheDocument();
    for (const action of ['download', 'delete', 'rename', 'cut', 'copy', 'move_to', 'upload']) {
      expect(within(header).queryByRole('button', { name: action })).toBeNull();
    }
  });

  it('leaves the words to the bar at the foot of the list where there is no side pane', () => {
    renderHeader({ selection: { count: 3 }, selectionBar: true });
    expect(screen.queryByText('selected_count')).toBeNull();
    expect(screen.getByRole('button', { name: 'details' })).toBeInTheDocument();
  });
});
