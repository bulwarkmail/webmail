import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { EmailList } from '../email-list';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import type { Email } from '@/lib/jmap/types';

// The list asks for the next page 150 ms after its end comes into view. A
// list whose rows were all deleted or moved away has no end left to reach,
// and a parent that renders for other reasons must not keep putting the
// request off.

vi.mock('@/hooks/use-email-drag', () => ({
  useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }),
}));
// The avatar resolves app config and favicons; neither matters here.
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));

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

const initialEmailState = useEmailStore.getState();
const initialAuthState = useAuthStore.getState();
let loadMoreEmails = vi.fn(() => Promise.resolve());

beforeEach(() => {
  vi.useFakeTimers();
  useEmailStore.setState(initialEmailState, true);
  loadMoreEmails = vi.fn(() => Promise.resolve());
  // The server holds more than the list has loaded.
  useEmailStore.setState({ selectedMailbox: 'inbox', hasMoreEmails: true, loadMoreEmails });
  useAuthStore.setState({
    activeAccountId: 'acct-1',
    client: { getAccountId: () => 'acct-1', getSieveAccountId: () => null, getCapabilities: () => ({}) },
    getClientForAccount: () => undefined,
  } as never);
});

afterEach(() => {
  vi.useRealTimers();
  useAuthStore.setState(initialAuthState, true);
});

const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

describe('email list loading the next page', () => {
  it('asks for it once each time its rows are all gone', () => {
    // jsdom has no layout, so the list draws no row and never reaches its end.
    const view = render(<EmailList emails={[]} />);
    wait(300);
    // Empty from the start: a folder with nothing in it, not a list that ran empty.
    expect(loadMoreEmails).not.toHaveBeenCalled();
    view.rerender(<EmailList emails={INBOX} />);
    wait(300);
    expect(loadMoreEmails).not.toHaveBeenCalled();

    // Its last rows deleted.
    view.rerender(<EmailList emails={[]} />);
    wait(150);
    expect(loadMoreEmails).toHaveBeenCalledTimes(1);

    // That page brought no row the list shows (a plugin hides them all):
    // asking again would fetch it again and again.
    act(() => { useEmailStore.setState({ isLoadingMore: true }); });
    act(() => { useEmailStore.setState({ isLoadingMore: false }); });
    wait(300);
    expect(loadMoreEmails).toHaveBeenCalledTimes(1);

    // Rows again, and all deleted again.
    view.rerender(<EmailList emails={INBOX} />);
    view.rerender(<EmailList emails={[]} />);
    wait(150);
    expect(loadMoreEmails).toHaveBeenCalledTimes(2);
  });

  it('is not put off by a parent rendering for other reasons', () => {
    // A layout for the virtualizer: a 300px list of 60px rows, so both rows
    // are drawn and the end of the list is in view.
    const isList = (el: Element) => (el as HTMLElement).dataset?.tour === 'email-list';
    const stubs = [
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return isList(this) ? 300 : 0; }),
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(300),
      vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) { return isList(this) ? INBOX.length * 60 : 0; }),
      vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) { return isList(this) ? 300 : 0; }),
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const height = this.hasAttribute('data-index') ? 60 : 0;
        return { x: 0, y: 0, width: 300, height, top: 0, left: 0, right: 300, bottom: height, toJSON: () => ({}) } as DOMRect;
      }),
    ];
    try {
      // MailApp hands a new onLoadMoreScheduled on every render, and renders
      // for anything it follows, a folder count pushed by the server say.
      const view = render(<EmailList emails={INBOX} onLoadMoreScheduled={vi.fn()} />);
      for (let i = 0; i < 8; i++) {
        wait(50);
        view.rerender(<EmailList emails={INBOX} onLoadMoreScheduled={vi.fn()} />);
      }
      expect(loadMoreEmails).toHaveBeenCalledTimes(1);
    } finally {
      stubs.forEach((stub) => stub.mockRestore());
    }
  });
});
