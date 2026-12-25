import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { EmailList } from '../email-list';
import { useEmailStore } from '@/stores/email-store';
import type { Email } from '@/lib/jmap/types';
import { useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';

vi.mock('@/hooks/use-email-drag', () => ({
  useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }),
}));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));
vi.mock('@/stores/auth-store', async () => {
  const { create } = await import('zustand');
  return {
    useAuthStore: create(() => ({ client: null, identities: [], username: null, activeAccountId: 'acct-1', getClientForAccount: () => undefined })),
  };
});
vi.mock('@/stores/account-store', () => {
  const state = { accounts: [], getAccountById: () => undefined };
  return {
    useAccountStore: Object.assign(
      (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
      { getState: () => state },
    ),
  };
});

// Each part sets the settings it needs; none may carry over into the next.
const settingsAtStart = useSettingsStore.getState();
afterEach(() => { useSettingsStore.setState(settingsAtStart, true); });

describe('the first draw', () => {
  const makeEmail = (id: string): Email => ({
    id,
    threadId: `thread-${id}`,
    mailboxIds: { inbox: true },
    keywords: { $seen: true },
    size: 1000,
    receivedAt: '2026-09-30T10:00:00Z',
    from: [{ name: 'Alice', email: 'alice@example.com' }],
    subject: `Mail ${id}`,
    hasAttachment: false,
  });

  const EMAILS = Array.from({ length: 30 }, (_, i) => makeEmail(`m${i}`));

  const element = HTMLElement.prototype as unknown as Record<string, unknown>;
  beforeAll(() => { element.scrollTo = vi.fn(); });
  afterAll(() => { delete element.scrollTo; });

  beforeEach(() => {
    useEmailStore.setState({ selectedMailbox: 'inbox' });
    // A 300px list of 100px rows: three rows on screen.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(3000);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.hasAttribute('data-index') ? 100 : 300;
      return { x: 0, y: 0, width: 600, height, top: 0, left: 0, right: 600, bottom: height, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const drawnRows = (container: HTMLElement) => container.querySelectorAll('[data-index]').length;

  describe('the first draw of the message list', () => {
    it('waits only for the rows near the screen, and adds the rest after it is drawn', async () => {
      const { container } = render(<EmailList emails={EMAILS} />);
      const first = drawnRows(container);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
      const after = drawnRows(container);
      expect(first).toBeLessThan(after);
      expect(after - first).toBe(4);
    });
  });
});

describe('the loading skeleton', () => {
  const initialEmailState = useEmailStore.getState();

  beforeEach(() => {
    useEmailStore.setState(initialEmailState, true);
    useEmailStore.setState({ selectedMailbox: 'inbox' });
  });

  describe('email list loading skeleton', () => {
    // An account switch updates the store many times before the first page
    // arrives. A remounted skeleton replays its fade-in, so it flickered.
    it('stays the same element while the list re-renders', () => {
      const view = render(<EmailList emails={[]} isLoading />);
      const skeleton = screen.getByTestId('email-list-skeleton');

      act(() => { useEmailStore.setState({ mailboxes: [], isLoadingMore: false, hasMoreEmails: true }); });
      view.rerender(<EmailList emails={[]} isLoading selectedEmailKey="x" />);

      expect(screen.getByTestId('email-list-skeleton')).toBe(skeleton);
    });
  });

  describe('email list while another folder loads', () => {
    const emails = ['one', 'two'].map(id => ({ id, threadId: 't-' + id, blobId: 'b-' + id,
      mailboxIds: { inbox: true }, keywords: { $seen: true }, subject: id, receivedAt: '2026-10-01T00:00:00Z',
      from: [{ email: 'someone@example.invalid' }], size: 1, hasAttachment: false } as Email));

    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('keeps the last rows without a spinner, then shows the skeleton', () => {
      const view = render(<EmailList emails={emails} />);

      act(() => { useEmailStore.setState({ selectedMailbox: 'work' }); });
      view.rerender(<EmailList emails={emails} isLoading />);
      expect(screen.queryByTestId('email-list-loading')).toBeNull();
      expect(screen.queryByTestId('email-list-skeleton')).toBeNull();

      act(() => { vi.advanceTimersByTime(300); });
      expect(screen.getByTestId('email-list-skeleton')).toBeTruthy();
      expect(screen.queryByTestId('email-list-loading')).toBeNull();

      // The new folder's rows replace the skeleton.
      view.rerender(<EmailList emails={emails} />);
      expect(screen.queryByTestId('email-list-skeleton')).toBeNull();
    });

    it('keeps the overlay for a reload of the open folder', () => {
      const view = render(<EmailList emails={emails} />);

      view.rerender(<EmailList emails={emails} isLoading />);
      act(() => { vi.advanceTimersByTime(1000); });
      expect(screen.getByTestId('email-list-loading')).toBeTruthy();
      expect(screen.queryByTestId('email-list-skeleton')).toBeNull();
    });
  });
});

describe('rows for shift-click ranges', () => {
  // #1230: shift-click ranges walk the list's rows as drawn. The list hands
  // them to the store; check it hands over the screen order, with a thread as
  // one row holding all its messages.

  const mail = (id: string, time: string, threadId = `thread-${id}`): Email => ({
    id,
    threadId,
    mailboxIds: { inbox: true },
    keywords: { $seen: true },
    size: 1000,
    receivedAt: `2026-09-30T${time}:00Z`,
    from: [{ name: 'Alice', email: 'alice@example.com' }],
    subject: `Mail ${id}`,
    hasAttachment: false,
  });

  // The issue's inbox, in the flat date order the server returns.
  const INBOX = [
    mail('t3', '17:00', 'thread-t'),
    mail('A', '16:45'),
    mail('B', '16:00'),
    mail('C', '15:15'),
    mail('t2', '15:00', 'thread-t'),
    mail('D', '14:30'),
    mail('t1', '13:00', 'thread-t'),
  ];

  const initialEmailState = useEmailStore.getState();
  const initialTabsState = useMessageListTabsStore.getState();

  beforeEach(() => {
    useEmailStore.setState(initialEmailState, true);
    useEmailStore.setState({ selectedMailbox: 'inbox', emails: INBOX });
    useMessageListTabsStore.setState(initialTabsState, true);
  });

  describe('email list rows for shift-click ranges (#1230)', () => {
    it('hands the store its rows in screen order, a thread as one row', () => {
      render(<EmailList emails={INBOX} />);
      expect(useEmailStore.getState().listRows).toEqual([
        { key: 't3', members: ['t3', 't2', 't1'] },
        { key: 'A', members: ['A'] },
        { key: 'B', members: ['B'] },
        { key: 'C', members: ['C'] },
        { key: 'D', members: ['D'] },
      ]);
    });

    it('keeps a thread out of a range its row is not in', () => {
      render(<EmailList emails={INBOX} />);
      act(() => {
        useEmailStore.getState().toggleEmailSelection({ id: 'D' });
        useEmailStore.getState().selectRangeEmails({ id: 'B' });
      });
      expect([...useEmailStore.getState().selectedEmailKeys].sort()).toEqual(['B', 'C', 'D']);
    });

    it('adds an expanded thread\'s messages as rows under it', () => {
      useEmailStore.setState({ expandedThreadIds: new Set(['thread-t']) });
      render(<EmailList emails={INBOX} />);
      expect(useEmailStore.getState().listRows?.slice(0, 4).map((r) => r.key)).toEqual(['t3', 't3', 't2', 't1']);
    });

    it('withdraws its rows when it goes away', () => {
      const view = render(<EmailList emails={INBOX} />);
      view.unmount();
      expect(useEmailStore.getState().listRows).toBeNull();
    });
  });
});

describe('the scroll position', () => {

  const makeEmail = (id: string): Email => ({
    id,
    threadId: `thread-${id}`,
    mailboxIds: { inbox: true },
    keywords: { $seen: true },
    size: 1000,
    receivedAt: '2026-09-30T10:00:00Z',
    from: [{ name: 'Alice', email: 'alice@example.com' }],
    subject: `Mail ${id}`,
    hasAttachment: false,
  });

  const INBOX = [makeEmail('a'), makeEmail('b')];

  // jsdom has no layout and no Element.scrollTo, which the list's virtualizer
  // scrolls with. Record the calls: a reset is a scroll to the top.
  const scrollTo = vi.fn();
  const element = HTMLElement.prototype as unknown as Record<string, unknown>;
  beforeAll(() => { element.scrollTo = scrollTo; });
  afterAll(() => { delete element.scrollTo; });

  const initialEmailState = useEmailStore.getState();
  const initialTabsState = useMessageListTabsStore.getState();

  beforeEach(() => {
    useEmailStore.setState(initialEmailState, true);
    useEmailStore.setState({ selectedMailbox: 'inbox' });
    useMessageListTabsStore.setState(initialTabsState, true);
    useAuthStore.setState({ activeAccountId: 'acct-1' });
  });

  /** The list, scrolled down by the user. */
  function renderScrolledList() {
    const view = render(<EmailList emails={INBOX} />);
    const scroller = view.container.querySelector('[data-tour="email-list"]') as HTMLElement;
    scroller.scrollTop = 800;
    scrollTo.mockClear();
    return view;
  }

  const resetToTop = () => scrollTo.mock.calls.some(([options]) => options?.top === 0);

  describe('email list scroll position', () => {
    it.each([
      ['another folder', () => useEmailStore.getState().selectMailbox('archive')],
      ['a folder of another account', () => useEmailStore.getState().selectAccountMailbox('acct-2', 'inbox')],
      ['a tag', () => useEmailStore.getState().selectKeyword('$label1')],
      ['a unified view', () => useEmailStore.setState({ isUnifiedView: true, unifiedRole: 'inbox' })],
      ['a cross-account view', () => useEmailStore.setState({ isUnifiedView: true, crossView: 'unread' })],
      ['another account', () => useAuthStore.setState({ activeAccountId: 'acct-2' })],
      ['a plugin tab', () => useMessageListTabsStore.setState({ activeTabId: 'newsletters' })],
      ['a search', () => useEmailStore.getState().setSearchQuery('invoice')],
      ['a search filter', () => useEmailStore.setState({ searchFilters: { ...useEmailStore.getState().searchFilters, from: 'alice@example.com' } })],
      // What a click on a folder's unread count does.
      ['the unread mail of a folder', () => {
        useEmailStore.getState().scopeSearchToOpenFolder();
        useEmailStore.getState().setSearchFilters({ isUnread: true });
      }],
    ])('opens %s at the top', (_view, switchView) => {
      renderScrolledList();
      act(() => { switchView(); });
      expect(resetToTop()).toBe(true);
    });

    it('opens the scheduled messages at the top', () => {
      const view = renderScrolledList();
      view.rerender(<EmailList emails={INBOX} isScheduledView />);
      expect(resetToTop()).toBe(true);
    });

    it('starts over when the scope of a running search changes', () => {
      useEmailStore.getState().setSearchQuery('invoice');
      renderScrolledList();
      act(() => { useEmailStore.setState({ searchMailboxId: 'archive' }); });
      expect(resetToTop()).toBe(true);
    });

    it('ends on the mail a link opens along with its folder', () => {
      // A layout for the virtualizer: a 300px list of 60px rows. jsdom has
      // none, and without one every scroll target clamps to 0.
      const mails = Array.from({ length: 30 }, (_, i) => makeEmail(`m${i}`));
      const isList = (el: Element) => (el as HTMLElement).dataset?.tour === 'email-list';
      const stubs = [
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return isList(this) ? 300 : 0; }),
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(300),
        vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) { return isList(this) ? mails.length * 60 : 0; }),
        vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) { return isList(this) ? 300 : 0; }),
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
          const height = this.hasAttribute('data-index') ? 60 : 0;
          return { x: 0, y: 0, width: 300, height, top: 0, left: 0, right: 300, bottom: height, toJSON: () => ({}) } as DOMRect;
        }),
      ];
      try {
        const view = render(<EmailList emails={mails} />);
        scrollTo.mockClear();
        act(() => {
          useEmailStore.getState().selectMailbox('archive');
          view.rerender(<EmailList emails={mails} selectedEmailKey="m20" />);
        });
        // The reset comes first and the scroll down to the selected mail after
        // it - the other way round, the reset would leave the mail out of view.
        const tops = scrollTo.mock.calls.map(([options]) => options?.top);
        expect(tops).toContain(0);
        expect(tops.lastIndexOf(0)).toBeLessThan(tops.length - 1);
        expect(tops[tops.length - 1]).toBeGreaterThan(0);
      } finally {
        stubs.forEach((stub) => stub.mockRestore());
      }
    });

    it('keeps the position through new mail, loading more and a refresh', () => {
      const view = renderScrolledList();
      view.rerender(<EmailList emails={[makeEmail('new'), ...INBOX]} />);
      view.rerender(<EmailList emails={[makeEmail('new'), ...INBOX, makeEmail('older')]} isLoading />);
      view.rerender(<EmailList emails={[makeEmail('new'), ...INBOX, makeEmail('older')]} />);
      expect(resetToTop()).toBe(false);
    });

    it('keeps the position when a unified view refetches in place (as after "not spam")', () => {
      useEmailStore.setState({ isUnifiedView: true, unifiedRole: 'junk' });
      const view = renderScrolledList();
      // The store's own view counter moves on such a refetch; the view does not.
      act(() => { useEmailStore.setState((state) => ({ viewToken: state.viewToken + 1, isUnifiedView: true, unifiedRole: 'junk' })); });
      view.rerender(<EmailList emails={[INBOX[1]]} />);
      expect(resetToTop()).toBe(false);
    });

    it('keeps the position when only the search scope is picked, with no search running', () => {
      renderScrolledList();
      act(() => { useEmailStore.setState({ searchMailboxId: 'archive' }); });
      expect(resetToTop()).toBe(false);
    });
  });
});

