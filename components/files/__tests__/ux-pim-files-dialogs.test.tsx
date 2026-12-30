import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { UploadConflictDialog, type UploadConflictQuestion } from '../upload-conflict-dialog';
import { UploadConflictLine } from '../upload-conflict-line';
import { FileNoPreview } from '../file-no-preview';
import { EmptyFolder } from '../file-empty-state';
import { FileBrowser } from '../file-browser';
import { sharedNodeLink } from '../share-message';
import { useAccountStore } from '@/stores/account-store';
import { useFileStore, type FileResource } from '@/stores/file-store';
import { browserProps, showRoot } from './helpers/file-browser';

vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
// The share dialog itself isn't ours: a stand-in that adds and changes a share.
vi.mock('@/components/settings/share-collection-dialog', () => ({
  ShareCollectionDialog: ({ onShare }: { onShare: (principalId: string, rights: unknown) => Promise<void> }) => (
    <div>
      <button type="button" onClick={() => void onShare('p-new', { mayRead: true })}>add new</button>
      <button type="button" onClick={() => void onShare('p-old', { mayRead: true, mayWrite: true })}>change old</button>
      <button type="button" onClick={() => void onShare('p-new', null)}>remove</button>
    </div>
  ),
}));

afterEach(cleanup);

describe('the upload conflict question (pim-10)', () => {
  const conflict = { name: 'report.txt', kind: 'file' as const };
  const ask = (question: Partial<UploadConflictQuestion>): UploadConflictQuestion =>
    ({ conflict, remaining: 1, answer: vi.fn(), login: null, folderId: null, folderPath: 'my_files', placed: { current: false }, ...question });

  it('stands in the list with the focus on Skip, and the cross and Escape call the upload off', () => {
    const answer = vi.fn();
    const question = ask({ answer, remaining: 3 });
    const { rerender } = render(<UploadConflictLine question={question} />);
    expect(question.placed.current).toBe(true);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'skip' })).toHaveFocus();
    // The second click of a double click on whatever brought it up.
    fireEvent.click(screen.getByRole('button', { name: 'replace' }), { detail: 2 });
    expect(answer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'apply_to_all' }));
    fireEvent.click(screen.getByRole('button', { name: 'keep_both' }));
    expect(answer).toHaveBeenLastCalledWith({ choice: 'keep', applyToAll: true });

    // The next one starts unticked.
    rerender(<UploadConflictLine question={ask({ answer, remaining: 2 })} />);
    expect(screen.getByRole('checkbox', { name: 'apply_to_all' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    expect(answer).toHaveBeenLastCalledWith(null);
    answer.mockClear();
    fireEvent.keyDown(screen.getByRole('button', { name: 'skip' }), { key: 'Escape' });
    expect(answer).toHaveBeenCalledWith(null);
  });

  it('offers Replace, Keep both, Skip and Cancel, and "for all" only with more conflicts left', () => {
    const answer = vi.fn();
    const { rerender } = render(<UploadConflictDialog question={ask({ answer })} />);
    expect(screen.getByRole('alertdialog', { name: 'conflict_title' })).toBeInTheDocument();
    // As in the list: a stray Enter replaces nothing.
    expect(screen.getByRole('button', { name: 'skip' })).toHaveFocus();
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'keep_both' }));
    expect(answer).toHaveBeenLastCalledWith({ choice: 'keep', applyToAll: false });

    rerender(<UploadConflictDialog question={ask({ remaining: 3, answer })} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'apply_to_all' }));
    fireEvent.click(screen.getByRole('button', { name: 'replace' }));
    expect(answer).toHaveBeenLastCalledWith({ choice: 'replace', applyToAll: true });
    fireEvent.click(screen.getByRole('button', { name: 'skip' }));
    expect(answer).toHaveBeenLastCalledWith({ choice: 'skip', applyToAll: true });
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    expect(answer).toHaveBeenLastCalledWith(null);
  });

  it('says which folder it means, and whose once another account is on screen', () => {
    useAccountStore.setState({ accounts: [{ id: 'login-a', label: 'Work', email: 'work@example.org' }] as never });
    useFileStore.setState({ currentAccountId: 'login-a' });
    render(<UploadConflictDialog question={ask({ login: 'login-a', folderPath: 'my_files / Docs' })} />);
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription('my_files / Docs conflict_file_hint');
    act(() => useFileStore.setState({ currentAccountId: 'login-b' }));
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription('Work / my_files / Docs conflict_file_hint');
    act(() => {
      useAccountStore.setState({ accounts: [] });
      useFileStore.setState({ currentAccountId: null });
    });
  });

  it('explains Replace for a folder as a merge', () => {
    render(<UploadConflictDialog question={ask({ conflict: { name: 'Docs', kind: 'folder' } })} />);
    expect(screen.getByText('conflict_folder_hint')).toBeInTheDocument();
  });
});

