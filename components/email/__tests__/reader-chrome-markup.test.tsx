import { act, fireEvent, render, screen, cleanup, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { clearAllHooks } from '@/lib/plugin-hooks';
import type { EmailViewerProps } from '../email-viewer';

// Dates in the markup are formatted in the machine's zone and, for "today"
// or "this week", against the clock: both pinned to what the snapshots were
// recorded with, so they hold on every machine (CI runs in UTC).
const savedZone = vi.hoisted(() => {
  const zone = process.env.TZ;
  process.env.TZ = 'Europe/Berlin';
  return zone;
});
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-14T10:00:00Z') }); });
afterAll(() => {
  vi.useRealTimers();
  if (savedZone === undefined) delete process.env.TZ;
  else process.env.TZ = savedZone;
});

// The reader's chrome as markup: the toolbar in both positions, the phone's
// action bar and More panel, the ⋮ menu, and the sender header for desktops
// and phones, in the layouts and folders that change them. Pinned so the
// markup, its order, its classes and its ARIA stay as they are when the code
// that draws them moves; and the actions do what they say.

const device = vi.hoisted(() => ({ isMobile: false }));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: device.isMobile, isTablet: false, isDesktop: !device.isMobile, isCompact: false }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: ({ name }: { name: string }) => <div data-slot={name} /> }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);

const { EmailViewer } = await import('../email-viewer');
const { useSettingsStore } = await import('@/stores/settings-store');

const mailboxes = [
  { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
  { id: 'archive', name: 'Archive', role: 'archive', parentId: null, myRights: { mayAddItems: true } },
  { id: 'junk', name: 'Junk', role: 'junk', parentId: null, myRights: { mayAddItems: true } },
  { id: 'trash', name: 'Trash', role: 'trash', parentId: null, myRights: { mayAddItems: true } },
  { id: 'drafts', name: 'Drafts', role: 'drafts', parentId: null, myRights: { mayAddItems: true } },
] as unknown as Mailbox[];

const message = (over: Partial<Email> = {}) => ({
  id: 'e1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ name: 'Alice Example', email: 'alice@example.com' }],
  to: [{ name: 'Bob', email: 'bob@example.com' }],
  cc: [{ name: 'Carol', email: 'carol@example.com' }],
  subject: 'Quarterly numbers', receivedAt: '2026-01-05T09:30:00Z', preview: 'Hello', hasAttachment: false, size: 100,
  textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }], attachments: [],
  bodyValues: { '1': { value: 'Hello Bob' } },
  ...over,
}) as unknown as Email;

const handlers = () => ({
  onReply: vi.fn(), onReplyAll: vi.fn(), onForward: vi.fn(), onForwardAsAttachment: vi.fn(),
  onDelete: vi.fn(), onArchive: vi.fn(), onToggleStar: vi.fn(), onMarkAsRead: vi.fn(), onSetTag: vi.fn(),
  onMarkAsSpam: vi.fn(), onUndoSpam: vi.fn(), onMoveToMailbox: vi.fn(),
  onNavigateNext: vi.fn(), onNavigatePrev: vi.fn(), onEditDraft: vi.fn(),
  onToggleFullscreen: vi.fn(), onOpenInWindow: vi.fn(), onBack: vi.fn(),
  onCancelScheduledForEdit: vi.fn(), onCancelScheduledSend: vi.fn(), onRescheduleScheduled: vi.fn(),
});

function show(props: Partial<EmailViewerProps> = {}, role = 'inbox') {
  const h = handlers();
  const view = render(
    <EmailViewer
      email={message()}
      mailboxes={mailboxes}
      selectedMailbox={role}
      currentMailboxRole={role}
      currentUserEmail="bob@example.com"
      {...h}
      {...props}
    />,
  );
  return { ...view, h };
}

/** The markup without what varies from run to run. */
function markup(root: Element | null): string {
  if (!root) return '(none)';
  const copy = root.cloneNode(true) as Element;
  copy.querySelectorAll('iframe').forEach((f) => f.removeAttribute('srcdoc'));
  // Icons by their class only; React's generated ids by their place.
  copy.querySelectorAll('svg').forEach((svg) => { svg.replaceChildren(); [...svg.attributes].forEach((a) => { if (a.name !== 'class') svg.removeAttribute(a.name); }); });
  return copy.outerHTML.replace(/_r_[0-9a-z]+_/g, '(id)');
}

/** The toolbar under the subject, when the reader has one there. */
function belowSubject(container: HTMLElement): Element | null {
  const next = container.querySelector('[data-reader-subject]')?.nextElementSibling ?? null;
  return next && !next.hasAttribute('data-reader-scroll') ? next : null;
}

