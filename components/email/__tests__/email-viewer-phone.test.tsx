import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useSettingsStore } from '@/stores/settings-store';

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: true, isTablet: false, isDesktop: false }),
  useMediaQuery: () => false,
}));

vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));

vi.mock('@/components/plugins/plugin-slot', () => ({
  PluginSlot: () => null,
}));

vi.mock('@/hooks/use-plugin-slot-offers', () => ({
  usePluginSlotOffers: () => [],
}));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);

const { EmailViewer } = await import('../email-viewer');

// Each part sets the settings it needs; none may carry over into the next.
const settingsAtStart = useSettingsStore.getState();
afterEach(() => { useSettingsStore.setState(settingsAtStart, true); });

describe('the More panel', () => {
  // The viewer reaches far beyond the toolbar - iframes, plugins, the tour, drag
  // handling. None of that is what these tests are about, so it is stubbed down
  // to the pieces the More menu actually reads.

  // jsdom ships no ResizeObserver; the toolbar's overflow measurement wants one.

  const email: Email = {
    id: 'e1',
    blobId: 'b1',
    threadId: 't1',
    mailboxIds: { inbox: true },
    keywords: { $seen: true },
    from: [{ name: 'Alice', email: 'alice@example.com' }],
    to: [{ name: 'Bob', email: 'bob@example.com' }],
    subject: 'Hello',
    receivedAt: '2026-01-01T00:00:00Z',
    preview: 'Hello',
    hasAttachment: false,
    size: 100,
    textBody: [],
    htmlBody: [],
    attachments: [],
    bodyValues: {},
  } as unknown as Email;

  const mailboxes: Mailbox[] = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
    { id: 'archive', name: 'Archive', role: 'archive', parentId: null, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  function renderViewer(props: Partial<React.ComponentProps<typeof EmailViewer>> = {}) {
    return render(
      <EmailViewer
        email={email}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        currentMailboxRole="inbox"
        onMoveToMailbox={vi.fn()}
        onSetTag={vi.fn()}
        {...props}
      />,
    );
  }

  /** Focus is handed over a frame late so the sub-view can render first. */
  function flushFrames() {
    act(() => {
      vi.advanceTimersByTime(32);
    });
  }

  /** How a tap reaches the page: the outside-click watcher listens on mousedown. */
  function tap(element: HTMLElement) {
    fireEvent.mouseDown(document.body === element ? element : element, { bubbles: true });
    fireEvent.click(element);
  }

  function openMoreMenu() {
    tap(screen.getByRole('button', { name: 'more_actions' }));
    flushFrames();
  }

  describe('email viewer More actions menu', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout'] });
      useSettingsStore.setState({
        emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }],
      } as never);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('opens the tag sub-view instead of closing the menu (#779)', () => {
      renderViewer();
      openMoreMenu();

      const menu = screen.getByRole('menu', { name: 'more_actions' });
      tap(within(menu).getByRole('menuitem', { name: /tag/i }));
      flushFrames();

      // The panel is still on screen, now showing the tags rather than the top level.
      const subMenu = screen.getByRole('menu', { name: 'tag' });
      expect(subMenu).not.toHaveAttribute('inert');
      expect(within(subMenu).getByRole('menuitemcheckbox', { name: /Work/ })).toBeInTheDocument();
    });

    it('offers Move to as a sub-view of its own', () => {
      const onMoveToMailbox = vi.fn();
      renderViewer({ onMoveToMailbox });
      openMoreMenu();

      const menu = screen.getByRole('menu', { name: 'more_actions' });
      tap(within(menu).getByRole('menuitem', { name: /move_to/i }));
      flushFrames();

      const subMenu = screen.getByRole('menu', { name: 'move_to' });
      // Named as the sidebar names it (the i18n mock renders the key).
      tap(within(subMenu).getByRole('menuitem', { name: /mailboxes.archive/ }));

      expect(onMoveToMailbox).toHaveBeenCalledWith('archive');
    });

    it('moves focus into the sub-view and back onto the row that opened it', () => {
      renderViewer();
      openMoreMenu();

      const menu = screen.getByRole('menu', { name: 'more_actions' });
      tap(within(menu).getByRole('menuitem', { name: /tag/i }));
      flushFrames();

      expect(document.activeElement).toBe(
        within(screen.getByRole('menu', { name: 'tag' })).getByRole('menuitemcheckbox', { name: /Work/ }),
      );

      fireEvent.keyDown(screen.getByRole('menu', { name: 'tag' }), { key: 'Escape' });
      flushFrames();

      // Escape backs out of the sub-view rather than dismissing the whole menu.
      const reopened = screen.getByRole('menu', { name: 'more_actions' });
      expect(document.activeElement).toBe(within(reopened).getByRole('menuitem', { name: /tag/i }));
    });

    it('still closes when the tap lands outside the panel', () => {
      renderViewer();
      openMoreMenu();

      fireEvent.mouseDown(document.body);

      expect(screen.getByRole('menu', { name: 'more_actions' })).toHaveAttribute('inert');
    });

    it('only slides once the user has opened it, so it cannot flash on mount', () => {
      renderViewer();

      // Mounted off-canvas with no transition: WebKit would otherwise animate
      // the fresh panel from on-screen to off-screen on the first paint.
      const panel = screen.getByRole('menu', { name: 'more_actions' });
      expect(panel).toHaveAttribute('inert');
      expect(panel.className).toContain('translate-x-full');
      expect(panel.className).not.toContain('transition-transform');

      openMoreMenu();

      expect(panel.className).toContain('translate-x-0');
      expect(panel.className).toContain('transition-transform');

      fireEvent.mouseDown(document.body);

      // Closing keeps the transition so the panel slides out instead of vanishing.
      expect(panel.className).toContain('translate-x-full');
      expect(panel.className).toContain('transition-transform');
    });
  });

  describe('phone More panel parity', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('offers the message and conversation links the row menu has, and no keyboard shortcuts', () => {
      renderViewer({ onShowShortcuts: vi.fn() } as never);
      openMoreMenu();
      const menu = screen.getByRole('menu', { name: 'more_actions' });
      expect(within(menu).getByRole('menuitem', { name: /copy_message/ })).toBeTruthy();
      expect(within(menu).getByRole('menuitem', { name: /copy_conversation/ })).toBeTruthy();
      expect(within(menu).queryByRole('menuitem', { name: /keyboard_shortcuts/ })).toBeNull();
    });
  });
  describe('phone touch targets (MAIL-18)', () => {
    it('draws the panel close at 44px and gives the subject star the touch hit area', () => {
      renderViewer({ onToggleStar: vi.fn() });
      const close = screen.getByTestId('more-panel-close');
      expect(close.className).toContain('h-11');
      expect(close.className).toContain('w-11');
      const star = screen.getByTestId('subject-star');
      expect(star).toHaveAccessibleName('star');
      expect(star.className).toContain('large-targets:after:min-h-11');
    });
  });

  // R8: a key hint means nothing on a touch screen, and a screen reader read
  // "Reply (r)". The names are the plain ones; a hint stays in the tooltip.
  describe('phone reader names (MAIL-20)', () => {
    it('names the bottom bar and the star without key hints', () => {
      renderViewer({ onToggleStar: vi.fn(), onReply: vi.fn(), onReplyAll: vi.fn(), onForward: vi.fn() });
      expect(screen.getByTestId('subject-star')).toHaveAccessibleName('star');
      for (const name of ['reply', 'reply_all', 'forward']) {
        expect(screen.getAllByRole('button', { name }).length).toBeGreaterThan(0);
      }
      const hinted = screen.queryAllByRole('button').filter((b) => /^tooltips\.(reply|reply_all|forward|star|unstar)$/.test(b.getAttribute('aria-label') ?? ''));
      expect(hinted).toEqual([]);
    });
  });

  // The phone bar said "Spam" where every menu says "Report spam".
  describe('reader spam button name', () => {
    it('says Report spam like the menus, and Not spam in the Spam folder', () => {
      const { unmount } = renderViewer({ onMarkAsSpam: vi.fn(), onUndoSpam: vi.fn() });
      expect(screen.getAllByRole('button', { name: 'spam.button_title' }).length).toBeGreaterThan(0);
      expect(screen.queryAllByRole('button', { name: 'spam_short' })).toEqual([]);
      unmount();
      renderViewer({ onMarkAsSpam: vi.fn(), onUndoSpam: vi.fn(), currentMailboxRole: 'junk' });
      expect(screen.getAllByRole('button', { name: 'spam.not_spam_title' }).length).toBeGreaterThan(0);
    });
  });
});

