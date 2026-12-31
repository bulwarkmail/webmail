import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { ThreadListItem } from '../thread-list-item';
import { useSettingsStore } from '@/stores/settings-store';
import { DEFAULT_KEYWORDS } from '@/stores/settings-keywords';
import { useEmailStore } from '@/stores/email-store';
import { useUIStore } from '@/stores/ui-store';
import { groupEmailsByThread } from '@/lib/thread-utils';
import type { Email } from '@/lib/jmap/types';

vi.mock('@/hooks/use-email-drag', () => ({
  useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }),
}));

vi.mock('@/stores/auth-store', () => {
  const state = { identities: [], username: null };
  return {
    useAuthStore: Object.assign((selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state), { getState: () => state, subscribe: () => () => {} }),
  };
});

const makeEmail = (overrides: Partial<Email> = {}): Email => ({
  id: 'email-1',
  threadId: 'thread-1',
  mailboxIds: { inbox: true },
  keywords: { $seen: true },
  size: 2048,
  receivedAt: '2024-01-15T10:00:00Z',
  from: [{ name: 'Alice', email: 'alice@example.com' }],
  subject: 'Test Subject',
  preview: 'Preview text',
  hasAttachment: false,
  ...overrides,
});

const conversation = () => [
  makeEmail({ id: 'm1', size: 1024, receivedAt: '2024-01-14T10:00:00Z', from: [{ name: 'Alice', email: 'alice@example.com' }] }),
  makeEmail({ id: 'm2', size: 3072, receivedAt: '2024-01-15T10:00:00Z', from: [{ name: 'Bob', email: 'bob@example.com' }] }),
];

function renderEmails(emails: Email[], isExpanded = false) {
  const [thread] = groupEmailsByThread(emails);
  return render(
    <ThreadListItem
      thread={thread}
      isExpanded={isExpanded}
      expandedEmails={isExpanded ? thread.emails : undefined}
      onToggleExpand={() => {}}
      onEmailSelect={() => {}}
    />,
  );
}

const cells = (c: HTMLElement, id: string) => Array.from(c.querySelectorAll(`[data-cell="${id}"]`)).map((el) => el.textContent);

