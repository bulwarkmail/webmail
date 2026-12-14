import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThreadListItem } from '../thread-list-item';
import { groupEmailsByThread, emailKeyFor } from '@/lib/thread-utils';
import { useSettingsStore } from '@/stores/settings-store';
import { useUIStore } from '@/stores/ui-store';
import { useEmailStore } from '@/stores/email-store';
import type { Email } from '@/lib/jmap/types';

// The open row has the selected background whether it is one message or a
// conversation, read or not: the unread tint must not wash it out.

vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }) }));

beforeEach(() => {
  useSettingsStore.setState({
    showPreview: false, tintListRowsByAccount: false, tintListRowsByTag: false, mailLayout: 'split',
    interfaceLayout: 'default', listColumns: false, density: 'regular',
  } as never);
  useUIStore.setState({ isMobile: false, isCompact: false, isDesktop: true });
  useEmailStore.setState({ selectedEmailKeys: new Set(), selectedMailbox: 'inbox', isUnifiedView: false,
    mailboxes: [{ id: 'inbox', role: 'inbox' } as never] });
});

const message = (id: string, unread: boolean): Email => ({
  id, threadId: 'thread', from: [{ name: 'Ann', email: 'ann@example.invalid' }], mailboxIds: { inbox: true },
  keywords: unread ? {} : { $seen: true }, subject: 'Subject', preview: '', size: 1, receivedAt: '2026-01-15T10:00:00Z',
} as unknown as Email);

function row(count: number, unread: boolean, selected: boolean) {
  const emails = Array.from({ length: count }, (_, i) => message(`e${i}`, unread));
  const thread = groupEmailsByThread(emails)[0];
  const { container } = render(
    <ThreadListItem thread={thread} isExpanded={false} onToggleExpand={() => {}} onEmailSelect={() => {}}
      selectedEmailKey={selected ? emailKeyFor(thread.latestEmail) : undefined} />,
  );
  return container.querySelector<HTMLElement>('[data-unread]')!;
}

describe('the open row', () => {
  it.each([
    ['one message', 1],
    ['a conversation', 3],
  ])('of %s keeps the selected background while unread', (_kind, count) => {
    const node = row(count, true, true);
    expect(node).toHaveClass('bg-accent');
    expect(node).not.toHaveClass('bg-accent/30');
  });

  it.each([
    ['one message', 1],
    ['a conversation', 3],
  ])('of %s that is not open shows the unread tint', (_kind, count) => {
    expect(row(count, true, false)).toHaveClass('bg-accent/30');
  });
});