/** The parts of the reader this test pins: toolbar, subject, sender headers, phone bar and panel. */
function chrome(container: HTMLElement) {
  const pick = (selector: string) => [...container.querySelectorAll(selector)].map(markup).join('\n') || '(none)';
  return [
    `top toolbar:\n${pick('[data-viewer-top-toolbar]')}`,
    `subject:\n${pick('[data-reader-subject]')}`,
    `below-subject toolbar:\n${markup(belowSubject(container))}`,
    `desktop sender:\n${pick('.desk\\:block')}`,
    `phone sender:\n${pick('[data-mobile-sender-header]')}`,
    `phone bar:\n${pick('nav')}`,
    `phone panel:\n${pick('[role="menu"]')}`,
    `reply row:\n${pick('[data-mv-reply-row]')}`,
  ].join('\n\n');
}

beforeEach(() => {
  clearAllHooks();
  device.isMobile = false;
  useSettingsStore.setState({
    toolbarPosition: 'top', showToolbarLabels: true, interfaceLayout: 'default', simpleMode: false,
    markAsReadDelay: -1, quickReplyEnabled: true,
    // "auto" writes dates in the language of the machine's operating system.
    dateLocale: 'en-GB',
  });
});
afterEach(() => cleanup());

describe('reader chrome markup', () => {
  const cases: [string, () => void, Partial<EmailViewerProps>, string?][] = [
    ['desktop, inbox, top toolbar', () => {}, {}],
    ['desktop, toolbar below the subject', () => useSettingsStore.setState({ toolbarPosition: 'below-subject' }), {}],
    ['desktop, no labels', () => useSettingsStore.setState({ showToolbarLabels: false }), {}],
    ['desktop, unread and starred', () => {}, { email: message({ keywords: { $flagged: true, $important: true } }) }],
    ['desktop, spam', () => {}, {}, 'junk'],
    ['desktop, trash', () => {}, { email: message({ mailboxIds: { trash: true } }) }, 'trash'],
    ['desktop, archive', () => {}, { email: message({ mailboxIds: { archive: true } }) }, 'archive'],
    ['desktop, draft', () => {}, { email: message({ keywords: { $seen: true, $draft: true } }) }, 'drafts'],
    ['desktop, scheduled', () => {}, { email: message({ isScheduled: true, scheduledUndoStatus: 'pending', scheduledSendAt: '2026-02-01T08:00:00Z' } as Partial<Email>) }],
    ['desktop, fullscreen', () => {}, { isFullscreen: true }],
    ['desktop, message from a file', () => {}, { savedFile: true }],
    ['desktop, move unavailable', () => {}, { onMoveToMailbox: undefined, moveUnavailableHint: 'Not here' }],
    ['desktop, no sender', () => {}, { email: message({ from: [] }) }],
    ['desktop, sender without a name', () => {}, { email: message({ from: [{ name: '', email: 'alice@example.com' }] }) }],
    ['desktop, conversation pane', () => {}, {
      conversationPane: true,
      mvConversation: [message({ id: 'e0', receivedAt: '2026-01-04T09:30:00Z' }), message()],
    }],
    ['desktop, Mountain View', () => useSettingsStore.setState({ interfaceLayout: 'mountain-view' }), {
      mvPosition: { index: 0, total: 3 }, mvFolderName: 'Inbox',
      mvConversation: [message({ id: 'e0', receivedAt: '2026-01-04T09:30:00Z' }), message()],
    }],
    ['phone, inbox', () => { device.isMobile = true; }, {}],
    ['phone, draft', () => { device.isMobile = true; }, { email: message({ keywords: { $seen: true, $draft: true } }) }, 'drafts'],
    ['phone, scheduled', () => { device.isMobile = true; }, { email: message({ isScheduled: true, scheduledUndoStatus: 'pending', scheduledSendAt: '2026-02-01T08:00:00Z' } as Partial<Email>) }],
    ['phone, no previous', () => { device.isMobile = true; }, { onNavigatePrev: undefined }],
    ['phone, Mountain View', () => { device.isMobile = true; useSettingsStore.setState({ interfaceLayout: 'mountain-view' }); }, {}],
  ];

  it.each(cases)('%s', async (_name, setup, props, role) => {
    setup();
    const { container } = show(props, role);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(chrome(container)).toMatchSnapshot();
  });

  it('the phone More panel, opened', async () => {
    device.isMobile = true;
    const { container } = show();
    fireEvent.click(screen.getAllByRole('button', { name: 'more_actions' })[0]);
    // Settled once the panel has taken the focus (a frame after it opens).
    await waitFor(() => expect(container.querySelector('[role="menu"]')!.contains(document.activeElement)).toBe(true));
    expect(markup(container.querySelector('[role="menu"]'))).toMatchSnapshot();
  });

  it('the desktop ⋮ menu, opened', async () => {
    show();
    fireEvent.click(screen.getAllByRole('button', { name: 'more_actions' })[0]);
    // Settled once the menu is placed and has taken the focus.
    await waitFor(() => expect(document.querySelector('[role="menu"]')!.contains(document.activeElement)).toBe(true));
    expect(markup(document.querySelector('[role="menu"]'))).toMatchSnapshot();
  });
});

