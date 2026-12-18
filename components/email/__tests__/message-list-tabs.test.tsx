import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageListTabs, listChangeMayAffectCategoryUnread, scrollDeltaToShow, scrollEnds, useMessageListPanelProps } from '../message-list-tabs';
import { KEYWORD_PALETTE } from '@/stores/settings-keywords';
import { useMessageListTabsStore } from '@/stores/message-list-tabs-store';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import type { Email, Mailbox } from '@/lib/jmap/types';

// The category strip is a tablist in the user's language whose active tab
// labels the message list, and the arrow keys move between the tabs.

function Harness() {
  const panel = useMessageListPanelProps('panel');
  return (
    <>
      <MessageListTabs panelId="panel" />
      <div {...panel}>list</div>
    </>
  );
}

describe('MessageListTabs', () => {
  beforeEach(() => {
    useMessageListTabsStore.setState({
      tabs: [
        { id: 'primary', label: 'Primary' },
        { id: 'promotions', label: 'Promotions' },
        { id: 'social', label: 'Social' },
      ] as never,
      mailboxRoles: ['inbox'],
      activeTabId: 'primary',
      tabCounts: {},
    });
    useEmailStore.setState({
      mailboxes: [{ id: 'mb-inbox', name: 'Inbox', role: 'inbox' } as Mailbox],
      selectedMailbox: 'mb-inbox',
      selectedKeyword: null,
      searchQuery: '',
      searchFilters: { ...DEFAULT_SEARCH_FILTERS },
      isUnifiedView: false,
      emails: [],
    } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('names the strip from the translations and makes the list its panel', () => {
    render(<Harness />);
    const tablist = screen.getByRole('tablist', { name: 'category_tabs' });
    expect(tablist).toBeInTheDocument();
    const active = screen.getByRole('tab', { name: 'Primary' });
    expect(active).toHaveAttribute('aria-selected', 'true');
    expect(active).toHaveAttribute('aria-controls', 'panel');
    expect(screen.getByRole('tabpanel', { name: 'Primary' })).toHaveTextContent('list');
  });

  it('drops ticked messages on a switch of tab, which lists other mail', () => {
    useEmailStore.setState({ selectedEmailKeys: new Set(['a', 'b']) } as never);
    render(<Harness />);
    fireEvent.click(screen.getByRole('tab', { name: 'Primary' }));
    expect(useEmailStore.getState().selectedEmailKeys.size).toBe(2);
    fireEvent.click(screen.getByRole('tab', { name: 'Social' }));
    expect(useEmailStore.getState().selectedEmailKeys.size).toBe(0);
  });

  it('keeps one tab stop and moves with the arrow keys', () => {
    render(<Harness />);
    const [primary, promotions, social] = screen.getAllByRole('tab');
    expect(primary).toHaveAttribute('tabindex', '0');
    expect(promotions).toHaveAttribute('tabindex', '-1');
    primary.focus();
    fireEvent.keyDown(primary, { key: 'ArrowRight' });
    expect(promotions).toHaveFocus();
    fireEvent.keyDown(promotions, { key: 'End' });
    expect(social).toHaveFocus();
    fireEvent.keyDown(social, { key: 'ArrowRight' });
    expect(primary).toHaveFocus();
    // Moving the focus doesn't switch the category.
    expect(useMessageListTabsStore.getState().activeTabId).toBe('primary');
  });

  it('leaves the list a plain box when the strip is hidden', () => {
    useEmailStore.setState({ searchQuery: 'invoice' } as never);
    render(<Harness />);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tabpanel')).toBeNull();
  });

  // A tab click fetches the folder again, which threw away the filter search.
  it('stays away during a search that only uses the filters', () => {
    useEmailStore.setState({ searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'bob' } } as never);
    render(<Harness />);
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('refreshes unread chips when a row leaves the list or $seen flips', async () => {
    vi.useFakeTimers();
    const getCategoryUnreadCounts = vi.fn().mockResolvedValue({ primary: 2, promotions: 0, social: 0 });
    useAuthStore.setState({ client: { getCategoryUnreadCounts } } as never);
    const unreadA = { id: 'a', keywords: {} } as unknown as Email;
    const unreadB = { id: 'b', keywords: {} } as unknown as Email;
    useEmailStore.setState({ emails: [unreadA, unreadB] } as never);

    render(<Harness />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(getCategoryUnreadCounts).toHaveBeenCalledTimes(1);

    // Scroll / load-more: same rows plus another page — no recount.
    act(() => {
      useEmailStore.setState({
        emails: [unreadA, unreadB, { id: 'c', keywords: { $seen: true } } as unknown as Email],
      } as never);
    });
    await act(async () => {
      vi.advanceTimersByTime(200);
      await Promise.resolve();
    });
    expect(getCategoryUnreadCounts).toHaveBeenCalledTimes(1);

    // Star toggle rebuilds the array without touching $seen — no recount.
    act(() => {
      useEmailStore.setState({
        emails: [
          { ...unreadA, keywords: { $flagged: true } } as unknown as Email,
          unreadB,
          { id: 'c', keywords: { $seen: true } } as unknown as Email,
        ],
      } as never);
    });
    await act(async () => {
      vi.advanceTimersByTime(200);
      await Promise.resolve();
    });
    expect(getCategoryUnreadCounts).toHaveBeenCalledTimes(1);

    // Delete / archive drops a row — recount after debounce.
    act(() => {
      useEmailStore.setState({
        emails: [
          { ...unreadA, keywords: { $flagged: true } } as unknown as Email,
          { id: 'c', keywords: { $seen: true } } as unknown as Email,
        ],
      } as never);
    });
    expect(getCategoryUnreadCounts).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(200);
      await Promise.resolve();
    });
    expect(getCategoryUnreadCounts).toHaveBeenCalledTimes(2);

    // Mark-read flips $seen — recount.
    act(() => {
      useEmailStore.setState({
        emails: [
          { id: 'a', keywords: { $flagged: true, $seen: true } } as unknown as Email,
          { id: 'c', keywords: { $seen: true } } as unknown as Email,
        ],
      } as never);
    });
    await act(async () => {
      vi.advanceTimersByTime(200);
      await Promise.resolve();
    });
    expect(getCategoryUnreadCounts).toHaveBeenCalledTimes(3);
  });

  it('detects list changes that can move unread tab totals', () => {
    const a = { id: 'a', keywords: {} } as unknown as Email;
    const aRead = { id: 'a', keywords: { $seen: true } } as unknown as Email;
    const b = { id: 'b', keywords: { $seen: true } } as unknown as Email;
    expect(listChangeMayAffectCategoryUnread([a, b], [a, b])).toBe(false);
    expect(listChangeMayAffectCategoryUnread([a, b], [a, b, { id: 'c' } as unknown as Email])).toBe(false);
    expect(listChangeMayAffectCategoryUnread([a, b], [{ ...a, keywords: { $flagged: true } } as unknown as Email, b])).toBe(false);
    expect(listChangeMayAffectCategoryUnread([a, b], [a])).toBe(true);
    expect(listChangeMayAffectCategoryUnread([a, b], [aRead, b])).toBe(true);
  });

  it('recounts when an unread row comes back or arrives above the loaded rows', () => {
    const a = { id: 'a', keywords: { $seen: true } } as unknown as Email;
    const b = { id: 'b', keywords: { $seen: true } } as unknown as Email;
    const restored = { id: 'r', keywords: {} } as unknown as Email;
    // Undo after deleting an unread message puts it back between the rows.
    expect(listChangeMayAffectCategoryUnread([a, b], [a, restored, b])).toBe(true);
    // New unread mail on top of the list.
    expect(listChangeMayAffectCategoryUnread([a, b], [restored, a, b])).toBe(true);
    // A read row coming back can't move an unread total.
    expect(listChangeMayAffectCategoryUnread([a, b], [{ ...restored, keywords: { $seen: true } } as unknown as Email, a, b])).toBe(false);
    // An unread row on a page loaded below the list is a scroll, not a change.
    expect(listChangeMayAffectCategoryUnread([a, b], [a, b, restored])).toBe(false);
  });

  // The strip wider than the list column: at 1280 the last tab was cut with
  // nothing saying there was more.
  it('shows a scroll button at each end that has more tabs, and scrolls there', () => {
    const widths = { scrollWidth: 600, clientWidth: 300 };
    const sizes = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'tablist' ? widths.scrollWidth : 0;
    });
    const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'tablist' ? widths.clientWidth : 0;
    });
    const scrollBy = vi.fn();
    HTMLElement.prototype.scrollBy = scrollBy as never;
    try {
      render(<Harness />);
      const strip = screen.getByRole('tablist');
      expect(screen.queryByRole('button', { name: 'earlier' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'later' }));
      expect(scrollBy).toHaveBeenCalledWith({ left: 210, behavior: 'smooth' });

      // Scrolled to the end: the start button comes, the end one goes.
      strip.scrollLeft = 300;
      fireEvent.scroll(strip);
      expect(screen.getByRole('button', { name: 'earlier' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'later' })).toBeNull();

      // Everything fits: no buttons.
      widths.scrollWidth = 300;
      strip.scrollLeft = 0;
      fireEvent.scroll(strip);
      expect(screen.queryByRole('button', { name: 'earlier' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'later' })).toBeNull();
    } finally {
      sizes.mockRestore();
      client.mockRestore();
    }
  });

  it('measures the ends the same way in right-to-left pages, where scrollLeft is negative', () => {
    expect(scrollEnds({ scrollLeft: 0, scrollWidth: 600, clientWidth: 300 })).toEqual({ start: false, end: true });
    expect(scrollEnds({ scrollLeft: -150, scrollWidth: 600, clientWidth: 300 })).toEqual({ start: true, end: true });
    expect(scrollEnds({ scrollLeft: -300, scrollWidth: 600, clientWidth: 300 })).toEqual({ start: true, end: false });
  });

  // Phones: the picked tab was scrolled to the middle with the first one cut
  // at the edge. Now it moves only as far as it takes to be whole, clear of
  // the scroll buttons.
  it('scrolls only as far as the active tab needs to be fully in view', () => {
    const strip = { left: 0, right: 390 };
    expect(scrollDeltaToShow({ left: 100, right: 200 }, strip, 32)).toBe(0);
    expect(scrollDeltaToShow({ left: 300, right: 420 }, strip, 32)).toBe(62);
    expect(scrollDeltaToShow({ left: -40, right: 60 }, strip, 32)).toBe(-72);
  });

  it('keeps the unread count out of the tab name, in either direction', () => {
    useMessageListTabsStore.setState({ tabCounts: { primary: 5 } });
    render(<Harness />);
    const tab = screen.getByRole('tab', { name: /Primary/ });
    // The name is isolated from the number, and the count is said as a count.
    expect(tab.querySelector('bdi')).toHaveTextContent(/^Primary$/);
    expect(tab).toHaveAccessibleName('Primary, folder_unread');
  });

  it('draws a tag colour key in the app palette', () => {
    useMessageListTabsStore.setState({
      tabs: [{ id: 'primary', label: 'Primary', color: 'red' }, { id: 'social', label: 'Social', color: '#00ff00' }] as never,
    });
    render(<Harness />);
    const primary = screen.getByRole('tab', { name: 'Primary' });
    expect(primary.querySelector(`.${KEYWORD_PALETTE.red.dot}`)).not.toBeNull();
    expect(primary.style.borderBottomColor).toBe('');
    fireEvent.click(screen.getByRole('tab', { name: 'Social' }));
    expect(screen.getByRole('tab', { name: 'Social' }).style.borderBottomColor).toBe('rgb(0, 255, 0)');
  });
});
