import { render, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';

// A conversation row's Delete stands for every message of it the list holds,
// as its read, star and tag buttons do: the page acts on all of them.

vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }) }));
vi.mock('@/stores/auth-store', () => {
  const state = { identities: [], username: null, client: null, activeAccountId: null };
  const hook = (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state);
  hook.getState = () => state;
  hook.subscribe = () => () => {};
  return { useAuthStore: hook };
});

const { ThreadListItem } = await import('../thread-list-item');
const { groupEmailsByThread } = await import('@/lib/thread-utils');

const mail = (id: string, at: string, folder: string) => ({
  id, threadId: 't1', mailboxIds: { [folder]: true }, keywords: { $seen: true }, size: 1,
  receivedAt: at, subject: 'Plans', from: [{ name: `Sender ${id}`, email: `${id}@example.com` }],
}) as unknown as Email;

describe('Delete on a conversation row', () => {
  it('hands over the conversation with its newest message', () => {
    const older = mail('m1', '2026-01-15T09:00:00Z', 'inbox');
    const newer = mail('m2', '2026-01-15T10:00:00Z', 'sent');
    const [thread] = groupEmailsByThread([older, newer]);
    const onDelete = vi.fn();
    const { container, getByTestId } = render(
      <ThreadListItem thread={thread} isExpanded={false} onToggleExpand={() => {}} onEmailSelect={() => {}} onDelete={onDelete} />,
    );
    fireEvent.pointerOver(container.querySelector('[data-thread-keys]')!);
    fireEvent.click(getByTestId('hover-action-delete'));
    expect(onDelete).toHaveBeenCalledTimes(1);
    const [email, conversation] = onDelete.mock.calls[0];
    expect(email.id).toBe('m2');
    expect((conversation as Email[]).map((e) => e.id).sort()).toEqual(['m1', 'm2']);
  });
});
