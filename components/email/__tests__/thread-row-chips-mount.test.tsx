import { render, act, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';

// A row without an attachment mounts no attachment loader: there is nothing
// for it to load or show, and the list mounts dozens of rows at a time.

const ListAttachmentChips = vi.fn(() => null);
vi.mock('../attachment-chips', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../attachment-chips')>()),
  ListAttachmentChips,
}));
vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }) }));
vi.mock('@/stores/auth-store', () => {
  const state = { identities: [], username: null };
  // The email store follows sign-outs through subscribe and getState.
  const useAuthStore = Object.assign((selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state), {
    getState: () => state,
    subscribe: () => () => {},
  });
  return { useAuthStore };
});

const { ThreadListItem } = await import('../thread-list-item');
const { groupEmailsByThread } = await import('@/lib/thread-utils');

const row = (id: string, hasAttachment: boolean, over: Partial<Email> = {}) => ({
  id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true }, size: 1,
  receivedAt: '2026-01-15T10:00:00Z', subject: id, from: [{ name: 'Ann', email: 'ann@example.com' }], hasAttachment,
  ...over,
}) as unknown as Email;

describe('attachment chips in message rows', () => {
  it('mounts the loader only for rows that may have attachments', () => {
    for (const [email, expected] of [[row('plain', false), 0], [row('with', true), 1]] as const) {
      ListAttachmentChips.mockClear();
      const [thread] = groupEmailsByThread([email]);
      const { unmount } = render(
        <ThreadListItem thread={thread} isExpanded={false} onToggleExpand={() => {}} onEmailSelect={() => {}} onOpenAttachment={() => {}} />,
      );
      expect(ListAttachmentChips.mock.calls.length > 0 ? 1 : 0).toBe(expected);
      unmount();
    }
  });

  // With the chips turned off a row keeps its verification code and its
  // paperclip, and mounts no loader for the chips.
  it('keeps the code and the paperclip when attachment chips are off', async () => {
    const { useSettingsStore } = await import('@/stores/settings-store');
    act(() => { useSettingsStore.setState({ showAttachmentChips: false }); });
    try {
      ListAttachmentChips.mockClear();
      const email = row('with', true, { subject: 'Your verification code is 482913', receivedAt: new Date().toISOString() });
      const [thread] = groupEmailsByThread([email]);
      const { unmount } = render(
        <ThreadListItem thread={thread} isExpanded={false} onToggleExpand={() => {}} onEmailSelect={() => {}} onOpenAttachment={() => {}} />,
      );
      expect(ListAttachmentChips).not.toHaveBeenCalled();
      expect(screen.getAllByText('482913').length).toBeGreaterThan(0);
      expect(screen.getAllByText('has_attachment').length).toBeGreaterThan(0);
      unmount();
    } finally {
      act(() => { useSettingsStore.setState({ showAttachmentChips: true }); });
    }
  });

  // Compact rows stay one line (#1706): no chips, the paperclip marks the attachment.
  it.each(['compact', 'extra-compact'] as const)('draws no chips in %s rows', async (density) => {
    const { useSettingsStore } = await import('@/stores/settings-store');
    act(() => { useSettingsStore.setState({ density }); });
    try {
      ListAttachmentChips.mockClear();
      const [thread] = groupEmailsByThread([row('with', true)]);
      const { unmount } = render(
        <ThreadListItem thread={thread} isExpanded={false} onToggleExpand={() => {}} onEmailSelect={() => {}} onOpenAttachment={() => {}} />,
      );
      expect(ListAttachmentChips).not.toHaveBeenCalled();
      expect(screen.getAllByText('has_attachment').length).toBeGreaterThan(0);
      unmount();
    } finally {
      act(() => { useSettingsStore.setState({ density: 'regular' }); });
    }
  });
});

// #2031: a compact one-line Mountain View row has no chip line, so its code
// sits before the subject instead of making the row two lines tall.
describe('the verification code on a compact Mountain View row', () => {
  const subject = 'Your verification code is 482913';
  const conversation = () => groupEmailsByThread([
    row('older', false, { threadId: 't-code', subject, receivedAt: new Date(Date.now() - 60_000).toISOString() }),
    row('newer', false, { threadId: 't-code', subject, receivedAt: new Date().toISOString() }),
  ])[0];
  const single = () => groupEmailsByThread([row('code', false, { subject, receivedAt: new Date().toISOString() })])[0];

  it.each([
    ['compact', 'a message', single],
    ['extra-compact', 'a message', single],
    ['compact', 'a conversation', conversation],
  ] as const)('sits on the subject line in %s rows of %s', async (density, _what, thread) => {
    const { useSettingsStore } = await import('@/stores/settings-store');
    act(() => { useSettingsStore.setState({ density, interfaceLayout: 'mountain-view', mailLayout: 'focus' } as never); });
    try {
      const { unmount } = render(
        <ThreadListItem thread={thread()} isExpanded={false} onToggleExpand={() => {}} onEmailSelect={() => {}} />,
      );
      const codes = screen.getAllByText('482913');
      expect(codes).toHaveLength(1);
      expect(codes[0].closest('div')!.textContent).toContain(subject);
      unmount();
    } finally {
      act(() => { useSettingsStore.setState({ density: 'regular', interfaceLayout: 'default', mailLayout: 'split' } as never); });
    }
  });

  it('stays on the chip line in regular rows', async () => {
    const { useSettingsStore } = await import('@/stores/settings-store');
    act(() => { useSettingsStore.setState({ density: 'regular', interfaceLayout: 'mountain-view', mailLayout: 'focus' } as never); });
    try {
      const { unmount } = render(
        <ThreadListItem thread={single()} isExpanded={false} onToggleExpand={() => {}} onEmailSelect={() => {}} />,
      );
      const codes = screen.getAllByText('482913');
      expect(codes).toHaveLength(1);
      expect(codes[0].closest('div')!.textContent).not.toContain(subject);
      unmount();
    } finally {
      act(() => { useSettingsStore.setState({ interfaceLayout: 'default', mailLayout: 'split' } as never); });
    }
  });
});
