import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { Profiler } from 'react';
import type { Email, Mailbox } from '@/lib/jmap/types';

// A click on another folder changes the selection at once, while the old
// rows stay on screen until the new folder's rows come. The rows on screen
// keep drawing as rows of the folder they came from (sender in the Inbox,
// recipient in Sent) and are not drawn again for the click; a tick or a new
// empty selection only draws the rows whose tick changed.

// Translators that keep their identity, as next-intl's do (the shared mock
// makes a new one per call, which would draw every row on each list render).
vi.mock('next-intl', () => {
  const t = (key: string) => key;
  const format = { dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) };
  return { useTranslations: () => t, useLocale: () => 'en', useFormatter: () => format };
});
// Called once per render of a row: the render counter.
const useEmailDrag = vi.fn(() => ({ dragHandlers: {}, isDragging: false }));
vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag }));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));
vi.mock('@/stores/auth-store', async () => {
  const { create } = await import('zustand');
  return {
    useAuthStore: create(() => ({ client: null, identities: [], username: null, activeAccountId: 'acct-1', getClientForAccount: () => undefined, getAllConnectedClients: () => new Map() })),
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

const { EmailList } = await import('../email-list');
const { useEmailStore } = await import('@/stores/email-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { beginFirstPage } = await import('@/stores/email/list-requests');

const folder = (id: string, role: string) =>
  ({ id, name: id, role, unreadEmails: 0, totalEmails: 1 }) as unknown as Mailbox;
const makeEmail = (id: string, box: string): Email => ({
  id,
  threadId: `thread-${id}`,
  mailboxIds: { [box]: true },
  keywords: { $seen: true },
  size: 1000,
  receivedAt: '2026-09-30T10:00:00Z',
  from: [{ name: `Sender ${id}`, email: `${id}@example.com` }],
  to: [{ name: `Recipient ${id}`, email: `to-${id}@example.com` }],
  subject: `Mail ${id}`,
  hasAttachment: false,
});

const INBOX = [makeEmail('a', 'inbox'), makeEmail('b', 'inbox')];
const SENT = [makeEmail('c', 'sent')];

const element = HTMLElement.prototype as unknown as Record<string, unknown>;
beforeAll(() => { element.scrollTo = vi.fn(); });
afterAll(() => { delete element.scrollTo; });

beforeEach(() => {
  vi.useFakeTimers();
  useEmailStore.setState({
    selectedMailbox: 'inbox', mailboxes: [folder('inbox', 'inbox'), folder('sent', 'sent')], emails: [], oldRows: false,
    isUnifiedView: false, unifiedRole: null, selectedEmailKeys: new Set(),
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(600);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const height = this.hasAttribute('data-index') ? 100 : 600;
    return { x: 0, y: 0, width: 600, height, top: 0, left: 0, right: 600, bottom: height, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); useEmailDrag.mockClear(); });

/** Lets the list's frames and tasks run, on the fake clock. */
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** A click on Sent, whose list is on its way from then on. */
const openSent = () => act(() => { useEmailStore.getState().selectMailbox('sent'); beginFirstPage(useEmailStore.getState); });

function List({ emails }: { emails: Email[] }) {
  return <EmailList emails={emails} />;
}

describe('rows during a folder switch', () => {
  it('stay rows of their own folder, undrawn, until the new rows come', async () => {
    const { rerender } = render(<List emails={INBOX} />);
    await wait(50);
    expect(screen.getByText('Sender a')).toBeInTheDocument();
    const drawn = useEmailDrag.mock.calls.length;

    // The click: Sent is selected, the Inbox rows are still the ones shown.
    act(() => { useEmailStore.setState({ selectedMailbox: 'sent', selectedEmailKeys: new Set() }); });
    rerender(<List emails={INBOX} />);
    expect(screen.getByText('Sender a')).toBeInTheDocument();
    expect(screen.queryByText('Recipient a')).toBeNull();
    expect(useEmailDrag.mock.calls.length).toBe(drawn);

    // Sent's rows came: they show their recipients.
    rerender(<List emails={SENT} />);
    await wait(50);
    expect(screen.getByText('Recipient c')).toBeInTheDocument();
  });

  it('take no click, menu or drag until the new rows come, without another draw for it', async () => {
    const onEmailSelect = vi.fn();
    let commits = 0;
    const tree = (emails: Email[]) => (
      <Profiler id="list" onRender={() => { commits++; }}><EmailList emails={emails} onEmailSelect={onEmailSelect} /></Profiler>
    );
    act(() => { useEmailStore.setState({ emails: INBOX }); });
    const { rerender, container } = render(tree(INBOX));
    await wait(400);
    commits = 0;
    const drawn = useEmailDrag.mock.calls.length;
    const row = () => container.querySelector('[data-testid="email-list-item"]')!;
    const rows = () => container.querySelector('[role="treegrid"]')!;

    openSent();
    // One for the folder, one for where the list goes on from.
    expect(commits).toBe(2);
    expect(useEmailDrag.mock.calls.length).toBe(drawn);
    expect(rows()).toHaveClass('pointer-events-none');
    fireEvent.click(row());
    expect(fireEvent.contextMenu(row())).toBe(false);
    expect(fireEvent.dragStart(row())).toBe(false);
    expect(onEmailSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();

    act(() => { useEmailStore.setState({ emails: SENT, oldRows: false }); });
    rerender(tree(SENT));
    await wait(50);
    expect(rows()).not.toHaveClass('pointer-events-none');
    fireEvent.click(row());
    expect(onEmailSelect).toHaveBeenCalledTimes(1);
  });

  it('give way to the skeleton, also when a delete that ends meanwhile says that nothing loads', async () => {
    act(() => { useEmailStore.setState({ emails: INBOX }); });
    const { rerender } = render(<List emails={INBOX} />);
    await wait(50);
    openSent();
    // The delete's answer takes its row out.
    act(() => { useEmailStore.setState({ emails: INBOX.slice(1), isLoading: false }); });
    rerender(<List emails={INBOX.slice(1)} />);
    expect(screen.queryByTestId('email-list-skeleton')).toBeNull();
    await wait(400);
    expect(screen.getByTestId('email-list-skeleton')).toBeInTheDocument();
  });

  it.each([['in the list', false], ['in Tabs', true]])('take no key on a row that has the focus, %s', async (_where, tabs) => {
    const conversation = [makeEmail('a', 'inbox'), { ...makeEmail('b', 'inbox'), threadId: 'thread-a' }];
    const [onEmailSelect, onOpenInTab] = [vi.fn(), vi.fn()];
    act(() => { useEmailStore.setState({ emails: conversation }); });
    const { container } = render(<EmailList emails={conversation} onEmailSelect={onEmailSelect} {...(tabs ? { onOpenInTab } : {})} />);
    await wait(50);
    const press = async () => {
      const row = container.querySelector('[role="row"]')!;
      for (const key of ['Enter', ' ', 'ContextMenu']) fireEvent.keyDown(row, { key });
      await wait(50);
      return { opened: onEmailSelect.mock.calls.length + onOpenInTab.mock.calls.length, ticked: useEmailStore.getState().selectedEmailKeys.size, menus: screen.queryAllByRole('menu').length };
    };
    openSent();
    expect(await press()).toEqual({ opened: 0, ticked: 0, menus: 0 });
    act(() => { useEmailStore.setState({ oldRows: false }); });
    expect(await press()).toEqual({ opened: 1, ticked: 2, menus: 1 });
  });

  it.each([['loads', INBOX], ['was opened before', SENT]])("closes a row's menu with its folder, when the next one %s", async (_how, next) => {
    act(() => { useEmailStore.setState({ emails: INBOX }); });
    const { rerender, container } = render(<List emails={INBOX} />);
    await wait(50);
    fireEvent.contextMenu(container.querySelector('[data-testid="email-list-item"]')!, { clientX: 5, clientY: 5 });
    await wait(50);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    act(() => { useEmailStore.setState({ selectedMailbox: 'sent', emails: next }); });
    rerender(<List emails={next} />);
    await wait(50);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('a tick draws only the row ticked', async () => {
    render(<List emails={INBOX} />);
    await wait(50);
    const drawn = useEmailDrag.mock.calls.length;
    act(() => { useEmailStore.setState({ selectedEmailKeys: new Set(['a']) }); });
    // Row a is ticked; the list enters selection mode, so both rows change
    // how a click acts and draw once.
    const afterFirst = useEmailDrag.mock.calls.length;
    expect(afterFirst - drawn).toBeLessThanOrEqual(2);
    act(() => { useEmailStore.setState({ selectedEmailKeys: new Set(['a']) }); });
    // The same ticks in a new set draw nothing.
    expect(useEmailDrag.mock.calls.length).toBe(afterFirst);
  });

  it('a new view updates the rows on screen instead of replacing them', async () => {
    const { container, rerender } = render(<List emails={INBOX} />);
    await wait(50);
    const firstRow = container.querySelector('[data-index="0"] [data-testid="email-list-item"]');
    expect(firstRow?.getAttribute('data-email-id')).toBe('a');
    act(() => { useEmailStore.setState({ selectedMailbox: 'sent' }); });
    rerender(<List emails={SENT} />);
    const after = container.querySelector('[data-index="0"] [data-testid="email-list-item"]');
    expect(after?.getAttribute('data-email-id')).toBe('c');
    expect(after).toBe(firstRow);
    await wait(50);
    expect(screen.getByText('Recipient c')).toBeInTheDocument();
  });

  it('a page loaded below leaves the rows on screen undrawn', async () => {
    // Scrolling a large folder loads page after page; each one drew every
    // row on screen again when the rows' folder object was new with it.
    const { rerender } = render(<List emails={INBOX} />);
    await wait(400);
    useEmailDrag.mockClear();
    const older = { ...makeEmail('y', 'inbox'), receivedAt: '2026-09-01T10:00:00Z' };
    act(() => { rerender(<List emails={[...INBOX, older]} />); });
    await wait(50);
    const drawn = useEmailDrag.mock.calls.map((call) => (call as unknown as [{ email: Email }])[0].email.id);
    expect(drawn.filter((id) => id === 'a' || id === 'b')).toEqual([]);
  });

  it('within a view, a new message at the top leaves the other rows as they are', async () => {
    const { container, rerender } = render(<List emails={INBOX} />);
    await wait(50);
    const rowA = container.querySelector('[data-email-id="a"]');
    const newest = { ...makeEmail('z', 'inbox'), receivedAt: '2026-10-01T10:00:00Z' };
    rerender(<List emails={[newest, ...INBOX]} />);
    expect(container.querySelector('[data-email-id="a"]')).toBe(rowA);
    expect(container.querySelector('[data-email-id="z"]')).not.toBe(rowA);
  });

  it('places a new list with the row height it measured, so it is drawn once', async () => {
    let commits = 0;
    const tree = (emails: Email[]) => <Profiler id="list" onRender={() => { commits++; }}><List emails={emails} /></Profiler>;
    const { rerender } = render(tree(INBOX));
    // Past the first draw's extra rows (a frame, then a task), also on a busy machine.
    await wait(400);
    const more = [makeEmail('d', 'sent'), makeEmail('e', 'sent'), makeEmail('f', 'sent')];
    commits = 0;
    act(() => { rerender(tree(more)); });
    await wait(50);
    expect(commits).toBe(1);
  });

  it('places the first list at the real row height, so measuring the rows moves nothing', () => {
    useSettingsStore.setState({ density: 'regular', showPreview: true } as never);
    const firstDraw = (rowHeight: number) => {
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const height = this.hasAttribute('data-index') ? rowHeight : 600;
        return { x: 0, y: 0, width: 600, height, top: 0, left: 0, right: 600, bottom: height, toJSON: () => ({}) } as DOMRect;
      });
      let commits = 0;
      const { unmount } = render(<Profiler id="list" onRender={() => { commits++; }}><List emails={INBOX} /></Profiler>);
      unmount();
      return commits;
    };
    // A regular row with a preview line is 95.75px in Chromium; a guess that
    // is off costs a draw more when the rows are measured.
    expect(firstDraw(95.75)).toBeLessThan(firstDraw(90));
  });
});

describe('rows drawn again for another folder', () => {
  // A row on screen is kept for the next folder's message at its place, so
  // it has to be measured again for that message: a row without a preview
  // line can be another height than the one that showed before (a larger
  // font, Firefox). Kept at the old height, the rows below overlapped it.
  it('are measured for the message they show now', async () => {
    useSettingsStore.setState({ density: 'regular', showPreview: true } as never);
    const withPreview = (id: string) => ({ ...makeEmail(id, 'inbox'), preview: `A preview of ${id}` });
    const { rerender, container } = render(<List emails={[withPreview('a'), withPreview('b'), withPreview('c')]} />);
    await wait(400);
    const tops = () => [...container.querySelectorAll<HTMLElement>('[data-index]')]
      .sort((x, y) => Number(x.dataset.index) - Number(y.dataset.index))
      .map((el) => parseFloat(el.style.top));
    expect(tops()).toEqual([0, 100, 200]);
    // Sent: no previews, so a shape the list hasn't measured yet.
    act(() => { rerender(<List emails={[makeEmail('d', 'sent'), makeEmail('e', 'sent'), makeEmail('f', 'sent')]} />); });
    await wait(50);
    expect(screen.getByText('Mail d')).toBeInTheDocument();
    expect(tops()).toEqual([0, 100, 200]);
  });

  // A kept row stays filed under the message it showed before. When that
  // message came back in another row, the virtualizer stopped watching the
  // kept one, so it never grew with its content (a code chip, a loaded
  // attachment) and the row below covered it.
  it('keep growing with their content after their old message comes back elsewhere', async () => {
    const observed = new Set<Element>();
    let notify: ((entries: ResizeObserverEntry[]) => void) | null = null;
    class FakeResizeObserver {
      constructor(callback: (entries: ResizeObserverEntry[]) => void) { notify = callback; }
      observe(el: Element) { observed.add(el); }
      unobserve(el: Element) { observed.delete(el); }
      disconnect() { observed.clear(); }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    try {
      const heights = new WeakMap<Element, number>();
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const height = this.hasAttribute('data-index') ? (heights.get(this) ?? 100) : 600;
        return { x: 0, y: 0, width: 600, height, top: 0, left: 0, right: 600, bottom: height, toJSON: () => ({}) } as DOMRect;
      });
      const newer = (email: Email): Email => ({ ...email, receivedAt: '2026-10-01T10:00:00Z' });
      const { rerender, container } = render(<List emails={[newer(makeEmail('a', 'inbox')), makeEmail('b', 'inbox')]} />);
      await wait(400);
      // Sent's c takes a's row; then a list with a first and c after it.
      act(() => { rerender(<List emails={[makeEmail('c', 'sent')]} />); });
      await wait(50);
      act(() => { rerender(<List emails={[newer(makeEmail('a', 'inbox')), makeEmail('c', 'sent')]} />); });
      await wait(50);

      const rowOf = (id: string) => container.querySelector(`[data-email-id="${id}"]`)!.closest<HTMLElement>('[data-index]')!;
      expect(rowOf('a').dataset.index).toBe('0');
      const rowA = rowOf('a');
      // Row a grows by a chip line; the observer reports it if it still watches the row.
      heights.set(rowA, 124);
      const entry = { target: rowA, borderBoxSize: [{ blockSize: 124, inlineSize: 600 }] } as unknown as ResizeObserverEntry;
      act(() => { if (observed.has(rowA)) notify?.([entry]); });
      expect(parseFloat(rowOf('c').style.top)).toBe(124);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