describe('message list rows under the bottom reading pane (#262)', () => {
  beforeEach(() => {
    useUIStore.setState({ isMobile: false, isCompact: false, isDesktop: true });
    useSettingsStore.setState({
      emailKeywords: [...DEFAULT_KEYWORDS],
      showPreview: true,
      mailLayout: 'horizontal',
      interfaceLayout: 'default',
      density: 'regular',
      listColumns: false,
    });
    useEmailStore.setState({
      selectedEmailKeys: new Set<string>(),
      selectedMailbox: 'inbox',
      isUnifiedView: false,
    });
  });

  it('draws a message on one line', () => {
    const { container } = renderEmails([makeEmail()]);
    // Stacked rows give the preview a paragraph of its own.
    expect(container.querySelector('p')).toBeNull();
    expect(screen.getByText(/Preview text/)).toBeInTheDocument();
  });

  it('draws one line on a compact desktop too, which shows the bottom pane', () => {
    useUIStore.setState({ isMobile: false, isCompact: true, isDesktop: true });
    const { container } = renderEmails([makeEmail()]);
    expect(container.querySelector('p')).toBeNull();
  });

  it('keeps stacked rows on a phone', () => {
    useUIStore.setState({ isMobile: true, isCompact: false, isDesktop: false });
    const { container } = renderEmails([makeEmail()]);
    expect(container.querySelector('p')).not.toBeNull();
  });

  it('keeps stacked rows in the split layout', () => {
    useSettingsStore.setState({ mailLayout: 'split' });
    const { container } = renderEmails([makeEmail()]);
    expect(container.querySelector('p')).not.toBeNull();
  });

  describe('as a table', () => {
    beforeEach(() => {
      useSettingsStore.setState({ listColumns: true, tableColumns: [{ id: 'subject' }, { id: 'correspondent' }, { id: 'total' }, { id: 'size' }] });
    });

    it.each(['split', 'horizontal', 'wide', 'focus'] as const)('has a cell for each column in the %s layout', (mailLayout) => {
      useSettingsStore.setState({ mailLayout });
      const { container } = renderEmails([makeEmail()]);
      expect(Array.from(container.querySelectorAll('[role="gridcell"][data-cell]')).map((el) => el.getAttribute('data-cell'))).toEqual(['subject', 'correspondent', 'total', 'size']);
      expect(cells(container, 'size')).toEqual(['2 KB']);
    });

    it('shows a folded conversation as one row with names, count and total size', () => {
      const { container } = renderEmails(conversation());
      expect(cells(container, 'correspondent')[0]).toMatch(/Alice.*Bob|Bob.*Alice/);
      expect(cells(container, 'total')).toEqual(['2']);
      expect(cells(container, 'size')).toEqual(['4 KB']);
      expect(screen.queryAllByTestId('thread-email-row')).toHaveLength(0);
    });

    it('lists the other messages of an unfolded conversation under it with their own sender and size', () => {
      const { container } = renderEmails(conversation(), true);
      expect(screen.getAllByTestId('thread-email-row')).toHaveLength(1);
      expect(cells(container, 'correspondent')[1]).toBe('Alice');
      expect(cells(container, 'size')).toEqual(['4 KB', '1 KB']);
    });

    it('leaves Mountain View rows and phones alone', () => {
      useSettingsStore.setState({ interfaceLayout: 'mountain-view' });
      expect(cells(renderEmails([makeEmail()]).container, 'size')).toEqual([]);
      useSettingsStore.setState({ interfaceLayout: 'default' });
      useUIStore.setState({ isMobile: true });
      expect(cells(renderEmails([makeEmail()]).container, 'size')).toEqual([]);
    });
  });

  describe('as cards', () => {
    it('has two or three lines, and the replies of a conversation unfold it', () => {
      useSettingsStore.setState({ mailLayout: 'split', cardLines: 3 });
      const onToggleExpand = vi.fn();
      const [thread] = groupEmailsByThread(conversation());
      const { container } = render(<ThreadListItem thread={thread} isExpanded={false} onToggleExpand={onToggleExpand} onEmailSelect={() => {}} />);
      expect(container.querySelectorAll('[data-card-line]')).toHaveLength(3);
      fireEvent.click(container.querySelector('[data-card-replies]')!);
      expect(onToggleExpand).toHaveBeenCalledTimes(1);
      useSettingsStore.setState({ cardLines: 2 });
      expect(renderEmails([makeEmail()]).container.querySelectorAll('[data-card-line]')).toHaveLength(2);
      useSettingsStore.setState({ cardLines: 0 });
    });
  });

  // `desktopClicks`: the way Thunderbird and Outlook select.
  describe('clicks as in a desktop mail program', () => {
    beforeEach(() => useSettingsStore.setState({ desktopClicks: true }));
    afterEach(() => useSettingsStore.setState({ desktopClicks: false }));

    it('open the row alone and untick the others, and Ctrl starts from the open message', () => {
      const open = vi.fn();
      const other = makeEmail({ id: 'open', threadId: 'open' });
      useEmailStore.setState({ emails: [other, makeEmail()], selectedEmail: other, selectedEmailKeys: new Set() });
      const [thread] = groupEmailsByThread([makeEmail()]);
      render(<ThreadListItem thread={thread} isExpanded={false} onToggleExpand={() => {}} onEmailSelect={open} />);
      const row = screen.getByTestId('email-list-item');
      fireEvent.click(row, { ctrlKey: true });
      expect([...useEmailStore.getState().selectedEmailKeys].sort()).toEqual(['email-1', 'open']);
      expect(open).not.toHaveBeenCalled();
      fireEvent.click(row);
      expect(useEmailStore.getState().selectedEmailKeys.size).toBe(0);
      expect(open).toHaveBeenCalledTimes(1);
      useEmailStore.setState({ selectedEmail: null, emails: [] });
    });

    // The list's rows, as EmailList hands them to the store.
    const listThree = (expanded = false) => {
      const members = ['m1', 'm2', 'm3'].map((id, i) => makeEmail({ id, receivedAt: `2024-01-1${i + 1}T10:00:00Z` }));
      const other = makeEmail({ id: 'other', threadId: 'other' });
      const emails = [...members, other];
      useEmailStore.setState({ emails, selectedEmail: members[2], selectedEmailKeys: new Set() });
      useEmailStore.getState().setListRows([
        { key: 'm3', members: ['m3', 'm2', 'm1'] },
        ...(expanded ? ['m3', 'm2', 'm1'].map((id) => ({ key: id, members: [id] })) : []),
        { key: 'other', members: ['other'] },
      ], emails);
      return { members, other };
    };
    const picked = () => [...useEmailStore.getState().selectedEmailKeys].sort();
    const clearList = () => {
      useEmailStore.getState().setListRows(null, null);
      useEmailStore.setState({ selectedEmail: null, emails: [], selectedEmailKeys: new Set() });
    };

    it('Ctrl and Shift take all of the open conversation with them', () => {
      for (const modifier of [{ ctrlKey: true }, { shiftKey: true }]) {
        const { other } = listThree();
        const { unmount } = renderEmails([other]);
        fireEvent.click(screen.getByTestId('email-list-item'), modifier);
        expect(picked()).toEqual(['m1', 'm2', 'm3', 'other']);
        unmount();
        clearList();
      }
    });

    it('take only the open message when the click is on an unfolded one', () => {
      const { members } = listThree(true);
      const { container } = renderEmails(members, true);
      fireEvent.click(container.querySelector('[data-row-key="m1"]')!, { ctrlKey: true });
      expect(picked()).toEqual(['m1', 'm3']);
      clearList();
    });

    it('leave a phone ticking by tap', () => {
      useUIStore.setState({ isMobile: true, isCompact: false, isDesktop: false });
      const open = vi.fn();
      const other = makeEmail({ id: 'other', threadId: 'other' });
      useEmailStore.setState({ emails: [other, makeEmail()], selectedEmail: null, selectedEmailKeys: new Set(['other']) });
      const [thread] = groupEmailsByThread([makeEmail()]);
      render(<ThreadListItem thread={thread} isExpanded={false} onToggleExpand={() => {}} onEmailSelect={open} />);
      fireEvent.click(screen.getByTestId('email-list-item'));
      expect(picked()).toEqual(['email-1', 'other']);
      expect(open).not.toHaveBeenCalled();
      clearList();
    });
  });
});
