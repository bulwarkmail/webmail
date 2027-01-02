// A grouped conversation had no way to print one of its messages: Print sat
// only in the reader's toolbar and printed the open message, and Ctrl+P did
// the same whichever message the user was reading. Each message now has its
// own ⋮ with Print, and Ctrl+P prints the message that has the focus.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsMobile: () => false,
}));
// exportOnlyFor: export is allowed for that login alone, off for every other subject.
const noExport = vi.hoisted(() => ({ value: false, noPrint: false, exportOnlyFor: null as string | null }));
vi.mock('@/hooks/use-device-policy', async (load) => ({
  ...await load<typeof import('@/hooks/use-device-policy')>(),
  useDevicePolicy: (subject?: unknown) => ({
    noExport: noExport.exportOnlyFor ? subject !== noExport.exportOnlyFor : noExport.value,
    noPrint: noExport.noPrint,
  }),
}));
// Remote content held back until the server's settings are known, or by them.
const heldBack = vi.hoisted(() => ({ value: false }));
vi.mock('@/hooks/use-third-party-mode', async (load) => ({
  ...await load<typeof import('@/hooks/use-third-party-mode')>(),
  useRemoteContentHeldBack: () => heldBack.value,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const { EmailViewer } = await import('../email-viewer');
const { MvExpandedConversationCard } = await import('../mv-conversation');
const { ThreadConversationView } = await import('../thread-conversation-view');

const mailboxes = [
  { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
] as unknown as Mailbox[];

function mail(n: number, text: string, overrides: Partial<Email> = {}): Email {
  return {
    id: `m${n}`, blobId: `b${n}`, threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
    from: [{ name: `Sender ${n}`, email: `s${n}@example.com` }], to: [{ name: 'Me', email: 'me@example.com' }],
    subject: `Offsite agenda ${n}`, receivedAt: `2026-01-0${n}T10:00:00Z`, preview: text,
    hasAttachment: false, size: 100,
    textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [], attachments: [],
    bodyValues: { '1': { value: text, isTruncated: false } },
    ...overrides,
  } as unknown as Email;
}

// Older message unread, so it opens unfolded; the newest is the open one.
const older = () => mail(1, 'First body', { keywords: {} });
const newest = () => mail(2, 'Newest body');

function renderPane() {
  const open = newest();
  return render(
    <EmailViewer
      email={open}
      mailboxes={mailboxes}
      selectedMailbox="inbox"
      currentMailboxRole="inbox"
      mvConversation={[older(), open]}
      conversationPane
    />,
  );
}

function capturePopup() {
  let written = '';
  const popup = {
    opener: window as Window | null,
    document: { write: (html: string) => { written += html; }, close: () => {}, querySelectorAll: () => [] },
    close: vi.fn(),
    focus: vi.fn(),
    print: vi.fn(),
  };
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
  return { popup, html: () => written };
}

function printCopy(): HTMLElement | null {
  return document.body.querySelector(':scope > [data-print-root]');
}
function printedBody(): string {
  return printCopy()?.querySelector('[data-message-print-body]')?.shadowRoot?.innerHTML ?? '';
}

beforeEach(() => {
  useSettingsStore.setState({ interfaceLayout: 'default', markAsReadDelay: -1 });
  // jsdom lays nothing out; the reader asks whether it is on screen.
  (HTMLElement.prototype as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
});

afterEach(() => {
  noExport.value = false;
  noExport.noPrint = false;
  noExport.exportOnlyFor = null;
  heldBack.value = false;
  useSettingsStore.setState({ mailViewMode: 'html' });
  act(() => { window.dispatchEvent(new Event('afterprint')); });
  delete (HTMLElement.prototype as unknown as { checkVisibility?: unknown }).checkVisibility;
  vi.restoreAllMocks();
});

describe('printing the whole conversation from Mountain View', () => {
  function renderConversation(getThreadEmails: IJMAPClient['getThreadEmails']) {
    useSettingsStore.setState({ interfaceLayout: 'mountain-view' });
    const open = newest();
    const folded = mail(1, 'First body', { bodyValues: undefined, preview: 'A teaser' });
    const onMarkConversationEmailRead = vi.fn();
    const client = { getThreadEmails, getAccountId: () => 'login' } as unknown as IJMAPClient;
    const view = render(
      <EmailViewer
        email={open}
        blobSource={{ client, accountId: 'owner' }}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        mvConversation={[folded, open]}
        onMarkConversationEmailRead={onMarkConversationEmailRead}
      />,
    );
    return { ...view, onMarkConversationEmailRead };
  }

  // The open message being plain text says nothing about the others' pictures.
  it('keeps the others\' pictures held back when the open message is plain text', async () => {
    heldBack.value = true;
    useSettingsStore.setState({ externalContentPolicy: 'allow' });
    const older = mail(1, 'First body', { htmlBody: [{ partId: '1', type: 'text/html' }] as Email['htmlBody'], textBody: [], bodyValues: { '1': { value: '<p>x</p><img src="https://t.example/p.gif">', isTruncated: false } } });
    renderConversation(vi.fn().mockResolvedValue([newest(), older]));
    const { popup, html } = capturePopup();
    fireEvent.click(screen.getByRole('button', { name: 'print_all' }));
    await waitFor(() => expect(popup.print).toHaveBeenCalledTimes(1));
    expect(html()).toContain("img-src data: blob:;");
    useSettingsStore.setState({ externalContentPolicy: 'ask' });
  });

  it('prints all bodies once in conversation order, including a folded message', async () => {
    const getThreadEmails = vi.fn().mockResolvedValue([newest(), mail(1, 'First body')]);
    const { container, onMarkConversationEmailRead } = renderConversation(getThreadEmails);
    const { popup, html } = capturePopup();
    fireEvent.click(screen.getByRole('button', { name: 'print_all' }));

    expect(window.open).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(popup.print).toHaveBeenCalledTimes(1));
    expect(getThreadEmails).toHaveBeenCalledExactlyOnceWith('t1', 'owner');
    expect(html()).toContain('First body');
    expect(html()).toContain('Newest body');
    expect(html().indexOf('First body')).toBeLessThan(html().indexOf('Newest body'));
    expect(html()).not.toContain('A teaser');
    expect(onMarkConversationEmailRead).not.toHaveBeenCalled();
    expect(container.querySelector('[data-mv-conversation-card][data-email-id="m1"]')).toBeInTheDocument();
  });

  it('closes the reserved popup instead of printing a partial conversation', async () => {
    const getThreadEmails = vi.fn().mockResolvedValue([newest()]);
    renderConversation(getThreadEmails);
    const { popup, html } = capturePopup();
    fireEvent.click(screen.getByRole('button', { name: 'print_all' }));

    await waitFor(() => expect(popup.close).toHaveBeenCalledTimes(1));
    expect(popup.print).not.toHaveBeenCalled();
    expect(html()).toBe('');
  });

  it('uses the plain-text reader preference for a folded HTML-only message', async () => {
    useSettingsStore.setState({ mailViewMode: 'plain' });
    const part = { partId: '1', blobId: 'html-1', size: 33, type: 'text/html' };
    const rich = mail(1, 'First body', {
      htmlBody: [part], textBody: [part],
      bodyValues: { '1': { value: '<p><strong>First body</strong></p>', isTruncated: false, isEncodingProblem: false } },
    });
    renderConversation(vi.fn().mockResolvedValue([newest(), rich]));
    const { popup, html } = capturePopup();
    fireEvent.click(screen.getByRole('button', { name: 'print_all' }));

    await waitFor(() => expect(popup.print).toHaveBeenCalledTimes(1));
    expect(html()).toContain('pr-message-body plain">First body');
    expect(html()).not.toContain('<strong>First body</strong>');
  });
});

describe('printing one message of a conversation', () => {
  it("offers Print in the message's own ⋮ and prints only that message", () => {
    const { container } = renderPane();
    const card = container.querySelector<HTMLElement>('[data-mv-conversation-expanded][data-email-id="m1"]')!;
    expect(card).not.toBeNull();
    const { popup, html } = capturePopup();

    fireEvent.click(within(card).getByRole('button', { name: 'more_actions' }));
    fireEvent.click(screen.getByTestId('conversation-message-print'));

    expect(popup.print).toHaveBeenCalledTimes(1);
    const page = html();
    expect(page).toContain('Offsite agenda 1');
    expect(page).toContain('Sender 1');
    expect(page).toContain('First body');
    expect(page).not.toContain('Newest body');
    expect(page).not.toContain('Offsite agenda 2');
  }, 30_000);

  it('prints the focused message on Ctrl+P, and the open one otherwise', () => {
    const { container } = renderPane();

    // Nothing in the conversation has the focus: the open message, as before.
    act(() => { window.dispatchEvent(new Event('beforeprint')); });
    expect(printedBody()).toContain('Newest body');
    act(() => { window.dispatchEvent(new Event('afterprint')); });

    // A click in the older message gives it the focus.
    const card = container.querySelector<HTMLElement>('[data-mv-conversation-expanded][data-email-id="m1"]')!;
    act(() => { card.focus(); });
    expect(document.activeElement).toBe(card);
    act(() => { window.dispatchEvent(new Event('beforeprint')); });
    expect(printCopy()!.querySelector('.pr-title')!.textContent).toBe('Offsite agenda 1');
    expect(printedBody()).toContain('First body');
    expect(printedBody()).not.toContain('Newest body');
  }, 30_000);

  it('works the same in the phone conversation view', () => {
    const emails = [older(), newest()];
    const { container } = render(
      <ThreadConversationView
        thread={{ threadId: 't1', emails, latestEmail: emails[1] } as never}
        emails={emails}
        onBack={() => {}}
      />,
    );
    const card = container.querySelector<HTMLElement>('[data-conversation-message="m1"]')!;
    expect(card).not.toBeNull();

    const { popup, html } = capturePopup();
    fireEvent.click(within(card).getByRole('button', { name: 'more_actions' }));
    fireEvent.click(screen.getByTestId('conversation-message-print'));
    expect(popup.print).toHaveBeenCalledTimes(1);
    expect(html()).toContain('First body');
    expect(html()).not.toContain('Newest body');

    act(() => { card.focus(); });
    act(() => { window.dispatchEvent(new Event('beforeprint')); });
    expect(printedBody()).toContain('First body');
  }, 30_000);
});


describe('viewing the source of one conversation message (#1833)', () => {
  const raw = 'Subject: Offsite agenda 1\r\n\r\nFirst body';
  const fetchBlob = vi.fn(async () => new Blob([raw]));
  const downloadBlob = vi.fn(async () => {});
  const fetchBlobAsObjectUrl = vi.fn(async () => 'blob:one');
  const blobSource = { client: { fetchBlob, downloadBlob, fetchBlobAsObjectUrl } as unknown as IJMAPClient, accountId: 'shared-owner' };

  function renderThread(phone: boolean, first = older()) {
    const open = newest();
    const emails = [first, open];
    const result = render(phone ? (
      <ThreadConversationView thread={{ threadId: 't1', emails, latestEmail: open } as never}
        emails={emails} onBack={() => {}} blobSource={blobSource} />
    ) : (
      <EmailViewer email={open} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
        mvConversation={emails} conversationPane blobSource={blobSource} />
    ));
    const card = result.container.querySelector<HTMLElement>(phone
      ? '[data-conversation-message="m1"]'
      : '[data-mv-conversation-expanded][data-email-id="m1"]')!;
    expect(card).not.toBeNull();
    return card;
  }

  beforeEach(() => {
    fetchBlob.mockClear();
    downloadBlob.mockClear();
  });

  it.each([
    ['default layout', false, 'default'],
    ['Mountain View', false, 'mountain-view'],
    ['phone thread', true, 'default'],
  ] as const)('opens the older message’s own source in %s', async (_, phone, interfaceLayout) => {
    useSettingsStore.setState({ interfaceLayout });
    const activeFetch = vi.fn();
    const oldClient = useAuthStore.getState().client;
    useAuthStore.setState({ client: { fetchBlob: activeFetch, getAccountId: () => 'active', getSieveAccountId: () => null } as unknown as IJMAPClient });
    try {
      const card = renderThread(phone);
      fireEvent.click(within(card).getByRole('button', { name: 'more_actions' }));
      fireEvent.click(screen.getByText('view_source'));
      expect(await screen.findByTestId('email-source')).toHaveTextContent('First body');
      // In that message's place alone, with no dialog.
      expect(card).toContainElement(screen.getByTestId('email-source'));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(fetchBlob).toHaveBeenCalledExactlyOnceWith('b1', 'message.eml', 'message/rfc822', 'shared-owner');
      expect(activeFetch).not.toHaveBeenCalled();
      fireEvent.click(within(card).getByRole('button', { name: 'export_email' }));
      await waitFor(() => expect(downloadBlob).toHaveBeenCalledExactlyOnceWith(
        'b1', expect.stringMatching(/\.eml$/), 'message/rfc822', 'shared-owner', { kind: 'export' },
      ));
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByTestId('email-source')).not.toBeInTheDocument();
      expect(card).toBeInTheDocument();
    } finally {
      useAuthStore.setState({ client: oldClient });
    }
  }, 30_000);

  it.each([false, true])('exports only the older message directly from its menu (phone %s)', async (phone) => {
    const card = renderThread(phone);
    fireEvent.click(within(card).getByRole('button', { name: 'more_actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'export_email' }));
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledExactlyOnceWith(
      'b1', expect.stringMatching(/\.eml$/), 'message/rfc822', 'shared-owner', { kind: 'export' },
    ));
  });

  it('drags each header as its own eml from the captured account', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Chrome/130');
    const card = renderThread(false);
    const olderHeader = card.querySelector<HTMLElement>('[data-mv-conversation-header]')!;
    const openHeader = document.querySelector<HTMLElement>('[data-mv-open-header]')!;
    for (const [header, id] of [[olderHeader, 'b1'], [openHeader, 'b2']] as const) {
      expect(header.draggable).toBe(true);
      fireEvent.pointerEnter(header);
      await waitFor(() => expect(fetchBlobAsObjectUrl).toHaveBeenCalledWith(
        id, expect.stringMatching(/\.eml$/), 'message/rfc822', 'shared-owner', { signal: expect.any(AbortSignal) },
      ));
      const setData = vi.fn();
      fireEvent.dragStart(header, { dataTransfer: { setData } });
      expect(setData).toHaveBeenCalledExactlyOnceWith('DownloadURL', expect.stringMatching(/^message\/rfc822:.*\.eml:blob:one$/));
      fireEvent.dragEnd(header);
    }
  });

  it.each(['forbidden export', 'missing message blob'] as const)('does not offer source for %s', (condition) => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Chrome/130');
    noExport.value = condition === 'forbidden export';
    const card = renderThread(false, condition === 'missing message blob' ? { ...older(), blobId: undefined } : older());
    fireEvent.click(within(card).getByRole('button', { name: 'more_actions' }));
    expect(screen.getByTestId('conversation-message-print')).toBeInTheDocument();
    expect(card.querySelector('[data-mv-conversation-header]')?.getAttribute('draggable')).not.toBe('true');
    expect(screen.queryByText('export_email')).toBeNull();
    expect(screen.queryByText('view_source')).not.toBeInTheDocument();
    expect(fetchBlob).not.toHaveBeenCalled();
  });

  it("shows the ⋮ when only the login the message is read through allows its source", () => {
    // The card and its menu must ask the same account: here the message has
    // no stamp, the conversation was read through login-b, and only login-b
    // allows export. With no replies and no Print, the ⋮ holds View source alone.
    noExport.exportOnlyFor = 'login-b';
    noExport.noPrint = true;
    const { container } = render(
      <MvExpandedConversationCard email={older()} timeFormat="24h" onCollapse={() => {}}
        blobSource={{ ...blobSource, clientAccountId: 'login-b' }} />,
    );
    const card = container.querySelector<HTMLElement>('[data-mv-conversation-expanded]')!;
    fireEvent.click(within(card).getByRole('button', { name: 'more_actions' }));
    expect(screen.getByText('view_source')).toBeInTheDocument();
    expect(screen.queryByTestId('conversation-message-print')).not.toBeInTheDocument();
  });
});

describe('deleting one message of a conversation (#2124)', () => {
  const blobSource = { client: { getAccountId: () => 'acc' } as unknown as IJMAPClient, clientAccountId: 'login-a' };

  it.each([
    ['default layout', false, 'default'],
    ['Mountain View', false, 'mountain-view'],
    ['phone thread', true, 'default'],
  ] as const)("offers Delete in each message's ⋮ in %s, for that message alone", (_, phone, interfaceLayout) => {
    useSettingsStore.setState({ interfaceLayout });
    const onDelete = vi.fn();
    const open = newest();
    const emails = [older(), open];
    const { container } = render(phone ? (
      <ThreadConversationView thread={{ threadId: 't1', emails, latestEmail: open } as never}
        emails={emails} onBack={() => {}} blobSource={blobSource} onDeleteMessage={onDelete} />
    ) : (
      <EmailViewer email={open} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
        mvConversation={emails} conversationPane blobSource={blobSource}
        onDeleteConversationEmail={(email, source) => onDelete(email, source)} />
    ));
    const card = container.querySelector<HTMLElement>(phone
      ? '[data-conversation-message="m1"]'
      : '[data-mv-conversation-expanded][data-email-id="m1"]')!;
    fireEvent.click(within(card).getByRole('button', { name: 'more_actions' }));
    fireEvent.click(screen.getByTestId('conversation-message-delete'));
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onDelete.mock.calls[0][0].id).toBe('m1');
    if (!phone) expect(onDelete.mock.calls[0][1]).toMatchObject({ clientAccountId: 'login-a' });

    // The open message's own ⋮ deletes the open message.
    const menus = [...container.querySelectorAll<HTMLElement>('[data-conversation-message-menu]')].filter((menu) => !card.contains(menu));
    expect(menus).toHaveLength(1);
    fireEvent.click(menus[0]);
    fireEvent.click(screen.getByTestId('conversation-message-delete'));
    expect(onDelete).toHaveBeenCalledTimes(2);
    expect(onDelete.mock.calls[1][0].id).toBe('m2');
  }, 30_000);

  it('offers no Delete for a draft in the phone thread', () => {
    const draft = mail(3, 'Draft body', { keywords: { $draft: true, $seen: true } });
    const emails = [older(), draft];
    const { container } = render(
      <ThreadConversationView thread={{ threadId: 't1', emails, latestEmail: emails[0] } as never}
        emails={emails} onBack={() => {}} blobSource={blobSource} onDeleteMessage={vi.fn()} />,
    );
    // A draft opens folded: unfold it to reach its ⋮.
    fireEvent.click(within(container.querySelector<HTMLElement>('[data-thread-email-id="m3"]')!).getByTestId('conversation-draft-label'));
    const card = container.querySelector<HTMLElement>('[data-conversation-message="m3"]')!;
    fireEvent.click(within(card).getByRole('button', { name: 'more_actions' }));
    expect(screen.getByTestId('conversation-message-print')).toBeInTheDocument();
    expect(screen.queryByTestId('conversation-message-delete')).not.toBeInTheDocument();
  });
});

describe('moving and labelling one message of a conversation (#2703)', () => {
  const blobSource = { client: { getAccountId: () => 'acc' } as unknown as IJMAPClient, clientAccountId: 'login-a' };
  const folders = [
    ...mailboxes,
    { id: 'archive', name: 'Archive', role: 'archive', parentId: null, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  beforeEach(() => {
    useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] });
  });

  it.each([
    ['default layout', false, 'default'],
    ['Mountain View', false, 'mountain-view'],
    ['phone thread', true, 'default'],
  ] as const)("moves and labels only the message behind the ⋮ in %s", (_, phone, interfaceLayout) => {
    useSettingsStore.setState({ interfaceLayout });
    const onMove = vi.fn();
    const onTag = vi.fn();
    const open = newest();
    const emails = [older(), open];
    const { container } = render(phone ? (
      <ThreadConversationView thread={{ threadId: 't1', emails, latestEmail: open } as never}
        emails={emails} onBack={() => {}} blobSource={blobSource}
        onMoveMessage={onMove} onSetMessageTag={onTag}
        actions={{ mailboxes: folders, selectedMailbox: 'inbox' }} />
    ) : (
      <EmailViewer email={open} mailboxes={folders} selectedMailbox="inbox" currentMailboxRole="inbox"
        mvConversation={emails} conversationPane blobSource={blobSource}
        onMoveConversationEmail={(email, mailboxId, source) => onMove(email, mailboxId, source)}
        onTagConversationEmail={(email, tagId, source) => onTag(email, tagId, source)} />
    ));
    const card = container.querySelector<HTMLElement>(phone
      ? '[data-conversation-message="m1"]'
      : '[data-mv-conversation-expanded][data-email-id="m1"]')!;

    fireEvent.click(within(card).getByRole('button', { name: 'more_actions' }));
    fireEvent.click(screen.getByTestId('conversation-message-move'));
    fireEvent.click(screen.getByTestId('move-to:archive'));
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove.mock.calls[0][0].id).toBe('m1');
    expect(onMove.mock.calls[0][1]).toBe('archive');
    if (!phone) expect(onMove.mock.calls[0][2]).toMatchObject({ clientAccountId: 'login-a' });

    // The open message's own ⋮ moves the open message, not the one just moved.
    const menus = [...container.querySelectorAll<HTMLElement>('[data-conversation-message-menu]')].filter((menu) => !card.contains(menu));
    expect(menus).toHaveLength(1);
    fireEvent.click(menus[0]);
    fireEvent.click(screen.getByTestId('conversation-message-tag'));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Work' }));
    expect(onTag).toHaveBeenCalledTimes(1);
    expect(onTag.mock.calls[0][0].id).toBe('m2');
    expect(onTag.mock.calls[0][1]).toBe('work');
  }, 30_000);

  it('offers neither Move nor Tag for a draft in the phone thread', () => {
    const draft = mail(3, 'Draft body', { keywords: { $draft: true, $seen: true } });
    const emails = [older(), draft];
    const { container } = render(
      <ThreadConversationView thread={{ threadId: 't1', emails, latestEmail: emails[0] } as never}
        emails={emails} onBack={() => {}} blobSource={blobSource}
        onMoveMessage={vi.fn()} onSetMessageTag={vi.fn()}
        actions={{ mailboxes: folders, selectedMailbox: 'inbox' }} />,
    );
    fireEvent.click(within(container.querySelector<HTMLElement>('[data-thread-email-id="m3"]')!).getByTestId('conversation-draft-label'));
    const card = container.querySelector<HTMLElement>('[data-conversation-message="m3"]')!;
    fireEvent.click(within(card).getByRole('button', { name: 'more_actions' }));
    expect(screen.queryByTestId('conversation-message-move')).not.toBeInTheDocument();
    expect(screen.queryByTestId('conversation-message-tag')).not.toBeInTheDocument();
  });

  it('hides Move and Tag in a read-only shared folder and in a read-only own account', async () => {
    const { ConversationMessageMenu } = await import('../conversation-message-menu');
    const { EmailContextMenu } = await import('../email-context-menu');

    const roFolder = {
      id: 'shared:inbox', originalId: 'inbox', name: 'Inbox', role: 'inbox', isShared: true, accountId: 'shared',
      myRights: { mayReadItems: true, mayAddItems: false, mayRemoveItems: false, maySetSeen: true, maySetKeywords: false },
    } as unknown as Mailbox;
    const ownArchive = { id: 'archive', name: 'Archive', role: 'archive', accountId: 'acc', myRights: { mayAddItems: true } } as unknown as Mailbox;
    const sharedMsg = mail(1, 'Shared', { mailboxIds: { 'shared:inbox': true } });
    const sharedClient = {
      getAccountId: () => 'acc',
      getSieveAccountId: () => null,
      getAccountInfo: (id: string) => ({ name: id, isPersonal: id === 'acc', isReadOnly: false, accountCapabilities: {} }),
    } as unknown as IJMAPClient;
    useAuthStore.setState({ client: sharedClient, activeAccountId: 'login-a' } as never);

    const { unmount } = render(
      <>
        <ConversationMessageMenu
          email={sharedMsg} blobSource={{ client: sharedClient, clientAccountId: 'login-a', accountId: 'shared' }}
          mailboxes={[ownArchive, roFolder]} selectedMailbox="shared:inbox"
          onMoveToMailbox={vi.fn()} onSetTag={vi.fn()} />
        <EmailContextMenu
          email={sharedMsg} position={{ x: 0, y: 0 }} isOpen onClose={vi.fn()} menuRef={{ current: null }}
          mailboxes={[ownArchive, roFolder]} selectedMailbox="shared:inbox"
          onMoveToMailbox={vi.fn()} onSetTag={vi.fn()} />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'more_actions' }));
    expect(screen.queryByTestId('conversation-message-move')).not.toBeInTheDocument();
    expect(screen.queryByTestId('conversation-message-tag')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ctx-move-to')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ctx-tag')).not.toBeInTheDocument();
    unmount();

    // Read-only own account where mailboxes omit accountId.
    const roOwnClient = {
      getAccountId: () => 'acc-ro',
      getSieveAccountId: () => null,
      getAccountInfo: (id: string) => (id === 'acc-ro' ? { name: 'RO', isPersonal: true, isReadOnly: true, accountCapabilities: {} } : null),
    } as unknown as IJMAPClient;
    useAuthStore.setState({ client: roOwnClient, activeAccountId: 'login-a' } as never);
    const ownFolders = [
      { id: 'inbox', name: 'Inbox', role: 'inbox', myRights: { mayAddItems: true, mayRemoveItems: true, maySetKeywords: true } },
      { id: 'archive', name: 'Archive', role: 'archive', myRights: { mayAddItems: true, mayRemoveItems: true, maySetKeywords: true } },
    ] as unknown as Mailbox[];
    const ownMsg = mail(2, 'Own', { mailboxIds: { inbox: true } });

    render(
      <>
        <ConversationMessageMenu
          email={ownMsg} blobSource={{ client: roOwnClient, clientAccountId: 'login-a' }}
          mailboxes={ownFolders} selectedMailbox="inbox"
          onMoveToMailbox={vi.fn()} onSetTag={vi.fn()} />
        <EmailContextMenu
          email={ownMsg} position={{ x: 0, y: 0 }} isOpen onClose={vi.fn()} menuRef={{ current: null }}
          mailboxes={ownFolders} selectedMailbox="inbox"
          onMoveToMailbox={vi.fn()} onSetTag={vi.fn()} />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'more_actions' }));
    expect(screen.queryByTestId('conversation-message-move')).not.toBeInTheDocument();
    expect(screen.queryByTestId('conversation-message-tag')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ctx-move-to')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ctx-tag')).not.toBeInTheDocument();
  });

  it('messageFolderRights uses some for maySetKeywords and scopes bare folder ids to the owning account', async () => {
    const { messageFolderRights } = await import('@/lib/move-targets');
    const full = { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true };
    const ro = { mayReadItems: true, mayAddItems: false, mayRemoveItems: false, maySetSeen: true, maySetKeywords: false };
    const inbox = { id: 'mb-1', name: 'Inbox', role: 'inbox', accountId: 'acc-own', myRights: full } as unknown as Mailbox;
    const locked = { id: 'mb-ret', name: 'Retention', accountId: 'acc-own', myRights: ro } as unknown as Mailbox;
    const client = { getAccountId: () => 'acc-own', getAccountInfo: () => ({ isReadOnly: false }) };

    const dual = messageFolderRights(mail(3, 'Dual', { mailboxIds: { 'mb-1': true, 'mb-ret': true } }), [inbox, locked], 'acc-own', client, 'mb-1');
    expect(dual.canMoveFrom).toBe(false);
    expect(dual.canTag).toBe(true);

    const roOwn = { id: 'mb-1', name: 'Locked', accountId: 'acc-own', isShared: false, myRights: ro } as unknown as Mailbox;
    const writableTeam = { id: 'acc-team:mb-1', originalId: 'mb-1', name: 'Team', accountId: 'acc-team', isShared: true, myRights: full } as unknown as Mailbox;
    const shared = messageFolderRights(mail(4, 'Team', { mailboxIds: { 'mb-1': true }, sourceAccountId: 'acc-team' }), [roOwn, writableTeam], 'acc-team', client, 'acc-team:mb-1');
    expect(shared.canMoveFrom).toBe(true);
    expect(shared.canTag).toBe(true);
  });
});
