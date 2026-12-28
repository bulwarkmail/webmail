import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { PaneIdContext, ProTabFocusContext } from '@/hooks/use-pane-context';
import { FileBrowser } from '../file-browser';
import type { FileResource } from '@/stores/file-store';
import { browserProps, showRoot } from './helpers/file-browser';

// In the Pro shell Files stays mounted behind the other tabs. Delete pressed in
// the Mail tab moved the file selected here to the trash, out of sight.

vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/settings/share-collection-dialog', () => ({ ShareCollectionDialog: () => null }));

const NOTES = {
  id: 'f-notes', name: 'notes.txt', serverName: 'notes.txt', isDirectory: false, contentType: 'text/plain',
  contentLength: 10, lastModified: '2026-10-01T00:00:00Z', blobId: 'b-notes', parentId: null,
} as FileResource;

const calls = { onBatchDelete: vi.fn(async () => {}), onCut: vi.fn(), onCopy: vi.fn(), onPreviewFile: vi.fn(), onClearSelection: vi.fn() };

function browser(focused: boolean) {
  return (
    <PaneIdContext.Provider value="main">
      <ProTabFocusContext.Provider value={focused}>
        <FileBrowser
          {...browserProps(null)}
          resources={[NOTES]}
          selectedResources={new Set(['notes.txt'])}
          onDelete={calls.onBatchDelete}
          onBatchDelete={calls.onBatchDelete}
          onClearSelection={calls.onClearSelection}
          onCut={calls.onCut}
          onCopy={calls.onCopy}
          onPreviewFile={calls.onPreviewFile}
        />
      </ProTabFocusContext.Provider>
    </PaneIdContext.Provider>
  );
}

function setUp(focused: boolean) {
  showRoot();
  return render(browser(focused));
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const KEYS = [{ key: 'Delete' }, { key: 'x', ctrlKey: true }, { key: 'c', ctrlKey: true }, { key: 'Enter' }, { key: 'Escape' }];

describe('Files behind another Pro tab', () => {
  it('leaves every key alone', () => {
    setUp(false);
    for (const key of KEYS) fireEvent.keyDown(document.body, key);
    for (const call of Object.values(calls)) expect(call).not.toHaveBeenCalled();
  });

  it('answers them again when it is the tab in front', () => {
    const { rerender } = setUp(false);
    rerender(browser(true));
    fireEvent.keyDown(document.body, { key: 'Delete' });
    fireEvent.keyDown(document.body, { key: 'x', ctrlKey: true });
    expect(calls.onBatchDelete).toHaveBeenCalledTimes(1);
    expect(calls.onCut).toHaveBeenCalledWith(['notes.txt']);
  });
});