describe('reader actions', () => {
  it('runs the toolbar actions', () => {
    const { h, container } = show();
    const toolbar = container.querySelector('[data-viewer-top-toolbar]') as HTMLElement;
    const byTitle = (title: string) => toolbar.querySelector(`[title^="${title}"]`) as HTMLElement;
    fireEvent.click(byTitle('reply_all'));
    fireEvent.click(byTitle('reply'));
    fireEvent.click(byTitle('forward'));
    fireEvent.click(byTitle('archive'));
    fireEvent.click(byTitle('delete'));
    fireEvent.click(byTitle('mark_unread'));
    fireEvent.click(byTitle('spam.button_title'));
    fireEvent.click(byTitle('open_in_window'));
    fireEvent.click(byTitle('fullscreen'));
    expect(h.onReply).toHaveBeenCalledTimes(1);
    expect(h.onReply).toHaveBeenCalledWith();
    expect(h.onReplyAll).toHaveBeenCalledTimes(1);
    expect(h.onForward).toHaveBeenCalledTimes(1);
    expect(h.onArchive).toHaveBeenCalledTimes(1);
    expect(h.onDelete).toHaveBeenCalledTimes(1);
    expect(h.onMarkAsRead).toHaveBeenCalledWith('e1', false);
    expect(h.onMarkAsSpam).toHaveBeenCalledTimes(1);
    expect(h.onOpenInWindow).toHaveBeenCalledTimes(1);
    expect(h.onToggleFullscreen).toHaveBeenCalledTimes(1);
  });

  it('runs the phone bar actions', () => {
    device.isMobile = true;
    const { h, container } = show();
    const bar = container.querySelector('nav') as HTMLElement;
    const buttons = [...bar.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['previous', 'reply', 'reply_all', 'forward', 'next']);
    buttons.forEach((b) => fireEvent.click(b));
    expect(h.onNavigatePrev).toHaveBeenCalledTimes(1);
    expect(h.onReply).toHaveBeenCalledWith();
    expect(h.onReplyAll).toHaveBeenCalledTimes(1);
    expect(h.onForward).toHaveBeenCalledTimes(1);
    expect(h.onNavigateNext).toHaveBeenCalledTimes(1);
  });

  it('edits a draft from the phone bar and the toolbar', () => {
    device.isMobile = true;
    const { h, container } = show({ email: message({ keywords: { $seen: true, $draft: true } }) }, 'drafts');
    fireEvent.click(container.querySelector('nav button[aria-label="tooltips.edit_draft"]') as HTMLElement);
    fireEvent.click(screen.getByTestId('edit-draft'));
    expect(h.onEditDraft).toHaveBeenCalledTimes(2);
    expect(h.onReply).not.toHaveBeenCalled();
  });

  it('replies from the sender line in a conversation', () => {
    const { h, container } = show({
      conversationPane: true,
      mvConversation: [message({ id: 'e0', receivedAt: '2026-01-04T09:30:00Z' }), message()],
    });
    const actions = container.querySelector('[data-mv-sender-actions]') as HTMLElement;
    fireEvent.click(actions.querySelector('[aria-label="reply"]') as HTMLElement);
    fireEvent.click(actions.querySelector('[aria-label="reply_all"]') as HTMLElement);
    fireEvent.click(actions.querySelector('[aria-label="forward"]') as HTMLElement);
    expect(h.onReply).toHaveBeenCalledWith();
    expect(h.onReplyAll).toHaveBeenCalledTimes(1);
    expect(h.onForward).toHaveBeenCalledTimes(1);
  });
});

describe('the buttons in the message header', () => {
  beforeEach(() => useSettingsStore.setState({ toolbarPosition: 'header' }));

  it('has the main actions there, in order, and the rest under More', () => {
    const { h, container } = show();
    const actions = [...container.querySelectorAll<HTMLElement>('[data-reader-header-actions] [data-reader-action]')];
    expect(actions.map((el) => el.dataset.readerAction)).toEqual(['reply', 'reply_all', 'forward', 'archive', 'spam', 'delete', 'more']);
    expect(container.querySelector('[data-viewer-top-toolbar]')).toBeNull();
    fireEvent.click(actions[4]);
    expect(h.onMarkAsSpam).toHaveBeenCalledTimes(1);
    fireEvent.click(actions[6]);
    const keys = [...document.querySelectorAll('[role="menu"] [data-testid]')].map((el) => el.getAttribute('data-testid'));
    expect(keys).toEqual(expect.arrayContaining(['ctx-move-to', 'ctx-tag', 'ctx-mark-unread', 'ctx-print', 'ctx-open-window']));
  });

  it('gives a phone its toolbar on top', () => {
    device.isMobile = true;
    const { container } = show();
    expect(container.querySelector('[data-viewer-top-toolbar]')).not.toBeNull();
    expect(container.querySelector('[data-reader-header-actions]')).toBeNull();
  });
});
