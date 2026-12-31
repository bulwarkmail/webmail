import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { mailOrigin, markOrigin } from '@/lib/mail-origin';

// Tabs: a double click opens the message in a tab in front, a middle click behind this one,
// and "side" in the other pane. A draft is written on in the composer, never read in a tab.

const list = vi.hoisted(() => ({ props: {} as Record<string, (...args: unknown[]) => void> }));
vi.mock('@/components/email/email-list', () => ({ EmailList: (props: typeof list.props) => { list.props = props; return null; } }));

const { renderMailList } = await import('../mail-list');
const { useProTabStore } = await import('@/stores/pro-tab-store');
const { openFolderInTab } = await import('@/components/layout/sidebar/folder-tabs');
const { useAuthStore } = await import('@/stores/auth-store');
const { useEmailStore } = await import('@/stores/email-store');

const mail = (id: string, keywords = {}): Email => ({ id, subject: `Subject ${id}`, keywords, mailboxIds: { in: true }, sourceClientAccountId: 'login', sourceAccountId: 'acc' }) as unknown as Email;
const handleEditDraft = vi.fn(async () => {});
const openInTabRef = { current: null as null | ((email: Email, where: 'front') => void) };
const show = (proPaneId: 'main' | 'split' = 'main', isEmbedded = true, viewMailboxes: object[] = []) => render(renderMailList(useEmailStore.getState, {
  openInTabRef, onOpenedElsewhere: vi.fn(),
  activeEmails: [], isEmbedded, proPaneId, handleEditDraft, reportDraftOpenFailure: vi.fn(), viewMailboxes, selectedMailbox: 'in', searchQuery: '',
  searchFilters: {}, t: (key: string) => key, activeAccountId: 'login', viewingAccountId: null, isScheduledView: false, windowDoubleClick: false,
} as never));
const tabs = () => useProTabStore.getState().tabs.filter((tab) => tab.kind !== 'mail');
const shown = () => useProTabStore.getState().activeTabId;

beforeEach(() => {
  handleEditDraft.mockClear();
  useAuthStore.setState({ activeAccountId: 'login' });
  useProTabStore.setState({
    tabs: [{ id: 'home-mail', kind: 'mail', labelKey: 'mail', closeable: false, paneId: 'main' }], activeTabId: 'home-mail', activeSplitTabId: null,
    focusedPaneId: 'main', loadedTabIds: ['home-mail'], tabHistory: ['home-mail'], closedTabs: [],
  });
});
afterEach(() => cleanup());

describe('opening a message from the list', () => {
  it('in front with a double click, behind with a middle click, once per message', () => {
    show();
    act(() => list.props.onOpenInTab(mail('m1'), 'background'));
    expect(tabs().map((tab) => tab.emailData?.emailId)).toEqual(['m1']);
    expect(shown()).toBe('home-mail');
    act(() => list.props.onEmailDoubleClick(mail('m2')));
    expect(shown()).toBe(tabs()[1].id);
    act(() => list.props.onEmailDoubleClick(mail('m1')));
    expect(tabs()).toHaveLength(2);
    expect(shown()).toBe(tabs()[0].id);
    expect(tabs()[0].emailData).toMatchObject({ clientAccountId: 'login', accountId: 'acc' });
  });

  it('from where its row was read, with another folder open by then', () => {
    const client = { getAccountId: () => 'acc', getServerUrl: () => 'https://mail.example' };
    useAuthStore.setState({ client, getClientForAccount: () => client } as never);
    const row = markOrigin({ ...mail('m1'), sourceClientAccountId: undefined, sourceAccountId: undefined }, mailOrigin('https://mail.example', 'acc', 'acc'));
    show('main', true, [{ id: 'in', isShared: true, accountId: 'team' }]);
    act(() => list.props.onOpenInTab(row, 'front'));
    expect(tabs()[0].emailData).toMatchObject({ clientAccountId: 'login', accountId: '' });
  });

  it('in front with Enter, which outside Pro has nothing to open', () => {
    show();
    act(() => openInTabRef.current!(mail('m1'), 'front'));
    expect(shown()).toBe(tabs()[0].id);
    cleanup();
    show('main', false);
    expect(openInTabRef.current).toBeNull();
  });

  it('to the side of the pane the list is in, whichever that is', () => {
    show('main');
    act(() => list.props.onOpenInTab(mail('m1'), 'side'));
    expect(tabs()[0].paneId).toBe('split');
    cleanup();
    show('split');
    act(() => list.props.onOpenInTab(mail('m2'), 'side'));
    expect(tabs()[1].paneId).toBe('main');
  });

  it('writes on a draft', () => {
    show();
    act(() => list.props.onEmailDoubleClick(mail('d1', { $draft: true })));
    expect(handleEditDraft).toHaveBeenCalledTimes(1);
    expect(tabs()).toHaveLength(0);
  });

  it('is not offered outside the Pro shell', () => {
    show('main', false);
    expect(list.props.onOpenInTab).toBeUndefined();
  });
});

describe('opening a folder', () => {
  it('in front, behind or to the side, with the active login named or the other one', () => {
    act(() => openFolderInTab({ mailboxId: 'f1', name: 'Projects', accountId: null }, 'main'));
    expect(tabs()[0].folderData).toMatchObject({ accountId: 'login', mailboxId: 'f1' });
    expect(shown()).toBe(tabs()[0].id);
    act(() => openFolderInTab({ mailboxId: 'f1', name: 'Projects', accountId: 'login-b' }, 'main', 'background'));
    expect(tabs()).toHaveLength(2);
    expect(shown()).toBe(tabs()[0].id);
    act(() => openFolderInTab({ mailboxId: 'f2', name: 'House', accountId: null }, 'main', 'side'));
    expect(tabs()[2].paneId).toBe('split');
  });
});

describe('a folder row in the tree', () => {
  it('opens with a middle click without changing the folder on screen', async () => {
    const { MailboxTreeRows } = await import('@/components/layout/sidebar/mailbox-tree');
    const { EmbeddedContext } = await import('@/hooks/use-is-embedded');
    const { DragDropProvider } = await import('@/contexts/drag-drop-context');
    const onSelect = vi.fn();
    const node = { id: 'f1', name: 'Projects', role: null, depth: 0, children: [], unreadEmails: 0, totalEmails: 1, sortOrder: 0 };
    render(
      <EmbeddedContext.Provider value={true}>
        <DragDropProvider>
          <MailboxTreeRows nodes={[node] as never} selectedMailbox="in" expandedFolders={new Set()} onMailboxSelect={onSelect} onToggleExpand={() => {}} isCollapsed={false} colorful={false} />
        </DragDropProvider>
      </EmbeddedContext.Provider>,
    );
    fireEvent(screen.getByText('Projects'), new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    expect(tabs()[0].folderData?.mailboxId).toBe('f1');
    expect(onSelect).not.toHaveBeenCalled();
  });
});