describe('pages', () => {
  // SR-21: simple mode can show the list in pages of 50 with Previous and Next.

  const MAILS: Email[] = Array.from({ length: 120 }, (_, i) => ({
    id: `m${i}`,
    threadId: `t${i}`,
    mailboxIds: { inbox: true },
    keywords: { $seen: true },
    size: 1000,
    receivedAt: new Date(Date.UTC(2026, 8, 30, 12, 0) - i * 60_000).toISOString(),
    from: [{ name: 'Alice', email: 'alice@example.com' }],
    subject: `Mail ${i}`,
    hasAttachment: false,
  }));

  const initialEmailState = useEmailStore.getState();

  beforeEach(() => {
    useEmailStore.setState(initialEmailState, true);
    useEmailStore.setState({ selectedMailbox: 'inbox', emails: MAILS, hasMoreEmails: false });
    useSettingsStore.setState({ simpleMode: true, simpleModePagedList: true, disableThreading: true } as never);
  });

  describe('paged message list (SR-21)', () => {
    it('shows 50 rows at a time, pages with Next and Previous, and gives each row its place in the whole list', () => {
      render(<EmailList emails={MAILS} />);
      expect(screen.getAllByRole('row')).toHaveLength(50);
      expect(screen.getByRole('row', { name: /Mail 0,/ })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'pages.next' }));
      // Each row knows its place in the whole list.
      const row50 = screen.getByRole('row', { name: /Mail 50,/ });
      expect(row50).toHaveAttribute('aria-posinset', '51');
      expect(row50).toHaveAttribute('aria-setsize', '120');
      expect(screen.queryByRole('row', { name: /Mail 0,/ })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'pages.next' }));
      expect(screen.getAllByRole('row')).toHaveLength(20);
      expect(screen.getByRole('button', { name: 'pages.next' })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: 'pages.previous' }));
      expect(screen.getByRole('row', { name: /Mail 50,/ })).toBeTruthy();
    });

    it('scrolls endlessly as before without the paged option', () => {
      useSettingsStore.setState({ simpleModePagedList: false } as never);
      render(<EmailList emails={MAILS} />);
      expect(screen.queryByRole('button', { name: 'pages.next' })).toBeNull();
    });
  });
});

