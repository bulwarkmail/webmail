import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentRef, OpenableDocument } from '@/lib/documents/types';
import { documentWindowUrl } from '@/lib/documents/window-url';

// Where a document opens: what the setting says, a tab in Pro, and here when a window can't
// be had. Never twice.
const windows = vi.hoisted(() => ({ available: true, opens: true, opened: [] as unknown[][] }));
vi.mock('@/lib/popout/support', () => ({ documentWindowsAvailable: () => windows.available, composerPopoutsAvailable: () => true }));
vi.mock('@/lib/popout/open', () => ({ openDocumentWindow: (...args: unknown[]) => { windows.opened.push(args); return windows.opens; } }));
const toast = vi.hoisted(() => ({ warning: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast }));

const { openDocument, reserveDocumentPlace, documentsOpenIn } = await import('@/lib/documents/open-document');
const { openPopoutChannel } = await import('@/lib/popout/channel');
const { noteProShell } = await import('@/lib/pro-shell');
const { useOpenDocumentsStore } = await import('@/stores/open-documents-store');
const { storedTabs, useProTabStore } = await import('@/stores/pro-tab-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { DEFAULT_FILES_SETTINGS } = await import('@/lib/files-settings');

const doc: OpenableDocument = { kind: 'file', id: 'f1', login: 'a', owner: 'acc', name: 'Budget.xlsx' };
const setting = (openDocumentsIn: 'here' | 'browser-tab' | 'window') => useSettingsStore.setState({ filesSettings: { ...DEFAULT_FILES_SETTINGS, openDocumentsIn } });
const overlays = () => useOpenDocumentsStore.getState().documents.map((entry) => [entry.doc.name, entry.place]);
const documentTabs = () => useProTabStore.getState().tabs.filter((tab) => tab.kind === 'document');
let leavePro = () => {};

beforeEach(() => {
  Object.assign(windows, { available: true, opens: true, opened: [] });
  toast.warning.mockReset();
  useOpenDocumentsStore.setState({ documents: [], question: null });
  useProTabStore.setState({ tabs: [{ id: 'mail', kind: 'mail', labelKey: 'mail', closeable: false, paneId: 'main' }], activeTabId: 'mail', activeSplitTabId: null, focusedPaneId: 'main', loadedTabIds: [], tabHistory: [], closedTabs: [] });
  setting('here');
});
afterEach(() => { leavePro(); leavePro = () => {}; delete window.bulwarkDesktop; });

describe('opening a document', () => {
  it('opens over the page, or in a tab while the Pro shell is up', () => {
    openDocument(doc, { blockedText: 'blocked' });
    expect(overlays()).toEqual([['Budget.xlsx', 'overlay']]);
    useOpenDocumentsStore.setState({ documents: [] });
    leavePro = noteProShell();
    openDocument(doc, { blockedText: 'blocked' });
    expect(overlays()).toEqual([]);
    expect(documentTabs()).toMatchObject([{ title: 'Budget.xlsx' }]);
  });

  it('opens in a window or a browser tab when the setting says so, at once', () => {
    setting('browser-tab');
    openDocument(doc, { blockedText: 'blocked' });
    expect(windows.opened).toEqual([[doc, 'browser-tab']]);
    expect(overlays()).toEqual([]);
  });

  it('says so and opens here when the browser blocked the window', () => {
    setting('window');
    windows.opens = false;
    openDocument(doc, { blockedText: 'blocked' });
    expect(toast.warning).toHaveBeenCalledWith('blocked');
    expect(overlays()).toEqual([['Budget.xlsx', 'overlay']]);
  });

  it('opens here in an app whose windows know no documents, and never in a browser tab in the desktop app', () => {
    setting('browser-tab');
    window.bulwarkDesktop = { version: 1 } as never;
    expect(documentsOpenIn()).toBe('window');
    windows.available = false;
    expect(documentsOpenIn()).toBe('here');
  });

  it('goes to the tab that has it, whatever the setting says by now', () => {
    leavePro = noteProShell();
    openDocument(doc, { blockedText: 'blocked' });
    useProTabStore.getState().setActiveTab('mail');
    setting('window');
    openDocument(doc, { blockedText: 'blocked' });
    expect(windows.opened).toEqual([]);
    expect(documentTabs()).toHaveLength(1);
    expect(useProTabStore.getState().activeTabId).toBe(documentTabs()[0].id);
  });
});

describe('a place kept for a file that is still being made', () => {
  const answers = async (settle: (kept: ReturnType<typeof reserveDocumentPlace>) => void) => {
    setting('window');
    const kept = reserveDocumentPlace({ blockedText: 'blocked' });
    const { waitId } = windows.opened[0][0] as { waitId: string };
    const heard: (DocumentRef | null)[] = [];
    const channel = openPopoutChannel((message) => { if (message.type === 'document-given' && message.waitId === waitId) heard.push(message.doc); });
    settle(kept);
    await vi.waitFor(() => expect(heard.length).toBeGreaterThan(0));
    channel?.close();
    return heard[0];
  };

  it('opens the window in the click and tells it later which file it is for, by its ids', async () => {
    const given = await answers((kept) => kept.open(doc));
    expect(documentWindowUrl(given!)).toContain('/popout/document?kind=file&id=f1&account=a&owner=acc');
    expect(JSON.stringify(given)).not.toContain('Budget');
  });

  it('closes it when there is no file after all', async () => {
    expect(await answers((kept) => kept.cancel())).toBeNull();
  });
});

it('opens here what no address could name: a part of a message that is no attachment of it', () => {
  leavePro = noteProShell();
  setting('window');
  openDocument({ kind: 'attachment', id: 'blob2', login: 'a', owner: 'acc', name: 'Nested.docx' }, { blockedText: '' });
  expect(windows.opened).toHaveLength(0);
  expect(documentTabs()).toHaveLength(1);
});

describe('the stored tab', () => {
  it('has the ids and never a name, and leaves out an attachment nothing could name again', () => {
    leavePro = noteProShell();
    openDocument(doc, { blockedText: '' });
    openDocument({ kind: 'attachment', id: 'blob', login: 'a', owner: 'acc', name: 'Secret.docx', messageId: 'm1' }, { blockedText: '' });
    openDocument({ kind: 'attachment', id: 'blob2', login: 'a', owner: 'acc', name: 'Nested.docx' }, { blockedText: '' });
    const stored = storedTabs(useProTabStore.getState().tabs).filter((tab) => tab.kind === 'document');
    expect(stored.map((tab) => tab.documentData)).toEqual([
      { kind: 'file', id: 'f1', login: 'a', owner: 'acc', messageId: undefined },
      { kind: 'attachment', id: 'blob', login: 'a', owner: 'acc', messageId: 'm1' },
    ]);
    expect(JSON.stringify(stored)).not.toMatch(/Budget|Secret|Nested/);
  });
});