describe('the pane for a file with no preview (pim-16)', () => {
  const budget = {
    id: 'x', name: 'budget-2026.xlsx', serverName: 'budget-2026.xlsx', isDirectory: false, contentType: 'application/octet-stream',
    contentLength: 1600, lastModified: '', blobId: 'b', parentId: null,
  } as FileResource;

  it('shows the name, size and Download, and Open in default app only when the desktop app can', () => {
    const onDownload = vi.fn();
    const onOpenInApp = vi.fn();
    const { rerender } = render(<FileNoPreview resource={budget} onClose={vi.fn()} onDownload={onDownload} />);
    const pane = screen.getByTestId('file-no-preview');
    expect(pane).toHaveTextContent('budget-2026.xlsx');
    expect(pane).toHaveTextContent('1.6 KB');
    expect(screen.queryByRole('button', { name: 'open_in_app' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'download' }).at(-1)!);
    expect(onDownload).toHaveBeenCalled();

    rerender(<FileNoPreview resource={budget} onClose={vi.fn()} onDownload={onDownload} onOpenInApp={onOpenInApp} />);
    fireEvent.click(screen.getByRole('button', { name: 'open_in_app' }));
    expect(onOpenInApp).toHaveBeenCalled();
  });
});

describe('"Upload files…" ends in "…" (pim-26)', () => {
  it('in an empty folder too', () => {
    render(<EmptyFolder isRoot canCreate onUpload={vi.fn()} onCreateFolder={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'files_upload_files' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'files_new_folder' })).toBeInTheDocument();
  });
});

describe('after sharing with someone new (pim-26)', () => {
  it('reports who was added, not a change or a removal', async () => {
    const report = {
      id: 'r1', name: 'report.pdf', serverName: 'report.pdf', isDirectory: false, contentType: 'application/pdf', contentLength: 5,
      lastModified: '', blobId: 'b', parentId: null, shareWith: { 'p-old': { mayRead: true } }, myRights: { mayShare: true },
    } as unknown as FileResource;
    const client = showRoot();
    const onShare = vi.fn(async () => {});
    const onShared = vi.fn();
    render(<FileBrowser {...browserProps(client)} resources={[report]} sharingEnabled onShare={onShare} onShared={onShared} />);
    fireEvent.contextMenu(screen.getByTitle('report.pdf'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'files_share' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'change old' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'remove' })); });
    expect(onShared).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'add new' })); });
    expect(onShare).toHaveBeenLastCalledWith('r1', 'p-new', { mayRead: true });
    expect(onShared).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }), 'p-new');
  });

  it('is offered on a folder, and on a file only with the right to share it', () => {
    const node = { serverName: '', contentType: '', contentLength: 5, lastModified: '', parentId: null };
    const resources = [
      { ...node, id: 'd1', name: 'Plans', isDirectory: true },
      { ...node, id: 'f1', name: 'bare.pdf', isDirectory: false },
      { ...node, id: 'f2', name: 'shareable.pdf', isDirectory: false, myRights: { mayShare: true } },
    ] as unknown as FileResource[];
    render(<FileBrowser {...browserProps(showRoot())} resources={resources} sharingEnabled onShare={vi.fn()} />);
    const offered = (name: string) => {
      fireEvent.contextMenu(screen.getByTitle(name));
      const found = !!screen.queryByRole('menuitem', { name: 'files_share' });
      fireEvent.keyDown(document, { key: 'Escape' });
      return found;
    };
    expect(resources.map((r) => offered(r.name))).toEqual([true, false, true]);
  });

  it('offers to edit an office document only where the folder lets the user write', () => {
    const file = { serverName: '', contentType: '', contentLength: 5, lastModified: '', name: 'plan.docx', isDirectory: false, isShared: true };
    const folder = (id: string, mayModifyContent: boolean) => ({ id, name: id, isDirectory: true, isShared: true, parentId: null, myRights: { mayRead: true, mayModifyContent } });
    const client = showRoot();
    useFileStore.setState({ allFolders: [folder('acc:ro', false), folder('acc:rw', true)] as never });
    const offered = (parentId: string) => {
      const view = render(<FileBrowser {...browserProps(client)} resources={[{ ...file, id: `acc:${parentId}-f`, parentId }] as unknown as FileResource[]}
        isOfficeEditable={() => true} onEditFile={vi.fn()} />);
      fireEvent.contextMenu(screen.getByTitle('plan.docx'));
      const found = !!screen.queryByRole('menuitem', { name: 'office_edit' });
      view.unmount();
      return found;
    };
    expect([offered('acc:ro'), offered('acc:rw')]).toEqual([false, true]);
  });

  it('links the person to the node as it is listed for them, a file with its preview', () => {
    expect(sharedNodeLink('https://mail.example', 'acc1', { id: 'n7', name: 'report.pdf', isDirectory: false }))
      .toBe('https://mail.example/files?shared=acc1%3An7&preview=report.pdf');
    expect(sharedNodeLink('https://mail.example', 'acc1', { id: 'd2', name: 'Team', isDirectory: true }))
      .toBe('https://mail.example/files?shared=acc1%3Ad2');
  });
});