describe('date groups', () => {
  // "Group by date": the list under Today, Yesterday, weekday, Last week, Last
  // month and Older headers while it runs by date, each folding its rows away.

  // Thursday, 12 November 2026.
  const NOW = new Date('2026-11-12T11:00:00Z');

  const mail = (id: string, receivedAt: string, pinned = false): Email => ({
    id,
    threadId: `thread-${id}`,
    mailboxIds: { inbox: true },
    keywords: pinned ? { $seen: true, $pinned: true } : { $seen: true },
    size: 1000,
    receivedAt,
    from: [{ name: 'Alice', email: 'alice@example.com' }],
    subject: `Mail ${id}`,
    hasAttachment: false,
  });

  const EMAILS = [
    mail('T1', '2026-11-12T09:00:00Z'),
    mail('T2', '2026-11-12T08:00:00Z'),
    mail('Y1', '2026-11-11T09:00:00Z'),
    mail('M1', '2026-11-09T09:00:00Z'), // Monday
    mail('W1', '2026-11-03T09:00:00Z'),
    mail('L1', '2026-10-25T09:00:00Z'),
    mail('O1', '2026-09-01T09:00:00Z'),
  ];

  const initialEmailState = useEmailStore.getState();
  const initialTabsState = useMessageListTabsStore.getState();
  const initialSettings = useSettingsStore.getState();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    // Room in the list for every item, or the virtual list draws none of them.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(2000);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(2000);
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(600);
    useEmailStore.setState(initialEmailState, true);
    useEmailStore.setState({
      selectedMailbox: 'inbox',
      mailboxes: [{ id: 'inbox', role: 'inbox' } as never],
      emails: EMAILS,
      totalEmails: EMAILS.length,
      listOrder: [],
    });
    useMessageListTabsStore.setState(initialTabsState, true);
    useSettingsStore.setState({ ...initialSettings, groupListByDate: true, timeZone: 'Europe/Berlin', dateLocale: 'en-US' }, true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const rowKeys = () => useEmailStore.getState().listRows?.map((row) => row.key);
  const headers = (container: HTMLElement) =>
    [...container.querySelectorAll('[data-list-date-group]')].map((h) => h.textContent);

  describe('the list grouped by date', () => {
    it('puts the rows under date headers, newest first', () => {
      const { container } = render(<EmailList emails={EMAILS} />);
      expect(headers(container)).toEqual([
        'date_groups.today',
        'date_groups.yesterday',
        'Monday',
        'date_groups.last_week',
        'date_groups.last_month',
        'date_groups.older',
      ]);
      expect(rowKeys()).toEqual(['T1', 'T2', 'Y1', 'M1', 'W1', 'L1', 'O1']);
      // Headers are not options of the list.
      expect(container.querySelectorAll('[data-list-date-group] [role="option"], [data-list-date-group][role="row"]')).toHaveLength(0);
    });

    it('turns the groups around oldest first', () => {
      const oldest = [...EMAILS].reverse();
      useEmailStore.setState({ emails: oldest, listOrder: [{ criterion: 'receivedAt', direction: 'asc' }] });
      const { container } = render(<EmailList emails={oldest} />);
      expect(headers(container)[0]).toBe('date_groups.older');
      expect(headers(container).at(-1)).toBe('date_groups.today');
    });

    it('shows no headers with the setting off', () => {
      useSettingsStore.setState({ groupListByDate: false });
      const { container } = render(<EmailList emails={EMAILS} />);
      expect(headers(container)).toEqual([]);
      expect(rowKeys()).toEqual(['T1', 'T2', 'Y1', 'M1', 'W1', 'L1', 'O1']);
    });

    it('shows the senders as headers when sorted by them', () => {
      useEmailStore.setState({ listOrder: [{ criterion: 'from', direction: 'asc' }] });
      const { container } = render(<EmailList emails={EMAILS} />);
      expect(headers(container)).toEqual(['Alice']);
    });

    it('shows headers for search results whatever the folder order', () => {
      useEmailStore.setState({ listOrder: [{ criterion: 'from', direction: 'asc' }], searchQuery: 'mail' });
      const { container } = render(<EmailList emails={EMAILS} />);
      expect(headers(container)[0]).toBe('date_groups.today');
    });

    it('leaves the "Unread first" sections alone', () => {
      useSettingsStore.setState({ interfaceLayout: 'mountain-view', mvInboxType: 'unread-first' });
      useEmailStore.setState({ unreadSection: { mailboxId: 'inbox', ids: new Set(['Y1']), total: 1 } });
      const { container } = render(<EmailList emails={EMAILS} />);
      expect(headers(container)).toEqual([]);
      expect(container.querySelectorAll('[data-mv-list-section]')).toHaveLength(2);
    });

    it('shows no headers in the Scheduled view', () => {
      const { container } = render(<EmailList emails={EMAILS} isScheduledView />);
      expect(headers(container)).toEqual([]);
    });

    it('folds a group away from its header and opens it again', () => {
      const { container } = render(<EmailList emails={EMAILS} />);
      const today = container.querySelector('[data-list-date-group] button') as HTMLButtonElement;
      expect(today.getAttribute('aria-expanded')).toBe('true');
      act(() => today.click());
      expect(rowKeys()).toEqual(['Y1', 'M1', 'W1', 'L1', 'O1']);
      const folded = container.querySelector('[data-list-date-group] button') as HTMLButtonElement;
      expect(folded.getAttribute('aria-expanded')).toBe('false');
      expect(headers(container)).toHaveLength(6);
      act(() => folded.click());
      expect(rowKeys()).toEqual(['T1', 'T2', 'Y1', 'M1', 'W1', 'L1', 'O1']);
    });

    it('puts pinned threads under Pinned, above the dates', () => {
      const emails = [mail('P1', '2026-10-01T09:00:00Z', true), ...EMAILS];
      useEmailStore.setState({ emails });
      const { container } = render(<EmailList emails={emails} />);
      expect(headers(container).slice(0, 2)).toEqual(['pinned', 'date_groups.today']);
      expect(rowKeys()?.[0]).toBe('P1');
    });
  });
});

describe('the Unread first inbox', () => {
  // Mountain View's "Unread first" inbox: the Unread section's conversations
  // first, each section under its header, and a folded section's rows gone.

  const mail = (id: string, time: string, read: boolean): Email => ({
    id,
    threadId: `thread-${id}`,
    mailboxIds: { inbox: true },
    keywords: read ? { $seen: true } : {},
    size: 1000,
    receivedAt: `2026-09-30T${time}:00Z`,
    from: [{ name: 'Alice', email: 'alice@example.com' }],
    subject: `Mail ${id}`,
    hasAttachment: false,
  });

  // The store's list: the section's rows first, then the read mail by date.
  const EMAILS = [
    mail('U2', '12:00', false),
    mail('U1', '09:00', false),
    mail('R2', '16:00', true),
    mail('R1', '10:00', true),
  ];

  const initialEmailState = useEmailStore.getState();
  const initialTabsState = useMessageListTabsStore.getState();
  const initialSettings = useSettingsStore.getState();

  beforeEach(() => {
    // Room in the list for every item, or the virtual list draws none of them.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600);
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(600);
    useEmailStore.setState(initialEmailState, true);
    useEmailStore.setState({
      selectedMailbox: 'inbox',
      mailboxes: [{ id: 'inbox', role: 'inbox' } as never],
      emails: EMAILS,
      totalEmails: 2,
      unreadSection: { mailboxId: 'inbox', ids: new Set(['U2', 'U1']), total: 7 },
    });
    useMessageListTabsStore.setState(initialTabsState, true);
    useSettingsStore.setState({
      ...initialSettings,
      interfaceLayout: 'mountain-view',
      mvInboxType: 'unread-first',
      mvUnreadSectionCollapsed: false,
      mvEverythingElseCollapsed: false,
    }, true);
  });

  afterEach(() => { vi.restoreAllMocks(); });

  const rowKeys = () => useEmailStore.getState().listRows?.map((row) => row.key);

  describe('the "Unread first" inbox list', () => {
    it('puts the Unread section first, under its header, then everything else', () => {
      const { container } = render(<EmailList emails={EMAILS} />);
      expect(rowKeys()).toEqual(['U2', 'U1', 'R2', 'R1']);
      const headers = [...container.querySelectorAll('[data-mv-list-section]')].map((h) => h.textContent);
      expect(headers).toHaveLength(2);
      expect(headers[0]).toContain('sections.unread');
      expect(headers[1]).toContain('sections.everything_else');
    });

    it('lists every row without sections in simple mode\'s paged list, and loads the whole inbox', () => {
      const fetchEmails = vi.fn().mockResolvedValue(undefined);
      useEmailStore.setState({ fetchEmails });
      useAuthStore.setState({ client: {} as never });
      useSettingsStore.setState({ mvUnreadSectionCollapsed: true, simpleMode: true, simpleModePagedList: true });
      render(<EmailList emails={EMAILS} />);
      expect(rowKeys()).toHaveLength(4);
      // Loaded with the section, the list has only part of the unread mail.
      expect(fetchEmails).toHaveBeenCalledWith(expect.anything(), 'inbox', { background: true });
      // Paging ends: the section is loaded again, once.
      fetchEmails.mockClear();
      act(() => useEmailStore.setState({ unreadSection: null }));
      act(() => useSettingsStore.setState({ simpleMode: false }));
      expect(fetchEmails).toHaveBeenCalledTimes(1);
      useAuthStore.setState({ client: null });
    });

    it('folds a section away from its header', () => {
      const { container } = render(<EmailList emails={EMAILS} />);
      const unreadToggle = container.querySelector('[data-mv-list-section] button') as HTMLButtonElement;
      act(() => unreadToggle.click());
      expect(useSettingsStore.getState().mvUnreadSectionCollapsed).toBe(true);
      expect(rowKeys()).toEqual(['R2', 'R1']);
      expect(container.querySelectorAll('[data-mv-list-section]')).toHaveLength(2);
    });

    it('pages through the Unread section with arrows next to its count (#1791)', async () => {
      const { useAuthStore } = await import('@/stores/auth-store');
      const client = {};
      useAuthStore.setState({ client } as never);
      const pageUnreadSection = vi.fn(async () => {});
      useSettingsStore.setState({ mvUnreadSectionSize: 5 });
      useEmailStore.setState({ pageUnreadSection, unreadSection: { mailboxId: 'inbox', ids: new Set(['U2', 'U1']), total: 7, position: 5 } });
      try {
        const { container } = render(<EmailList emails={EMAILS} />);
        const header = container.querySelector('[data-mv-list-section]')!;
        expect(header.textContent).toContain('conversations_range');
        const newer = header.querySelector('button[aria-label="sections.unread_newer"]') as HTMLButtonElement;
        const older = header.querySelector('button[aria-label="sections.unread_older"]') as HTMLButtonElement;
        // From 6 on, 2 of 7 shown: back to newer mail, nothing older.
        expect(newer.disabled).toBe(false);
        expect(older.disabled).toBe(true);
        await act(async () => newer.click());
        expect(pageUnreadSection).toHaveBeenCalledWith(client, 'newer');
        // Everything else pages by scrolling, as before.
        const rest = container.querySelectorAll('[data-mv-list-section]')[1];
        expect(rest.querySelector('button[aria-label="sections.unread_older"]')).toBeNull();
      } finally {
        useAuthStore.setState({ client: null } as never);
      }
    });

    it('has no arrows while all unread mail fits in the section', () => {
      useEmailStore.setState({ unreadSection: { mailboxId: 'inbox', ids: new Set(['U2', 'U1']), total: 2 } });
      const { container } = render(<EmailList emails={EMAILS} />);
      expect(container.querySelector('button[aria-label="sections.unread_older"]')).toBeNull();
    });

    it('is one list sorted by date in the default inbox', () => {
      useSettingsStore.setState({ mvInboxType: 'default' });
      const { container } = render(<EmailList emails={EMAILS} />);
      expect(rowKeys()).toEqual(['R2', 'U2', 'R1', 'U1']);
      expect(container.querySelector('[data-mv-list-section]')).toBeNull();
    });
  });
});

describe('the bar for a selection, above the rows', () => {
  // The rows keep their place when the bar opens. Behind another tab everything has no
  // size, which is not the bar closing: each return moved the list by the bar's height.
  it('moves the list when it opens, not when its tab goes away and comes back', () => {
    const watched: { target: Element; run: (width: number, height: number) => void }[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: (entries: unknown[]) => void) {}
      observe(target: Element) { watched.push({ target, run: (width, height) => this.callback([{ target, contentRect: { width, height } }]) }); }
      unobserve() {}
      disconnect() {}
    });
    try {
      const email = { id: 'm1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true }, size: 1, receivedAt: '2026-10-01T00:00:00Z', from: [{ email: 'a@example.com' }], subject: 'One', hasAttachment: false } as Email;
      const { container } = render(<EmailList emails={[email]} />);
      const list = container.querySelector<HTMLElement>('[data-tour="email-list"]')!;
      const bar = watched.filter(({ target }) => target !== list && target.contains(list) === false && target.parentElement === list.parentElement);
      const resize = (width: number, height: number) => act(() => bar.forEach(({ run }) => run(width, height)));
      list.scrollTop = 600;
      resize(400, 49);
      expect(list.scrollTop).toBe(649);
      resize(0, 0);
      // A browser ignores a scroll position set while the list isn't shown.
      list.scrollTop = 649;
      resize(400, 49);
      expect(list.scrollTop).toBe(649);
      resize(400, 0);
      expect(list.scrollTop).toBe(600);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