describe('a Mountain View conversation', () => {
  // #1224: on the phone Mountain View showed threads in a separate view, newest
  // first and without the to/cc/bcc details. The phone viewer now draws the same
  // conversation as the desktop one: oldest first, every message foldable, and
  // each unfolded message has its own details.

  const mailboxes: Mailbox[] = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  function mail(n: number, overrides: Partial<Email> = {}): Email {
    return {
      id: `m${n}`,
      blobId: `b${n}`,
      threadId: 't1',
      mailboxIds: { inbox: true },
      keywords: { $seen: true },
      from: [{ name: `Sender ${n}`, email: `s${n}@example.com` }],
      to: [{ name: 'Me', email: 'me@example.com' }],
      subject: 'Subject',
      receivedAt: `2026-01-0${n}T10:00:00Z`,
      preview: `Preview ${n}`,
      hasAttachment: false,
      size: 100,
      textBody: [{ partId: '1', type: 'text/plain' }],
      htmlBody: [],
      attachments: [],
      bodyValues: { '1': { value: `Body ${n}`, isTruncated: false } },
      ...overrides,
    } as unknown as Email;
  }

  const cardIds = (c: HTMLElement) =>
    [...c.querySelectorAll('[data-mv-conversation-card], [data-mv-conversation-expanded]')].map((e) => e.getAttribute('data-email-id'));

  describe('Mountain View conversation on the phone (#1224)', () => {
    beforeEach(() => {
      useSettingsStore.setState({ interfaceLayout: 'mountain-view', markAsReadDelay: -1 });
    });

    it('draws the conversation oldest first around the open message', () => {
      const open = mail(3);
      const { container } = render(
        <EmailViewer email={open} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
          mvConversation={[mail(1), mail(2), open]} />,
      );
      expect(cardIds(container)).toEqual(['m1', 'm2']);
      const before = container.querySelector('[data-mv-conversation-before]')!;
      const openHeader = container.querySelector('[data-mv-open-header-mobile]')!;
      expect(before.compareDocumentPosition(openHeader) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('shows cc and bcc of an unfolded message in its details', () => {
      const older = mail(1, {
        cc: [{ name: 'Carol', email: 'carol@example.com' }],
        bcc: [{ name: 'Dave', email: 'dave@example.com' }],
      });
      const open = mail(2);
      const { container } = render(
        <EmailViewer email={open} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
          mvConversation={[older, open]} />,
      );
      fireEvent.click(screen.getByText('Sender 1'));
      expect(container.querySelector('[data-mv-conversation-details]')).toBeNull();

      fireEvent.click(container.querySelector('[data-mv-conversation-expanded] [data-message-details-toggle]')!);
      const details = container.querySelector('[data-mv-conversation-details]') as HTMLElement;
      expect(details).not.toBeNull();
      // The open message's details panel names each recipient, the address is in its card.
      expect(details.textContent).toContain('Carol');
      expect(details.textContent).toContain('Dave');
      // The toggle does not fold the message it sits in.
      expect(cardIds(container)).toEqual(['m1']);
      expect(container.querySelector('[data-mv-conversation-expanded]')).not.toBeNull();
    });

    it('folds the open message from its phone sender line', () => {
      const open = mail(2);
      const { container } = render(
        <EmailViewer email={open} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
          mvConversation={[mail(1), open]} />,
      );
      fireEvent.click(container.querySelector('[data-mv-open-header-mobile]')!);
      expect(container.querySelector('[data-mv-open-folded]')).not.toBeNull();
      expect(cardIds(container)).toEqual(['m1', 'm2']);
    });

    it('replies from the top of the open message without folding it (#1475)', () => {
      const open = mail(2);
      const onReply = vi.fn();
      const onReplyAll = vi.fn();
      const { container } = render(
        <EmailViewer email={open} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
          mvConversation={[mail(1), open]} onReply={onReply} onReplyAll={onReplyAll} />,
      );
      const actions = container.querySelector('[data-mv-open-header-mobile] [data-mv-mobile-sender-actions]')!;
      expect(actions).not.toBeNull();
      fireEvent.click(actions.querySelector('button[aria-label="reply"]')!);
      fireEvent.click(actions.querySelector('button[aria-label="reply_all"]')!);
      expect(onReply).toHaveBeenCalledTimes(1);
      expect(onReplyAll).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[data-mv-open-folded]')).toBeNull();
    });

    it.each([{ keywords: { $draft: true } }, { isScheduled: true }])('has no reply at the top of %o', (flags) => {
      const open = mail(2, flags as Partial<Email>);
      const { container } = render(
        <EmailViewer email={open} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
          mvConversation={[mail(1), open]} onReply={vi.fn()} onReplyAll={vi.fn()} />,
      );
      expect(container.querySelector('[data-mv-mobile-sender-actions]')).toBeNull();
    });
  });
});
