import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { FileBrowser } from '../file-browser';
import type { FileResource } from '@/stores/file-store';
import { resetDesktopCommands, runDesktopCommand } from '@/lib/desktop/commands';
import type { BulwarkDesktopBridge } from '@/lib/desktop/types';
import { browserProps, showRoot } from './helpers/file-browser';

// pim-15: the desktop app's Edit > Search files.

vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/settings/share-collection-dialog', () => ({ ShareCollectionDialog: () => null }));

const NOTES = {
  id: 'f-notes', name: 'notes.txt', serverName: 'notes.txt', isDirectory: false, contentType: 'text/plain',
  contentLength: 10, lastModified: '2026-10-01T00:00:00Z', blobId: 'b-notes', parentId: null,
} as FileResource;

function renderBrowser() {
  const client = showRoot();
  render(<FileBrowser {...browserProps(client)} resources={[NOTES]} />);
}

afterEach(() => {
  cleanup();
  window.bulwarkDesktop = undefined;
  resetDesktopCommands();
});

describe('Files in the desktop menus', () => {
  it('Edit > Search files is on offer and puts the cursor in the files search', async () => {
    const setState = vi.fn();
    window.bulwarkDesktop = { version: 1, platform: 'win32', menu: { setState, onCommand: () => () => {} } } as unknown as BulwarkDesktopBridge;
    renderBrowser();
    await waitFor(() => expect(setState).toHaveBeenCalled());
    expect(setState.mock.lastCall![0]).toMatchObject({ 'edit.search': true });
    let ran = false;
    act(() => { ran = runDesktopCommand('edit.search'); });
    expect(ran).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'search_placeholder' }));
  });

  // pim-p3-18: File > New folder… and Upload files… in Files.
  it('File > New folder… and Upload files… are on offer and do what the toolbar does', async () => {
    const setState = vi.fn();
    window.bulwarkDesktop = { version: 1, platform: 'win32', menu: { setState, onCommand: () => () => {} } } as unknown as BulwarkDesktopBridge;
    renderBrowser();
    await waitFor(() => expect(setState).toHaveBeenCalled());
    expect(setState.mock.lastCall![0]).toMatchObject({ 'file.newFolder': true, 'file.uploadFiles': true });

    const input = document.querySelector('input[type="file"]:not([webkitdirectory])') as HTMLInputElement;
    const picked = vi.spyOn(input, 'click').mockImplementation(() => {});
    let ran = false;
    act(() => { ran = runDesktopCommand('file.uploadFiles'); });
    expect(ran).toBe(true);
    expect(picked).toHaveBeenCalled();

    act(() => { ran = runDesktopCommand('file.newFolder'); });
    expect(ran).toBe(true);
    expect(await screen.findByRole('textbox', { name: 'name_in' })).toHaveFocus();
  });
});
